import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdentityController } from '../src/lib/auth/controller.ts';
import {
  createSecureSessionStorage,
  NATIVE_SESSION_KEY,
} from '../src/lib/auth/secure-storage.ts';
import { createSdkTransport } from '../src/lib/auth/sdk-transport.ts';
import { getNativeIdentityController } from '../src/lib/auth/native-session.web.ts';

const userId = '11111111-1111-4111-8111-111111111111';
const verified = { kind: 'verified', userId };
const signedOut = { kind: 'signed-out' };
const base = {
  restore: async () => signedOut,
  signIn: async () => verified,
  signOut: async () => true,
};

test('initial denial, restoration, normalized sign-in and token-free identity', async () => {
  let called = 0;
  const c = createIdentityController({
    ...base,
    signIn: async (email, password) => {
      called++;
      assert.equal(email, 'test@example.com');
      assert.equal(password, ' p ');
      return { ...verified, token: 'not-public', role: 'admin' };
    },
  });
  assert.equal(c.state().kind, 'blocked');
  assert.equal(await c.signIn('test@example.com', 'p'), false);
  assert.equal(await c.restore(), false);
  assert.equal(c.state().kind, 'signed-out');
  assert.equal(await c.signIn('bad', 'p'), false);
  assert.equal(await c.signIn(' Test@Example.COM ', ' p '), true);
  assert.deepEqual(c.state(), { kind: 'identity-verified', userId });
  assert(Object.isFrozen(c.state()));
  assert.equal(called, 1);
});

test('provider errors and invalid identity block subsequent operations until confirmed logout', async () => {
  for (const restore of [
    async () => ({ kind: 'verified', userId: 'invalid' }),
    async () => {
      throw Error('secret');
    },
  ]) {
    const c = createIdentityController({ ...base, restore });
    assert.equal(await c.restore(), false);
    assert.equal(c.state().kind, 'blocked');
    assert.equal(await c.restore(), false);
    assert.equal(await c.signOut(), true);
    assert.equal(c.state().kind, 'signed-out');
  }
});

test('logout denies immediately, waits for pending sign-in, prevents stale completion', async () => {
  let resolve;
  let count = 0;
  const c = createIdentityController({
    ...base,
    signIn: () =>
      new Promise((r) => {
        resolve = r;
      }),
    signOut: async () => {
      count++;
      return true;
    },
  });
  await c.restore();
  const p = c.signIn('test@example.com', 'p');
  const q = c.signOut();
  assert.equal(c.state().kind, 'blocked');
  assert.equal(c.signOut(), q);
  assert.equal(await c.restore(), false);
  resolve(verified);
  assert.equal(await p, false);
  assert.equal(await q, true);
  assert.equal(count, 1);
  assert.equal(c.state().kind, 'signed-out');
});

test('uncertain logout remains blocked', async () => {
  let attempts = 0;
  const c = createIdentityController({
    ...base,
    restore: async () => verified,
    signOut: async () => ++attempts > 1,
  });
  assert.equal(await c.restore(), true);
  assert.equal(await c.signOut(), false);
  assert.equal(await c.signOut(), false);
  assert.equal(attempts, 1);
  assert.equal(await c.restore(), false);
  assert.equal(await c.signIn('test@example.com', 'p'), false);
  assert.equal(c.state().kind, 'blocked');
});

function memory() {
  const map = new Map();
  return {
    map,
    port: {
      getItem: async (k) => map.get(k) ?? null,
      setItem: async (k, v) => {
        map.set(k, v);
      },
      removeItem: async (k) => {
        map.delete(k);
      },
    },
  };
}
test('encrypted port chunk roundtrip, replacement and full deletion', async () => {
  const m = memory(),
    s = createSecureSessionStorage(m.port),
    key = NATIVE_SESSION_KEY;
  const value = 'مرحبا🙂'.repeat(500);
  assert.equal(await s.getItem(key), null);
  await s.setItem(key, value);
  assert.equal(await s.getItem(key), value);
  await s.setItem(key, 'replacement');
  assert.equal(m.map.size, 2);
  assert.equal(await s.getItem(key), 'replacement');
  await s.removeItem(key);
  assert.equal(m.map.size, 0);
});

