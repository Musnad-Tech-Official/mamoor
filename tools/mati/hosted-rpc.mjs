/* global URL:readonly, Response:readonly, fetch:readonly, AbortSignal:readonly */
// Alternative HTTPS transport; no direct database credentials or arbitrary SQL.
import { createBroker, createGitHubVerifier } from './hosted-broker.mjs';
import { createAuthPort } from './hosted-ports.mjs';

const denied = () => Error('MATI RPC rejected');
const check = (ok) => {
  if (!ok) throw denied();
};
const originOnly = (value, local = false) => {
  const u = new URL(value);
  check(
    u.origin === value &&
      (u.protocol === 'https:' ||
        (local && value === 'http://127.0.0.1:54321')),
  );
  return u.origin;
};
function reply(status) {
  return new Response(JSON.stringify({ status: 'denied' }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export function createRpcPort({
  authOrigin,
  adminKey,
  fetcher = fetch,
  allowLocalAuth = false,
}) {
  const origin = originOnly(authOrigin, allowLocalAuth);
  check(
    typeof adminKey === 'string' &&
      adminKey.length > 20 &&
      (adminKey.startsWith('sb_secret_') ||
        adminKey.split('.').length === 3),
  );
  const counts = Object.freeze({
    reserve: 5,
    activate: 3,
    uncertain: 2,
    claim_run: 4,
    claim_due: 0,
    is_current: 2,
    record_found: 3,
    defer: 2,
    close: 2,
    find_owned: 1,
    count_sessions: 1,
  });
  async function rpc(op, args = []) {
    try {
      check(
        Object.hasOwn(counts, op) &&
          Array.isArray(args) &&
          args.length === counts[op] &&
          args.every(
            (v) =>
              (typeof v === 'string' && v.length <= 256) ||
              Number.isSafeInteger(v),
          ),
      );
      const headers = {
        apikey: adminKey,
        'Content-Type': 'application/json',
      };
      if (adminKey.split('.').length === 3)
        headers.Authorization = 'Bearer ' + adminKey;
      const res = await fetcher(origin + '/rest/v1/rpc/mati_rpc_v1', {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_op: op, p_args: args }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      check(res.ok);
      const text = await res.text();
      check(text.length <= 32768);
      const rows = JSON.parse(text);
      check(Array.isArray(rows) && rows.length <= 1);
      return rows[0] ?? null;
    } catch {
      throw denied();
    }
  }
  const tokenArgs = (i) => [i.jtiHash, i.expiresAt, i.runId, i.attempt];
  const leaseArgs = (l) => [l.id, l.epoch];
  function makeState(reaper = false) {
    return Object.freeze({
      reserve: async (i, id) => {
        check(!reaper);
        return rpc('reserve', [...tokenArgs(i), id]);
      },
      activate: async (l, id) =>
        !!(await rpc('activate', [...leaseArgs(l), id])),
      uncertain: async (l) => {
        await rpc('uncertain', leaseArgs(l));
      },
      claimForRun: async (i) => {
        check(!reaper);
        return rpc('claim_run', tokenArgs(i));
      },
      claimExpired: async () => {
        check(reaper);
        return rpc('claim_due');
      },
      claimScheduled: async () => {
        throw denied();
      },
      isCurrent: async (l) => !!(await rpc('is_current', leaseArgs(l))),
      recordFound: async (l, id) =>
        rpc('record_found', [...leaseArgs(l), id]),
      defer: async (l) => {
        await rpc('defer', leaseArgs(l));
      },
      close: async (l) => !!(await rpc('close', leaseArgs(l))),
    });
  }
  // Only the two exact, existing Auth read queries can cross this adapter.
  const query = async (sql, args) => {
    const op =
      sql ===
      'SELECT id,email,app_metadata FROM mati_private.find_owned_fixture($1::uuid)'
        ? 'find_owned'
        : sql === 'SELECT n FROM mati_private.count_owned_sessions($1::uuid)'
          ? 'count_sessions'
          : null;
    check(op !== null);
    const row = await rpc(op, args);
    return row === null ? [] : [row];
  };
  return Object.freeze({ makeState, query });
}

export function createRpcBroker({
  policy,
  brokerOrigin,
  authOrigin,
  adminKey,
  publishableKey,
  fetcher = fetch,
  allowLocalAuth = false,
}) {
  const expected = originOnly(brokerOrigin);
  const origin = originOnly(authOrigin, allowLocalAuth);
  const port = createRpcPort({
    authOrigin: origin,
    adminKey,
    fetcher,
    allowLocalAuth,
  });
  const verifyIdentity = createGitHubVerifier(policy, { fetcher });
  const auth = createAuthPort({
    query: port.query,
    origin,
    expectedOrigin: origin,
    adminKey,
    publishableKey,
    fetcher,
  });
  const normal = createBroker({
    verifyIdentity,
    auth,
    state: port.makeState(),
  });
  const scheduled = createBroker({
    verifyIdentity: async () => {
      throw denied();
    },
    auth,
    state: port.makeState(true),
  });
  return Object.freeze({
    async handle(req) {
      try {
        const u = new URL(req.url);
        if (req.method !== 'POST') return reply(405);
        if (
          u.origin !== expected ||
          u.search ||
          u.hash ||
          req.body !== null ||
          !['/issue', '/cleanup'].includes(u.pathname)
        )
          return reply(400);
        return await normal.handle(req);
      } catch {
        return reply(503);
      }
    },
    async reapDue() {
      try {
        return await scheduled.reapOne();
      } catch {
        return 'pending';
      }
    },
  });
}

// Named internal service binding only. No public HTTP handler, admin or DB key.
export function createRpcScheduler(service) {
  check(service && typeof service.reapDue === 'function');
  return Object.freeze({
    async scheduled(controller, env) {
      check(
        controller?.cron === '* * * * *' &&
          env.MATI_AUTH_ADMIN_KEY === undefined &&
          env.MATI_BROKER_DB === undefined &&
          env.MATI_SCHEDULER_DB === undefined,
      );
      const result = await service.reapDue();
      check(result === 'idle' || result === 'cleaned');
    },
  });
}
