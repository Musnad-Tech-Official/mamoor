/* global process:readonly, URL:readonly, Request:readonly, fetch:readonly, AbortSignal:readonly, console:readonly */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createSessionService } from '../../../packages/auth-bff/src/session.mjs';
import { createSupabaseProvider } from '../../../packages/auth-bff/src/supabase.mjs';
import { createDurableSessionStore } from '../../../packages/auth-bff/src/durable-store.mjs';

const emit = (stage) => process.stdout.write(stage + '\n');
for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
  console[name] = () => {};
const check = (condition) => assert.ok(condition, 'MATI durable assertion');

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
      db.port === '54322',
  );
  const adminKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
  const userKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
  check(
    typeof adminKey === 'string' &&
      typeof userKey === 'string' &&
      adminKey !== userKey,
  );
  const email = 'mati-durable-' + randomUUID() + '@example.com';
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
        ['local', 'global'].includes(url.searchParams.get('scope')));
    check(admin ? adminPath : userPath);
    return fetch(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  };
  const make = () =>
    createClient(api.origin, userKey, {
      auth: options,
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
  const require = createRequire(
    new URL('../../../tools/mati/driver/package.json', import.meta.url),
  );
  const { default: postgres } = await import(
    pathToFileURL(require.resolve('postgres')).href
  );
  check(typeof postgres === 'function');
  emit('MATI_DURABLE_DRIVER_PASS');
  const opts = {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 0,
    ssl: false,
    onnotice: () => undefined,
  };
  const owner = postgres(status.DB_URL, opts);
  const clients = [];
  const queryOwner = (statement, values = []) =>
    owner.unsafe(statement, values, { prepare: false });
  const hash = (id) => createHash('sha256').update(id).digest('hex');
  const key = randomBytes(32);
  let installed = false;
  let userId;
  let success = false;
  let clean = false;
  const provider = createSupabaseProvider(make);
  const origin = 'https://mamoor.test';
  const makeStore = async (encryptionKey = key) => {
    const client = postgres(status.DB_URL, opts);
    clients.push(client);
    await client.unsafe('set role mamoor_bff_runtime');
    const who = await client.unsafe('select current_user as name');
    check(who[0].name === 'mamoor_bff_runtime');
    return createDurableSessionStore({
      encryptionKey,
      query: (statement, args) =>
        client.unsafe(statement, args, { prepare: false }),
    });
  };
  const rows = () =>
    queryOwner(
      'select session_key,payload,claim from mamoor_auth_private.sessions',
    );
  const dummy = {
    userId: '00000000-0000-4000-8000-000000000001',
    session: { access_token: 'dummy-access', refresh_token: 'dummy-refresh' },
    absoluteUntil: 20000,
    idleUntil: 10000,
    blocked: false,
  };
  const send = (handle, path, body = {}, cookie) =>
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
  try {
    check(counts() === '0,0');
    emit('MATI_DURABLE_BASELINE_PASS');
    const baseline = await queryOwner(
      "select (select count(*)::int from pg_namespace where nspname='mamoor_auth_private') as schemas,(select count(*)::int from pg_roles where rolname='mamoor_bff_runtime') as roles",
    );
    check(baseline[0].schemas === 0 && baseline[0].roles === 0);
    execFileSync(
      'psql',
      [
        '-X',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        status.DB_URL,
        '-f',
        fileURLToPath(
          new URL(
            '../../../packages/auth-bff/sql/session-store.sql',
            import.meta.url,
          ),
        ),
      ],
      { stdio: ['ignore', 'ignore', 'ignore'], timeout: 15000 },
    );
    installed = true;
    emit('MATI_DURABLE_SCHEMA_PASS');
    const grants = await queryOwner(
      "select r::text as role, has_schema_privilege(r,'mamoor_auth_private','USAGE') as schema_access, has_table_privilege(r,'mamoor_auth_private.sessions','SELECT,INSERT,UPDATE,DELETE') as table_access from unnest(array['anon','authenticated','service_role']::name[]) as roles(r)",
    );
    check(grants.length === 3);
    for (const grant of grants) {
      check(['anon', 'authenticated', 'service_role'].includes(grant.role));
      emit(
        'MATI_DURABLE_GRANT_' +
          grant.role.toUpperCase() +
          (grant.schema_access || grant.table_access
            ? '_UNEXPECTED'
            : '_DENIED'),
      );
      check(grant.schema_access === false && grant.table_access === false);
    }
    emit('MATI_DURABLE_GRANTS_PASS');
    const identity = await queryOwner(
      "select current_user as name, current_setting('server_version_num')::int as version",
    );
    check(identity[0].name === 'postgres');
    check(identity[0].version >= 160000);
    // The local CREATEROLE owner can administer the new role but does not
    // automatically have SET permission on PostgreSQL 16+.
    await queryOwner('grant mamoor_bff_runtime to postgres with set true');
    emit('MATI_DURABLE_LOCAL_SET_GRANT_PASS');
    const first = await makeStore();
    emit('MATI_DURABLE_FIRST_ROLE_PASS');
    const second = await makeStore();
    emit('MATI_DURABLE_PRIVATE_ROLE_PASS');
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    check(!created.error && created.data.user?.email === email);
    userId = created.data.user.id;
    const handle = createSessionService({ origin, store: first, provider });
    const signedIn = await send(handle, 'sign-in', { email, password });
    check(signedIn.status === 200 && (await signedIn.json()).userId === userId);
    const cookie = signedIn.headers.get('set-cookie')?.split(';')[0];
    check(/^__Host-mamoor-session=[0-9a-f]{64}$/.test(cookie));
    const id = cookie.split('=')[1];
    const before = await rows();
    check(
      before.length === 1 &&
        before[0].session_key === hash(id) &&
        before[0].session_key !== id &&
        /^v1\./.test(before[0].payload) &&
        before[0].claim === null &&
        counts() === '1,1',
    );
    const read = (value) => ({ next: value, reply: value });
    const old = await first.transact(id, read);
    check(
      !before[0].payload.includes(old.session.access_token) &&
        !before[0].payload.includes(old.session.refresh_token),
    );
    await clients[0].end({ timeout: 5 });
    const restart = createSessionService({ origin, store: second, provider });
    const restored = await send(restart, 'restore', {}, cookie);
    check(restored.status === 200 && (await restored.json()).userId === userId);
    const current = await second.transact(id, read);
    check(
      current.session.refresh_token !== old.session.refresh_token &&
        counts() === '1,1',
    );
    emit('MATI_DURABLE_REAL_RESTART_ROTATION_PASS');
    const logout = await send(restart, 'sign-out', {}, cookie);
    check(
      logout.status === 200 &&
        (await logout.json()).kind === 'signed-out' &&
        (await rows()).length === 0 &&
        counts() === '1,0',
    );
    emit('MATI_DURABLE_REAL_LOGOUT_PASS');

    const third = await makeStore();
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const c = 'c'.repeat(64);
    check(await second.insert(a, dummy));
    let enter;
    let release;
    const entered = new Promise((resolve) => (enter = resolve));
    const gate = new Promise((resolve) => (release = resolve));
    const pending = second.transact(a, async () => {
      enter();
      await gate;
      throw new Error('simulated interrupted operation');
    });
    await entered;
    try {
      await assert.rejects(
        third.transact(a, () => assert.fail('competing claim accepted')),
      );
    } finally {
      release();
    }
    await assert.rejects(pending);
    await assert.rejects(
      third.transact(a, () => assert.fail('interrupted claim accepted')),
    );
    const claimed = (await rows()).find((row) => row.session_key === hash(a));
    check(/^[0-9a-f]{64}$/.test(claimed?.claim));
    emit('MATI_DURABLE_INTERRUPTED_CLAIM_PASS');
    check(await third.insert(b, dummy));
    check(await third.insert(c, dummy));
    const data = await rows();
    const swapped = data.find((row) => row.session_key === hash(c)).payload;
    await queryOwner(
      'update mamoor_auth_private.sessions set payload=$2 where session_key=$1',
      [hash(b), swapped],
    );
    await assert.rejects(
      third.transact(b, () => assert.fail('swapped ciphertext accepted')),
    );
    const wrongKey = await makeStore(randomBytes(32));
    await assert.rejects(
      wrongKey.transact(c, () => assert.fail('wrong encryption key accepted')),
    );
    emit('MATI_DURABLE_ENCRYPTION_TAMPER_PASS');
    // Only dummy records, never an upstream Auth fixture.
    await queryOwner(
      'delete from mamoor_auth_private.sessions where session_key in ($1,$2,$3)',
      [hash(a), hash(b), hash(c)],
    );
    check((await rows()).length === 0);
    success = true;
  } catch (error) {
    emit('MATI_DURABLE_FAILED');
    if (typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code))
      emit('MATI_DURABLE_SQLSTATE_' + error.code);
  } finally {
    try {
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || owned.id === userId);
        if (counts() !== '1,0') {
          const client = make();
          const signedIn = await client.auth.signInWithPassword({
            email,
            password,
          });
          check(!signedIn.error);
          check(!(await client.auth.signOut({ scope: 'global' })).error);
        }
        check(counts() === '1,0');
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
      }
      check(counts() === '0,0');
      for (const client of clients) await client.end({ timeout: 5 });
      if (installed) {
        await queryOwner('drop table mamoor_auth_private.sessions restrict');
        await queryOwner('drop schema mamoor_auth_private restrict');
        await queryOwner('revoke mamoor_bff_runtime from postgres');
        await queryOwner('drop role mamoor_bff_runtime');
      }
      const after = await queryOwner(
        "select (select count(*)::int from pg_namespace where nspname='mamoor_auth_private') as schemas,(select count(*)::int from pg_roles where rolname='mamoor_bff_runtime') as roles",
      );
      check(after[0].schemas === 0 && after[0].roles === 0);
      clean = true;
      emit('MATI_DURABLE_CLEANUP_PASS');
    } catch {
      emit('MATI_DURABLE_CLEANUP_UNCONFIRMED');
    } finally {
      for (const client of clients)
        await client.end({ timeout: 5 }).catch(() => {});
      await owner.end({ timeout: 5 }).catch(() => {});
    }
  }
  check(success && clean);
  emit('MATI_DURABLE_REAL_AUTH_PASS');
}

try {
  await main();
} catch {
  emit('MATI_DURABLE_START_OR_TEST_FAILED');
  process.exitCode = 1;
}
