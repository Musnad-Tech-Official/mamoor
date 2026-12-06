/* global URL:readonly, fetch:readonly, AbortSignal:readonly */
// Portable scheduled worker. No pg_net queue, stored bearer or public trigger.
// A trusted scheduler calls tick() using a dedicated restricted DB connection.
export function createScheduledWorker({
  query,
  endpoint,
  expectedOrigin,
  allowLocal = false,
  fetcher = fetch,
}) {
  const url = new URL(endpoint);
  if (
    typeof query !== 'function' ||
    url.origin !== expectedOrigin ||
    url.pathname !== '/reap' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    (url.protocol !== 'https:' &&
      !(
        allowLocal === true &&
        url.protocol === 'http:' &&
        url.hostname === '127.0.0.1'
      ))
  )
    throw Error('MATI worker configuration rejected');
  const target = url.href;
  let running = null;
  let stopped = false;
  async function execute() {
    try {
      const rows = await query(
        'SELECT ticket FROM mati_private.mint_reaper_ticket()',
      );
      if (!Array.isArray(rows) || rows.length > 1) return 'pending';
      if (rows.length === 0) return 'idle';
      const token = rows[0]?.ticket;
      if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token))
        return 'pending';
      if (stopped) return 'stopped';
      const result = await fetcher(target, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      // Never log or return a response body, header, token, or driver error.
      if (result.body) await result.body.cancel();
      if (result.status === 200) return 'cleaned';
      if (result.status === 409) return 'denied';
      return 'pending';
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
