/* global Buffer:readonly, Response:readonly, Request:readonly, structuredClone:readonly */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { createBroker, createGitHubVerifier } from './hosted-broker.mjs';

const t = 1800000000;
const policy = {
  repository: 'example/mamoor-test',
  repositoryId: '123',
  ownerId: '456',
  ref: 'refs/heads/test',
  workflowPath: '.github/workflows/trusted.yml',
  workflowSha: 'a'.repeat(40),
  audience: 'urn:mamoor:mati:hosted:qualification',
};
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'test',
  alg: 'RS256',
  use: 'sig',
};
const fixture = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: policy.audience,
  repository: policy.repository,
  repository_id: policy.repositoryId,
  repository_owner: 'example',
  repository_owner_id: policy.ownerId,
  ref: policy.ref,
  ref_type: 'branch',
  event_name: 'push',
  runner_environment: 'github-hosted',
  workflow_ref:
    policy.repository + '/' + policy.workflowPath + '@' + policy.ref,
  workflow_sha: policy.workflowSha,
  sha: policy.workflowSha,
  sub: 'repo:' + policy.repository + ':ref:' + policy.ref,
  run_id: '1234',
  run_attempt: '1',
  iat: t,
  nbf: t - 1,
  exp: t + 120,
  jti: 'fixture',
};
const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function mint(c = {}, h = { alg: 'RS256', kid: 'test' }) {
  const body = encode(h) + '.' + encode({ ...fixture, ...c });
  return (
    body +
    '.' +
    sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')
  );
}
const makeVerifier = (keys = [jwk]) =>
  createGitHubVerifier(policy, {
    clock: () => t,
    fetcher: async (url, opts) => {
      assert.equal(
        url,
        'https://token.actions.githubusercontent.com/.well-known/jwks',
      );
      assert.equal(opts.redirect, 'error');
      return Response.json({ keys });
    },
  });
