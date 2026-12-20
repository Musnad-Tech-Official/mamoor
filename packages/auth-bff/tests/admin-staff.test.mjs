import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createStaffOperations } from '../src/admin/staff.mjs';

const mosqueId = randomUUID();
const subjectId = randomUUID();
const profileId = randomUUID();
const contextId = randomUUID();
const requestId = randomUUID();
const session = { access_token: 'synthetic-caller' };
const assignment = {
  assignmentId: randomUUID(),
  halaqaId: randomUUID(),
  role: 'teacher',
  effectiveStart: '2026-12-13T01:00:00+00:00',
  effectiveEnd: null,
  endedAt: null,
};
const profile = {
  joiningDate: '2026-01-01',
  notes: null,
  mosqueId,
  subjectId,
  profileId,
  type: 'teacher',
  name: 'Synthetic',
  status: 'active',
  revision: 1,
  assignments: [assignment],
};
const args = {
  session,
  contextId,
  operation: 'staff.get',
  data: { mosqueId, profileId },
};
const adapter = (reply) =>
  createStaffOperations({ makeClient: () => ({ rpc: async () => reply }) });

test('staff detail uses the current caller token and projects minimal profile and assignment history', async () => {
  const run = createStaffOperations({
    makeClient(token) {
      assert.equal(token, session.access_token);
      return {
        async rpc(name, body) {
          assert.equal(name, 'mamoor_staff_operation');
          assert.deepEqual(body, {
            context_id: contextId,
            operation: 'staff.get',
            data: args.data,
          });
          return {
            data: {
              ...profile,
              providerIdentity: 'private',
              assignments: [{ ...assignment, grantId: randomUUID() }],
            },
          };
        },
      };
    },
  });
  assert.deepEqual(await run(args), { kind: 'ok', data: profile });
});

test('staff requests validate fields, types, date ranges and bounded list requests', async () => {
  const run = createStaffOperations({ makeClient: assert.fail });
  assert.equal((await run({ ...args, session: null })).code, 'unauthorized');
  for (const input of [
    { ...args, operation: 'staff.delete' },
    { ...args, contextId: 'invalid' },
    { ...args, data: { ...args.data, actorId: subjectId } },
    {
      ...args,
      operation: 'staff.list',
      data: { mosqueId, type: 'super_admin' },
    },
    { ...args, operation: 'staff.list', data: { mosqueId, limit: 101 } },
    ...['invalid', '2026-12-12T01:00:00Z'].map((effectiveEnd) => ({
      ...args,
      operation: 'staff.assign',
      data: {
        ...args.data,
        requestId,
        expectedRevision: 1,
        halaqaId: assignment.halaqaId,
        role: 'teacher',
        effectiveStart: assignment.effectiveStart,
        effectiveEnd,
        reason: 'Synthetic',
      },
    })),
  ])
    assert.equal((await run(input)).code, 'invalid');
});

test('staff replies cannot confirm another tenant, profile, role or malformed assignment', async () => {
  for (const data of [
    { ...profile, mosqueId: randomUUID() },
    { ...profile, profileId: randomUUID() },
    { ...profile, type: 'super_admin' },
    { ...profile, revision: 0 },
    { ...profile, assignments: [{ ...assignment, effectiveStart: 'invalid' }] },
    { ...profile, assignments: [{ ...assignment, role: 'mosque_admin' }] },
    { ...profile, assignments: [{ ...assignment, role: 'supervisor' }] },
  ])
    assert.equal((await adapter({ data })(args)).code, 'unconfirmed');
});

test('create, transition, assignment and withdrawal require the exact mutation acknowledgement', async () => {
  const base = { mosqueId, profileId, requestId, expectedRevision: 1 };
  for (const [operation, data] of [
    [
      'staff.create',
      {
        mosqueId,
        subjectId,
        requestId,
        expectedRevision: 0,
        type: 'teacher',
        name: 'Synthetic',
      },
    ],
    ['staff.edit', { ...base, name: 'Renamed' }],
    ['staff.transition', { ...base, status: 'suspended', reason: 'Synthetic' }],
    [
      'staff.assign',
      {
        ...base,
        halaqaId: assignment.halaqaId,
        role: 'teacher',
        effectiveStart: assignment.effectiveStart,
        reason: 'Synthetic',
      },
    ],
    [
      'staff.endAssignment',
      { ...base, assignmentId: assignment.assignmentId, reason: 'Synthetic' },
    ],
  ]) {
    const input = { ...args, operation, data };
    assert.equal(
      (await adapter({ data: { ...profile, requestId } })(input)).kind,
      'ok',
    );
    assert.equal(
      (await adapter({ data: { ...profile, requestId: randomUUID() } })(input))
        .code,
      'unconfirmed',
    );
  }
  assert.equal(
    (
      await adapter({
        data: { ...profile, requestId, subjectId: randomUUID() },
      })({
        ...args,
        operation: 'staff.create',
        data: {
          mosqueId,
          subjectId,
          requestId,
          expectedRevision: 0,
          type: 'teacher',
          name: 'Synthetic',
        },
      })
    ).code,
    'unconfirmed',
  );
});

test('staff list projects stable cursor and rejects a mixed-scope page', async () => {
  const input = {
    ...args,
    operation: 'staff.list',
    data: { mosqueId, limit: 1 },
  };
  assert.deepEqual(
    await adapter({ data: { items: [profile], nextCursor: profileId } })(input),
    {
      kind: 'ok',
      data: { items: [profile], nextCursor: profileId },
    },
  );
  for (const items of [
    [profile, profile],
    [{ ...profile, mosqueId: randomUUID() }],
  ])
    assert.equal(
      (await adapter({ data: { items, nextCursor: null } })(input)).code,
      'unconfirmed',
    );
});

test('SQL denial and uncertain writes remain safe errors without provider details', async () => {
  for (const [code, expected] of [
    ['42501', 'forbidden'],
    ['23505', 'conflict'],
    ['40001', 'conflict'],
  ])
    assert.deepEqual(
      await adapter({ error: { code, message: 'private detail' } })(args),
      { kind: 'error', code: expected },
    );
  const run = createStaffOperations({
    makeClient() {
      throw Error('private detail');
    },
  });
  assert.equal((await run(args)).code, 'unavailable');
  assert.equal(
    (
      await run({
        ...args,
        operation: 'staff.edit',
        data: {
          ...args.data,
          requestId,
          expectedRevision: 1,
          name: 'Synthetic',
        },
      })
    ).code,
    'unconfirmed',
  );
});

test('assignment confirmation requires the requested role, scope and effective period', async () => {
  const input = {
    ...args,
    operation: 'staff.assign',
    data: {
      ...args.data,
      requestId,
      expectedRevision: 1,
      halaqaId: assignment.halaqaId,
      role: 'teacher',
      effectiveStart: assignment.effectiveStart,
      reason: 'Synthetic',
    },
  };
  for (const patch of [
    { halaqaId: randomUUID() },
    { effectiveStart: '2026-12-14T00:00:00Z' },
    { effectiveEnd: '2027-01-01T00:00:00Z' },
    { endedAt: '2026-12-14T00:00:00Z' },
  ]) {
    const data = {
      ...profile,
      requestId,
      assignments: [{ ...assignment, ...patch }],
    };
    assert.equal((await adapter({ data })(input)).code, 'unconfirmed');
  }
});
