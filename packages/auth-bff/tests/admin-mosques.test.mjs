import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  createInviteProvisioner,
  createMosqueOperations,
} from '../src/admin/mosques.mjs';

const contextId = randomUUID();
const mosqueId = randomUUID();
const requestId = randomUUID();
const userId = randomUUID();
const email = 'candidate@example.test';
const record = {
  mosqueId,
  requestId,
  name: 'Fixture',
  country: 'Test',
  city: 'Test',
  timeZone: 'UTC',
  status: 'pending',
  revision: 2,
  hasActiveAdmin: false,
};
const session = { access_token: 'caller-token' };
const args = {
  contextId,
  operation: 'mosque.inviteFirstAdmin',
  session,
  data: {
    mosqueId,
    requestId,
    email: email.toUpperCase(),
    expectedRevision: 1,
    reason: 'First MA',
  },
};

test('ordinary reads use only the current caller token and require the exact target', async () => {
  let calls = 0;
  const run = createMosqueOperations({
    makeClient(token) {
      assert.equal(token, session.access_token);
      return {
        rpc: async (name, body) => {
          calls++;
          assert.equal(name, 'mamoor_mosque_operation');
          assert.deepEqual(body, {
            context_id: contextId,
            operation: 'mosque.get',
            data: { mosqueId },
          });
          return { data: { ...record, mosqueId: randomUUID() } };
        },
      };
    },
    provisionInvite: assert.fail,
  });
  const get = { ...args, operation: 'mosque.get', data: { mosqueId } };
  assert.deepEqual(await run({ ...get, session: {} }), {
    kind: 'error',
    code: 'unauthorized',
  });
  assert.deepEqual(await run({ ...get, operation: 'mosque.remove' }), {
    kind: 'error',
    code: 'invalid',
  });
  assert.deepEqual(await run(get), { kind: 'error', code: 'unconfirmed' });
  assert.equal(calls, 1);
});

test('failed authorization, wrong mutation key or a mismatched address never dispatch', async () => {
  for (const [reply, code] of [
    [{ error: { code: '42501' } }, 'forbidden'],
    [{ error: { code: '40001' } }, 'conflict'],
    [{ data: { ...record, requestId: randomUUID() } }, 'unconfirmed'],
    [
      {
        data: {
          ...record,
          invitation: { email: 'other@example.test', status: 'pending' },
        },
      },
      'unconfirmed',
    ],
  ]) {
    const run = createMosqueOperations({
      makeClient: () => ({ rpc: async () => reply }),
      provisionInvite: assert.fail,
    });
    assert.deepEqual(await run(args), { kind: 'error', code });
  }
});

test('first invite passes only the durable key and confirms through a new caller read', async () => {
  let calls = 0;
  const run = createMosqueOperations({
    makeClient: () => ({
      rpc: async () => ({
        data: {
          ...record,
          invitation: {
            email,
            status: ++calls === 1 ? 'pending' : 'delivered',
          },
        },
      }),
    }),
    async provisionInvite(...params) {
      assert.deepEqual(params, [requestId]);
      return { kind: 'ok' };
    },
  });
  assert.equal((await run(args)).data.invitation.status, 'delivered');
  assert.equal(calls, 2);
});

test('existing active local nominee returns without provisioning or issuing a grant', async () => {
  const data = {
    ...record,
    invitation: { email, status: 'eligible', subjectId: userId },
  };
  const run = createMosqueOperations({
    makeClient: () => ({ rpc: async () => ({ data }) }),
    provisionInvite: assert.fail,
  });
  assert.deepEqual(await run(args), { kind: 'ok', data });
});

test('worker reconciles the provider outcome using the private claim, lease and bound identity', async () => {
  const correlationId = randomUUID();
  const leaseId = randomUUID();
  for (const [mode, observed, expected] of [
    ['success', 'delivered', 'ok'],
    ['lost-response', 'delivered', 'ok'],
    ['failure', 'pending', 'error'],
  ]) {
    let claims = 0;
    let sends = 0;
    const worker = createInviteProvisioner(() => ({
      async rpc(name, body) {
        if (++claims === 1) {
          assert.equal(name, 'mamoor_claim_invite');
          assert.deepEqual(body, { request_key: requestId });
          return { data: { status: 'send', correlationId, leaseId, email } };
        }
        assert.equal(name, 'mamoor_finish_invite');
        assert.deepEqual(body, {
          request_key: requestId,
          lease_key: leaseId,
          delivered_user: mode === 'success' ? userId : null,
        });
        return { data: observed };
      },
      auth: {
        admin: {
          async inviteUserByEmail(address, options) {
            sends++;
            assert.equal(address, email);
            assert.deepEqual(options, {
              data: { mamoor_invite_correlation: correlationId },
            });
            if (mode === 'lost-response') throw new Error('connection lost');
            if (mode === 'failure') return { error: {} };
            return { data: { user: { id: userId, email } } };
          },
        },
      },
    }));
    assert.equal((await worker.provisionInvite(requestId)).kind, expected);
    assert.equal(sends, 1);
    assert.equal(claims, 2);
  }
});

test('worker claims cannot redirect an existing delivery or start a second concurrent send', async () => {
  for (const [status, expected] of [
    ['busy', 'error'],
    ['delivered', 'ok'],
  ]) {
    const worker = createInviteProvisioner(() => ({
      rpc: async () => ({ data: { status } }),
    }));
    assert.equal((await worker.provisionInvite(requestId)).kind, expected);
  }
});

test('secure activation submits a one-way digest and the verified provider ID', async () => {
  const tokenHash = 'synthetic-provider-proof-123456789';
  let calls = 0;
  const worker = createInviteProvisioner(() => ({
    async rpc(name, body) {
      calls++;
      assert.equal(name, 'mamoor_complete_invite');
      assert.deepEqual(body, {
        identity_id: userId,
        proof_digest: createHash('sha256').update(tokenHash).digest('hex'),
      });
      return { data: calls === 1 };
    },
  }));
  assert.equal(
    await worker.completeInvite({ userId, tokenHash: 'bad' }),
    false,
  );
  assert.equal(await worker.completeInvite({ userId, tokenHash }), true);
  assert.equal(await worker.completeInvite({ userId, tokenHash }), false);
});
