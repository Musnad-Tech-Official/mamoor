import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountActions } from '../src/account-actions.mjs';

const uid = '00000000-0000-4000-8000-000000000001';
const tokenHash = 'x'.repeat(64);
const password = 'example-password';
const user = { id: uid, is_anonymous: false };

function fixture(overrides = {}, completeInvite) {
  const calls = [];
  const defaults = {
    async resetPasswordForEmail(email, options) {
      calls.push(['request', email, options]);
      return { error: null };
    },
    async verifyOtp(input) {
      calls.push(['verify', input]);
      return {
        error: null,
        data: { session: { access_token: 'server-only', user } },
      };
    },
    async getUser(token) {
      calls.push(['user', token]);
      return { error: null, data: { user } };
    },
    async updateUser(input) {
      calls.push(['update', input]);
      return { error: null, data: { user } };
    },
    async signOut(input) {
      calls.push(['logout', input]);
      return { error: null };
    },
  };
  const actions = createAccountActions({
    origin: 'https://example.test',
    makeClient: () => ({ auth: { ...defaults, ...overrides } }),
    completeInvite,
  });
  return { actions, calls };
}

test('binds only a securely consumed invitation after global revocation', async () => {
  const f = fixture({}, async (proof) => {
    assert.deepEqual(proof, { userId: uid, tokenHash });
    assert.deepEqual(f.calls.at(-1), ['logout', { scope: 'global' }]);
    return false;
  });
  assert.deepEqual(
    await f.actions.consume({ purpose: 'invite', tokenHash, password }),
    { kind: 'blocked' },
  );
  assert.deepEqual(
    await f.actions.consume({ purpose: 'recovery', tokenHash, password }),
    { kind: 'password-updated' },
  );
  const unrevoked = fixture(
    {
      async signOut() {
        return { error: new Error('not revoked') };
      },
    },
    () => assert.fail('unrevoked proof must not be completed'),
  );
  assert.deepEqual(
    await unrevoked.actions.consume({ purpose: 'invite', tokenHash, password }),
    { kind: 'blocked' },
  );
});

test('recovery request uses fixed callback and does not reveal existence', async () => {
  const f = fixture();
  const reply = await f.actions.requestRecovery(' USER@EXAMPLE.TEST ');
  assert.deepEqual(reply, { kind: 'request-accepted' });
  assert.deepEqual(f.calls, [
    [
      'request',
      'user@example.test',
      { redirectTo: 'https://example.test/auth/recovery' },
    ],
  ]);
  const unavailable = fixture({
    async resetPasswordForEmail() {
      throw new Error('private provider error');
    },
  });
  assert.deepEqual(
    await unavailable.actions.requestRecovery('a@b.test'),
    reply,
  );
  assert.deepEqual(await unavailable.actions.requestRecovery('invalid'), reply);
});

test('invite and recovery require provider verification then global logout', async () => {
  for (const purpose of ['invite', 'recovery']) {
    const f = fixture();
    assert.deepEqual(
      await f.actions.consume({ purpose, tokenHash, password }),
      { kind: 'password-updated' },
    );
    assert.deepEqual(f.calls, [
      ['verify', { token_hash: tokenHash, type: purpose }],
      ['user', 'server-only'],
      ['update', { password }],
      ['logout', { scope: 'global' }],
    ]);
  }
});

test('invalid purpose, weak password and malformed token never call provider', async () => {
  const f = fixture();
  for (const input of [
    { purpose: 'signup', tokenHash, password },
    { purpose: 'invite', tokenHash: 'short', password },
    { purpose: 'recovery', tokenHash, password: 'short' },
  ])
    assert.deepEqual(await f.actions.consume(input), { kind: 'blocked' });
  assert.deepEqual(f.calls, []);
});

test('invalid exchange, mismatched identity and uncertain logout fail closed', async () => {
  const cases = [
    {
      async verifyOtp() {
        return { error: new Error('expired'), data: {} };
      },
    },
    {
      async getUser() {
        return { error: null, data: { user: { ...user, id: 'other' } } };
      },
    },
    {
      async updateUser() {
        throw new Error('ambiguous update');
      },
    },
    {
      async signOut() {
        return { error: new Error('ambiguous logout') };
      },
    },
  ];
  for (const override of cases) {
    const f = fixture(override);
    assert.deepEqual(
      await f.actions.consume({ purpose: 'recovery', tokenHash, password }),
      { kind: 'blocked' },
    );
  }
});