test('corruption fails closed; no plaintext fallback', async () => {
  const m = memory(),
    s = createSecureSessionStorage(m.port),
    key = NATIVE_SESSION_KEY;
  await s.setItem(key, 'a'.repeat(900));
  m.map.delete(key + '.part.1');
  await assert.rejects(s.getItem(key), /read failed/);
  await assert.rejects(s.setItem(key, 'replacement'), /unavailable/);
  await s.removeItem(key);
  assert.equal(m.map.size, 0);
});

test('partial write never commits manifest; cleanup attempts every owned key', async () => {
  const m = memory(),
    key = NATIVE_SESSION_KEY;
  const s = createSecureSessionStorage({
    ...m.port,
    setItem: async (k, v) => {
      if (k.endsWith('.part.1')) throw Error('private');
      await m.port.setItem(k, v);
    },
  });
  await assert.rejects(s.setItem(key, 'a'.repeat(900)), /write failed/);
  assert.equal(m.map.size, 0);
  assert.equal(await createSecureSessionStorage(m.port).getItem(key), null);
  await assert.rejects(s.getItem('unknown'), /Unknown/);
});

test('oversize and delete failure cannot certify storage cleanup', async () => {
  const m = memory(),
    key = NATIVE_SESSION_KEY;
  const s = createSecureSessionStorage(m.port);
  await assert.rejects(s.setItem(key, 'x'.repeat(12801)), /size rejected/);
  assert.equal(m.map.size, 0);
  const bad = createSecureSessionStorage({
    ...m.port,
    removeItem: async (k) => {
      if (k.endsWith('.manifest')) throw Error('private');
      await m.port.removeItem(k);
    },
  });
  await assert.rejects(bad.removeItem(key), /unconfirmed/);
  await assert.rejects(bad.getItem(key), /unavailable/);
});

test('SDK transport verifies remote identity, rejects anonymous/mismatch and clears on logout', async () => {
  let remote = { id: userId, is_anonymous: false },
    cleared = 0;
  const session = { user: { id: userId }, access_token: 'fake' };
  const auth = {
    signInWithPassword: async () => ({ data: { session }, error: null }),
    getSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user: remote }, error: null }),
    signOut: async (o) => {
      assert.deepEqual(o, { scope: 'local' });
      return { error: null };
    },
  };
  const t = createSdkTransport(auth, async () => {
    cleared++;
  });
  assert.deepEqual(await t.restore(), verified);
  assert.deepEqual(await t.signIn('test@example.com', 'p'), verified);
  remote = { id: 'other', is_anonymous: false };
  assert.deepEqual(await t.restore(), { kind: 'unavailable' });
  remote = { id: userId, is_anonymous: true };
  assert.deepEqual(await t.restore(), { kind: 'unavailable' });
  assert.equal(await t.signOut(), true);
  assert.equal(cleared, 1);
  const failed = createSdkTransport(
    { ...auth, signOut: async () => ({ error: 'private' }) },
    async () => {
      cleared++;
    },
  );
  assert.equal(await failed.signOut(), false);
  assert.equal(cleared, 2);
});

test('web binding stays disabled', () =>
  assert.equal(getNativeIdentityController(), null));

test('definitive invalid credentials allow a new attempt; ambiguous login never certifies remote revocation', async () => {
  let cleanups = 0;
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    signOut: async () => ({ error: null }),
    signInWithPassword: async () => ({
      data: { session: null },
      error: { code: 'invalid_credentials' },
    }),
  };
  const clear = async () => { cleanups++; };
  const definitive = createIdentityController(createSdkTransport(auth, clear));
  await definitive.restore();
  assert.equal(await definitive.signIn('test@example.com', 'p'), false);
  assert.equal(definitive.state().kind, 'signed-out');
  const ambiguous = createIdentityController(createSdkTransport({
    ...auth,
    signInWithPassword: async () => { throw Error('lost response'); },
  }, clear));
  await ambiguous.restore();
  assert.equal(await ambiguous.signIn('test@example.com', 'p'), false);
  assert.equal(ambiguous.state().kind, 'blocked');
  assert.equal(await ambiguous.signOut(), false);
  assert.equal(ambiguous.state().kind, 'blocked');
  assert.equal(cleanups, 1);
});
