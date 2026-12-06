/* global Request:readonly, Response:readonly */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  createCloudflareBroker,
  createCloudflareScheduler,
} from './hosted-cloudflare.mjs';

const brokerOrigin = 'https://broker.invalid';
const policy = {
  repository: 'example/mamoor-test',
  repositoryId: '123',
  ownerId: '456',
  ref: 'refs/heads/test',
  workflowPath: '.github/workflows/trusted.yml',
  workflowSha: 'a'.repeat(40),
  audience: 'urn:mamoor:mati:hosted:qualification',
};
const adminKey = 'synthetic-admin-key-not-real';
const publishableKey = 'synthetic-public-key-not-real';
const binding = { connectionString: 'synthetic-binding-not-a-secret' };
const token = 'a'.repeat(64);
const request = (path, bearer) =>
  new Request(brokerOrigin + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + bearer },
  });

function fixture(role, rows = [], failure = false, hangEnd = false) {
  const seen = { opened: 0, closed: 0, calls: [] };
  class Client {
    constructor(options) {
      assert.equal(options.connectionString, binding.connectionString);
    }
    on(name, callback) {
      assert.equal(name, 'error');
      assert.equal(typeof callback, 'function');
    }
    async connect() {
      seen.opened++;
      if (failure) throw Error('synthetic-private-error');
    }
    async end() {
      seen.closed++;
      if (hangEnd) await new Promise(() => {});
    }
    async query(q) {
      assert.deepEqual(Object.keys(q).sort(), ['text', 'values']);
      seen.calls.push(q);
      if (q.text.startsWith('SELECT session_user')) {
        return {
          rows: [
            {
              login: role,
              effective: role,
              rolsuper: false,
              rolcreatedb: false,
              rolcreaterole: false,
              rolreplication: false,
              rolbypassrls: false,
              rolinherit: false,
              rolcanlogin: true,
            },
          ],
        };
      }
      return { rows };
    }
  }
  return { Client, seen };
}

test('broker checks auth before connecting and binds ticket digest', async () => {
  const { Client, seen } = fixture('mati_broker');
  const worker = createCloudflareBroker({
    Client,
    policy,
    brokerOrigin,
    authOrigin: 'https://auth.invalid',
    adminKey,
    publishableKey,
    fetcher: async () => {
      throw Error('unexpected fetch');
    },
  });
  const env = {
    MATI_BROKER_DB: binding,
    MATI_AUTH_ADMIN_KEY: adminKey,
  };
  assert.equal((await worker.fetch(request('/issue', 'bad'), env)).status, 401);
  assert.equal(seen.opened, 0);
  assert.equal((await worker.fetch(request('/reap', token), env)).status, 409);
  assert.equal(seen.opened, 1);
  assert.equal(seen.closed, 1);
  assert.deepEqual(seen.calls[1].values, [
    createHash('sha256').update(token).digest('hex'),
  ]);
  assert.ok(seen.calls[1].text.includes('$1'));
  assert.ok(!seen.calls[1].text.includes(seen.calls[1].values[0]));
  assert.equal(
    (
      await worker.fetch(request('/reap', token), {
        ...env,
        MATI_SCHEDULER_DB: binding,
      })
    ).status,
    503,
  );
  assert.equal(seen.opened, 1);
});

test('scheduler has no HTTP handler and refuses mixed bindings', async () => {
  const { Client, seen } = fixture('mati_scheduler', [{ ticket: token }]);
  let sent = 0;
  const worker = createCloudflareScheduler({
    Client,
    brokerOrigin,
    fetcher: async (url, options) => {
      assert.equal(url, brokerOrigin + '/reap');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer ' + token);
      sent++;
      return new Response(null, { status: 200 });
    },
  });
  assert.deepEqual(Object.keys(worker), ['scheduled']);
  const controller = { cron: '* * * * *' };
  const env = { MATI_SCHEDULER_DB: binding };
  await assert.rejects(
    worker.scheduled(controller, { ...env, MATI_AUTH_ADMIN_KEY: adminKey }),
    /^Error: MATI provider rejected$/,
  );
  await assert.rejects(worker.scheduled({ cron: '0 * * * *' }, env));
  assert.equal(seen.opened, 0);
  await worker.scheduled(controller, env);
  assert.equal(sent, 1);
  assert.equal(seen.opened, 1);
  assert.equal(seen.closed, 1);
});

test('wrong role and failed connection are closed without secret errors', async () => {
  for (const f of [
    fixture('mati_broker'),
    fixture('mati_scheduler', [], true),
  ]) {
    const worker = createCloudflareScheduler({
      Client: f.Client,
      brokerOrigin,
      fetcher: async () => {
        throw Error('unexpected fetch');
      },
    });
    await assert.rejects(
      worker.scheduled({ cron: '* * * * *' }, { MATI_SCHEDULER_DB: binding }),
      /^Error: MATI provider rejected$/,
    );
    assert.equal(f.seen.opened, 1);
    assert.equal(f.seen.closed, 1);
  }
});

test('unresolved provider close fails closed', { timeout: 8000 }, async () => {
  const { Client, seen } = fixture('mati_broker', [], false, true);
  const worker = createCloudflareBroker({
    Client,
    policy,
    brokerOrigin,
    authOrigin: 'https://auth.invalid',
    publishableKey,
  });
  const result = await worker.fetch(request('/reap', token), {
    MATI_BROKER_DB: binding,
    MATI_AUTH_ADMIN_KEY: adminKey,
  });
  assert.equal(result.status, 503);
  assert.equal(seen.opened, 1);
  assert.equal(seen.closed, 1);
});
