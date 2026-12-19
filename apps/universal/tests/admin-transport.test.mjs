/* global Response:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activateNativeInvitation,
  createNativeAdminTransport,
  createWebAdminTransport,
} from '../src/lib/admin/transport.ts';

const origin = 'https://mamoor.test';
const target = origin + '/admin/v1/operation';
const request = {
  version: 1,
  operation: 'mosque.list',
  contextId: '0191a1f4-84cc-7240-98ae-88d7b4b3a101',
  data: {},
};

function reply(body, { url = target, status = 200, cache = 'no-store' } = {}) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cache,
    },
  });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}

test('uses the exact same-origin cookie boundary with no browser bearer', async () => {
  assert.throws(
    () => createWebAdminTransport('http://mamoor.test', () => {}),
    /Exact HTTPS/,
  );
  const data = { items: [], nextCursor: null };
  const send = createWebAdminTransport(origin, async (url, options) => {
    assert.equal(url, target);
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers['x-mamoor-auth'], '1');
    assert.equal(options.headers.authorization, undefined);
    assert.deepEqual(JSON.parse(options.body), request);
    return reply({ kind: 'ok', data });
  });
  assert.deepEqual(await send(request), { kind: 'ok', data });
});

test('only accepts well-formed status and same-origin private response pairs', async () => {
  const denied = { kind: 'error', code: 'forbidden' };
  const send = createWebAdminTransport(origin, async () =>
    reply(denied, { status: 403 }),
  );
  assert.deepEqual(await send(request), denied);
  for (const response of [
    reply({ kind: 'ok', data: {} }, { url: 'https://other.test' }),
    reply({ kind: 'ok', data: {} }, { cache: 'public' }),
    reply({ kind: 'ok', data: {} }, { status: 409 }),
    reply({ kind: 'ok', data: {}, raw: 'extra' }),
    reply({ kind: 'ok', data: 'x'.repeat(262145) }),
  ]) {
    const send = createWebAdminTransport(origin, async () => response);
    assert.deepEqual(await send(request), {
      kind: 'error',
      code: 'unconfirmed',
    });
  }
});

test('native administration uses an ephemeral SDK token and no cookie credentials', async () => {
  let token = 'current.native.session';
  const endpoint = origin + '/admin/v1/native-operation';
  const send = createNativeAdminTransport(
    origin,
    async (url, options) => {
      assert.equal(url, endpoint);
      assert.equal(options.credentials, 'omit');
      assert.equal(
        options.headers.authorization,
        'Bearer current.native.session',
      );
      return reply({ kind: 'ok', data: {} }, { url: endpoint });
    },
    async () => token,
  );
  assert.deepEqual(await send(request), { kind: 'ok', data: {} });
  token = null;
  assert.deepEqual(await send(request), {
    kind: 'error',
    code: 'unauthorized',
  });
});

test('native invitation delegates secure proof only to the configured activation endpoint', async () => {
  const endpoint = origin + '/auth/activation/consume';
  const tokenHash = 'x'.repeat(64);
  const password = 'test-password';
  const fetcher = async (url, options) => {
    assert.equal(url, endpoint);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.origin, origin);
    assert.deepEqual(JSON.parse(options.body), { tokenHash, password });
    return reply({ kind: 'password-updated' }, { url: endpoint });
  };
  assert.equal(
    await activateNativeInvitation(origin, tokenHash, password, fetcher),
    true,
  );
  assert.equal(
    await activateNativeInvitation(
      'http://mamoor.test',
      tokenHash,
      password,
      fetcher,
    ),
    false,
  );
  const wrongTarget = async () =>
    reply({ kind: 'password-updated' }, { url: 'https://other.test' });
  assert.equal(
    await activateNativeInvitation(origin, tokenHash, password, wrongTarget),
    false,
  );
});
