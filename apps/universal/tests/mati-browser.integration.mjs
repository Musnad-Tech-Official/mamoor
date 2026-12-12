/* global process:readonly, URL:readonly, fetch:readonly, AbortSignal:readonly, console:readonly, Buffer:readonly, Request:readonly, Headers:readonly, WebSocket:readonly, */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  existsSync,
  statSync,
} from 'node:fs';
import { resolve, extname, join, sep } from 'node:path';
import { createServer } from 'node:https';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { createAccountActions } from '../../../packages/auth-bff/src/account-actions.mjs';
import { createSessionService } from '../../../packages/auth-bff/src/session.mjs';
import { createSupabaseProvider } from '../../../packages/auth-bff/src/supabase.mjs';
import { createAssuranceService } from '../../../packages/auth-bff/src/assurance.mjs';
import { createAuthorizationProvider } from '../../../packages/auth-bff/src/authorization.mjs';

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
  const origin = 'https://127.0.0.1:44443';
  const email = 'mati-browser-' + randomUUID() + '@example.com';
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
        method === 'POST') ||
      (method === 'POST' &&
        [
          '/rest/v1/rpc/mamoor_account_eligible',
          '/rest/v1/rpc/mamoor_authorization_contexts',
          '/rest/v1/rpc/mamoor_validate_context',
        ].includes(path) &&
        !url.search &&
        !url.hash);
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
  const make = (token) =>
    createClient(api.origin, userKey, {
      auth: opts,
      ...(token ? { accessToken: async () => token } : {}),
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

  const root = resolve(process.argv[3]);
  check(root.startsWith(resolve(process.env.RUNNER_TEMP) + sep));
  check(existsSync(join(root, 'index.html')));
  const scratch = mkdtempSync(join(tmpdir(), 'mati-browser-'));
  const key = join(scratch, 'key.pem');
  const cert = join(scratch, 'cert.pem');
  let server;
  let chrome;
  let socket;
  let success = false;
  let clean = false;
  let userId;
  const firstMosque = randomUUID();
  const secondMosque = randomUUID();
  let scopesPrepared = false;
  const fixtureSql = (input) =>
    execFileSync(
      'psql',
      [
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        status.DB_URL,
        '-v',
        'owner=' + userId,
        '-v',
        'first=' + firstMosque,
        '-v',
        'second=' + secondMosque,
      ],
      {
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 15000,
      },
    );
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
    authorization: createAuthorizationProvider(make),
  });
  const type = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  try {
    check(counts() === '0,0');
    const created = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    check(!created.error && created.data.user?.email === email);
    userId = created.data.user.id;
    fixtureSql(`BEGIN;
      INSERT INTO mamoor_authz.accounts (user_id, kind, status) VALUES (:'owner', 'local', 'active');
      INSERT INTO mamoor_authz.mosque_scopes VALUES (:'first', true), (:'second', true);
      INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
      VALUES (:'owner', 'mosque_admin', :'first'), (:'owner', 'mosque_admin', :'second');
      COMMIT;`);
    scopesPrepared = true;
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore', timeout: 15000 },
    );
    const publicPem = execFileSync(
      'openssl',
      ['x509', '-in', cert, '-pubkey', '-noout'],
      { timeout: 5000 },
    );
    const publicDer = execFileSync(
      'openssl',
      ['pkey', '-pubin', '-outform', 'DER'],
      { input: publicPem, timeout: 5000 },
    );
    const pin = createHash('sha256').update(publicDer).digest('base64');
    server = createServer(
      { key: readFileSync(key), cert: readFileSync(cert) },
      async (req, res) => {
        try {
          check(req.headers.host === '127.0.0.1:44443');
          const url = new URL(req.url, origin);
          check(url.origin === origin);
          if (url.pathname.startsWith('/auth/')) {
            const headers = new Headers();
            for (let i = 0; i < req.rawHeaders.length; i += 2)
              headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
            const response = await handle(
              new Request(url, {
                method: req.method,
                headers,
                ...(req.method === 'POST'
                  ? { body: Readable.toWeb(req), duplex: 'half' }
                  : {}),
              }),
            );
            res.writeHead(
              response.status,
              Object.fromEntries(response.headers),
            );
            res.end(Buffer.from(await response.arrayBuffer()));
            return;
          }
          check(req.method === 'GET' && !url.search);
          const filename = resolve(
            root,
            '.' +
              (url.pathname === '/'
                ? '/index.html'
                : decodeURIComponent(url.pathname)),
          );
          check(
            filename.startsWith(root + sep) &&
              existsSync(filename) &&
              statSync(filename).isFile(),
          );
          res.writeHead(200, {
            'content-type':
              type[extname(filename)] ?? 'application/octet-stream',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-content-type-options': 'nosniff',
          });
          res.end(readFileSync(filename));
        } catch {
          if (!res.headersSent) res.writeHead(404);
          res.end();
        }
      },
    );
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(44443, '127.0.0.1', resolve);
    });
    const browser = process.env.MATI_BROWSER_BIN;
    check(typeof browser === 'string' && browser.startsWith('/'));
    chrome = spawn(
      browser,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--disable-sync',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-component-update',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        '--ignore-certificate-errors-spki-list=' + pin,
        '--user-data-dir=' + join(scratch, 'profile'),
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    const retry = async (work) => {
      for (let i = 0; i < 120; i++) {
        try {
          const value = await work();
          if (value) return value;
        } catch {
          /* Retry only readiness checks. */
        }
        await delay(250);
      }
      throw new Error('Browser readiness timed out');
    };
    const port = await retry(() => {
      const text = readFileSync(
        join(scratch, 'profile', 'DevToolsActivePort'),
        'utf8',
      );
      const value = Number(text.split('\n')[0]);
      return Number.isSafeInteger(value) && value > 0 && value < 65536
        ? value
        : null;
    });
    const endpoint = await retry(async () => {
      const result = await fetch('http://127.0.0.1:' + port + '/json/list', {
        signal: AbortSignal.timeout(3000),
        redirect: 'error',
      });
      const pages = await result.json();
      const page = pages.find(
        (p) => p.type === 'page' && p.url === 'about:blank',
      );
      if (!page) return null;
      const address = new URL(page.webSocketDebuggerUrl);
      check(
        address.protocol === 'ws:' &&
          address.hostname === '127.0.0.1' &&
          Number(address.port) === port &&
          address.pathname.startsWith('/devtools/page/'),
      );
      return address.href;
    });
    socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    const callbacks = new Map();
    socket.addEventListener('message', (event) => {
      const value = JSON.parse(event.data);
      const callback = callbacks.get(value.id);
      if (callback) {
        callbacks.delete(value.id);
        callback(value);
      }
    });
    const cdp = async (method, params = {}) => {
      const id = ++sequence;
      const reply = await Promise.race([
        new Promise((resolve) => {
          callbacks.set(id, resolve);
          socket.send(JSON.stringify({ id, method, params }));
        }),
        delay(10000, null, { ref: false }),
      ]);
      callbacks.delete(id);
      check(reply && !reply.error);
      return reply.result;
    };
    const evaluate = async (expression) => {
      const result = await cdp('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      check(!result.exceptionDetails);
      return result.result.value;
    };
    const visible = (label) =>
      retry(() =>
        evaluate(
          'document.body.innerText.includes(' + JSON.stringify(label) + ')',
        ),
      );
    const click = async (label) => {
      const expression =
        'Array.from(document.querySelectorAll("button,[role=button]")).find(e=>e.innerText.trim()===' +
        JSON.stringify(label) +
        ' && !e.disabled && e.getAttribute("aria-disabled")!=="true")';
      await retry(() => evaluate('Boolean(' + expression + ')'));
      check(
        await evaluate(
          '(()=>{const e=' +
            expression +
            '; if(!e)return false;e.click();return true})()',
        ),
      );
    };
    const fill = async (label, value) => {
      const expr =
        'Array.from(document.querySelectorAll("input")).find(e=>e.getAttribute("aria-label")===' +
        JSON.stringify(label) +
        ')';
      await retry(() => evaluate('Boolean(' + expr + ')'));
      check(
        await evaluate(
          '(()=>{const e=' +
            expr +
            ';if(!e)return false;e.focus();e.select();return true})()',
        ),
      );
      await cdp('Input.insertText', { text: value });
    };
    await cdp('Page.enable');
    await cdp('Network.enable');
    await cdp('Page.navigate', { url: origin + '/' });
    await visible('تسجيل الدخول');
    await click('English');
    await visible('Sign in');
    await click('Activate account');
    await visible('Activation or recovery token');
    await click('Back to sign in');
    await click('Forgot password?');
    await visible('Email address');
    await click('Back to sign in');
    await click('Reset password');
    await visible('New password');
    await click('Back to sign in');
    emit('MATI_BROWSER_BILINGUAL_FORMS_PASS');
    await fill('Email address', email);
    await fill('Password', password + 'x');
    await click('Sign in');
    await visible('Could not complete the operation');
    check(counts() === '1,0');
    emit('MATI_BROWSER_INVALID_LOGIN_PASS');
    await fill('Password', password);
    await click('Sign in');
    await visible('Identity verified');
    const cookies = await cdp('Network.getCookies', { urls: [origin + '/'] });
    const authCookie = cookies.cookies.find(
      (item) => item.name === '__Host-mamoor-session',
    );
    check(
      authCookie?.secure &&
        authCookie.httpOnly &&
        authCookie.sameSite === 'Strict' &&
        authCookie.path === '/' &&
        /^[0-9a-f]{64}$/.test(authCookie.value),
    );
    check(
      await evaluate(
        '!document.cookie.includes("__Host-mamoor-session") && isSecureContext',
      ),
    );
    check(
      await evaluate(
        '!Object.keys(localStorage).concat(Object.keys(sessionStorage)).some(k=>/supabase|auth-token|access_token|refresh_token|mamoor-session/i.test(k))',
      ),
    );
    check(records.size === 1 && counts() === '1,1');
    emit('MATI_BROWSER_HTTPS_COOKIE_PASS');
    await click('Choose mosque and role');
    await visible('No roles available');
    await click('Back to sign in');
    await click('Multi-factor verification');
    await click('Check authentication factors');
    await click('Set up authenticator');
    await visible('Enter the setup key');
    const secret = await evaluate(
      'document.body.innerText.split(/\\s+/).find(s=>/^[A-Z2-7]{16,128}$/.test(s))',
    );
    check(typeof secret === 'string');
    const correct = totp(secret);
    await fill('Verification code', correct === '000000' ? '111111' : '000000');
    await click('Continue');
    await visible('Could not complete the operation');
    await fill('Verification code', totp(secret));
    await click('Continue');
    await visible('Verified. Access still requires authorized permissions.');
    check(
      await evaluate(
        '!document.body.innerText.includes(' + JSON.stringify(secret) + ')',
      ),
    );
    emit('MATI_BROWSER_MFA_PASS');
    await click('Back to sign in');
    await visible('Identity verified');
    await click('Choose mosque and role');
    await click('Mosque administrator · Mosque ' + firstMosque);
    await retry(() =>
      evaluate(
        'Boolean(document.querySelector("[data-testid=authorization-protected-context]"))',
      ),
    );
    await click('Change mosque or role');
    await click('Mosque administrator · Mosque ' + secondMosque);
    await retry(() =>
      evaluate(
        'document.querySelector("[data-testid=authorization-protected-context]")?.textContent.includes(' +
          JSON.stringify(secondMosque) +
          ')',
      ),
    );
    await click('Change mosque or role');
    await visible(secondMosque);
    fixtureSql(`UPDATE mamoor_authz.role_grants SET revoked_at = statement_timestamp()
      WHERE user_id = :'owner' AND mosque_id = :'second';`);
    await click('Mosque administrator · Mosque ' + secondMosque);
    await visible('Access could not be verified');
    check(
      await evaluate(
        '!document.querySelector("[data-testid=authorization-protected-context]")',
      ),
    );
    await click('Back to sign in');
    emit('MATI_BROWSER_AUTHORIZATION_CONTEXT_PASS');
    await click('Sign out');
    await visible('Sign in');
    const after = await cdp('Network.getCookies', { urls: [origin + '/'] });
    check(
      !after.cookies.some((item) => item.name === '__Host-mamoor-session') &&
        records.size === 0 &&
        counts() === '1,0',
    );
    emit('MATI_BROWSER_LOGOUT_PASS');
    success = true;
  } catch {
    emit('MATI_BROWSER_FAILED');
  } finally {
    try {
      socket?.close();
      if (chrome) {
        chrome.kill('SIGTERM');
        await delay(500);
        if (chrome.exitCode === null) chrome.kill('SIGKILL');
      }
      if (server)
        await new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        });
      for (const record of records.values())
        check(await provider.revoke(record.session));
      records.clear();
      if (scopesPrepared) {
        fixtureSql(`BEGIN;
          DELETE FROM mamoor_authz.role_grants WHERE user_id = :'owner';
          DELETE FROM mamoor_authz.accounts WHERE user_id = :'owner';
          DELETE FROM mamoor_authz.mosque_scopes WHERE mosque_id IN (:'first', :'second');
          COMMIT;`);
      }
      const users = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      check(!users.error);
      const owned = users.data.users.find((user) => user.email === email);
      if (owned) {
        check(!userId || owned.id === userId);
        check(counts() === '1,0');
        check(!(await admin.auth.admin.deleteUser(owned.id)).error);
      }
      check(counts() === '0,0');
      clean = true;
      emit('MATI_BROWSER_CLEANUP_PASS');
    } catch {
      emit('MATI_BROWSER_CLEANUP_UNCONFIRMED');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  check(success && clean);
  emit('MATI_BROWSER_REAL_UI_PASS');
}
try {
  await main();
} catch {
  process.exitCode = 1;
}
