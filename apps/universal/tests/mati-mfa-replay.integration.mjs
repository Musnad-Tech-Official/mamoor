/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly, Buffer:readonly */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createAssuranceService } from '../../../packages/auth-bff/src/assurance.mjs';

const emit = (stage) => process.stdout.write(stage + '\n');
const check = (condition) => {
  if (!condition) throw new Error('MATI account assertion');
};
for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
  console[name] = () => {};

// Only for generating a code from a synthetic factor on the disposable runner.
function totp(secret) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  check(/^[A-Z2-7]{16,128}$/.test(secret));
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const letter of secret) {
    value = (value << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 255);
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac('sha1', Buffer.from(bytes))
    .update(counter)
    .digest();
  const offset = digest[digest.length - 1] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1000000).padStart(
    6,
    '0',
  );
}

async function main() {
  const status = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const api = new URL(status.API_URL);
  const db = new URL(status.DB_URL);
  const origins = ['http://127.0.0.1:54321', 'http://localhost:54321'];
  check(
    origins.includes(api.origin) &&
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
  const email = 'mati-mfa-replay-' + randomUUID() + '@example.com';
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const opts = {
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
    const path = url.pathname;
    const adminPath =
      path === '/auth/v1/admin/users' ||
      /^\/auth\/v1\/admin\/users\/[0-9a-f-]{36}$/i.test(path) ||
      (path === '/auth/v1/invite' && method === 'POST');
    const userPath =
      (path === '/auth/v1/user' && ['GET', 'PUT'].includes(method)) ||
      (path === '/auth/v1/token' &&
        method === 'POST' &&
        ['password', 'refresh_token'].includes(
          url.searchParams.get('grant_type'),
        )) ||
      (['/auth/v1/recover', '/auth/v1/verify', '/auth/v1/signup'].includes(
        path,
      ) &&
        method === 'POST') ||
      (path === '/auth/v1/logout' &&
        method === 'POST' &&
        ['local', 'global'].includes(url.searchParams.get('scope'))) ||
      (path === '/auth/v1/.well-known/jwks.json' && method === 'GET') ||
      (path === '/auth/v1/factors' && method === 'POST') ||
      (/^\/auth\/v1\/factors\/[0-9a-f-]{36}\/(challenge|verify)$/i.test(path) &&
        method === 'POST');
    if (!(admin ? adminPath : userPath)) {
      emit('MATI_ACCOUNT_UNEXPECTED_AUTH_ROUTE');
      throw new Error('Unexpected Auth route');
    }
    return fetch(input, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
  };
  const make = () =>
    createClient(api.origin, userKey, {
      auth: opts,
      global: { fetch: localFetch(false) },
    });
  const admin = createClient(api.origin, adminKey, {
    auth: opts,
    global: { fetch: localFetch(true) },
  });
  const assurance = createAssuranceService(make);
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

  let active;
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
    const client = make();
    const signed = await client.auth.signInWithPassword({ email, password });
    check(!signed.error && signed.data.user?.id === userId);
    active = signed.data.session;
    const setup = await assurance.enroll(active, userId);
    check(setup.kind === 'enrollment');
    active = setup.session;
    const challenger = make();
    const restored = await challenger.auth.setSession(active);
    check(!restored.error && restored.data.session);
    active = restored.data.session;
    const challenge = await challenger.auth.mfa.challenge({
      factorId: setup.factorId,
    });
    check(!challenge.error && challenge.data?.id);
    const payload = {
      factorId: setup.factorId,
      challengeId: challenge.data.id,
      code: totp(setup.secret),
    };
    const verified = await challenger.auth.mfa.verify(payload);
    check(!verified.error && verified.data?.access_token);
    active = {
      access_token: verified.data.access_token,
      refresh_token: verified.data.refresh_token,
    };
    const replay = await challenger.auth.mfa.verify(payload);
    check(!!replay.error && !replay.data?.access_token);
    emit('MATI_MFA_CHALLENGE_REPLAY_DENIED_PASS');
    const level = await assurance.inspect(active, userId);
    check(level.kind === 'verified' && level.level === 'aal2');
    active = level.session;
    check(counts() === '1,1');
    emit('MATI_MFA_REPLAY_NO_DOWNGRADE_PASS');
    const finish = make();
    check(!(await finish.auth.setSession(active)).error);
    check(!(await finish.auth.signOut({ scope: 'global' })).error);
    active = null;
    check(counts() === '1,0');
    success = true;
  } catch {
    emit('MATI_MFA_REPLAY_FAILED');
  } finally {
    try {
      if (active) {
        const client = make();
        const restored = await client.auth.setSession(active);
        if (!restored.error) await client.auth.signOut({ scope: 'global' });
      }
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || userId === owned.id);
        const drained = counts() === '1,0';
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
        check(drained);
      }
      check(counts() === '0,0');
      clean = true;
      emit('MATI_MFA_REPLAY_CLEANUP_PASS');
    } catch {
      emit('MATI_MFA_REPLAY_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_MFA_REPLAY_REAL_AUTH_PASS');
}

try {
  await main();
} catch {
  process.exitCode = 1;
}