test('signed immutable GitHub identity, no caller-supplied SHA', async () => {
  const v = makeVerifier();
  const id = await v(mint());
  assert.equal(id.runId, '1234');
  assert.equal(id.attempt, '1');
  assert.match(id.jtiHash, /^[0-9a-f]{64}$/);
  for (const c of [
    { aud: 'wrong' },
    { iss: 'https://wrong.invalid' },
    { repository_id: '999' },
    { repository_owner_id: '999' },
    { repository: 'wrong/repo' },
    { ref: 'refs/heads/main' },
    { event_name: 'pull_request' },
    { runner_environment: 'self-hosted' },
    { workflow_ref: 'wrong' },
    { workflow_sha: 'b'.repeat(40) },
    { sha: 'b'.repeat(40) },
    { sub: 'wrong' },
    { run_attempt: '0' },
    { exp: t },
    { nbf: t + 60 },
    { iat: t - 601 },
    { exp: t + 601 },
    { jti: '' },
  ])
    await assert.rejects(v(mint(c)));
  await assert.rejects(v(mint({}, { alg: 'none', kid: 'test' })));
  await assert.rejects(v(mint({}, { alg: 'RS256', kid: 'unknown' })));
  await assert.rejects(makeVerifier([jwk, jwk])(mint()));
  const parts = mint().split('.');
  parts[1] = encode({ ...fixture, jti: 'changed' });
  await assert.rejects(v(parts.join('.')));
  const source = { ...policy };
  const frozen = createGitHubVerifier(source, {
    clock: () => t,
    fetcher: async () => Response.json({ keys: [jwk] }),
  });
  source.workflowSha = 'b'.repeat(40);
  await assert.rejects(
    frozen(mint({ workflow_sha: source.workflowSha, sha: source.workflowSha })),
  );
});
function harness() {
  let row = null,
    user = null,
    sessions = 0;
  const used = new Set(),
    events = [];
  const flags = {
    expired: false,
    createFails: false,
    late: false,
    closeFails: false,
    revocationFails: false,
    stale: false,
    wrongOwner: false,
  };
  const current = (l) =>
    !!row &&
    l.id === row.id &&
    l.epoch === row.epoch &&
    row.state === 'cleaning' &&
    !flags.stale;
  const consume = (i) => {
    if (used.has(i.jtiHash)) return false;
    used.add(i.jtiHash);
    return true;
  };
  const snapshot = () => ({ ...row });
  const claim = () => {
    row.state = 'cleaning';
    row.epoch++;
    return snapshot();
  };
  const state = {
    reserve: async (i, id) => {
      if (!consume(i) || row) return null;
      row = {
        id,
        runId: i.runId,
        attempt: i.attempt,
        epoch: 0,
        state: 'reserved',
        userId: null,
      };
      return snapshot();
    },
    activate: async (l, id) => {
      if (row.state !== 'reserved' || row.id !== l.id || flags.expired)
        return false;
      row.userId = id;
      row.state = 'active';
      return true;
    },
    uncertain: async (l) => {
      if (row.id === l.id && row.state === 'reserved') row.state = 'uncertain';
    },
    claimForRun: async (i) => {
      if (
        !consume(i) ||
        !row ||
        row.runId !== i.runId ||
        row.attempt !== i.attempt ||
        !['active', 'uncertain'].includes(row.state)
      )
        return null;
      return claim();
    },
    claimExpired: async () =>
      flags.expired &&
      row &&
      ['active', 'uncertain', 'pending'].includes(row.state)
        ? claim()
        : null,
    isCurrent: async (l) => current(l),
    recordFound: async (l, id) => {
      if (!current(l) || row.userId) return null;
      row.userId = id;
      events.push('record');
      return snapshot();
    },
    defer: async (l) => {
      if (current(l)) row.state = 'pending';
    },
    close: async (l) => {
      if (!current(l) || flags.closeFails) return false;
      row.state = 'closed';
      return true;
    },
  };
  const auth = {
    create: async (input) => {
      events.push('create');
      assert.equal(input.email, 'mati-' + row.id + '@example.com');
      assert.equal(input.app_metadata.mati_lease, row.id);
      if (flags.createFails) throw Error('ambiguous');
      user = {
        id: randomUUID(),
        email: input.email,
        app_metadata: input.app_metadata,
      };
      sessions = 2;
      return structuredClone(user);
    },
    findExact: async () =>
      user
        ? flags.wrongOwner
          ? {
              ...user,
              app_metadata: { mati_lease: randomUUID(), mati_purpose: 'wrong' },
            }
          : structuredClone(user)
        : null,
    revokeAll: async (id, email, pw) => {
      assert.equal(id, user.id);
      assert.equal(email, user.email);
      assert.ok(pw.length > 32);
      events.push('revoke');
      if (flags.revocationFails) throw Error('failed');
      sessions = 0;
    },
    countSessions: async () => sessions,
    deleteOwned: async (l, id) => {
      assert.equal(user.id, id);
      assert.equal(l.id, user.app_metadata.mati_lease);
      assert.equal(sessions, 0);
      events.push('delete');
      user = null;
    },
  };
  const verifyIdentity = makeVerifier();
  const broker = createBroker({ verifyIdentity, state, auth });
  const call = (path, c = {}, token) =>
    broker.handle(
      new Request('https://broker.invalid' + path, {
        method: 'POST',
        headers: {
          Authorization:
            'Bearer ' + (token || mint({ jti: randomUUID(), ...c })),
        },
      }),
    );
  return {
    broker,
    call,
    flags,
    events,
    row: () => row,
    user: () => user,
    lateCreate: () => {
      user = {
        id: randomUUID(),
        email: 'mati-' + row.id + '@example.com',
        app_metadata: {
          mati_lease: row.id,
          mati_purpose: 'mamoor-mati-hosted-v1',
        },
      };
      sessions = 2;
    },
  };
}
test('issue, replay denial, one open lease, owner-only cleanup and tombstone', async () => {
  const h = harness(),
    token = mint({ jti: 'once' });
  const res = await h.call('/issue', {}, token);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const creds = await res.json();
  assert.match(creds.email, /^mati-[0-9a-f-]+@example\.com$/);
  assert.ok(creds.password.length > 32);
  assert.equal(creds.userId, h.user().id);
  assert.equal(await h.call('/issue', {}, token).then((r) => r.status), 409);
  assert.equal(
    await h.call('/issue', { run_id: '5678' }).then((r) => r.status),
    409,
  );
  assert.equal(
    await h.call('/cleanup', { run_id: '5678' }).then((r) => r.status),
    409,
  );
  assert.equal(
    await h.call('/cleanup', { run_attempt: '2' }).then((r) => r.status),
    409,
  );
  assert.equal(await h.call('/cleanup').then((r) => r.status), 200);
  assert.equal(h.user(), null);
  assert.equal(h.row().state, 'closed');
  assert.deepEqual(h.events, ['create', 'revoke', 'delete']);
  assert.equal(await h.call('/issue').then((r) => r.status), 409);
});
test('ambiguous create with absent account quarantines; delayed account is recovered', async () => {
  const h = harness();
  h.flags.createFails = true;
  assert.equal(await h.call('/issue').then((r) => r.status), 503);
  assert.equal(h.row().state, 'uncertain');
  h.flags.expired = true;
  assert.equal(await h.broker.reapOne(), 'pending');
  assert.equal(h.row().state, 'pending');
  assert.equal(
    await h.call('/issue', { run_id: '5678' }).then((r) => r.status),
    409,
  );
  h.lateCreate();
  assert.equal(await h.broker.reapOne(), 'cleaned');
  assert.equal(h.user(), null);
  assert.deepEqual(h.events, ['create', 'record', 'revoke', 'delete']);
  assert.equal(h.row().state, 'closed');
});
test('recovered identity survives failed close after deletion', async () => {
  const h = harness();
  h.flags.createFails = true;
  await h.call('/issue');
  h.lateCreate();
  h.flags.expired = true;
  h.flags.closeFails = true;
  assert.equal(await h.broker.reapOne(), 'pending');
  assert.equal(h.user(), null);
  assert.ok(h.row().userId);
  h.flags.closeFails = false;
  assert.equal(await h.broker.reapOne(), 'cleaned');
  assert.equal(h.row().state, 'closed');
});
test('wrong ownership and failed global revocation never delete account', async () => {
  const h = harness();
  await h.call('/issue');
  h.flags.wrongOwner = true;
  assert.equal(await h.call('/cleanup').then((r) => r.status), 503);
  assert.deepEqual(h.events, ['create']);
  h.flags.expired = true;
  h.flags.wrongOwner = false;
  h.flags.revocationFails = true;
  assert.equal(await h.broker.reapOne(), 'pending');
  assert.ok(h.user());
  assert.deepEqual(h.events, ['create', 'revoke']);
  h.flags.revocationFails = false;
  assert.equal(await h.broker.reapOne(), 'cleaned');
});
test('stale epoch cannot mutate provider; scheduler not exposed as HTTP route', async () => {
  const h = harness();
  await h.call('/issue');
  h.flags.stale = true;
  assert.equal(await h.call('/cleanup').then((r) => r.status), 503);
  assert.deepEqual(h.events, ['create']);
  assert.equal(await h.call('/reap').then((r) => r.status), 400);
  assert.equal(
    await h.call('/issue?email=other@example.com').then((r) => r.status),
    400,
  );
  assert.equal(
    await h.broker
      .handle(
        new Request('https://broker.invalid/issue', {
          method: 'POST',
          body: '{}',
        }),
      )
      .then((r) => r.status),
    400,
  );
  assert.equal(
    await h.broker
      .handle(new Request('https://broker.invalid/issue'))
      .then((r) => r.status),
    405,
  );
  assert.equal(await h.call('/issue', {}, 'wrong').then((r) => r.status), 401);
});
