import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssuranceService } from '../src/assurance.mjs';

const userId = '00000000-0000-4000-8000-000000000001';
const factorId = '00000000-0000-4000-8000-000000000002';
const challengeId = '00000000-0000-4000-8000-000000000003';
const user = { id: userId, is_anonymous: false };
const initial = { access_token: 'initial', refresh_token: 'refresh' };
const upgraded = { access_token: 'upgraded', refresh_token: 'rotated' };

function fixture({
  mismatch = false,
  denyUpgrade = false,
  hasFactor = false,
  rotateOnRestore = false,
} = {}) {
  const calls = [];
  const service = createAssuranceService(() => ({
    auth: {
      async setSession(session) {
        const active = rotateOnRestore ? upgraded : session;
        return { error: null, data: { session: { ...active, user } } };
      },
      async getUser() {
        return {
          error: null,
          data: { user: mismatch ? { ...user, id: 'wrong' } : user },
        };
      },
      mfa: {
        async getAuthenticatorAssuranceLevel(jwt) {
          calls.push(['aal', jwt]);
          return {
            error: null,
            data: {
              currentLevel:
                jwt === upgraded.access_token && !denyUpgrade ? 'aal2' : 'aal1',
              nextLevel:
                hasFactor || jwt === upgraded.access_token ? 'aal2' : 'aal1',
            },
          };
        },
        async enroll(input) {
          calls.push(['enroll', input]);
          return {
            error: null,
            data: {
              id: factorId,
              type: 'totp',
              totp: { secret: 'A'.repeat(32), qr_code: 'not-returned' },
            },
          };
        },
        async challenge(input) {
          calls.push(['challenge', input]);
          return { error: null, data: { id: challengeId } };
        },
        async verify(input) {
          calls.push(['verify', input]);
          return { error: null, data: upgraded };
        },
      },
    },
  }));
  return { service, calls };
}

test('assurance uses explicit current provider JWT, not a browser role', async () => {
  const f = fixture();
  const result = await f.service.inspect(initial, userId);
  assert.equal(result.level, 'aal1');
  assert.deepEqual(f.calls, [['aal', initial.access_token]]);
});

test('enrollment returns only necessary factor setup material', async () => {
  const f = fixture();
  const result = await f.service.enroll(initial, userId);
  assert.equal(result.kind, 'enrollment');
  assert.equal(result.factorId, factorId);
  assert.equal(result.secret, 'A'.repeat(32));
  assert.equal(Object.hasOwn(result, 'qr_code'), false);
});

test('challenge and verification bind factor, code and verified AAL2', async () => {
  const f = fixture();
  const result = await f.service.verify(initial, userId, factorId, '123456');
  assert.deepEqual(result, {
    kind: 'verified',
    level: 'aal2',
    session: upgraded,
  });
  assert.deepEqual(f.calls, [
    ['aal', initial.access_token],
    ['challenge', { factorId }],
    ['verify', { factorId, challengeId, code: '123456' }],
    ['aal', upgraded.access_token],
  ]);
});

test('identity mismatch, malformed factor or unverified AAL2 are blocked', async () => {
  const f = fixture({ mismatch: true });
  assert.deepEqual(await f.service.inspect(initial, userId), {
    kind: 'blocked',
  });
  assert.deepEqual(f.calls, []);
  const g = fixture();
  assert.deepEqual(await g.service.verify(initial, userId, factorId, 'bad'), {
    kind: 'blocked',
  });
  assert.deepEqual(g.calls, []);
  const h = fixture({ denyUpgrade: true });
  assert.deepEqual(
    await h.service.verify(initial, userId, factorId, '123456'),
    {
      kind: 'blocked',
      session: upgraded,
    },
  );
});

test('existing verified factor requires AAL2 before new enrollment', async () => {
  const f = fixture({ hasFactor: true });
  assert.deepEqual(await f.service.enroll(initial, userId), {
    kind: 'blocked',
  });
  assert.deepEqual(f.calls, [['aal', initial.access_token]]);
});

test('rotated provider credentials survive failed identity check for cleanup only', async () => {
  const f = fixture({ mismatch: true, rotateOnRestore: true });
  assert.deepEqual(await f.service.inspect(initial, userId), {
    kind: 'blocked',
    session: upgraded,
  });
  assert.deepEqual(await f.service.enroll(initial, userId), {
    kind: 'blocked',
    session: upgraded,
  });
  assert.deepEqual(
    await f.service.verify(initial, userId, factorId, '123456'),
    { kind: 'blocked', session: upgraded },
  );
  assert.deepEqual(f.calls, []);
});
