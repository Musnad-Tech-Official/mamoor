/* global Response:readonly */
// Cloudflare entrypoint for the credential-free database transport candidate.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { createRpcBroker } from './hosted-rpc.mjs';

function makeBroker(env) {
  if (
    typeof env.MATI_AUTH_ADMIN_KEY !== 'string' ||
    !env.MATI_AUTH_ADMIN_KEY.startsWith('sb_secret_') ||
    env.MATI_BROKER_DB !== undefined ||
    env.MATI_SCHEDULER_DB !== undefined ||
    env.MATI_REAPER !== undefined
  )
    throw Error('MATI provider rejected');
  return createRpcBroker({
    policy: env.MATI_POLICY,
    brokerOrigin: 'https://mamoor-mati-broker-dev.musnadtech-hq.workers.dev',
    authOrigin: 'https://nachwujhjnueykcvzeiu.supabase.co',
    adminKey: env.MATI_AUTH_ADMIN_KEY,
    publishableKey: env.MATI_PUBLISHABLE_KEY,
  });
}

export default {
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
};

// Only a named Cloudflare Service Binding can invoke this capability.
// No HTTP endpoint and no caller-supplied action or fixture identifier.
export class MatiReaper extends WorkerEntrypoint {
  async reapDue(...args) {
    if (args.length !== 0) throw Error('MATI provider rejected');
    return makeBroker(this.env).reapDue();
  }
}
