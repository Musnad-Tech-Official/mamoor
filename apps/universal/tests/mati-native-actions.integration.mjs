/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly, Buffer:readonly */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { createNativeAuthActions } from '../src/lib/auth/native-actions.ts';
import { createIdentityController } from '../src/lib/auth/controller.ts';
import { createSdkTransport } from '../src/lib/auth/sdk-transport.ts';
import {
  createSecureSessionStorage,
  NATIVE_SESSION_KEY,
  NATIVE_STORAGE_KEYS,
} from '../src/lib/auth/secure-storage.ts';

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
  const email = 'mati-native-actions-' + randomUUID() + '@example.com';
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

  // Native SDK session storage contract on the runner, not a device keychain.
  const backing = new Map();
  const storage = createSecureSessionStorage({
    async getItem(key) {
      return backing.get(key) ?? null;
    },
    async setItem(key, value) {
      backing.set(key, value);
    },
    async removeItem(key) {
      backing.delete(key);
    },
  });
  const client = createClient(api.origin, userKey, {
    auth: {
      ...opts,
      persistSession: true,
      storage,
      storageKey: NATIVE_SESSION_KEY,
      flowType: 'pkce',
    },
    global: { fetch: localFetch(false) },
  });
  const transport = createSdkTransport(client.auth, async () => {
    for (const key of NATIVE_STORAGE_KEYS) await storage.removeItem(key);
  });
  let port;
  const controller = createIdentityController({
    ...transport,
    signIn(email, password) {
      port?.clearPending();
      return transport.signIn(email, password);
    },
    signOut() {
      port?.clearPending();
      return transport.signOut();
    },
  });
  port = createNativeAuthActions({
    auth: client.auth,
    freshAuth: () => make().auth,
    origin,
    state: controller.state,
  });
  const actions = port.actions;
  let userId;
  let success = false;
  let clean = false;
  try {
    check(counts() === '0,0');
    await controller.restore();
    check(controller.state().kind === 'signed-out' && backing.size === 0);
    const invited = await admin.auth.admin.inviteUserByEmail(email, {
      redirectTo: origin + '/auth/activate',
    });
    check(!invited.error && invited.data.user?.email === email);
    userId = invited.data.user.id;
    const invitation = await tokenFor('invite', origin + '/auth/activate');
    check(await actions.activate(invitation, password));
    check(counts() === '1,0' && backing.size === 0);
    check(!(await actions.activate(invitation, changed)));
    emit('MATI_NATIVE_ACTION_ACTIVATION_PASS');
    check(await controller.signIn(email, password));
    check(controller.state().userId === userId && backing.size > 0);
    check(!(await actions.requestRecovery(email)));
    check(
      (await controller.signOut()) && backing.size === 0 && counts() === '1,0',
    );
    check(await actions.requestRecovery(email));
    const recovery = await tokenFor('recovery', origin + '/auth/recovery');
    check(await actions.resetPassword(recovery, changed));
    check(!(await actions.resetPassword(recovery, password)));
    check(counts() === '1,0' && backing.size === 0);
    check(!(await controller.signIn(email, password)));
    emit('MATI_NATIVE_ACTION_RECOVERY_PASS');
    check(await controller.signIn(email, changed));
    check(controller.state().userId === userId);
    const status = await actions.inspectMfa();
    check(status?.level === 'aal1' && status.factorIds.length === 0);
    const enrollment = await actions.enrollMfa();
    check(enrollment && !(await actions.enrollMfa()));
    const correct = totp(enrollment.secret);
    check(
      !(await actions.verifyMfa(
        enrollment.factorId,
        correct === '000000' ? '111111' : '000000',
      )),
    );
    emit('MATI_NATIVE_ACTION_WRONG_CODE_PASS');
    check(
      await actions.verifyMfa(enrollment.factorId, totp(enrollment.secret)),
    );
    const elevated = await actions.inspectMfa();
    check(
      elevated?.level === 'aal2' &&
        elevated.factorIds.includes(enrollment.factorId),
    );
    check((await controller.restore()) && controller.state().userId === userId);
    emit('MATI_NATIVE_ACTION_AAL2_PASS');
    check(
      (await controller.signOut()) && backing.size === 0 && counts() === '1,0',
    );
    check((await actions.inspectMfa()) === null);
    emit('MATI_NATIVE_ACTION_LOGOUT_PASS');
    success = true;
  } catch {
    emit('MATI_NATIVE_ACTION_FAILED');
  } finally {
    try {
      if (controller.state().kind !== 'signed-out') await controller.signOut();
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || owned.id === userId);
        const drained = counts() === '1,0';
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
        check(drained);
      }
      check(counts() === '0,0' && backing.size === 0);
      clean = true;
      emit('MATI_NATIVE_ACTION_CLEANUP_PASS');
    } catch {
      emit('MATI_NATIVE_ACTION_CLEANUP_UNCONFIRMED');
    }
  }
  check(success && clean);
  emit('MATI_NATIVE_ACTION_REAL_AUTH_PASS');
}
try {
  await main();
} catch {
  process.exitCode = 1;
}
