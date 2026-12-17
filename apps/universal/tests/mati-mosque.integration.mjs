/* global fetch:readonly, AbortSignal:readonly */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseAuthCallback } from '../src/lib/auth/callback.ts';
import { totp } from './mati-totp.mjs';

async function mail(path) {
  const response = await fetch('http://127.0.0.1:54324' + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  assert(response.ok);
  return response.json();
}

export async function findInvitation(email, origin) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const list = await mail('/api/v1/messages?limit=50');
    assert(Array.isArray(list.messages));
    for (const { ID, To } of list.messages) {
      if (!To?.some(({ Address }) => Address === email)) continue;
      assert.match(ID, /^[A-Za-z0-9_-]{8,128}$/);
      const message = await mail('/api/v1/message/' + ID);
      assert(message.To?.some(({ Address }) => Address === email));
      const html = message.HTML ?? '';
      assert.equal(typeof html, 'string');
      assert(html.length < 65536);
      for (const link of html.matchAll(/href=["']([^"']+)["']/g)) {
        const callback = parseAuthCallback(
          link[1].replaceAll('&amp;', '&'),
          origin,
        );
        if (callback?.purpose === 'invite') return callback.tokenHash;
      }
    }
    await delay(500);
  }
  throw new Error('First administrator invitation was not delivered');
}

/**
 * Start with only one fixture: the platform Super Admin. The callers provide
 * the disposable application HTTP port and a read-only fixture snapshot.
 */
export async function verifyFirstMosque({
  send,
  origin,
  platform,
  snapshot,
  address,
  native,
  verifyScopedAdministration,
}) {
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const reason = 'Synthetic first mosque';
  const start = await snapshot(address);
  assert.deepEqual(start, { mosques: 0, locals: 0, grants: 0, user: null });

  async function body(path, payload, { cookie, status = 200 } = {}) {
    const response = await send(path, payload, cookie);
    assert.equal(response.status, status);
    return response.json();
  }

  async function signIn(email, password) {
    const response = await send('/auth/sign-in', { email, password });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).kind, 'identity-verified');
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.match(cookie, /^__Host-mamoor-session=[0-9a-f]{64}$/);
    return cookie;
  }

  async function assure(cookie) {
    const factor = await body('/auth/mfa/enroll', {}, { cookie });
    assert.equal(factor.kind, 'mfa-enrollment');
    const verified = await body(
      '/auth/mfa/verify',
      { factorId: factor.factorId, code: totp(factor.secret) },
      { cookie },
    );
    assert.equal(verified.level, 'aal2');
  }

  const platformCookie = await signIn(platform.email, platform.password);
  const request = (operation, data, contextId = platform.contextId) => ({
    version: 1,
    operation,
    contextId,
    data,
  });
  const invoke = (operation, data, status = 200) =>
    body('/admin/v1/operation', request(operation, data), {
      cookie: platformCookie,
      status,
    });
  const draft = {
    name: 'Synthetic first mosque',
    country: 'Yemen',
    city: 'Aden',
    timeZone: 'Asia/Aden',
    expectedRevision: 0,
    requestId: randomUUID(),
  };
  assert.equal((await invoke('mosque.create', draft, 403)).kind, 'error');
  await assure(platformCookie);
  const created = await invoke('mosque.create', draft);
  assert.equal(created.kind, 'ok');
  assert.equal(created.data.status, 'pending');
  const mosqueId = created.data.mosqueId;
  const transition = (expectedRevision) => ({
    mosqueId,
    expectedRevision,
    requestId: randomUUID(),
    reason,
    status: 'active',
  });
  assert.equal(
    (await invoke('mosque.transition', transition(created.data.revision), 409))
      .kind,
    'error',
  );

  const invitation = {
    mosqueId,
    email: address,
    expectedRevision: created.data.revision,
    requestId: randomUUID(),
    reason,
  };
  const sent = await invoke('mosque.inviteFirstAdmin', invitation);
  assert.equal(sent.kind, 'ok');
  const tokenHash = await findInvitation(address, origin);
  assert.deepEqual(
    await body('/auth/activation/consume', { tokenHash, password }),
    { kind: 'password-updated' },
  );
  const premature = await signIn(address, password);
  const beforeAssignment = await body(
    '/auth/contexts',
    {},
    {
      cookie: premature,
    },
  );
  assert.deepEqual(beforeAssignment.contexts, []);
  await body('/auth/sign-out', {}, { cookie: premature });
  assert.notEqual(
    (
      await body(
        '/auth/activation/consume',
        { tokenHash, password },
        {
          status: 503,
        },
      )
    ).kind,
    'password-updated',
  );

  const pending = await invoke('mosque.get', { mosqueId });
  assert.equal(pending.data.status, 'pending');
  const subjectId = pending.data.invitation.subjectId;
  assert(subjectId);
  const assigned = await invoke('mosque.assignAdmin', {
    mosqueId,
    subjectId,
    expectedRevision: pending.data.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.equal(assigned.kind, 'ok');
  const active = await invoke(
    'mosque.transition',
    transition(assigned.data.revision),
  );
  assert.equal(active.kind, 'ok');
  assert.equal(active.data.status, 'active');

  const mosqueAdmin = await signIn(address, password);
  await assure(mosqueAdmin);
  const { contexts } = await body(
    '/auth/contexts',
    {},
    { cookie: mosqueAdmin },
  );
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].mosqueId, mosqueId);
  assert.equal(contexts[0].role, 'mosque_admin');
  const allowed = await body(
    '/admin/v1/operation',
    request(
      'mosque.get',
      {
        mosqueId,
      },
      contexts[0].id,
    ),
    { cookie: mosqueAdmin },
  );
  assert.equal(allowed.kind, 'ok');
  const nativeRequest = request('mosque.get', { mosqueId }, contexts[0].id);
  const nativeSession = native(mosqueAdmin);
  const nativeAllowed = await nativeSession(nativeRequest);
  assert.equal(nativeAllowed.status, 200);
  assert.deepEqual(await nativeAllowed.json(), allowed);
  if (verifyScopedAdministration)
    await verifyScopedAdministration({
      mosqueId,
      mosqueAdmin,
      contextId: contexts[0].id,
      platformCookie,
      platformContextId: platform.contextId,
      request,
      body,
      nativeSession,
      address,
      signIn,
      assure,
    });
  await body('/auth/sign-out', {}, { cookie: mosqueAdmin });
  assert.equal((await nativeSession(nativeRequest)).status, 401);
  if (verifyScopedAdministration)
    assert.equal(
      (
        await nativeSession(
          request('account.list', { mosqueId }, contexts[0].id),
        )
      ).status,
      401,
    );
  await body('/auth/sign-out', {}, { cookie: platformCookie });
}
