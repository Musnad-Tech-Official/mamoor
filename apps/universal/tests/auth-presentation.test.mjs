/* global Response:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import ts from 'typescript';
import {
  createWebAuthActions,
  createWebIdentityTransport,
} from '../src/lib/auth/web-transport.ts';
import { createIdentityLifecycle } from '../src/lib/auth/lifecycle.ts';
import { createIdentityController } from '../src/lib/auth/controller.ts';

const origin = 'https://example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const signedOut = { kind: 'signed-out' };
const verified = { kind: 'identity-verified', userId };
const providerIdentity = { kind: 'verified', userId };
const base = {
  restore: async () => signedOut,
  signIn: async () => providerIdentity,
  signOut: async () => true,
};
function response(url, value, overrides = {}) {
  const reply = new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, private',
      ...overrides,
    },
  });
  Object.defineProperty(reply, 'url', { value: url });
  return reply;
}

test('web transport uses same-origin cookies and strict token-free results', async () => {
  const seen = [];
  const port = createWebIdentityTransport(origin, async (url, options) => {
    seen.push({ url, options });
    return response(url, url.endsWith('sign-out') ? signedOut : verified);
  });
  assert.deepEqual(await port.signIn('a@b.test', 'secret'), providerIdentity);
  assert.deepEqual(await port.restore(), providerIdentity);
  assert.equal(await port.signOut(), true);
  for (const { url, options } of seen) {
    assert.match(url, /^https:\/\/example\.test\/auth\//);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers['x-mamoor-auth'], '1');
    assert.equal(Object.hasOwn(options.headers, 'authorization'), false);
  }
  assert.throws(() =>
    createWebIdentityTransport('http://example.test', () => {}),
  );
});

test('browser port rejects tokens, bad identity, missing no-store and wrong origin', async () => {
  for (const value of [
    { ...verified, access_token: 'never-accept' },
    { kind: 'identity-verified', userId: 'bad' },
    { kind: 'signed-out', data: 'x'.repeat(1100) },
  ]) {
    const port = createWebIdentityTransport(origin, async (url) =>
      response(url, value),
    );
    assert.deepEqual(await port.restore(), { kind: 'unavailable' });
  }
  const cache = createWebIdentityTransport(origin, async (url) =>
    response(url, verified, { 'cache-control': 'public' }),
  );
  assert.deepEqual(await cache.restore(), { kind: 'unavailable' });
  const redirected = createWebIdentityTransport(origin, async () =>
    response('https://other.test/auth/restore', verified),
  );
  assert.deepEqual(await redirected.restore(), { kind: 'unavailable' });
  const out = createWebIdentityTransport(origin, async (url) =>
    response(url, verified),
  );
  assert.equal(await out.signOut(), false);
});

test('foreground revalidation and background denial suppress stale identity', async () => {
  let resolve;
  let restores = 0;
  const controller = createIdentityController({
    ...base,
    restore: () => {
      restores++;
      return restores === 1
        ? new Promise((r) => (resolve = r))
        : Promise.resolve(signedOut);
    },
  });
  const states = [];
  const ui = createIdentityLifecycle(controller, (state) => states.push(state));
  const first = ui.foreground();
  await Promise.resolve();
  ui.background();
  assert.equal(ui.state().kind, 'blocked');
  const second = ui.foreground();
  resolve(providerIdentity);
  assert.equal(await first, false);
  await second;
  assert.equal(ui.state().kind, 'signed-out');
  assert.equal(
    states.some((state) => state.kind === 'identity-verified'),
    false,
  );
});

test('queued logout is never skipped and disposed screens publish no stale results', async () => {
  let release;
  let logout = 0;
  const controller = createIdentityController({
    ...base,
    signIn: () => new Promise((resolve) => (release = resolve)),
    signOut: async () => {
      logout++;
      return true;
    },
  });
  const states = [];
  const ui = createIdentityLifecycle(controller, (state) => states.push(state));
  await ui.foreground();
  const login = ui.signIn('a@b.test', 'password');
  await Promise.resolve();
  const out = ui.signOut();
  assert.equal(ui.state().kind, 'blocked');
  ui.background();
  const before = states.length;
  ui.dispose();
  release(providerIdentity);
  await login;
  await out;
  assert.equal(logout, 1);
  assert.equal(states.length, before);
  assert.equal(ui.state().kind, 'blocked');
});

test('external session work is serialized with logout and cannot republish stale identity', async () => {
  let release;
  const events = [];
  const controller = createIdentityController({
    ...base,
    restore: async () => providerIdentity,
    signOut: async () => {
      events.push('logout');
      return true;
    },
  });
  const ui = createIdentityLifecycle(controller, () => {});
  await ui.foreground();
  const action = ui.runTask('identity-verified', async () => {
    events.push('action-start');
    await new Promise((resolve) => (release = resolve));
    events.push('action-end');
    return true;
  });
  await Promise.resolve();
  const logout = ui.signOut();
  assert.equal(ui.state().kind, 'blocked');
  release();
  assert.equal(await action, false);
  assert.equal(await logout, true);
  assert.deepEqual(events, ['action-start', 'action-end', 'logout']);
  assert.equal(ui.state().kind, 'signed-out');
});

test('web account actions accept only route-specific token-free results', async () => {
  const factorId = '22222222-2222-4222-8222-222222222222';
  const replies = {
    'recovery/request': { kind: 'request-accepted' },
    'activation/consume': { kind: 'password-updated' },
    'recovery/consume': { kind: 'password-updated' },
    'mfa/status': {
      kind: 'mfa-status',
      level: 'aal1',
      nextLevel: 'aal2',
      factorIds: [factorId],
    },
    'mfa/enroll': { kind: 'mfa-enrollment', factorId, secret: 'A'.repeat(32) },
    'mfa/verify': { kind: 'mfa-verified', level: 'aal2' },
  };
  const seen = [];
  const actions = createWebAuthActions(origin, async (url, options) => {
    const path = url.slice((origin + '/auth/').length);
    seen.push(path);
    assert.equal(options.credentials, 'same-origin');
    assert.equal(options.headers['x-mamoor-auth'], '1');
    assert.equal(Object.hasOwn(options.headers, 'authorization'), false);
    return response(url, replies[path]);
  });
  assert.equal(await actions.requestRecovery('a@b.test'), true);
  assert.equal(await actions.activate('synthetic', 'password'), true);
  assert.equal(await actions.resetPassword('synthetic', 'password'), true);
  assert.deepEqual(await actions.inspectMfa(), {
    level: 'aal1',
    nextLevel: 'aal2',
    factorIds: [factorId],
  });
  assert.deepEqual(await actions.enrollMfa(), {
    factorId,
    secret: 'A'.repeat(32),
  });
  assert.equal(await actions.verifyMfa('bad', '123456'), false);
  assert.equal(await actions.verifyMfa(factorId, 'bad'), false);
  assert.equal(await actions.verifyMfa(factorId, '123456'), true);
  assert.deepEqual(seen, Object.keys(replies));
  const poisoned = createWebAuthActions(origin, async (url) =>
    response(url, { kind: 'password-updated', access_token: 'reject' }),
  );
  assert.equal(await poisoned.activate('synthetic', 'password'), false);
  const leaked = createWebAuthActions(origin, async (url) =>
    response(url, { ...replies['mfa/status'], secret: 'reject' }),
  );
  assert.equal(await leaked.inspectMfa(), null);
});

test('native UI selector contract targets controls independently of locale', () => {
  const source = ts.createSourceFile(
    'AuthScreen.tsx',
    readFileSync(
      new URL('../src/components/auth/AuthScreen.tsx', import.meta.url),
      'utf8',
    ),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const actual = { action: [], field: [], direct: [] };
  const targets = [];
  const masked = [];
  let ordinal = false;
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      ['action', 'field'].includes(node.expression.text)
    ) {
      const kind = node.expression.text;
      const id = node.arguments[0];
      if (ts.isStringLiteral(id)) {
        actual[kind].push(id.text);
        if (
          kind === 'field' &&
          node.arguments[4]?.kind === ts.SyntaxKind.TrueKeyword
        ) {
          masked.push(id.text);
        }
      } else {
        assert.equal(kind, 'action');
        assert.equal(id.getText(source), '`auth-factor-${index + 1}`');
        ordinal = true;
      }
    }
    if (ts.isJsxAttribute(node) && node.name.getText(source) === 'testID') {
      const tag = node.parent.parent.tagName.getText(source);
      const value = node.initializer;
      if (ts.isStringLiteral(value)) {
        actual.direct.push(value.text + ':' + tag);
      } else {
        assert.equal(value.getText(source), '{testID}');
        targets.push(tag);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.deepEqual(actual.action.sort(), [
    'auth-activate',
    'auth-back',
    'auth-contexts',
    'auth-contexts-back',
    'auth-enroll',
    'auth-factors',
    'auth-forgot',
    'auth-logout',
    'auth-logout',
    'auth-mfa',
    'auth-recheck',
    'auth-reset',
    'auth-submit',
  ]);
  assert.deepEqual(actual.field.sort(), [
    'auth-code',
    'auth-email',
    'auth-new-password',
    'auth-password',
    'auth-token',
  ]);
  assert.deepEqual(actual.direct.sort(), [
    'auth-blocked:Text',
    'auth-heading:Text',
    'auth-language:Pressable',
    'auth-message:Text',
    'auth-no-access:Text',
    'auth-setup-key:Text',
    'auth-setup:Text',
    'auth-verified:Text',
  ]);
  assert.deepEqual(targets.sort(), ['Pressable', 'TextInput']);
  assert.deepEqual(masked.sort(), [
    'auth-code',
    'auth-new-password',
    'auth-password',
    'auth-token',
  ]);
  assert.equal(ordinal, true);
});
