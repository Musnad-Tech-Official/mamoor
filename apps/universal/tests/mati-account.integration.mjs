/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly, Buffer:readonly */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { parseAuthCallback } from '../src/lib/auth/callback.ts';
import { createAccountActions } from '../../../packages/auth-bff/src/account-actions.mjs';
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
  const origin = 'https://mamoor.test';
  const email = 'mati-account-' + randomUUID() + '@example.com';
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const changed = randomBytes(32).toString('base64url') + 'bB2!';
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
  const actions = createAccountActions({ origin, makeClient: make });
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

  const seen = new Set();
  const diagnosed = new Set();
  const mail = async (path) => {
    const response = await fetch('http://127.0.0.1:54324' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    check(response.ok);
    return response.json();
  };
  async function tokenFor(purpose, redirectTo) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const list = await mail('/api/v1/messages?limit=50');
      check(Array.isArray(list.messages));
      for (const item of list.messages) {
        if (
          seen.has(item.ID) ||
          !item.To?.some((recipient) => recipient.Address === email)
        )
          continue;
        check(/^[A-Za-z0-9_-]{8,128}$/.test(item.ID));
        const message = await mail('/api/v1/message/' + item.ID);
        check(message.To?.some((recipient) => recipient.Address === email));
        const html = message.HTML ?? '';
        check(typeof html === 'string' && html.length < 65536);
        const links = [...html.matchAll(/href=["']([^"']+)["']/gi)];
        for (const link of links) {
          const value = link[1].replaceAll('&amp;', '&');
          if (!diagnosed.has(item.ID)) {
            diagnosed.add(item.ID);
            const url = new URL(value);
            emit(
              message.Subject === 'Mamoor test invitation' ||
                message.Subject === 'Mamoor test recovery'
                ? 'MATI_MAIL_CUSTOM_SUBJECT'
                : 'MATI_MAIL_OTHER_SUBJECT',
            );
            emit(
              url.origin === origin
                ? 'MATI_MAIL_EXPECTED_ORIGIN'
                : origins.includes(url.origin)
                  ? 'MATI_MAIL_PROVIDER_ORIGIN'
                  : 'MATI_MAIL_OTHER_ORIGIN',
            );
            emit(
              url.pathname === new URL(redirectTo).pathname
                ? 'MATI_MAIL_EXPECTED_PATH'
                : 'MATI_MAIL_OTHER_PATH',
            );
            emit(
              url.hash.startsWith('#token_hash=')
                ? 'MATI_MAIL_TOKEN_FRAGMENT'
                : url.hash
                  ? 'MATI_MAIL_OTHER_FRAGMENT'
                  : 'MATI_MAIL_NO_FRAGMENT',
            );
            emit(url.search ? 'MATI_MAIL_HAS_QUERY' : 'MATI_MAIL_NO_QUERY');
          }
          const callback = parseAuthCallback(value, origin);
          if (!callback || callback.purpose !== purpose) continue;
          check(value === redirectTo + '#token_hash=' + callback.tokenHash);
          seen.add(item.ID);
          return callback.tokenHash;
        }
      }
      await delay(500);
    }
    throw new Error('MATI mail capture unavailable');
  }

  let userId;
  let active;
  let success = false;
  let clean = false;
  try {
    check(counts() === '0,0');
    const denied = await make().auth.signUp({ email, password });
    check(!!denied.error && counts() === '0,0');
    emit('MATI_ACCOUNT_PUBLIC_SIGNUP_DENIED_PASS');
    const invite = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: origin + '/auth/activate',
    });
    check(!invite.error && invite.data.user?.email === email);
    userId = invite.data.user.id;
    const invitation = await tokenFor('invite', origin + '/auth/activate');
    const activated = await actions.consume({
      purpose: 'invite',
      tokenHash: invitation,
      password,
    });
    check(activated.kind === 'password-updated' && counts() === '1,0');
    check(
      (
        await actions.consume({
          purpose: 'invite',
          tokenHash: invitation,
          password: changed,
        })
      ).kind === 'blocked',
    );
    emit('MATI_ACCOUNT_INVITE_REPLAY_PASS');
    const original = make();
    const signedIn = await original.auth.signInWithPassword({
      email,
      password,
    });
    check(!signedIn.error && signedIn.data.user?.id === userId);
    active = signedIn.data.session;
    check(!(await original.auth.signOut({ scope: 'global' })).error);
    active = null;
    check(counts() === '1,0');
    check((await actions.requestRecovery(email)).kind === 'request-accepted');
    const recovery = await tokenFor('recovery', origin + '/auth/recovery');
    const updated = await actions.consume({
      purpose: 'recovery',
      tokenHash: recovery,
      password: changed,
    });
    check(updated.kind === 'password-updated' && counts() === '1,0');
    check(
      (
        await actions.consume({
          purpose: 'recovery',
          tokenHash: recovery,
          password,
        })
      ).kind === 'blocked',
    );
    const wrong = await make().auth.signInWithPassword({ email, password });
    check(!!wrong.error && counts() === '1,0');
    emit('MATI_ACCOUNT_RECOVERY_REPLAY_PASS');
    const signin = await make().auth.signInWithPassword({
      email,
      password: changed,
    });
    check(!signin.error && signin.data.user?.id === userId);
    active = signin.data.session;
    check(active && counts() === '1,1');
    emit('MATI_MFA_SIGN_IN_PASS');
    const level = await assurance.inspect(active, userId);
    check(level.kind === 'verified' && level.level === 'aal1');
    active = level.session;
    emit('MATI_MFA_AAL1_PASS');
    const enrollment = await assurance.enroll(active, userId);
    check(enrollment.kind === 'enrollment');
    active = enrollment.session;
    emit('MATI_MFA_ENROLL_PASS');
    const correct = totp(enrollment.secret);
    const incorrect = correct === '000000' ? '111111' : '000000';
    check(
      (await assurance.verify(active, userId, enrollment.factorId, incorrect))
        .kind === 'blocked',
    );
    emit('MATI_MFA_WRONG_CODE_PASS');
    const verified = await assurance.verify(
      active,
      userId,
      enrollment.factorId,
      totp(enrollment.secret),
    );
    check(verified.kind === 'verified' && verified.level === 'aal2');
    active = verified.session;
    const rechecked = await assurance.inspect(active, userId);
    check(rechecked.kind === 'verified' && rechecked.level === 'aal2');
    active = rechecked.session;
    emit('MATI_MFA_AAL2_PASS');
    const finish = make();
    check(!(await finish.auth.setSession(active)).error);
    check(!(await finish.auth.signOut({ scope: 'global' })).error);
    active = null;
    check(counts() === '1,0');
    success = true;
  } catch {
    emit('MATI_ACCOUNT_FAILED');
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
        check(!userId || owned.id === userId);
        const drained = counts() === '1,0';
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
        check(drained);
      }
      check(counts() === '0,0');
      clean = true;
      emit('MATI_ACCOUNT_CLEANUP_PASS');
    } catch {
      emit('MATI_ACCOUNT_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_ACCOUNT_REAL_AUTH_PASS');
}

try {
  await main();
} catch {
  process.exitCode = 1;
}
