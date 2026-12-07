/* global Response:readonly */
// Single-Worker architecture: the provider's native scheduled event owns reaping.
// HTTP cannot dispatch the scheduled handler; no cross-Worker binding is needed.
import { createRpcBroker } from './hosted-rpc.mjs';

const reject = () => Error('MATI provider rejected');

export function createNativeCronWorker(makeBroker) {
  if (typeof makeBroker !== 'function') throw reject();
  return Object.freeze({
    async fetch(request, env) {
      try {
        return await makeBroker(env).handle(request);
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
  });
}

export default createNativeCronWorker(makeBroker);
