/* global Request:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionService } from '../src/session.mjs';

const origin = 'https://example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const factorId = '22222222-2222-4222-8222-222222222222';
const otherId = '33333333-3333-4333-8333-333333333333';
const credentials = {
  access_token: 'private-access',
  refresh_token: 'private-refresh',
};
const tokenHash = 'x'.repeat(64);
const password = 'test-password';

function fixture() {
  let now = 1000;
  let level = 'aal1';
  let nextLevel = 'aal1';
  let factors = [];
  let inspectDelay = 0;
  let verifyDelay = 0;
  const records = new Map();
  const calls = [];
  const provider = {
    async signIn() {
      return { kind: 'session', session: credentials };
    },
    async verify(session) {
      return { kind: 'verified', userId, session };
    },
    async revoke() {
      return true;
    },
  };
  const store = {
    async insert(id, record) {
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
  const accountActions = {
    async requestRecovery(email) {
      calls.push(['request', email]);
      return { kind: 'request-accepted', token: 'do-not-return' };
    },
    async consume(input) {
      calls.push(['consume', input]);
      return { kind: 'password-updated', session: credentials };
    },
  };
  const assurance = {
    async inspect(session, uid) {
      assert.equal(uid, userId);
      now += inspectDelay;
      return {
        kind: 'verified',
        level,
        nextLevel,
        factorIds: factors,
        session,
      };
    },
    async enroll(session, uid) {
      assert.equal(uid, userId);
      calls.push(['enroll']);
      return { kind: 'enrollment', factorId, secret: 'A'.repeat(32), session };
    },
    async verify(session, uid, factor, code) {
      assert.equal(uid, userId);
      calls.push(['verify', factor, code]);
      now += verifyDelay;
      if (code !== '123456')
        return { kind: 'blocked', retryable: true, session };
      level = 'aal2';
      nextLevel = 'aal2';
      factors = [factorId];
      return { kind: 'verified', level: 'aal2', session };
    },
  };
  const handle = createSessionService({
    origin,
    store,
    provider,
    accountActions,
    assurance,
    now: () => now,
  });
  const send = (path, body = {}, cookie) =>
    handle(
      new Request(origin + '/auth/' + path, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          'x-mamoor-auth': '1',
          ...(cookie ? { cookie } : {}),
        },
        body: JSON.stringify(body),
      }),
    );
  async function login() {
    const response = await send('sign-in', {
      email: 'user@example.test',
      password,
    });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  return {
    records,
    calls,
    send,
    login,
    advance: (ms) => (now += ms),
    delayInspection: (ms) => (inspectDelay = ms),
    delayVerification: (ms) => (verifyDelay = ms),
    existing: () => {
      nextLevel = 'aal2';
      factors = [factorId];
    },
  };
}

test('fixed account routes never return provider sessions or accept existing cookies', async () => {
  const f = fixture();
  const request = await f.send('recovery/request', {
    email: 'user@example.test',
  });
  assert.deepEqual(await request.json(), { kind: 'request-accepted' });
  for (const [path, purpose] of [
    ['activation/consume', 'invite'],
    ['recovery/consume', 'recovery'],
  ]) {
    const reply = await f.send(path, { tokenHash, password });
    assert.deepEqual(await reply.json(), { kind: 'password-updated' });
    assert.deepEqual(f.calls.at(-1), [
      'consume',
      { purpose, tokenHash, password },
    ]);
    assert.equal(reply.headers.get('set-cookie'), null);
  }
  const cookie = await f.login();
  const before = f.calls.length;
  assert.equal(
    (await f.send('recovery/request', { email: 'x' }, cookie)).status,
    503,
  );
  assert.equal(
    (
      await f.send('activation/consume', {
        tokenHash,
        password,
        purpose: 'recovery',
      })
    ).status,
    503,
  );
  assert.equal(f.calls.length, before);
});

test('MFA enrollment is bound to a verified session and one pending factor', async () => {
  const f = fixture();
  assert.equal((await f.send('mfa/status')).status, 503);
  const cookie = await f.login();
  assert.deepEqual(await (await f.send('mfa/status', {}, cookie)).json(), {
    kind: 'mfa-status',
    level: 'aal1',
    nextLevel: 'aal1',
    factorIds: [],
  });
  const enrollment = await f.send('mfa/enroll', {}, cookie);
  assert.deepEqual(await enrollment.json(), {
    kind: 'mfa-enrollment',
    factorId,
    secret: 'A'.repeat(32),
  });
  assert.equal(enrollment.headers.get('cache-control'), 'no-store, private');
  assert.equal((await f.send('mfa/enroll', {}, cookie)).status, 503);
  assert.equal(
    (await f.send('mfa/verify', { factorId: otherId, code: '123456' }, cookie))
      .status,
    503,
  );
  assert.deepEqual(
    await (
      await f.send('mfa/verify', { factorId, code: '000000' }, cookie)
    ).json(),
    { kind: 'mfa-rejected' },
  );
  const verified = await f.send(
    'mfa/verify',
    { factorId, code: '123456' },
    cookie,
  );
  assert.deepEqual(await verified.json(), {
    kind: 'mfa-verified',
    level: 'aal2',
  });
  assert.equal(Object.hasOwn([...f.records.values()][0], 'mfaPending'), false);
  const restored = await f.send('restore', {}, cookie);
  assert.deepEqual(await restored.json(), {
    kind: 'identity-verified',
    userId,
  });
});

test('expired enrollment and AAL1 with existing factor deny new enrollment', async () => {
  const f = fixture();
  const cookie = await f.login();
  assert.equal((await f.send('mfa/enroll', {}, cookie)).status, 200);
  f.advance(600000);
  assert.equal(
    (await f.send('mfa/verify', { factorId, code: '123456' }, cookie)).status,
    503,
  );
  assert.equal(
    f.calls.some((call) => call[0] === 'verify'),
    false,
  );
  const g = fixture();
  g.existing();
  const second = await g.login();
  assert.equal((await g.send('mfa/enroll', {}, second)).status, 503);
  assert.equal(
    g.calls.some((call) => call[0] === 'enroll'),
    false,
  );
});

test('MFA inspection and retry cannot return after session expiry', async () => {
  const f = fixture();
  const cookie = await f.login();
  f.delayInspection(15 * 60 * 1000);
  const status = await f.send('mfa/status', {}, cookie);
  assert.deepEqual(await status.json(), { kind: 'signed-out' });
  assert.equal(f.records.size, 0);
  const g = fixture();
  const second = await g.login();
  await g.send('mfa/enroll', {}, second);
  g.delayVerification(15 * 60 * 1000);
  const reply = await g.send(
    'mfa/verify',
    { factorId, code: '000000' },
    second,
  );
  assert.deepEqual(await reply.json(), { kind: 'signed-out' });
  assert.equal(g.records.size, 0);
});
