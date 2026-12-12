import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeAuthActions } from '../src/lib/auth/native-actions.ts';

const uid = '11111111-1111-4111-8111-111111111111';
const fid = '22222222-2222-4222-8222-222222222222';
const cid = '33333333-3333-4333-8333-333333333333';
const session = { access_token: 'private', user: { id: uid } };
function fixture() {
  let identity = { kind: 'signed-out' };
  let present = false;
  let level = 'aal1';
  let nextLevel = 'aal1';
  let factors = [];
  let now = 1000;
  const calls = [];
  const user = () => ({ id: uid, is_anonymous: false, factors });
  const auth = {
    async getSession() {
      return { data: { session: present ? session : null }, error: null };
    },
    async getUser() {
      return { data: { user: user() }, error: null };
    },
    mfa: {
      async getAuthenticatorAssuranceLevel(jwt) {
        assert.equal(jwt, session.access_token);
        return { data: { currentLevel: level, nextLevel }, error: null };
      },
      async enroll() {
        calls.push('enroll');
        return {
          data: { id: fid, type: 'totp', totp: { secret: 'A'.repeat(32) } },
          error: null,
        };
      },
      async challenge(input) {
        calls.push(['challenge', input]);
        return { data: { id: cid }, error: null };
      },
      async verify(input) {
        calls.push(['verify', input]);
        if (input.code !== '123456')
          return { error: { code: 'mfa_verification_failed' } };
        level = nextLevel = 'aal2';
        factors = [{ id: fid, factor_type: 'totp', status: 'verified' }];
        return { error: null };
      },
    },
  };
  const freshAuth = () => ({
    async resetPasswordForEmail(email, options) {
      calls.push(['request', email, options]);
      return { error: null };
    },
    async verifyOtp(input) {
      calls.push(['exchange', input]);
      return { data: { session }, error: null };
    },
    async getUser() {
      return { data: { user: user() }, error: null };
    },
    async updateUser(input) {
      calls.push(['update', input]);
      return { data: { user: user() }, error: null };
    },
    async signOut(input) {
      calls.push(['logout', input]);
      return { error: null };
    },
  });
  const port = createNativeAuthActions({
    auth,
    freshAuth,
    origin: 'https://example.test',
    state: () => identity,
    now: () => now,
  });
  return {
    ...port,
    calls,
    login: () => {
      present = true;
      identity = { kind: 'identity-verified', userId: uid };
    },
    advance: (ms) => {
      now += ms;
    },
    hasFactor: () => {
      nextLevel = 'aal2';
      factors = [{ id: fid, factor_type: 'totp', status: 'verified' }];
    },
  };
}

test('native account actions use isolated client and fixed callback, no credentials returned', async () => {
  const f = fixture();
  assert.equal(await f.actions.requestRecovery(' USER@EXAMPLE.TEST '), true);
  assert.deepEqual(f.calls[0], [
    'request',
    'user@example.test',
    { redirectTo: 'https://example.test/auth/recovery' },
  ]);
  assert.equal(await f.actions.activate('x'.repeat(64), 'test-password'), true);
  assert.deepEqual(f.calls.slice(-3), [
    ['exchange', { token_hash: 'x'.repeat(64), type: 'invite' }],
    ['update', { password: 'test-password' }],
    ['logout', { scope: 'global' }],
  ]);
  f.login();
  assert.equal(
    await f.actions.resetPassword('x'.repeat(64), 'test-password'),
    false,
  );
  assert.equal(await f.actions.requestRecovery('user@example.test'), false);
});

test('native MFA binds pending factor, rejects wrong code and requires actual AAL2', async () => {
  const f = fixture();
  assert.equal(await f.actions.inspectMfa(), null);
  f.login();
  assert.deepEqual(await f.actions.inspectMfa(), {
    level: 'aal1',
    nextLevel: 'aal1',
    factorIds: [],
  });
  assert.deepEqual(await f.actions.enrollMfa(), {
    factorId: fid,
    secret: 'A'.repeat(32),
  });
  assert.equal(await f.actions.enrollMfa(), null);
  assert.equal(await f.actions.verifyMfa(fid, '000000'), false);
  assert.equal(await f.actions.verifyMfa(fid, '123456'), true);
  assert.deepEqual(await f.actions.inspectMfa(), {
    level: 'aal2',
    nextLevel: 'aal2',
    factorIds: [fid],
  });
});

test('expired or cleared pending context and AAL1 with verified factor deny enrollment', async () => {
  const f = fixture();
  f.login();
  await f.actions.enrollMfa();
  f.advance(600000);
  assert.equal(await f.actions.verifyMfa(fid, '123456'), false);
  f.clearPending();
  assert.equal(await f.actions.verifyMfa(fid, '123456'), false);
  f.hasFactor();
  assert.equal(await f.actions.enrollMfa(), null);
});
