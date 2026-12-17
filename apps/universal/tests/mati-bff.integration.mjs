/* global process:readonly, URL:readonly, Request:readonly, fetch:readonly, AbortSignal:readonly, console:readonly */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createSessionService } from '../../../packages/auth-bff/src/session.mjs';
import { createSupabaseProvider } from '../../../packages/auth-bff/src/supabase.mjs';
import { createAdminSessionService } from '../../../packages/auth-bff/src/admin/router.mjs';
import { runAuthorizationProof } from './mati-authorization.integration.mjs';
import { verifyFirstMosque } from './mati-mosque.integration.mjs';
import { verifyTask046 } from './mati-task046.integration.mjs';

const emit = (stage) => process.stdout.write(stage + '\n');
for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
  console[name] = () => {};
const check = (condition) => assert.ok(condition, 'MATI BFF assertion');

async function main() {
  const status = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const api = new URL(status.API_URL);
  const db = new URL(status.DB_URL);
  check(
    ['http://127.0.0.1:54321', 'http://localhost:54321'].includes(api.origin) &&
      api.pathname === '/' &&
      !api.search &&
      !api.hash &&
      ['127.0.0.1', 'localhost'].includes(db.hostname) &&
      db.protocol === 'postgresql:' &&
      db.port === '54322' &&
      db.pathname === '/postgres' &&
      db.username === 'postgres' &&
      !db.search &&
      !db.hash,
  );
  const adminKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
  const userKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
  check(
    typeof adminKey === 'string' &&
      typeof userKey === 'string' &&
      adminKey !== userKey,
  );
  const email = 'mati-bff-' + randomUUID() + '@example.com';
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const options = {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  };
  const providerLoss = {
    nextInviteResponse: false,
    observed: false,
    nextCompletion: false,
    completionObserved: false,
  };
  const localFetch = (admin) => async (input, init) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    const method = init?.method ?? input?.method ?? 'GET';
    check(url.origin === api.origin);
    const adminPath =
      url.pathname === '/auth/v1/admin/users' ||
      /^\/auth\/v1\/admin\/users\/[0-9a-f-]{36}$/i.test(url.pathname) ||
      (method === 'POST' &&
        !url.search &&
        [
          '/auth/v1/invite',
          '/rest/v1/rpc/mamoor_claim_invite',
          '/rest/v1/rpc/mamoor_finish_invite',
          '/rest/v1/rpc/mamoor_complete_invite',
        ].includes(url.pathname));
    const userPath =
      (url.pathname === '/auth/v1/user' && ['GET', 'PUT'].includes(method)) ||
      (['/auth/v1/verify', '/auth/v1/factors'].includes(url.pathname) &&
        method === 'POST') ||
      (url.pathname === '/auth/v1/.well-known/jwks.json' && method === 'GET') ||
      (/^\/auth\/v1\/factors\/[0-9a-f-]{36}\/(challenge|verify)$/i.test(
        url.pathname,
      ) &&
        method === 'POST') ||
      (url.pathname === '/auth/v1/token' &&
        method === 'POST' &&
        ['password', 'refresh_token'].includes(
          url.searchParams.get('grant_type'),
        )) ||
      (url.pathname === '/auth/v1/logout' &&
        method === 'POST' &&
        ['local', 'global'].includes(url.searchParams.get('scope'))) ||
      (method === 'POST' &&
        [
          '/rest/v1/rpc/mamoor_account_eligible',
          '/rest/v1/rpc/mamoor_authorization_contexts',
          '/rest/v1/rpc/mamoor_validate_context',
          '/rest/v1/rpc/mamoor_mosque_operation',
          '/rest/v1/rpc/mamoor_account_operation',
          '/rest/v1/rpc/mamoor_staff_operation',
        ].includes(url.pathname) &&
        !url.search &&
        !url.hash);
    check(admin ? adminPath : userPath);
    if (
      admin &&
      providerLoss.nextCompletion &&
      url.pathname === '/rest/v1/rpc/mamoor_complete_invite'
    ) {
      providerLoss.nextCompletion = false;
      providerLoss.completionObserved = true;
      throw new Error('Synthetic completion connection failure');
    }
    const response = await fetch(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (
      admin &&
      providerLoss.nextInviteResponse &&
      url.pathname === '/auth/v1/invite' &&
      response.ok
    ) {
      providerLoss.nextInviteResponse = false;
      providerLoss.observed = true;
      throw new Error('Synthetic provider response loss after accepted invite');
    }
    return response;
  };
  const make = (token) =>
    createClient(api.origin, userKey, {
      auth: options,
      ...(token ? { accessToken: async () => token } : {}),
      global: { fetch: localFetch(false) },
    });
  const admin = createClient(api.origin, adminKey, {
    auth: options,
    global: { fetch: localFetch(true) },
  });
  const counts = () =>
    execFileSync(
      'psql',
      [
        '-X',
        '-A',
        '-t',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        status.DB_URL,
        '-c',
        "select (select count(*) from auth.users)::text || ',' || (select count(*) from auth.sessions)::text;",
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 },
    ).trim();
  // Test-only serial store. No durability or deployed HTTP server is claimed.
  const records = new Map();
  let tail = Promise.resolve();
  const store = {
    async insert(id, record) {
      if (records.has(id)) return false;
      records.set(id, record);
      return true;
    },
    transact(id, work) {
      const operation = tail.then(async () => {
        const { next, reply } = await work(records.get(id) ?? null);
        if (next === null) records.delete(id);
        else records.set(id, next);
        return reply;
      });
      tail = operation.catch(() => undefined);
      return operation;
    },
  };
  const origin = 'https://mamoor.test';
  const provider = createSupabaseProvider(make);
  const handle = createSessionService({ origin, store, provider });
  const send = (path, body = {}, cookie) =>
    handle(
      new Request(origin + '/auth/' + path, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          'x-mamoor-auth': '1',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  let userId;
  let success = false;
  let clean = false;
  try {
    check(counts() === '0,0');
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    check(!created.error && created.data.user?.email === email);
    userId = created.data.user.id;
    check(counts() === '1,0');
    const invalid = await send('sign-in', { email, password: password + 'x' });
    check(
      (await invalid.json()).kind === 'signed-out' &&
        records.size === 0 &&
        counts() === '1,0',
    );
    emit('MATI_BFF_INVALID_PASS');
    const signedIn = await send('sign-in', { email, password });
    check(signedIn.status === 200);
    const identity = await signedIn.json();
    check(
      identity.kind === 'identity-verified' &&
        identity.userId === userId &&
        Object.keys(identity).sort().join(',') === 'kind,userId',
    );
    const cookie = signedIn.headers.get('set-cookie')?.split(';')[0];
    check(
      /^__Host-mamoor-session=[0-9a-f]{64}$/.test(cookie) &&
        records.size === 1 &&
        counts() === '1,1',
    );
    const old = [...records.values()][0].session.refresh_token;
    emit('MATI_BFF_SIGN_IN_PASS');
    const restored = await send('restore', {}, cookie);
    check(
      restored.status === 200 &&
        (await restored.json()).userId === userId &&
        records.size === 1 &&
        counts() === '1,1',
    );
    check([...records.values()][0].session.refresh_token !== old);
    emit('MATI_BFF_RESTORE_ROTATION_PASS');
    const logout = await send('sign-out', {}, cookie);
    check(
      logout.status === 200 &&
        (await logout.json()).kind === 'signed-out' &&
        records.size === 0 &&
        counts() === '1,0',
    );
    const replay = await send('restore', {}, cookie);
    check((await replay.json()).kind === 'signed-out');
    emit('MATI_BFF_LOGOUT_REPLAY_PASS');
    success = true;
  } catch {
    emit('MATI_BFF_FAILED');
  } finally {
    try {
      for (const record of records.values())
        check(await provider.revoke(record.session));
      records.clear();
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || owned.id === userId);
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
      }
      check(counts() === '0,0' && records.size === 0);
      clean = true;
      emit('MATI_BFF_CLEANUP_PASS');
    } catch {
      emit('MATI_BFF_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_BFF_REAL_AUTH_PASS');
  await runAuthorizationProof({ admin, make, databaseUrl: status.DB_URL });

  const platform = {
    email: 'mati-first-platform-' + randomUUID() + '@example.com',
    password,
    contextId: randomUUID(),
  };
  const address = 'mati-first-admin-' + randomUUID() + '@example.com';
  const sql = (input, variables = {}) =>
    execFileSync(
      'psql',
      [
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        status.DB_URL,
        ...Object.entries(variables).flatMap(([key, value]) => [
          '-v',
          key + '=' + value,
        ]),
      ],
      {
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 15000,
      },
    ).trim();
  const snapshot = (email) =>
    JSON.parse(
      sql(
        `SELECT jsonb_build_object(
       'mosques', (SELECT count(*) FROM mamoor_authz.mosques),
       'locals', (SELECT count(*) FROM mamoor_authz.accounts WHERE kind = 'local'),
       'grants', (SELECT count(*) FROM mamoor_authz.role_grants WHERE account_kind = 'local'),
       'user', (SELECT id FROM auth.users WHERE email = :'address')
     );`,
        { address: email },
      ),
    );
  let platformId;
  const task046Address = 'mati-local-' + randomUUID() + '@example.com';
  const task046SecondAddress = 'mati-local-' + randomUUID() + '@example.com';
  check(counts() === '0,0');
  try {
    const created = await admin.auth.admin.createUser({
      email: platform.email,
      password,
      email_confirm: true,
    });
    check(!created.error && created.data.user?.email === platform.email);
    platformId = created.data.user.id;
    sql(
      `BEGIN;
      INSERT INTO mamoor_authz.accounts (user_id, kind, status)
        VALUES (:'platform', 'platform', 'active');
      INSERT INTO mamoor_authz.role_grants (grant_id, user_id, role)
        VALUES (:'context', :'platform', 'super_admin');
      COMMIT;`,
      { platform: platformId, context: platform.contextId },
    );
    const application = createAdminSessionService({
      origin,
      store,
      makeClient: make,
      makeAdminClient: () => admin,
    });
    const submit = (path, data, cookie) =>
      application(
        new Request(origin + path, {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/json',
            'x-mamoor-auth': '1',
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(data),
        }),
      );
    const native = (cookie) => {
      const token = records.get(cookie.split('=')[1])?.session.access_token;
      check(typeof token === 'string');
      return (input) =>
        application(
          new Request(origin + '/admin/v1/native-operation', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + token,
              'content-type': 'application/json',
            },
            body: JSON.stringify(input),
          }),
        );
    };
    await verifyFirstMosque({
      send: submit,
      origin,
      platform,
      snapshot,
      address,
      native,
      verifyScopedAdministration: (fixture) =>
        verifyTask046({
          ...fixture,
          admin,
          origin,
          sql,
          localAddress: task046Address,
          secondAddress: task046SecondAddress,
          providerLoss,
        }),
    });
  } finally {
    for (const record of records.values())
      check(await provider.revoke(record.session));
    records.clear();
    const listed = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
    check(!listed.error);
    const owner = listed.data.users.find(
      (user) => user.email === platform.email,
    );
    const nominee = listed.data.users.find((user) => user.email === address);
    const local = listed.data.users.find(
      (user) => user.email === task046Address,
    );
    const secondLocal = listed.data.users.find(
      (user) => user.email === task046SecondAddress,
    );
    if (owner) check(!platformId || owner.id === platformId);
    if (owner)
      sql(
        `BEGIN;
      CREATE TEMP TABLE owned_mosques ON COMMIT DROP AS
        SELECT DISTINCT mosque_id FROM mamoor_authz.mosque_events WHERE actor_id = :'platform';
      CREATE TEMP TABLE owned_grants ON COMMIT DROP AS
        SELECT grant_id FROM mamoor_authz.role_grants
        WHERE user_id IN (:'platform', :'nominee', :'local', :'second_local') OR mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.staff_assignments WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.staff_profiles WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.local_admin_requests WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.local_invite_details WHERE request_id IN(SELECT request_id FROM mamoor_authz.managed_invites WHERE mosque_id IN(SELECT mosque_id FROM owned_mosques));
      DELETE FROM mamoor_authz.local_memberships WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.invite_activation_events WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.invite_delivery_events WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.mosque_requests WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.mosque_events WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.managed_invites WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.mosque_restore_decisions WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.role_grant_events WHERE grant_id IN (SELECT grant_id FROM owned_grants);
      DELETE FROM mamoor_authz.role_grants WHERE grant_id IN (SELECT grant_id FROM owned_grants);
      DELETE FROM mamoor_authz.mosques WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.halaqa_scopes WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.mosque_scopes WHERE mosque_id IN (SELECT mosque_id FROM owned_mosques);
      DELETE FROM mamoor_authz.accounts WHERE user_id IN (:'platform', :'nominee', :'local', :'second_local');
      COMMIT;`,
        {
          platform: owner.id,
          nominee: nominee?.id ?? '00000000-0000-0000-0000-000000000000',
          local: local?.id ?? '00000000-0000-0000-0000-000000000000',
          second_local:
            secondLocal?.id ?? '00000000-0000-0000-0000-000000000000',
        },
      );
    for (const owned of [owner, nominee, local, secondLocal]) {
      if (owned) check(!(await admin.auth.admin.deleteUser(owned.id)).error);
    }
    check(counts() === '0,0');
    assert.deepEqual(snapshot(address), {
      mosques: 0,
      locals: 0,
      grants: 0,
      user: null,
    });
    emit('MATI_FIRST_MOSQUE_FIXTURE_CLEANUP_PASS');
  }
  emit('MATI_FIRST_MOSQUE_REAL_ONBOARDING_PASS');
}

try {
  await main();
} catch (error) {
  const frame = error?.stack?.match(
    /(?:mati-[a-z-]+\.integration|task046-concurrency)\.mjs:[0-9]+:[0-9]+/,
  );
  if (frame) emit('MATI_FAILURE_LOCATION ' + frame[0]);
  process.exitCode = 1;
}
