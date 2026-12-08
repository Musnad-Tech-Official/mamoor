/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { parseAuthCallback } from '../src/lib/auth/callback.ts';
import { createAccountActions } from '../../../packages/auth-bff/src/account-actions.mjs';

const emit = (stage) => process.stdout.write(stage + '\n');
const check = (condition) => {
  if (!condition) throw new Error('MATI account assertion');
};
for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace'])
  console[name] = () => {};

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
  const email = 'mati-expiry-invite-' + randomUUID() + '@example.com';
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const changed = randomBytes(32).toString('base64url') + 'bB2!';
  const recoveryEmail = 'mati-expiry-recovery-' + randomUUID() + '@example.com';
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
  const mail = async (path) => {
    const response = await fetch('http://127.0.0.1:54324' + path, {
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    check(response.ok);
    return response.json();
  };
  async function tokenFor(purpose, redirectTo, recipientEmail = email) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const list = await mail('/api/v1/messages?limit=50');
      check(Array.isArray(list.messages));
      for (const item of list.messages) {
        if (
          seen.has(item.ID) ||
          !item.To?.some((recipient) => recipient.Address === recipientEmail)
        )
          continue;
        check(/^[A-Za-z0-9_-]{8,128}$/.test(item.ID));
        const message = await mail('/api/v1/message/' + item.ID);
        check(
          message.To?.some((recipient) => recipient.Address === recipientEmail),
        );
        const html = message.HTML ?? '';
        check(typeof html === 'string' && html.length < 65536);
        const links = [...html.matchAll(/href=["']([^"']+)["']/gi)];
        for (const link of links) {
          const value = link[1].replaceAll('&amp;', '&');
          const callback = parseAuthCallback(value, origin);
          if (callback && callback.purpose === purpose) {
            check(value === redirectTo + '#token_hash=' + callback.tokenHash);
            seen.add(item.ID);
            return callback.tokenHash;
          }
          // Test-only fallback isolates provider expiry from template delivery.
          // Never follow this URL or accept this shape in the application.
          const url = new URL(value);
          if (
            !origins.includes(url.origin) ||
            url.pathname !== '/auth/v1/verify' ||
            url.hash ||
            url.searchParams.get('type') !== purpose ||
            url.searchParams.get('redirect_to') !== redirectTo
          )
            continue;
          const tokens = url.searchParams.getAll('token');
          check(
            tokens.length === 1 &&
              /^[A-Za-z0-9_-]{20,512}$/.test(tokens[0]),
          );
          seen.add(item.ID);
          emit('MATI_EXPIRY_DEFAULT_TEMPLATE_FIXTURE');
          return tokens[0];
        }
      }
      await delay(500);
    }
    throw new Error('MATI mail capture unavailable');
  }

  const owned = new Map();
  let success = false;
  let clean = false;
  try {
    check(counts() === '0,0');
    const invited = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: origin + '/auth/activate',
    });
    check(!invited.error && invited.data.user?.email === email);
    owned.set(email, invited.data.user.id);
    const created = await admin.auth.admin.createUser({
      email: recoveryEmail,
      password,
      email_confirm: true,
    });
    check(!created.error && created.data.user?.email === recoveryEmail);
    owned.set(recoveryEmail, created.data.user.id);
    check(counts() === '2,0');
    check(
      (await actions.requestRecovery(recoveryEmail)).kind ===
        'request-accepted',
    );
    const invitation = await tokenFor('invite', origin + '/auth/activate');
    const recovery = await tokenFor(
      'recovery',
      origin + '/auth/recovery',
      recoveryEmail,
    );
    emit('MATI_EXPIRY_MAIL_CAPTURE_PASS');
    // The disposable provider is configured with a 60-second OTP expiry.
    // Wait from the later captured message, without altering provider timestamps.
    const captured = Date.now();
    await delay(62000);
    check(Date.now() - captured >= 61000 && counts() === '2,0');
    for (const [purpose, tokenHash] of [
      ['invite', invitation],
      ['recovery', recovery],
    ]) {
      const reply = await actions.consume({
        purpose,
        tokenHash,
        password: changed,
      });
      check(reply.kind === 'blocked' && counts() === '2,0');
      const client = make();
      const result = await client.auth.verifyOtp({
        type: purpose,
        token_hash: tokenHash,
      });
      if (result.data?.session) await client.auth.signOut({ scope: 'global' });
      check(
        !!result.error &&
          result.error.code === 'otp_expired' &&
          counts() === '2,0',
      );
      emit(
        purpose === 'invite'
          ? 'MATI_INVITE_NATURAL_EXPIRY_PASS'
          : 'MATI_RECOVERY_NATURAL_EXPIRY_PASS',
      );
    }
    const old = make();
    const signed = await old.auth.signInWithPassword({
      email: recoveryEmail,
      password,
    });
    check(!signed.error && signed.data.user?.id === owned.get(recoveryEmail));
    check(!(await old.auth.signOut({ scope: 'global' })).error);
    check(counts() === '2,0');
    const wrong = await make().auth.signInWithPassword({
      email: recoveryEmail,
      password: changed,
    });
    check(!!wrong.error && counts() === '2,0');
    emit('MATI_EXPIRED_RECOVERY_PASSWORD_UNCHANGED_PASS');
    success = true;
  } catch {
    emit('MATI_EXPIRY_FAILED');
  } finally {
    try {
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const drained = counts().endsWith(',0');
      for (const user of users.data.users) {
        check(user.email === email || user.email === recoveryEmail);
        check(!owned.has(user.email) || owned.get(user.email) === user.id);
        check(!(await admin.auth.admin.deleteUser(user.id)).error);
      }
      check(drained && counts() === '0,0');
      clean = true;
      emit('MATI_EXPIRY_CLEANUP_PASS');
    } catch {
      emit('MATI_EXPIRY_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_NATURAL_EXPIRY_REAL_AUTH_PASS');
}

try {
  await main();
} catch {
  process.exitCode = 1;
}
