/* global URL:readonly, Request:readonly, Response:readonly, fetch:readonly */
// Provider-neutral composition. The deployer supplies trusted connection
// factories and immutable origins; no environment or caller-controlled SQL.
import { createBroker, createGitHubVerifier } from './hosted-broker.mjs';
import { createStatePort, createAuthPort } from './hosted-ports.mjs';
import { createBoundQuery } from './hosted-query.mjs';
import { createScheduledWorker } from './hosted-worker.mjs';

function denied() {
  return Error('MATI runtime rejected');
}
function originOnly(value, localAuth = false) {
  const u = new URL(value);
  if (
    u.origin !== value ||
    u.username ||
    u.password ||
    (u.protocol !== 'https:' &&
      !(localAuth && value === 'http://127.0.0.1:54321'))
  )
    throw denied();
  return u.origin;
}
function reply(status) {
  return new Response(
    JSON.stringify({ status: status === 503 ? 'pending' : 'denied' }),
    {
      status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}

// Check the actual effective AND session identity, not the URL username.
// A trusted adapter must supply a fresh single-role client per invocation.
async function withRole(connect, expected, action) {
  let client;
  try {
    client = await connect();
    if (!client || typeof client.end !== 'function') throw denied();
    const query = createBoundQuery(client);
    const rows = await query(
      'SELECT session_user::text AS login,current_user::text AS effective,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,rolinherit,rolcanlogin FROM pg_catalog.pg_roles WHERE rolname=current_user',
    );
    if (rows.length !== 1) throw denied();
    const r = rows[0];
    if (
      r.login !== expected ||
      r.effective !== expected ||
      r.rolcanlogin !== true ||
      [
        r.rolsuper,
        r.rolcreatedb,
        r.rolcreaterole,
        r.rolreplication,
        r.rolbypassrls,
        r.rolinherit,
      ].some((flag) => flag !== false)
    )
      throw denied();
    return await action(query);
  } finally {
    if (typeof client?.end === 'function') await client.end({ timeout: 5 });
  }
}

export function createBrokerRuntime({
  policy,
  brokerOrigin,
  authOrigin,
  adminKey,
  publishableKey,
  connect,
  fetcher = fetch,
  allowLocalAuth = false,
}) {
  const expected = originOnly(brokerOrigin);
  const auth = originOnly(authOrigin, allowLocalAuth === true);
  if (typeof connect !== 'function') throw denied();
  const verify = createGitHubVerifier(policy, { fetcher });
  // Validate trusted Auth configuration before accepting any request.
  createAuthPort({
    query: async () => {
      throw denied();
    },
    origin: auth,
    expectedOrigin: auth,
    adminKey,
    publishableKey,
    fetcher,
  });
  async function handle(req) {
    try {
      const url = new URL(req.url);
      if (req.method !== 'POST') return reply(405);
      if (
        url.origin !== expected ||
        url.search ||
        url.hash ||
        req.body !== null ||
        !['/issue', '/cleanup', '/reap'].includes(url.pathname)
      )
        return reply(400);
      const header = req.headers.get('Authorization') || '';
      const scheduled = url.pathname === '/reap';
      if (
        !(
          scheduled
            ? /^Bearer [0-9a-f]{64}$/
            : /^Bearer [A-Za-z0-9_.-]{1,16000}$/
        ).test(header)
      )
        return reply(401);
      const token = header.slice(7);
      let identity;
      if (!scheduled) {
        try {
          identity = await verify(token);
        } catch {
          return reply(401);
        }
      }
      return await withRole(connect, 'mati_broker', async (query) => {
        const broker = createBroker({
          verifyIdentity: async (candidate) => {
            if (!identity || candidate !== token) throw denied();
            return identity;
          },
          state: createStatePort(query),
          auth: createAuthPort({
            query,
            origin: auth,
            expectedOrigin: auth,
            adminKey,
            publishableKey,
            fetcher,
          }),
        });
        return scheduled ? broker.handleScheduled(req) : broker.handle(req);
      });
    } catch {
      return reply(503);
    }
  }
  return Object.freeze({ handle });
}

// No Auth admin credentials, no public HTTP entry, one invocation at a time.
// Independent concurrent instances remain fenced by the durable ticket.
export function createSchedulerRuntime({
  connect,
  brokerOrigin,
  fetcher = fetch,
}) {
  const expected = originOnly(brokerOrigin);
  if (typeof connect !== 'function') throw denied();
  let running = null;
  let stopped = false;
  async function execute() {
    try {
      return await withRole(connect, 'mati_scheduler', async (query) => {
        const worker = createScheduledWorker({
          query,
          endpoint: expected + '/reap',
          expectedOrigin: expected,
          fetcher,
        });
        try {
          return stopped ? 'stopped' : await worker.tick();
        } finally {
          await worker.stop();
        }
      });
    } catch {
      return 'pending';
    }
  }
  function tick() {
    if (stopped) return Promise.resolve('stopped');
    if (running) return Promise.resolve('busy');
    running = execute().finally(() => {
      running = null;
    });
    return running;
  }
  async function stop() {
    stopped = true;
    if (running) await running;
  }
  return Object.freeze({ tick, stop });
}
