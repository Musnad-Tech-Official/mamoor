/* global Response:readonly, fetch:readonly, setTimeout:readonly, clearTimeout:readonly */
// Single-Worker architecture: the provider's native scheduled event owns reaping.
// HTTP cannot dispatch the scheduled handler; no cross-Worker binding is needed.
import { createRpcBroker } from './hosted-rpc.mjs';

const reject = () => Error('MATI provider rejected');

// Workers rejects Fetch redirect:'error' before dispatch. Manual mode never
// forwards a credential to a redirected origin; reject every redirect response.
export function createWorkersFetch(fetcher = fetch) {
  if (typeof fetcher !== 'function') throw reject();
  return async (input, init) => {
    if (init?.redirect !== 'error') throw reject();
    try {
      const response = await fetcher(input, { ...init, redirect: 'manual' });
      if (response.status >= 300 && response.status < 400) throw reject();
      return response;
    } catch {
      throw reject();
    }
  };
}

// Incoming zero-byte POSTs may have an empty stream rather than a null body.
// Read at most one chunk under a fixed deadline, never buffer or log body data.
// Ambiguous framing or anything except proven EOF is denied before authorization.
export async function normalizeEmptyPost(request) {
  if (request.method !== 'POST') return request;
  const length = request.headers.get('content-length');
  if (
    (length !== null && length !== '0') ||
    request.headers.has('transfer-encoding') ||
    request.bodyUsed
  )
    throw reject();
  if (request.body === null) return request;
  const reader = request.body.getReader();
  let timer;
  let empty = false;
  try {
    const first = await Promise.race([
      reader.read(),
      new Promise((_, fail) => {
        timer = setTimeout(() => fail(reject()), 1000);
      }),
    ]);
    if (!first.done || first.value !== undefined) throw reject();
    empty = true;
    return Object.freeze({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: null,
    });
  } finally {
    clearTimeout(timer);
    if (empty) reader.releaseLock();
    else void reader.cancel().catch(() => {});
  }
}

export function createNativeCronWorker(makeBroker) {
  if (typeof makeBroker !== 'function') throw reject();
  return Object.freeze({
    async fetch(request, env) {
      try {
        let envelope;
        try {
          envelope = await normalizeEmptyPost(request);
        } catch {
          return new Response('{"status":"denied"}', {
            status: 400,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
              Pragma: 'no-cache',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
        return await makeBroker(env).handle(envelope);
      } catch {
        return new Response('{"status":"pending"}', {
          status: 503,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
          },
        });
      }
    },
    async scheduled(controller, env) {
      if (controller?.cron !== '* * * * *') throw reject();
      const result = await makeBroker(env).reapDue();
      if (result !== 'idle' && result !== 'cleaned') throw reject();
    },
  });
}

function makeBroker(env) {
  if (
    typeof env.MATI_AUTH_ADMIN_KEY !== 'string' ||
    !env.MATI_AUTH_ADMIN_KEY.startsWith('sb_secret_') ||
    env.MATI_BROKER_DB !== undefined ||
    env.MATI_SCHEDULER_DB !== undefined ||
    env.MATI_REAPER !== undefined
  )
    throw reject();
  return createRpcBroker({
    policy: env.MATI_POLICY,
    brokerOrigin: 'https://mamoor-mati-broker-dev.musnadtech-hq.workers.dev',
    authOrigin: 'https://nachwujhjnueykcvzeiu.supabase.co',
    adminKey: env.MATI_AUTH_ADMIN_KEY,
    publishableKey: env.MATI_PUBLISHABLE_KEY,
    fetcher: createWorkersFetch(),
  });
}

export default createNativeCronWorker(makeBroker);
