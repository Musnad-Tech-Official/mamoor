/* global Request:readonly, Response:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionService } from '../src/session.mjs';

const origin = 'https://example.test';
const uid = '00000000-0000-4000-8000-000000000001';

// Test-only serialized store. Not a durable or deployable session adapter.
function fixture(authorization, admin) {
  const records = new Map();
  const locks = new Map();
  let clock = 1000;
  let revoked = true;
  let identity = uid;
  let verifyCount = 0;
  let verifyHook = async () => undefined;
  let insertAllowed = true;
  const revocations = [];
  const provider = {
    async signIn(email, password) {
      if (email !== 'user@example.test' || password !== 'valid')
        return { kind: 'signed-out' };
      return { kind: 'session', session: { token: 'server-only' } };
    },
    async verify(session) {
      verifyCount++;
      await verifyHook();
      return {
        kind: 'verified',
        userId: identity,
        session: { ...session, version: verifyCount },
      };
    },
    async revoke(session) {
      revocations.push(session);
      return revoked;
    },
  };
  const store = {
    async insert(id, record) {
      if (!insertAllowed || records.has(id)) return false;
      records.set(id, record);
      return true;
    },
    transact(id, work) {
      const previous = locks.get(id) || Promise.resolve();
      const operation = previous.then(async () => {
        const { next, reply } = await work(records.get(id) || null);
        if (next === null) records.delete(id);
        else records.set(id, next);
        return reply;
      });
      const tail = operation.catch(() => undefined);
      locks.set(id, tail);
      void tail.then(() => {
        if (locks.get(id) === tail) locks.delete(id);
      });
      return operation;
    },
  };
  const handle = createSessionService({
    origin,
    store,
    provider,
    authorization,
    admin,
    now: () => clock,
  });
  function send(action, body = {}, cookie, extraHeaders = {}) {
    const headers = {
      origin,
      'content-type': 'application/json',
      'x-mamoor-auth': '1',
      ...extraHeaders,
    };
    if (cookie) headers.cookie = cookie;
    return handle(
      new Request(
        origin + (action.startsWith('/') ? action : '/auth/' + action),
        {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
      ),
    );
  }
  async function login() {
    const response = await send('sign-in', {
      email: 'user@example.test',
      password: 'valid',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      kind: 'identity-verified',
      userId: uid,
    });
    return response.headers.get('set-cookie').split(';')[0];
  }
  return {
    send,
    login,
    records,
    revocations,
    count: () => verifyCount,
    advance: (ms) => (clock += ms),
    revokeAllowed: (value) => (revoked = value),
    setIdentity: (value) => (identity = value),
    setVerifyHook: (fn) => (verifyHook = fn),
    allowInsert: (value) => (insertAllowed = value),
  };
}

test('admin operations require current verified sessions on both transports', async () => {
  let enabled = true;
  const received = [];
  const f = fixture(
    {
      eligible: async (session) =>
        enabled &&
        (session.token === 'server-only' ||
          session.access_token === 'existing.native.session'),
    },
    (session, input) => {
      received.push({ session, input });
      return new Response('{}', { status: 200 });
    },
  );
  const body = {
    version: 1,
    operation: 'mosque.list',
    contextId: uid,
    data: {},
  };
  const web = '/admin/v1/operation';
  const native = '/admin/v1/native-operation';
  const bearer = { authorization: 'Bearer existing.native.session' };
  assert.equal((await f.send(web, body)).status, 401);
  const cookie = await f.login();
  assert.equal((await f.send(web, body, cookie)).status, 200);
  assert.equal(received[0].session.version, 2);
  assert.deepEqual(received[0].input, body);
  assert.notEqual((await f.send(native, body, cookie, bearer)).status, 200);
  assert.notEqual(
    (
      await f.send(native, body, null, {
        ...bearer,
        'sec-fetch-site': 'same-origin',
      })
    ).status,
    200,
  );
  assert.equal((await f.send(native, body, null, bearer)).status, 200);
  assert.deepEqual(received[1].session, {
    access_token: 'existing.native.session',
  });
  enabled = false;
  assert.equal((await f.send(web, body, cookie)).status, 401);
  assert.equal((await f.send(native, body, null, bearer)).status, 401);
  assert.equal(received.length, 2);
});

test('session lifecycle verifies every restore and keeps tokens server-side', async () => {
  const f = fixture();
  const cookie = await f.login();
  assert.equal(f.records.size, 1);
  assert.equal(f.count(), 1);
  const response = await f.send('restore', {}, cookie);
  assert.deepEqual(await response.json(), {
    kind: 'identity-verified',
    userId: uid,
  });
  assert.equal(f.count(), 2);
  assert.equal(response.headers.get('set-cookie'), null);
  const logout = await f.send('sign-out', {}, cookie);
  assert.deepEqual(await logout.json(), { kind: 'signed-out' });
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0$/);
  assert.equal(f.records.size, 0);
  assert.equal(f.revocations.length, 1);
  assert.deepEqual(await (await f.send('restore', {}, cookie)).json(), {
    kind: 'signed-out',
  });
});

test('invalid credentials and failed store insertion never issue a cookie', async () => {
  const f = fixture();
  const invalid = await f.send('sign-in', {
    email: 'user@example.test',
    password: 'invalid',
  });
  assert.deepEqual(await invalid.json(), { kind: 'signed-out' });
  assert.match(invalid.headers.get('set-cookie'), /Max-Age=0$/);
  f.allowInsert(false);
  const failed = await f.send('sign-in', {
    email: 'user@example.test',
    password: 'valid',
  });
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('set-cookie'), null);
  assert.equal(f.records.size, 0);
  assert.equal(f.revocations.length, 1);
});

test('uncertain revocation blocks restoration until confirmed cleanup', async () => {
  const f = fixture();
  const cookie = await f.login();
  f.revokeAllowed(false);
  const failed = await f.send('sign-out', {}, cookie);
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('set-cookie'), null);
  assert.equal([...f.records.values()][0].blocked, true);
  assert.equal((await f.send('restore', {}, cookie)).status, 503);
  assert.equal(f.count(), 1);
  f.revokeAllowed(true);
  assert.equal((await f.send('sign-out', {}, cookie)).status, 200);
  assert.equal(f.records.size, 0);
});

test('identity mismatch and verification failure block the stored session', async () => {
  const f = fixture();
  const cookie = await f.login();
  f.setIdentity('00000000-0000-4000-8000-000000000002');
  assert.equal((await f.send('restore', {}, cookie)).status, 503);
  f.setIdentity(uid);
  assert.equal((await f.send('restore', {}, cookie)).status, 503);
  assert.equal(f.count(), 2);
  const other = fixture();
  const second = await other.login();
  other.setVerifyHook(async () => {
    throw new Error('provider unavailable');
  });
  assert.equal((await other.send('restore', {}, second)).status, 503);
  assert.equal([...other.records.values()][0].blocked, true);
});

test('idle and absolute expiry prevent identity restoration', async () => {
  const f = fixture();
  const cookie = await f.login();
  f.advance(15 * 60 * 1000);
  assert.deepEqual(await (await f.send('restore', {}, cookie)).json(), {
    kind: 'signed-out',
  });
  assert.equal(f.count(), 1);
  const other = fixture();
  const second = await other.login();
  for (let i = 0; i < 34; i++) {
    other.advance(14 * 60 * 1000);
    assert.equal((await other.send('restore', {}, second)).status, 200);
  }
  other.advance(3 * 60 * 1000);
  assert.equal((await other.send('restore', {}, second)).status, 200);
  other.advance(60 * 1000);
  assert.deepEqual(await (await other.send('restore', {}, second)).json(), {
    kind: 'signed-out',
  });
});

test('serialized refresh and logout cannot resurrect a removed record', async () => {
  const f = fixture();
  const cookie = await f.login();
  let enter;
  let release;
  const entered = new Promise((resolve) => (enter = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  f.setVerifyHook(async () => {
    enter();
    await gate;
  });
  const restoring = f.send('restore', {}, cookie);
  await entered;
  const logout = f.send('sign-out', {}, cookie);
  release();
  assert.equal((await restoring).status, 200);
  assert.equal((await logout).status, 200);
  assert.equal(f.records.size, 0);
  assert.deepEqual(await (await f.send('restore', {}, cookie)).json(), {
    kind: 'signed-out',
  });
});

test('protected context endpoints check current eligibility and grant on the server', async () => {
  const contextId = '00000000-0000-4000-8000-000000000008';
  let active = true;
  let granted = true;
  const f = fixture({
    eligible: async () => active,
    contexts: async () =>
      granted
        ? [
            {
              id: contextId,
              role: 'super_admin',
              mosqueId: null,
              halaqaId: null,
            },
          ]
        : [],
    validate: async (_, requested) => granted && requested === contextId,
  });

  const anonymous = await f.send('contexts');
  assert.deepEqual(await anonymous.json(), { kind: 'signed-out' });

  const cookie = await f.login();
  const list = await f.send('contexts', {}, cookie);
  assert.deepEqual(await list.json(), {
    kind: 'contexts',
    contexts: [
      { id: contextId, role: 'super_admin', mosqueId: null, halaqaId: null },
    ],
  });
  assert.match(list.headers.get('cache-control'), /no-store/);
  const exact = await f.send('context/validate', { contextId }, cookie);
  assert.deepEqual(await exact.json(), {
    kind: 'context-validation',
    allowed: true,
  });
  const inflated = await f.send(
    'context/validate',
    { contextId, actorId: uid },
    cookie,
  );
  assert.equal(inflated.status, 503);

  granted = false;
  const returned = await f.send('context/validate', { contextId }, cookie);
  assert.deepEqual(await returned.json(), {
    kind: 'context-validation',
    allowed: false,
  });

  active = false;
  const suspended = await f.send('contexts', {}, cookie);
  assert.deepEqual(await suspended.json(), { kind: 'signed-out' });
  assert.equal(f.records.size, 0);
  const attempted = await f.send('sign-in', {
    email: 'user@example.test',
    password: 'valid',
  });
  assert.deepEqual(await attempted.json(), { kind: 'signed-out' });
  assert.equal(f.records.size, 0);
});
