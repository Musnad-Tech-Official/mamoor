/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly, Buffer:readonly, Request:readonly */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { createAccountActions } from '../../../packages/auth-bff/src/account-actions.mjs';
import { createSessionService } from '../../../packages/auth-bff/src/session.mjs';
import { createSupabaseProvider } from '../../../packages/auth-bff/src/supabase.mjs';
import {
  createWebAuthActions,
  createWebIdentityTransport,
} from '../src/lib/auth/web-transport.ts';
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
  const email = 'mati-web-' + randomUUID() + '@example.com';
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
          const url = new URL(link[1].replaceAll('&amp;', '&'));
          if (
            !origins.includes(url.origin) ||
            url.pathname !== '/auth/v1/verify' ||
            url.searchParams.get('type') !== purpose
          )
            continue;
          check(url.searchParams.get('redirect_to') === redirectTo);
          const tokens = url.searchParams.getAll('token');
          check(
            tokens.length === 1 && /^[A-Za-z0-9_-]{20,512}$/.test(tokens[0]),
          );
          seen.add(item.ID);
          return tokens[0];
        }
      }
      await delay(500);
    }
    throw new Error('MATI mail capture unavailable');
  }

  const records = new Map();
  const provider = createSupabaseProvider(make);
  const store = {
    async insert(id, record) {
      if (records.has(id)) return false;
      records.set(id, record);
      return true;
    },
    async transact(id, work) {
      const result = await work(records.get(id) ?? null);
      if (result.next === null) records.delete(id);
      else records.set(id, result.next);
      return result.reply;
    },
  };
  const handle = createSessionService({
    origin,
    store,
    provider,
    accountActions: actions,
    assurance,
  });
  // Simulated cookie jar, not an actual browser or TLS transport.
  let jar = '';
  const browser = async (target, options) => {
    check(new URL(target).origin === origin);
    check(
      options.method === 'POST' &&
        options.credentials === 'same-origin' &&
        options.redirect === 'error' &&
        !Object.hasOwn(options.headers, 'authorization'),
    );
    const response = await handle(
      new Request(target, {
        method: 'POST',
        headers: {
          ...options.headers,
          origin,
          ...(jar ? { cookie: jar } : {}),
        },
        body: options.body,
      }),
    );
    const cookie = response.headers.get('set-cookie');
    if (cookie) {
      check(cookie.startsWith('__Host-mamoor-session='));
      jar = /(?:^|;\s*)Max-Age=0(?:;|$)/i.test(cookie)
        ? ''
        : cookie.split(';')[0];
    }
    Object.defineProperty(response, 'url', { value: target });
    return response;
  };
  const web = createWebAuthActions(origin, browser);
  const identity = createWebIdentityTransport(origin, browser);
  let userId;
  let success = false;
  let clean = false;
  try {
    check(counts() === '0,0');
    const invited = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: origin + '/auth/activate',
    });
    check(!invited.error && invited.data.user?.email === email);
    userId = invited.data.user.id;
    const invitation = await tokenFor('invite', origin + '/auth/activate');
    check((await web.activate(invitation, password)) && counts() === '1,0');
    check(!(await web.activate(invitation, changed)));
    emit('MATI_WEB_ACTIVATION_PASS');
    const signed = await identity.signIn(email, password);
    check(
      signed.kind === 'verified' &&
        signed.userId === userId &&
        jar &&
        records.size === 1,
    );
    check((await identity.signOut()) && !jar && counts() === '1,0');
    check(await web.requestRecovery(email));
    const recovery = await tokenFor('recovery', origin + '/auth/recovery');
    check((await web.resetPassword(recovery, changed)) && counts() === '1,0');
    check(!(await web.resetPassword(recovery, password)));
    check((await identity.signIn(email, password)).kind === 'signed-out');
    emit('MATI_WEB_RECOVERY_PASS');
    const login = await identity.signIn(email, changed);
    check(login.kind === 'verified' && login.userId === userId);
    const status = await web.inspectMfa();
    check(status?.level === 'aal1' && status.factorIds.length === 0);
    const factor = await web.enrollMfa();
    check(factor);
    const code = totp(factor.secret);
    check(
      !(await web.verifyMfa(
        factor.factorId,
        code === '000000' ? '111111' : '000000',
      )),
    );
    emit('MATI_WEB_MFA_WRONG_CODE_PASS');
    check(await web.verifyMfa(factor.factorId, totp(factor.secret)));
    const elevated = await web.inspectMfa();
    check(
      elevated?.level === 'aal2' &&
        elevated.factorIds.includes(factor.factorId),
    );
    emit('MATI_WEB_MFA_AAL2_PASS');
    check(
      (await identity.signOut()) &&
        !jar &&
        records.size === 0 &&
        counts() === '1,0',
    );
    check((await identity.restore()).kind === 'signed-out');
    emit('MATI_WEB_LOGOUT_PASS');
    success = true;
  } catch {
    emit('MATI_WEB_FAILED');
  } finally {
    try {
      if (jar) await identity.signOut();
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || owned.id === userId);
        const drained = counts() === '1,0';
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
        check(drained);
      }
      check(counts() === '0,0' && records.size === 0);
      clean = true;
      emit('MATI_WEB_CLEANUP_PASS');
    } catch {
      emit('MATI_WEB_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_WEB_REAL_AUTH_PASS');
}
try {
  await main();
} catch {
  process.exitCode = 1;
}
