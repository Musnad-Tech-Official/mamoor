/* global Response:readonly, fetch:readonly, setTimeout:readonly, clearTimeout:readonly */
// Provider adapter only. No deployment, real credential or trigger configuration.
// Hyperdrive must use separate cache-disabled, verified TLS role bindings.
// Use node-postgres unnamed parameterized queries, NOT Postgres.js prepare:false.
import {
  createBrokerRuntime,
  createSchedulerRuntime,
} from './hosted-runtime.mjs';

const rejected = () => Error('MATI provider rejected');
const cron = '* * * * *';

// A provider socket error may prevent pg's end promise from settling.
// Bound the wait without treating a timed-out close as successful cleanup.
async function closeClient(client) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => client.end()),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(rejected()), 5000);
      }),
    ]);
  } catch {
    throw rejected();
  } finally {
    clearTimeout(timer);
  }
}

function connectRole(Client, binding) {
  if (
    typeof Client !== 'function' ||
    typeof binding?.connectionString !== 'string' ||
    !binding.connectionString
  )
    throw rejected();
  return async () => {
    let client;
    try {
      client = new Client({
        connectionString: binding.connectionString,
        connectionTimeoutMillis: 10000,
        query_timeout: 10000,
      });
      client.on('error', () => {});
      await client.connect();
      return {
        unsafe: async (sql, args, options) => {
          if (options?.prepare !== false || !Array.isArray(args))
            throw rejected();
          // This is an unnamed node-postgres query, not Postgres.js's
          // prepare:false protocol. Values never enter the SQL text.
          const result = await client.query({ text: sql, values: args });
          if (!Array.isArray(result?.rows)) throw rejected();
          return result.rows;
        },
        end: async () => {
          await closeClient(client);
        },
      };
    } catch {
      if (client) await closeClient(client).catch(() => {});
      throw rejected();
    }
  };
}

function unavailable() {
  return new Response('{"status":"pending"}', {
    status: 503,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// Policy/origins come from the reviewed, immutable deployment manifest.
export function createCloudflareBroker({
  Client,
  policy,
  brokerOrigin,
  authOrigin,
  publishableKey,
  fetcher = fetch,
}) {
  const pinned = Object.freeze({ ...policy });
  return Object.freeze({
    async fetch(request, env) {
      try {
        if (env.MATI_SCHEDULER_DB !== undefined) throw rejected();
        const runtime = createBrokerRuntime({
          policy: pinned,
          brokerOrigin,
          authOrigin,
          publishableKey,
          adminKey: env.MATI_AUTH_ADMIN_KEY,
          connect: connectRole(Client, env.MATI_BROKER_DB),
          fetcher,
        });
        return await runtime.handle(request);
      } catch {
        return unavailable();
      }
    },
  });
}

// No fetch handler, no admin credentials, no broker DB binding.
// Distributed concurrency remains fenced by the durable ticket.
export function createCloudflareScheduler({
  Client,
  brokerOrigin,
  fetcher = fetch,
}) {
  return Object.freeze({
    async scheduled(controller, env) {
      let runtime;
      try {
        if (
          controller?.cron !== cron ||
          env.MATI_AUTH_ADMIN_KEY !== undefined ||
          env.MATI_BROKER_DB !== undefined
        )
          throw rejected();
        runtime = createSchedulerRuntime({
          brokerOrigin,
          connect: connectRole(Client, env.MATI_SCHEDULER_DB),
          fetcher,
        });
        const result = await runtime.tick();
        if (result !== 'idle' && result !== 'cleaned') throw rejected();
      } catch {
        throw rejected();
      } finally {
        if (runtime) await runtime.stop();
      }
    },
  });
}
