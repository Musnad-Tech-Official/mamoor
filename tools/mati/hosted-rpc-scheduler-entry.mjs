// Cloudflare cron-only entrypoint; no privileged key or public fetch handler.
import { createRpcScheduler } from './hosted-rpc.mjs';

export default {
  async scheduled(controller, env) {
    await createRpcScheduler(env.MATI_REAPER).scheduled(controller, env);
  },
};
