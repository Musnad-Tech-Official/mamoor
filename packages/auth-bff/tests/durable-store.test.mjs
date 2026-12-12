/* global crypto:readonly */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDurableSessionStore } from '../src/durable-store.mjs';

const id = 'a'.repeat(64);
const otherId = 'b'.repeat(64);
const record = {
  userId: '00000000-0000-4000-8000-000000000001',
  session: { access_token: 'private-access', refresh_token: 'private-refresh' },
  absoluteUntil: 100000,
  idleUntil: 20000,
  blocked: false,
};

// SQL contract simulator, not PostgreSQL evidence.
function fixture() {
  const rows = new Map();
  const key = crypto.getRandomValues(new Uint8Array(32));
  let failFinalize = false;
  const query = async (statement, [hash, first, second]) => {
    const old = rows.get(hash);
    if (statement.startsWith('insert ')) {
      if (old) return [];
      rows.set(hash, { payload: first, claim: null });
      return [{ session_key: hash }];
    }
    if (statement.startsWith('select '))
      return old ? [{ session_key: hash }] : [];
    if (statement.includes('set claim=$2')) {
      if (!old || old.claim) return [];
      old.claim = first;
      return [{ payload: old.payload }];
    }
    if (!old || old.claim !== first || failFinalize) return [];
    if (statement.startsWith('delete ')) rows.delete(hash);
    else rows.set(hash, { payload: second, claim: null });
    return [{ session_key: hash }];
  };
  return {
    rows,
    make: (encryptionKey = key) =>
      createDurableSessionStore({ query, encryptionKey }),
    fail: () => (failFinalize = true),
  };
}

test('opaque identifiers and encrypted records survive adapter restart', async () => {
  const f = fixture();
  const first = await f.make();
  assert.equal(await first.insert(id, record), true);
  assert.equal(await first.insert(id, record), false);
  const [hash, stored] = [...f.rows.entries()][0];
  assert.notEqual(hash, id);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.match(stored.payload, /^v1\./);
  assert.equal(stored.payload.includes(record.session.access_token), false);
  assert.equal(stored.payload.includes(record.session.refresh_token), false);
  const restart = await f.make();
  const restored = await restart.transact(id, (value) => {
    assert.deepEqual(value, record);
    return { next: value, reply: 'verified' };
  });
  assert.equal(restored, 'verified');
  assert.equal(
    await restart.transact(id, () => ({ next: null, reply: 'out' })),
    'out',
  );
  assert.equal(f.rows.size, 0);
});

test('competing and interrupted claims deny subsequent identity use', async () => {
  const f = fixture();
  const store = await f.make();
  await store.insert(id, record);
  let enter;
  let release;
  const entered = new Promise((resolve) => (enter = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const first = store.transact(id, async () => {
    enter();
    await gate;
    throw new Error('simulated interruption');
  });
  await entered;
  await assert.rejects(
    store.transact(id, () => assert.fail('competing claim reached provider')),
  );
  release();
  await assert.rejects(first);
  const restarted = await f.make();
  await assert.rejects(
    restarted.transact(id, () => assert.fail('stale claim reached provider')),
  );
});

test('tampering and a different encryption key fail closed', async () => {
  const f = fixture();
  const store = await f.make();
  await store.insert(id, record);
  await store.insert(otherId, record);
  const values = [...f.rows.values()];
  values[0].payload = values[1].payload;
  await assert.rejects(
    store.transact(id, () => assert.fail('swapped ciphertext accepted')),
  );
  const wrong = await f.make(crypto.getRandomValues(new Uint8Array(32)));
  await assert.rejects(
    wrong.transact(otherId, () => assert.fail('wrong key accepted')),
  );
});

test('failed finalization never acknowledges identity or unlocks the claim', async () => {
  const f = fixture();
  const store = await f.make();
  await store.insert(id, record);
  f.fail();
  await assert.rejects(
    store.transact(id, (value) => ({ next: value, reply: 'verified' })),
  );
  await assert.rejects(
    store.transact(id, () => assert.fail('failed claim unlocked')),
  );
});

test('invalid identifiers and records never create a session', async () => {
  const f = fixture();
  const store = await f.make();
  await assert.rejects(store.insert('bad', record));
  await assert.rejects(store.insert(id, { ...record, idleUntil: 200000 }));
  await assert.rejects(store.insert(id, { ...record, session: {} }));
  assert.equal(f.rows.size, 0);
  assert.equal(
    await store.transact(id, (value) => {
      assert.equal(value, null);
      return { next: null, reply: 'absent' };
    }),
    'absent',
  );
});
