/* global Request:readonly, ReadableStream:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkedOrigin,
  clearSessionCookie,
  createHttpBoundary,
  identityResponse,
  newSessionId,
  readSessionCookie,
  sessionCookie,
} from '../src/http.mjs';

const origin = 'https://example.test';
const parse = createHttpBoundary(origin);
const id = 'a'.repeat(64);
const cookie = '__Host-mamoor-session=' + id;
const uid = '00000000-0000-4000-8000-000000000001';

function request(path, body = '{}', extra = {}) {
  const { headers, ...options } = extra;
  return new Request(origin + path, {
    method: 'POST',
    body,
    headers: {
      origin,
      'content-type': 'application/json',
      'x-mamoor-auth': '1',
      ...headers,
    },
    ...options,
  });
}

test('configured exact HTTPS origin and random opaque session identifiers', () => {
  assert.equal(checkedOrigin(origin), origin);
  for (const invalid of [
    'http://example.test',
    origin + '/',
    origin + '/path',
    'https://user@example.test',
  ])
    assert.throws(() => checkedOrigin(invalid));
  const first = newSessionId();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(first, newSessionId());
});

test('host-only secure cookie, bounded lifetime and strict parsing', () => {
  assert.equal(
    sessionCookie(id, 60),
    cookie + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=60',
  );
  assert.equal(
    clearSessionCookie(),
    '__Host-mamoor-session=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0',
  );
  assert.equal(readSessionCookie('unrelated=x; ' + cookie), id);
  assert.equal(readSessionCookie('unrelated=x'), null);
  for (const invalid of [cookie + '; ' + cookie, '__Host-mamoor-session=x'])
    assert.throws(() => readSessionCookie(invalid));
  for (const age of [0, 28801, Infinity, 1.1])
    assert.throws(() => sessionCookie(id, age));
  assert.throws(() => sessionCookie('injected; Domain=example.test', 60));
});

test('strict sign-in and session operations with normalized email only', async () => {
  const body = JSON.stringify({
    email: ' USER@EXAMPLE.TEST ',
    password: ' a b ',
  });
  assert.deepEqual(await parse(request('/auth/sign-in', body)), {
    action: 'sign-in',
    id: null,
    email: 'user@example.test',
    password: ' a b ',
  });
  for (const action of ['restore', 'sign-out'])
    assert.deepEqual(
      await parse(request('/auth/' + action, '{}', { headers: { cookie } })),
      { action, id },
    );
  await assert.rejects(
    parse(request('/auth/sign-in', body, { headers: { cookie } })),
  );
});

test('reject cross-origin, missing CSRF header and unsafe route/method', async () => {
  for (const headers of [
    { origin: 'https://attacker.example' },
    { origin: 'null' },
    { origin: '' },
    { 'x-mamoor-auth': '' },
    { 'sec-fetch-site': 'same-site' },
    { 'content-type': 'text/plain' },
    { authorization: '***' },
    { 'content-encoding': 'gzip' },
  ])
    await assert.rejects(parse(request('/auth/restore', '{}', { headers })));
  for (const path of [
    '/auth/restore?token=unwanted',
    '/auth/admin',
    '/constructor',
  ])
    await assert.rejects(parse(request(path)));
  await assert.rejects(
    parse(new Request(origin + '/auth/restore', { method: 'GET' })),
  );
});

test('reject malformed, unexpected, and oversized JSON', async () => {
  for (const body of ['null', '[]', '{', '{"extra":true}', ' '.repeat(8193)])
    await assert.rejects(parse(request('/auth/restore', body)));
  await assert.rejects(
    parse(
      request('/auth/restore', '{}', { headers: { 'content-length': '3' } }),
    ),
  );
  await assert.rejects(
    parse(
      request('/auth/restore', '{}', { headers: { 'content-length': '8193' } }),
    ),
  );
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(8193));
      controller.close();
    },
  });
  await assert.rejects(
    parse(request('/auth/restore', stream, { duplex: 'half' })),
  );
  for (const body of [
    '{"email":"bad","password":"x"}',
    '{"email":"u@example.test","password":""}',
    '{"email":"u@example.test","password":"x","role":"admin"}',
  ])
    await assert.rejects(parse(request('/auth/sign-in', body)));
});

test('public response projects only verified identity and disables caching', async () => {
  const response = identityResponse({
    kind: 'identity-verified',
    userId: uid,
    access_token: 'never-expose',
    role: 'admin',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    kind: 'identity-verified',
    userId: uid,
  });
  assert.equal(response.headers.get('cache-control'), 'no-store, private');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  const blocked = identityResponse({
    kind: 'identity-verified',
    userId: 'bad',
  });
  assert.equal(blocked.status, 503);
  assert.deepEqual(await blocked.json(), { kind: 'blocked' });
  const signedOut = identityResponse(
    { kind: 'signed-out' },
    clearSessionCookie(),
  );
  assert.equal(signedOut.headers.get('set-cookie'), clearSessionCookie());
  assert.deepEqual(await signedOut.json(), { kind: 'signed-out' });
});
