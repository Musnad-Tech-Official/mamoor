/* global process:readonly, URL:readonly, Request:readonly, fetch:readonly, AbortSignal:readonly, console:readonly */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createSessionService } from '../../../packages/auth-bff/src/session.mjs';
import { createSupabaseProvider } from '../../../packages/auth-bff/src/supabase.mjs';
import { runAuthorizationProof } from './mati-authorization.integration.mjs';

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
      /^\/auth\/v1\/admin\/users\/[0-9a-f-]{36}$/i.test(url.pathname);
    const userPath =
      (url.pathname === '/auth/v1/user' && method === 'GET') ||
      (url.pathname === '/auth/v1/token' &&
        method === 'POST' &&
        ['password', 'refresh_token'].includes(
          url.searchParams.get('grant_type'),
        )) ||
      (url.pathname === '/auth/v1/logout' &&
        method === 'POST' &&
        url.searchParams.get('scope') === 'local') ||
      (method === 'POST' &&
        [
          '/rest/v1/rpc/mamoor_account_eligible',
          '/rest/v1/rpc/mamoor_authorization_contexts',
          '/rest/v1/rpc/mamoor_validate_context',
        ].includes(url.pathname) &&
        !url.search &&
        !url.hash);
    check(admin ? adminPath : userPath);
    return fetch(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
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
}

try {
  await main();
} catch {
  process.exitCode = 1;
}
