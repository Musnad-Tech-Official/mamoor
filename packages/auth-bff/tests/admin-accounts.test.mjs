import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAccountOperations } from '../src/admin/accounts.mjs';

const mosqueId = randomUUID();
const subjectId = randomUUID();
const contextId = randomUUID();
const requestId = randomUUID();
const session = { access_token: 'synthetic-caller' };
const email = 'person@example.test';
const account = {
  fullName: 'Synthetic',
  phone: null,
  preferredLanguage: 'ar',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  lastSuccessfulLogin: null,
  mosqueId,
  subjectId,
  email,
  status: 'active',
  revision: 1,
  roles: [{ role: 'teacher', halaqaId: randomUUID() }],
};
const invitation = (status = 'pending') => ({
  mosqueId,
  requestId,
  invitation: { email, status },
});
const args = {
  session,
  contextId,
  operation: 'account.provision',
  data: {
    mosqueId,
    requestId,
    email: '  PERSON@EXAMPLE.TEST ',
    expectedRevision: 0,
    reason: 'Synthetic invite',
    fullName: 'Synthetic',
    preferredLanguage: 'ar',
  },
};
const adapter = (reply, provisionInvite = assert.fail) =>
  createAccountOperations({
    makeClient: () => ({ rpc: async () => reply }),
    provisionInvite,
  });

test('account transport validates the operation, fields, bounds and current caller', async () => {
  const run = createAccountOperations({ makeClient: assert.fail });
  assert.deepEqual(await run({ ...args, session: null }), {
    kind: 'error',
    code: 'unauthorized',
  });
  for (const input of [
    { ...args, operation: 'account.delete' },
    { ...args, contextId: null },
    ...[
      { actorId: subjectId },
      { requestId: 'bad' },
      { expectedRevision: -1 },
      { email: 'invalid' },
      { reason: '' },
      { expectedRevision: 1 },
    ].map((patch) => ({ ...args, data: { ...args.data, ...patch } })),
    ...[0, 101, 1.5].map((limit) => ({
      ...args,
      operation: 'account.list',
      data: { mosqueId, limit },
    })),
  ])
    assert.deepEqual(await run(input), { kind: 'error', code: 'invalid' });
});

test('account detail uses caller credentials and projects only scoped operational fields', async () => {
  const run = createAccountOperations({
    makeClient(token) {
      assert.equal(token, session.access_token);
      return {
        async rpc(name, body) {
          assert.equal(name, 'mamoor_account_operation');
          assert.deepEqual(body, {
            context_id: contextId,
            operation: 'account.get',
            data: { mosqueId, subjectId },
          });
          return {
            data: {
              ...account,
              providerSecret: 'must not escape',
              roles: account.roles.map((r) => ({
                ...r,
                grantId: randomUUID(),
              })),
            },
          };
        },
      };
    },
  });
  assert.deepEqual(
    await run({
      ...args,
      operation: 'account.get',
      data: { mosqueId, subjectId },
    }),
    { kind: 'ok', data: account },
  );
});

test('account reads fail closed on mixed scope, subject, malformed roles and oversized pages', async () => {
  for (const item of [
    { ...account, mosqueId: randomUUID() },
    { ...account, subjectId: randomUUID() },
    { ...account, roles: [{ role: 'teacher', halaqaId: null }] },
    { ...account, roles: [{ role: 'mosque_admin', halaqaId: randomUUID() }] },
    { ...account, roles: [{ role: 'super_admin', halaqaId: null }] },
    { ...account, revision: 0 },
  ]) {
    const result = await adapter({ data: item })({
      ...args,
      operation: 'account.get',
      data: { mosqueId, subjectId },
    });
    assert.equal(result.code, 'unconfirmed');
  }
  for (const page of [
    { items: [account, account], nextCursor: null },
    { items: [account], nextCursor: 'bad' },
    { items: [{ ...account, mosqueId: randomUUID() }], nextCursor: null },
  ]) {
    assert.equal(
      (
        await adapter({ data: page })({
          ...args,
          operation: 'account.list',
          data: { mosqueId, limit: 1 },
        })
      ).code,
      'unconfirmed',
    );
  }
});

