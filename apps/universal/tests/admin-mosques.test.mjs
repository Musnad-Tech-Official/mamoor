import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  createMosqueClient,
  isInviteEmail,
  isMosqueTimeZone,
  lifecycleChoices,
  mosquePageSize,
  newMosqueRequestId,
} from '../src/lib/admin/mosques.ts';

const platform = {
  id: randomUUID(),
  role: 'super_admin',
  mosqueId: null,
  halaqaId: null,
};
const mosqueId = randomUUID();
const local = { ...platform, id: randomUUID(), role: 'mosque_admin', mosqueId };
const summary = {
  mosqueId,
  name: 'Sample Mosque',
  city: 'Riyadh',
  country: 'Saudi Arabia',
  timeZone: 'Asia/Riyadh',
  status: 'pending',
  revision: 1,
  hasActiveAdmin: false,
};
const detail = {
  ...summary,
  history: [
    {
      from: null,
      to: 'pending',
      at: '2026-01-01T00:00:00Z',
      reason: null,
      revision: 1,
    },
  ],
  invitation: null,
};

test('uses projected cursor pages and a role-bound detail/settings operation', async () => {
  const calls = [];
  const authorized = createMosqueClient(platform, async (request) => {
    calls.push(request);
    return { kind: 'ok', data: { items: [summary], nextCursor: mosqueId } };
  });
  const filter = { search: 'Sample', city: 'Riyadh', status: 'pending' };
  assert.deepEqual(await authorized.list(filter, null), {
    kind: 'ok',
    data: { items: [summary], nextCursor: mosqueId },
  });
  assert.deepEqual(calls, [
    {
      version: 1,
      contextId: platform.id,
      operation: 'mosque.list',
      data: { ...filter, limit: mosquePageSize },
    },
  ]);
  assert.deepEqual(await authorized.list(filter, mosqueId), {
    kind: 'error',
    code: 'unconfirmed',
  });

  const scoped = createMosqueClient(local, async (request) => {
    assert.equal(request.contextId, local.id);
    assert.equal(request.operation, 'mosque.settings');
    assert.deepEqual(request.data, { mosqueId });
    return {
      kind: 'ok',
      data: { ...detail, invitation: { email: 'only-platform@example.test' } },
    };
  });
  assert.deepEqual(await scoped.get(randomUUID()), {
    kind: 'error',
    code: 'forbidden',
  });
  assert.deepEqual(await scoped.list({}, null), {
    kind: 'error',
    code: 'forbidden',
  });
  assert.deepEqual(await scoped.get(mosqueId, true), {
    kind: 'ok',
    data: detail,
  });
  assert.deepEqual(
    await scoped.mutate(
      {
        operation: 'mosque.transition',
        data: {
          mosqueId,
          expectedRevision: 1,
          status: 'active',
          reason: 'Review complete',
        },
      },
      randomUUID(),
    ),
    { kind: 'error', code: 'forbidden' },
  );
});

test('requires matching mutation receipts and retains the supplied retry key', async () => {
  const seen = [];
  const requestId = newMosqueRequestId();
  const mutation = {
    operation: 'mosque.edit',
    data: { mosqueId, expectedRevision: 1, name: 'Updated Mosque' },
  };
  const updated = { ...detail, name: mutation.data.name, revision: 2 };
  const client = createMosqueClient(platform, async (request) => {
    seen.push(request);
    if (seen.length === 1) throw new Error('lost delivery');
    const receipt = seen.length === 2 ? randomUUID() : requestId;
    return { kind: 'ok', data: { ...updated, requestId: receipt } };
  });
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await client.mutate(mutation, requestId), {
      kind: 'error',
      code: 'unconfirmed',
    });
  }
  assert.deepEqual(await client.mutate(mutation, requestId), {
    kind: 'ok',
    data: updated,
  });
  assert.deepEqual(
    seen.map(({ data }) => data),
    Array(3).fill({ ...mutation.data, requestId }),
  );
});

test('only accepts assignment candidates for projected eligible or activated invite status', async () => {
  const subjectId = randomUUID();
  const invitation = { email: 'candidate@example.test', subjectId };
  let response;
  const client = createMosqueClient(platform, async () => ({
    kind: 'ok',
    data: response,
  }));
  response = { ...detail, invitation: { ...invitation, status: 'delivered' } };
  assert.deepEqual(await client.get(mosqueId), {
    kind: 'ok',
    data: {
      ...detail,
      invitation: { email: invitation.email, status: 'delivered' },
    },
  });
  response = { ...detail, invitation: { ...invitation, status: 'activated' } };
  assert.deepEqual(await client.get(mosqueId), { kind: 'ok', data: response });
  response = {
    ...detail,
    invitation: { email: invitation.email, status: 'eligible' },
  };
  assert.deepEqual(await client.get(mosqueId), {
    kind: 'error',
    code: 'unconfirmed',
  });
});

test('validates zones, email and supported lifecycle targets', () => {
  assert.ok(isMosqueTimeZone('Asia/Riyadh'));
  assert.ok(isMosqueTimeZone('UTC'));
  assert.ok(!isMosqueTimeZone('right/UTC'));
  assert.ok(!isMosqueTimeZone('Neverland/Unknown'));
  assert.ok(isInviteEmail('example@example.test'));
  assert.ok(!isInviteEmail('candidate@@example.test'));
  assert.deepEqual(lifecycleChoices('pending'), ['active', 'archived']);
  assert.deepEqual(lifecycleChoices('active'), ['suspended', 'archived']);
  assert.deepEqual(lifecycleChoices('suspended'), ['active', 'archived']);
  assert.deepEqual(lifecycleChoices('archived'), ['active']);
});
