/* global Request:readonly */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminRouter } from '../src/admin/router.mjs';
import { createAdminHttpBoundary, sessionCookie } from '../src/http.mjs';

const input = {
  version: 1,
  operation: 'mosque.inviteFirstAdmin',
  contextId: '6c5d43d6-e26f-4b9f-962d-61411d6d7f37',
  data: {},
};

test('applies the verified web cookie and same-origin boundary to admin traffic', async () => {
  const origin = 'https://mamoor.test';
  const endpoint = origin + '/admin/v1/operation';
  const id = 'a'.repeat(64);
  const cookie = sessionCookie(id, 60).split(';')[0];
  const parse = createAdminHttpBoundary(origin);
  const request = (headers = {}, body = input, url = endpoint) =>
    new Request(url, {
      method: 'POST',
      headers: {
        origin,
        cookie,
        'content-type': 'application/json',
        'x-mamoor-auth': '1',
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.deepEqual(await parse(request()), { id, input });
  assert.equal(await parse(request({ cookie: '' })), null);
  for (const headers of [
    { origin: 'https://another.test' },
    { cookie: cookie + '; ' + cookie },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-mamoor-auth': '0' },
    { authorization: 'Bearer example' },
    { 'content-encoding': 'gzip' },
  ])
    await assert.rejects(() => parse(request(headers)));
  await assert.rejects(() => parse(request({}, { ...input, data: [] })));
  await assert.rejects(() => parse(request({}, input, endpoint + '?key=x')));
});

test('dispatches a registered operation with the server-held session', async () => {
  const session = { access_token: 'test-only' };
  const dispatch = createAdminRouter({
    [input.operation]: async (received) => {
      assert.deepEqual(received, {
        session,
        contextId: input.contextId,
        operation: input.operation,
        data: input.data,
      });
      return { kind: 'ok', data: { status: 'pending' } };
    },
  });
  const reply = await dispatch(session, input);
  assert.equal(reply.status, 200);
  assert.equal(reply.headers.get('cache-control'), 'no-store, private');
  assert.deepEqual(await reply.json(), {
    kind: 'ok',
    data: { status: 'pending' },
  });
});

test('rejects missing sessions, invalid envelopes and unregistered operations', async () => {
  const dispatch = createAdminRouter({
    [input.operation]: () => assert.fail('operation should not be called'),
  });
  assert.equal((await dispatch(null, input)).status, 401);
  for (const request of [
    { ...input, version: 2 },
    { ...input, contextId: 'invalid' },
    { ...input, data: [] },
    { ...input, session: {} },
    { ...input, operation: '__proto__' },
    { ...input, operation: 'mosque.delete' },
  ]) {
    const reply = await dispatch({}, request);
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), { kind: 'error', code: 'invalid' });
  }
});

test('preserves safe error categories and suppresses unexpected exception details', async () => {
  const dispatch = createAdminRouter({
    [input.operation]: ({ data }) => {
      if (data.expected) return { kind: 'error', code: 'conflict' };
      throw new Error('private provider message');
    },
  });
  const stale = await dispatch({}, { ...input, data: { expected: true } });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { kind: 'error', code: 'conflict' });
  const uncertain = await dispatch({}, input);
  assert.equal(uncertain.status, 503);
  assert.deepEqual(await uncertain.json(), {
    kind: 'error',
    code: 'unconfirmed',
  });
});