test('provisioning passes only durable request ownership and rechecks the caller after delivery', async () => {
  let calls = 0;
  const run = createAccountOperations({
    makeClient: () => ({
      rpc: async () => ({
        data: invitation(++calls === 1 ? 'pending' : 'delivered'),
      }),
    }),
    async provisionInvite(...input) {
      assert.deepEqual(input, [requestId]);
      return { kind: 'ok' };
    },
  });
  assert.deepEqual(await run(args), {
    kind: 'ok',
    data: invitation('delivered'),
  });
  assert.equal(calls, 2);
});

test('delivered and eligible retries never send a second provider invitation', async () => {
  for (const status of ['delivered', 'activated', 'eligible']) {
    const data = invitation(status);
    assert.deepEqual(await adapter({ data })(args), { kind: 'ok', data });
  }
});

test('provisioning cannot cross scope, redirect the recipient or confirm a different request', async () => {
  for (const data of [
    { ...invitation(), mosqueId: randomUUID() },
    { ...invitation(), requestId: randomUUID() },
    {
      ...invitation(),
      invitation: { email: 'other@example.test', status: 'pending' },
    },
    { ...invitation(), invitation: { email, status: 'sending' } },
    { ...invitation(), invitation: { email, status: 'pending', subjectId } },
    { ...invitation(), invitation: { email, status: 'delivered', subjectId } },
  ])
    assert.equal((await adapter({ data })(args)).code, 'unconfirmed');
  assert.equal(
    (await adapter({ data: invitation('expired') })(args)).code,
    'conflict',
  );
});

test('lost authority after provider delivery does not confirm success', async () => {
  let calls = 0;
  const run = createAccountOperations({
    makeClient: () => ({
      rpc: async () =>
        ++calls === 1 ? { data: invitation() } : { error: { code: '42501' } },
    }),
    provisionInvite: async () => ({ kind: 'ok' }),
  });
  assert.deepEqual(await run(args), { kind: 'error', code: 'forbidden' });
});

test('uncertain provider and database outcomes remain unconfirmed with no leaked exception', async () => {
  const run = createAccountOperations({
    makeClient: () => ({
      rpc: async () => {
        throw Error('private detail');
      },
    }),
  });
  assert.deepEqual(await run(args), { kind: 'error', code: 'unconfirmed' });
  assert.deepEqual(
    await run({
      ...args,
      operation: 'account.get',
      data: { mosqueId, subjectId },
    }),
    { kind: 'error', code: 'unavailable' },
  );
  for (const [code, expected] of [
    ['42501', 'forbidden'],
    ['40001', 'conflict'],
    ['23505', 'conflict'],
    ['22023', 'invalid'],
    ['P0002', 'missing'],
  ])
    assert.equal(
      (await adapter({ error: { code, message: 'private detail' } })(args))
        .code,
      expected,
    );
  const uncertain = adapter({ data: invitation() }, async () => ({
    kind: 'error',
    code: 'unconfirmed',
  }));
  assert.equal((await uncertain(args)).code, 'unconfirmed');
});

test('account transitions require exact subject and mutation acknowledgement', async () => {
  const input = {
    ...args,
    operation: 'account.transition',
    data: {
      mosqueId,
      subjectId,
      requestId,
      expectedRevision: 1,
      reason: 'Synthetic suspension',
      status: 'suspended',
    },
  };
  const data = { ...account, status: 'suspended', revision: 2, requestId };
  assert.deepEqual(await adapter({ data })(input), { kind: 'ok', data });
  assert.equal(
    (await adapter({ data: { ...data, requestId: randomUUID() } })(input)).code,
    'unconfirmed',
  );
});

test('personal edits accept only bounded details and cannot submit identity or role changes', async () => {
  const input = {
    ...args,
    operation: 'account.editPersonal',
    data: {
      mosqueId,
      requestId,
      expectedRevision: 1,
      reason: 'Personal edit',
      fullName: 'Synthetic',
      preferredLanguage: 'ar',
    },
  };
  const data = { ...account, requestId, revision: 2 };
  assert.deepEqual(await adapter({ data })(input), { kind: 'ok', data });
  for (const patch of [
    { subjectId },
    { role: 'mosque_admin' },
    { email: 'change@example.test' },
    { preferredLanguage: 'invalid' },
    { fullName: '' },
  ]) {
    const run = createAccountOperations({ makeClient: assert.fail });
    assert.equal(
      (await run({ ...input, data: { ...input.data, ...patch } })).code,
      'invalid',
    );
  }
});
