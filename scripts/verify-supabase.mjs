import assert from 'node:assert/strict';
import { log, error } from 'node:console';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';
import { parseSupabaseEnv } from '../packages/config/src/env.ts';

async function verify() {
  const config = parseSupabaseEnv(
    process.env.MAMOOR_DEV_SUPABASE_URL,
    process.env.MAMOOR_DEV_SUPABASE_PUBLISHABLE_KEY,
  );
  assert.ok(config, 'missing or invalid development public configuration');
  const expected = process.env.MAMOOR_EXPECTED_URL_SHA256;
  if (expected) {
    assert.equal(
      createHash('sha256').update(config.url).digest('hex') === expected,
      true,
      'wrong development target',
    );
  }

  // The root OpenAPI document may be restricted independently of table routes.
  // No persistent application table exists at this foundation stage.
  const endpoint = new URL(
    '/rest/v1/mamoor_rls_foundation_fixture?select=owner_id&limit=1',
    config.url,
  );
  async function request(headers) {
    return globalThis.fetch(endpoint, {
      headers,
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(15000),
    });
  }

  const missing = await request({});
  assert.ok([401, 403].includes(missing.status), 'missing key not rejected');
  await missing.body?.cancel();

  const invalid = await request({
    apikey: 'sb_publishable_' + 'invalid_synthetic_1234567890',
  });
  assert.ok([401, 403].includes(invalid.status), 'invalid key not rejected');
  await invalid.body?.cancel();

  const valid = await request({
    apikey: config.publishableKey,
    accept: 'application/json',
  });
  assert.equal(valid.status, 404, 'expected removed fixture response');
  const missingTable = await valid.json();
  assert.equal(missingTable.code, 'PGRST205', 'expected PostgREST response');

  const privateSchema = await request({
    apikey: config.publishableKey,
    'accept-profile': 'mamoor_foundation',
    accept: 'application/openapi+json',
  });
  assert.equal(privateSchema.status, 406, 'private schema not rejected');
  const denial = await privateSchema.json();
  assert.equal(denial.code, 'PGRST106', 'unexpected private schema response');

  const require = createRequire(
    new URL('../apps/universal/package.json', import.meta.url),
  );
  const { createClient } = await import(
    pathToFileURL(require.resolve('@supabase/supabase-js')).href
  );
  const client = createClient(config.url, config.publishableKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  const probe = await client
    .from('mamoor_rls_foundation_fixture')
    .select('owner_id')
    .limit(1);
  assert.equal(probe.status, 404, 'removed fixture unexpectedly reachable');
  assert.equal(probe.error?.code, 'PGRST205', 'unexpected SDK response');

  log('LIVE_DATA_API_PASS: PostgREST reached; invalid keys rejected');
  log('PRIVATE_SCHEMA_API_DENIAL_PASS');
  log('SDK_REMOVED_FIXTURE_DENIAL_PASS');
}

verify().catch((cause) => {
  // Never print headers, response bodies, stack traces, or configuration values.
  error(
    'LIVE_DATA_API_FAIL:',
    cause instanceof assert.AssertionError
      ? cause.message
      : 'transport or response failure',
  );
  process.exitCode = 1;
});
