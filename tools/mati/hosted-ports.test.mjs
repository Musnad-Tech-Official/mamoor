/* global process:readonly, URL:readonly, setTimeout:readonly, clearTimeout:readonly, setInterval:readonly, clearInterval:readonly, Request:readonly, Response:readonly, Buffer:readonly, fetch:readonly, AbortSignal:readonly, ReadableStream:readonly */
// Integration test ONLY: real disposable Supabase; no hosted connection.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createBroker } from './hosted-broker.mjs';
import { createStatePort, createAuthPort } from './hosted-ports.mjs';
import { createBoundQuery } from './hosted-query.mjs';
import { createScheduledWorker } from './hosted-worker.mjs';
import {
  createBrokerRuntime,
  createSchedulerRuntime,
} from './hosted-runtime.mjs';
import {
  createCloudflareBroker,
  createCloudflareScheduler,
} from './hosted-cloudflare.mjs';
import { createRpcBroker, createRpcScheduler } from './hosted-rpc.mjs';
import nativeCronWorker, {
  createNativeCronWorker,
  createWorkersFetch,
} from './hosted-rpc-native-cron.mjs';

const status = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const db = new URL(status.DB_URL),
  origin = new URL(status.API_URL).origin;
assert.ok(
  db.protocol === 'postgresql:' &&
    ['127.0.0.1', 'localhost'].includes(db.hostname) &&
    db.port === '54322',
);
assert.ok(
  ['http://127.0.0.1:54321', 'http://localhost:54321'].includes(origin),
);
const adminKey = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
const publishableKey = status.PUBLISHABLE_KEY ?? status.ANON_KEY;
const say = (s) => process.stdout.write(s + '\n');
// psql is reserved for trusted local setup and teardown statements.
// Broker state and Auth reads below use the real parameter-bound driver.
async function psql(source, params = []) {
  const args = [
    '-X',
    '-A',
    '-F',
    '\t',
    '-q',
    '-P',
    'footer=off',
    '-P',
    'null=__MATI_NULL__',
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    'VERBOSITY=sqlstate',
    status.DB_URL,
  ];
  for (let i = 0; i < params.length; i++) {
    const value = params[i];
    if (value === null) continue;
    assert.match(String(value), /^[A-Za-z0-9@.-]+$/);
    args.push('-v', 'p' + (i + 1) + '=' + value);
  }
  const input = source.replace(/\$(\d+)/g, (_, n) => {
    const i = Number(n) - 1;
    assert.ok(i >= 0 && i < params.length);
    return params[i] === null ? 'NULL' : ":'p" + n + "'";
  });
  return await new Promise((resolve, reject) => {
    const p = spawn('psql', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let errors = '';
    p.stderr.on('data', (b) => {
      errors = (errors + b.toString()).slice(-4096);
    });
    const timer = setTimeout(() => {
      p.kill('SIGKILL');
      reject(Error('psql timeout'));
    }, 15000);
    p.stdout.on('data', (b) => {
      out += b.toString();
      if (out.length > 200000) p.kill('SIGKILL');
    });
    p.on('error', () => {
      clearTimeout(timer);
      reject(Error('psql start failed'));
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const sqlstate = errors.match(/ERROR:\s+([0-9A-Z]{5})\b/)?.[1];
        if (sqlstate) say('MATI_SETUP_SQLSTATE_' + sqlstate);
        return reject(Error('psql failed'));
      }
      resolve(out.trimEnd());
    });
    p.stdin.on('error', () => {});
    p.stdin.end(input + '\n');
  });
}
// The driver package is pinned and installed in an isolated runner directory.
const requireDriver = createRequire(process.argv[3] + '/package.json');
const { default: postgres } = await import(
  pathToFileURL(requireDriver.resolve('postgres')).href
);
const requirePg = createRequire(process.argv[4] + '/package.json');
const { Client: PgClient } = requirePg('pg');
const client = postgres(status.DB_URL, {
  max: 1,
  prepare: false,
  connect_timeout: 10,
  idle_timeout: 10,
  connection: { statement_timeout: 10000, application_name: 'mati-proof' },
  onnotice: () => {},
  debug: false,
});
const query = createBoundQuery({
  unsafe: async (...args) => {
    try {
      return await client.unsafe(...args);
    } catch (error) {
      if (/^[0-9A-Z]{5}$/.test(error?.code ?? ''))
        say('MATI_ADMIN_SQLSTATE_' + error.code);
      throw error;
    }
  },
});
const rolePassword = randomUUID() + randomUUID();
const restrictedUrl = new URL(status.DB_URL);
restrictedUrl.username = 'mati_broker';
restrictedUrl.password = rolePassword;
const restrictedClient = postgres(restrictedUrl.href, {
  max: 2,
  prepare: false,
  connect_timeout: 10,
  idle_timeout: 10,
  connection: {
    statement_timeout: 10000,
    application_name: 'mati-broker-proof',
  },
  onnotice: () => {},
  debug: false,
});
const schedulerPassword = randomUUID() + randomUUID();
const schedulerUrl = new URL(status.DB_URL);
schedulerUrl.username = 'mati_scheduler';
schedulerUrl.password = schedulerPassword;
const schedulerClient = postgres(schedulerUrl.href, {
  max: 1,
  prepare: false,
  connect_timeout: 10,
  idle_timeout: 10,
  connection: { statement_timeout: 10000 },
  onnotice: () => {},
  debug: false,
});
const schedulerQuery = createBoundQuery(schedulerClient);
let restrictedClosed = false;
async function closeRestricted() {
  if (!restrictedClosed) {
    await restrictedClient.end({ timeout: 5 });
    await schedulerClient.end({ timeout: 5 });
    restrictedClosed = true;
  }
}
const restrictedQuery = createBoundQuery({
  unsafe: async (...args) => {
    try {
      return await restrictedClient.unsafe(...args);
    } catch (error) {
      if (/^[0-9A-Z]{5}$/.test(error?.code ?? ''))
        say('MATI_RESTRICTED_SQLSTATE_' + error.code);
      throw error;
    }
  },
});
const state = createStatePort(restrictedQuery);
const auth = createAuthPort({
  query: restrictedQuery,
  origin,
  expectedOrigin: origin,
  adminKey,
  publishableKey,
});
const identities = new Map();
const identity = (runId = '100', attempt = '1') => {
  const token = randomUUID();
  identities.set(token, {
    runId,
    attempt,
    jtiHash: createHash('sha256').update(token).digest('hex'),
    expiresAt: Math.floor(Date.now() / 1000) + 120,
  });
  return token;
};
const verifyIdentity = async (token) => {
  const i = identities.get(token);
  if (!i) throw Error('denied');
  return i;
};
const broker = createBroker({ verifyIdentity, state, auth });
const call = (b, path, token) =>
  b.handle(
    new Request('https://broker.invalid' + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
    }),
  );
const counts = async () => {
  const [r] = await query(
    'SELECT (SELECT count(*) FROM auth.users)::text AS users,(SELECT count(*) FROM auth.sessions)::text AS sessions',
  );
  return [r.users, r.sessions];
};
const open = async () => {
  const [r] = await query(
    "SELECT count(*)::text AS n FROM mati_private.lease WHERE state<>'closed'",
  );
  return r.n;
};
const signIn = async (creds) => {
  const headers = {
    apikey: publishableKey,
    'Content-Type': 'application/json',
  };
  if (publishableKey.split('.').length === 3)
    headers.Authorization = 'Bearer ' + publishableKey;
  const r = await fetch(origin + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: creds.email, password: creds.password }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(r.ok);
  const v = await r.json();
  assert.ok(v.user?.id);
  return v.user.id;
};
// Real periodic worker against a disposable loopback HTTP listener.
async function proveTransport() {
  let received = 0;
  let failOnce = true;
  const server = createServer(async (req, res) => {
    try {
      let size = 0;
      for await (const chunk of req) size += chunk.length;
      if (req.method !== 'POST' || req.url !== '/reap' || size !== 0) {
        res.writeHead(400).end();
        return;
      }
      received += 1;
      if (failOnce) {
        failOnce = false;
        await new Promise((resolve) => setTimeout(resolve, 350));
        res.writeHead(503).end();
        return;
      }
      const result = await broker.handleScheduled(
        new Request('https://broker.invalid/reap', {
          method: 'POST',
          headers: { Authorization: req.headers.authorization ?? '' },
        }),
      );
      res.writeHead(result.status, { 'Cache-Control': 'no-store' }).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  let worker;
  let timer;
  const results = [];
  const poll = async (fn) => {
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      if (await fn()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw Error('MATI worker proof timeout');
  };
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const options = {
      query: schedulerQuery,
      endpoint: origin + '/reap',
      expectedOrigin: origin,
    };
    assert.throws(() => createScheduledWorker(options));
    assert.throws(() =>
      createScheduledWorker({
        ...options,
        allowLocal: true,
        endpoint: origin + '/issue',
      }),
    );
    assert.throws(() =>
      createScheduledWorker({
        ...options,
        allowLocal: true,
        expectedOrigin: 'https://example.invalid',
      }),
    );
    worker = createScheduledWorker({ ...options, allowLocal: true });
    timer = setInterval(() => {
      worker.tick().then((value) => results.push(value));
    }, 100);
    await poll(() => results.filter((x) => x === 'idle').length >= 2);
    assert.equal(received, 0);
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
    );
    const before = results.length;
    await poll(() => results.length >= before + 2);
    assert.equal(received, 0);
    say('MATI_WORKER_IDLE_NO_REQUEST_PASS');
    const issued = await call(broker, '/issue', identity('360'));
    assert.equal(issued.status, 201);
    await signIn(await issued.json());
    assert.deepEqual(await counts(), ['1', '1']);
    await psql(
      "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='360';",
    );
    await poll(() => results.includes('pending'));
    assert.ok(results.includes('busy'));
    assert.equal(received, 1);
    assert.equal(await open(), '1');
    assert.deepEqual(await counts(), ['1', '1']);
    const afterFailure = results.length;
    await poll(() => results.length >= afterFailure + 2);
    assert.equal(received, 1);
    // Advance only the disposable ticket clock to qualify the bounded retry.
    await psql(
      "UPDATE mati_private.reaper_ticket SET expires_at=now()-interval '1 second';",
    );
    await poll(() => results.includes('cleaned'));
    assert.equal(received, 2);
    assert.equal(await open(), '0');
    assert.deepEqual(await counts(), ['0', '0']);
    const afterCleanup = results.length;
    await poll(() => results.length >= afterCleanup + 2);
    assert.equal(received, 2);
    say('MATI_WORKER_PERIODIC_FAILURE_RETRY_CLEANUP_PASS');
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
    );
    const disabled = await call(broker, '/issue', identity('361'));
    assert.equal(disabled.status, 201);
    await psql(
      "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='361';",
    );
    const afterDisable = results.length;
    await poll(() => results.length >= afterDisable + 3);
    assert.equal(received, 2);
    assert.equal(await open(), '1');
    clearInterval(timer);
    timer = undefined;
    await worker.stop();
    assert.equal(await worker.tick(), 'stopped');
    assert.equal((await call(broker, '/cleanup', identity('361'))).status, 200);
    assert.deepEqual(await counts(), ['0', '0']);
    assert.equal(await open(), '0');
    say('MATI_WORKER_DISABLED_DRAIN_PASS');
  } finally {
    if (timer) clearInterval(timer);
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
    );
    if (worker) await worker.stop();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}
// Actual disposable DB role and Auth API, synthetic signed GitHub identity.
// The injected JWKS endpoint is a test seam, never an external network request.
async function proveRuntime() {
  const brokerOrigin = 'https://broker.invalid';
  const authOrigin = 'http://127.0.0.1:54321';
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
    kid: 'qualification',
    alg: 'RS256',
    use: 'sig',
  };
  const mint = (overrides = {}) => {
    const t = Math.floor(Date.now() / 1000);
    const encode = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const payload = {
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
      run_id: '370',
      run_attempt: '1',
      iat: t,
      nbf: t - 1,
      exp: t + 120,
      jti: randomUUID(),
      ...overrides,
    };
    const unsigned =
      encode({ alg: 'RS256', kid: 'qualification' }) + '.' + encode(payload);
    return (
      unsigned +
      '.' +
      sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString(
        'base64url',
      )
    );
  };
  let opened = 0;
  let ended = 0;
  let authCalls = 0;
  const connect = (url) => async () => {
    const c = postgres(url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      idle_timeout: 10,
      connection: { statement_timeout: 10000 },
      onnotice: () => {},
      debug: false,
    });
    opened += 1;
    return {
      unsafe: (...args) => c.unsafe(...args),
      end: async (options) => {
        await c.end(options);
        ended += 1;
      },
    };
  };
  const fetcher = async (url, options) => {
    if (url === 'https://token.actions.githubusercontent.com/.well-known/jwks')
      return Response.json({ keys: [jwk] });
    assert.equal(new URL(url).origin, authOrigin);
    authCalls += 1;
    return fetch(url, options);
  };
  const options = {
    policy,
    brokerOrigin,
    authOrigin,
    adminKey,
    publishableKey,
    connect: connect(restrictedUrl.href),
    fetcher,
    allowLocalAuth: true,
  };
  assert.throws(() =>
    createBrokerRuntime({ ...options, allowLocalAuth: false }),
  );
  assert.throws(() =>
    createBrokerRuntime({ ...options, brokerOrigin: 'http://broker.invalid' }),
  );
  const runtime = createBrokerRuntime(options);
  assert.deepEqual(Object.keys(runtime), ['handle']);
  const invoke = (target, path, token, base = brokerOrigin) =>
    target.handle(
      new Request(base + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      }),
    );
  assert.equal((await invoke(runtime, '/issue', 'bad')).status, 401);
  assert.equal(
    (await invoke(runtime, '/issue', mint({ aud: 'bad' }))).status,
    401,
  );
  assert.equal((await invoke(runtime, '/internal', mint())).status, 400);
  assert.equal(
    (await invoke(runtime, '/issue', mint(), 'https://foreign.invalid')).status,
    400,
  );
  assert.equal((await invoke(runtime, '/reap', mint())).status, 401);
  assert.equal(opened, 0);
  assert.equal(authCalls, 0);
  say('MATI_RUNTIME_ROUTE_PREAUTH_PASS');
  for (const url of [status.DB_URL, schedulerUrl.href]) {
    const wrong = createBrokerRuntime({ ...options, connect: connect(url) });
    assert.equal((await invoke(wrong, '/issue', mint())).status, 503);
  }
  assert.equal(opened, ended);
  assert.equal(authCalls, 0);
  assert.deepEqual(await counts(), ['0', '0']);
  const wrongScheduler = createSchedulerRuntime({
    brokerOrigin,
    connect: connect(restrictedUrl.href),
    fetcher: async () => {
      throw Error('unexpected outbound request');
    },
  });
  assert.equal(await wrongScheduler.tick(), 'pending');
  await wrongScheduler.stop();
  assert.equal(opened, ended);
  say('MATI_RUNTIME_WRONG_ROLE_DENIED_PASS');
  const issued = await invoke(runtime, '/issue', mint());
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  await signIn(await issued.json());
  assert.deepEqual(await counts(), ['1', '1']);
  assert.equal(opened, ended);
  await psql(
    "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='370';",
  );
  const scheduler = createSchedulerRuntime({
    brokerOrigin,
    connect: connect(schedulerUrl.href),
    fetcher: (url, init) => runtime.handle(new Request(url, init)),
  });
  assert.deepEqual(Object.keys(scheduler).sort(), ['stop', 'tick']);
  assert.equal(await scheduler.tick(), 'idle');
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
  );
  const ticks = await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.deepEqual(ticks.sort(), ['busy', 'cleaned']);
  assert.equal(await scheduler.tick(), 'idle');
  await scheduler.stop();
  assert.equal(await scheduler.tick(), 'stopped');
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
  );
  assert.equal(opened, ended);
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  say('MATI_RUNTIME_SIGNED_ISSUE_SCHEDULED_CLEANUP_PASS');
  await proveCloudflare({ policy, mint, fetcher, brokerOrigin, authOrigin });
  await proveRpc({ policy, mint, fetcher, brokerOrigin, authOrigin });
}
// Actual pinned node-postgres, with synthetic Cloudflare bindings only.
// Map the one immutable test HTTPS Auth origin to the disposable local API.
async function proveCloudflare({
  policy,
  mint,
  fetcher,
  brokerOrigin,
  authOrigin,
}) {
  let opened = 0;
  let ended = 0;
  let outbound = 0;
  const localAuthAlias = 'https://auth.invalid';
  class Client extends PgClient {
    async connect() {
      await super.connect();
      opened += 1;
    }
    async end() {
      await super.end();
      ended += 1;
    }
  }
  const worker = createCloudflareBroker({
    Client,
    policy,
    brokerOrigin,
    authOrigin: localAuthAlias,
    publishableKey,
    fetcher: (url, options) => {
      const u = new URL(url);
      if (u.origin === localAuthAlias)
        return fetcher(authOrigin + u.pathname + u.search, options);
      return fetcher(url, options);
    },
  });
  const env = {
    MATI_BROKER_DB: { connectionString: restrictedUrl.href },
    MATI_AUTH_ADMIN_KEY: adminKey,
  };
  const invoke = (path, token, bindings = env) =>
    worker.fetch(
      new Request(brokerOrigin + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      }),
      bindings,
    );
  const token = mint({ run_id: '380' });
  assert.equal((await invoke('/issue', 'bad')).status, 401);
  assert.equal(opened, 0);
  for (const url of [status.DB_URL, schedulerUrl.href]) {
    assert.equal(
      (
        await invoke('/issue', token, {
          ...env,
          MATI_BROKER_DB: { connectionString: url },
        })
      ).status,
      503,
    );
  }
  assert.equal(opened, ended);
  assert.deepEqual(await counts(), ['0', '0']);
  const issued = await invoke('/issue', token);
  assert.equal(issued.status, 201);
  assert.equal((await invoke('/issue', token)).status, 409);
  await signIn(await issued.json());
  assert.deepEqual(await counts(), ['1', '1']);
  await psql(
    "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='380';",
  );
  const makeScheduler = () =>
    createCloudflareScheduler({
      Client,
      brokerOrigin,
      fetcher: (url, init) => {
        outbound += 1;
        return worker.fetch(new Request(url, init), env);
      },
    });
  const controller = { cron: '* * * * *' };
  const bindings = {
    MATI_SCHEDULER_DB: { connectionString: schedulerUrl.href },
  };
  const scheduler = makeScheduler();
  await scheduler.scheduled(controller, bindings);
  assert.equal(outbound, 0);
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
  );
  await Promise.all([
    scheduler.scheduled(controller, bindings),
    makeScheduler().scheduled(controller, bindings),
  ]);
  assert.equal(outbound, 1);
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  await scheduler.scheduled(controller, bindings);
  assert.equal(outbound, 1);
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
  );
  assert.equal(opened, ended);
  say('MATI_CLOUDFLARE_REAL_PG_ROLE_REPLAY_CLEANUP_PASS');
}
// Real local Data API and Auth. No additional database credential at runtime.
async function proveRpc({ policy, mint, fetcher, brokerOrigin, authOrigin }) {
  await psql(readFileSync('tools/mati/hosted-rpc.sql', 'utf8'));
  const direct = async (key, op, args, jwt) => {
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (jwt) headers.Authorization = 'Bearer ' + jwt;
    else if (key.split('.').length === 3)
      headers.Authorization = 'Bearer ' + key;
    return fetch(authOrigin + '/rest/v1/rpc/mati_rpc_v1', {
      method: 'POST',
      headers,
      body: JSON.stringify({ p_op: op, p_args: args }),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  };
  try {
    // PostgREST reload is asynchronous; poll only an idle non-mutating call.
    let ready = false;
    for (let i = 0; i < 30; i++) {
      const r = await direct(adminKey, 'claim_due', []);
      if (r.ok) {
        assert.deepEqual(await r.json(), []);
        ready = true;
        break;
      }
      await r.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(ready);
    say('MATI_RPC_REAL_REST_READY_PASS');
    const noAnon = await direct(publishableKey, 'claim_due', []);
    assert.ok(!noAnon.ok);
    await noAnon.body?.cancel();
    for (const [op, args] of [
      ['arbitrary_sql', ['SELECT 1']],
      ['claim_due', ['extra']],
      ['find_owned', ['bad-uuid']],
    ]) {
      const r = await direct(adminKey, op, args);
      assert.ok(!r.ok);
      await r.body?.cancel();
    }
    const [acl] = await query(
      "SELECT has_table_privilege('service_role','mati_private.lease','SELECT') AS raw_lease,has_function_privilege('anon','public.mati_rpc_v1(text,jsonb)','EXECUTE') AS anon_exec,has_function_privilege('authenticated','public.mati_rpc_v1(text,jsonb)','EXECUTE') AS auth_exec,has_function_privilege('service_role','mati_private.rpc_find_owned_fixture(uuid)','EXECUTE') AS helper_exec",
    );
    assert.deepEqual(
      [acl.raw_lease, acl.anon_exec, acl.auth_exec, acl.helper_exec],
      [false, false, false, false],
    );
    say('MATI_RPC_GRANTS_AND_INVALID_OPERATIONS_PASS');
    const runtime = createRpcBroker({
      policy,
      brokerOrigin,
      authOrigin,
      adminKey,
      publishableKey,
      fetcher,
      allowLocalAuth: true,
    });
    const invoke = (path, token, base = brokerOrigin) =>
      runtime.handle(
        new Request(base + path, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
        }),
      );
    assert.equal((await invoke('/issue', 'bad')).status, 401);
    assert.equal((await invoke('/reap', 'a'.repeat(64))).status, 400);
    assert.equal(
      (await invoke('/issue', mint(), 'https://foreign.invalid')).status,
      400,
    );
    const token = mint({ run_id: '390' });
    const issued = await invoke('/issue', token);
    assert.equal(issued.status, 201);
    assert.equal((await invoke('/issue', token)).status, 409);
    const fixture = await issued.json();
    const headers = {
      apikey: publishableKey,
      'Content-Type': 'application/json',
    };
    if (publishableKey.split('.').length === 3)
      headers.Authorization = 'Bearer ' + publishableKey;
    const session = await fetch(
      authOrigin + '/auth/v1/token?grant_type=password',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: fixture.email,
          password: fixture.password,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.ok(session.ok);
    const user = await session.json();
    assert.equal(user.user.id, fixture.userId);
    const noUser = await direct(
      publishableKey,
      'claim_due',
      [],
      user.access_token,
    );
    assert.ok(!noUser.ok);
    await noUser.body?.cancel();
    assert.deepEqual(await counts(), ['1', '1']);
    assert.equal(
      (await invoke('/cleanup', mint({ run_id: '390' }))).status,
      200,
    );
    assert.deepEqual(await counts(), ['0', '0']);
    assert.equal(await open(), '0');
    say('MATI_RPC_SIGNED_ISSUE_REPLAY_AUTH_CLEANUP_PASS');
    const orphan = await invoke('/issue', mint({ run_id: '391' }));
    assert.equal(orphan.status, 201);
    await signIn(await orphan.json());
    await psql(
      "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='391';",
    );
    const scheduler = createRpcScheduler({ reapDue: runtime.reapDue });
    const ctl = { cron: '* * * * *' };
    assert.deepEqual(Object.keys(scheduler), ['scheduled']);
    await scheduler.scheduled(ctl, {});
    assert.deepEqual(await counts(), ['1', '1']);
    await assert.rejects(
      scheduler.scheduled(ctl, { MATI_AUTH_ADMIN_KEY: 'not-real' }),
    );
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
    );
    await Promise.all([
      scheduler.scheduled(ctl, {}),
      createRpcScheduler({ reapDue: runtime.reapDue }).scheduled(ctl, {}),
    ]);
    await scheduler.scheduled(ctl, {});
    assert.deepEqual(await counts(), ['0', '0']);
    assert.equal(await open(), '0');
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
    );
    say('MATI_RPC_INTERNAL_SCHEDULER_RACE_DRAIN_PASS');
    let outbound = 0;
    const redirect = createWorkersFetch(async (input, init) => {
      outbound++;
      assert.equal(input, 'https://example.invalid');
      assert.equal(init.redirect, 'manual');
      return new Response(null, {
        status: 307,
        headers: { Location: 'https://other.invalid' },
      });
    });
    await assert.rejects(
      redirect('https://example.invalid', { redirect: 'error' }),
      /^Error: MATI provider rejected$/,
    );
    await assert.rejects(
      redirect('https://example.invalid', { redirect: 'follow' }),
      /^Error: MATI provider rejected$/,
    );
    assert.equal(outbound, 1);
    const nativeRuntime = createRpcBroker({
      policy,
      brokerOrigin,
      authOrigin,
      adminKey,
      publishableKey,
      allowLocalAuth: true,
      fetcher: createWorkersFetch(async (input, init) => {
        assert.equal(init.redirect, 'manual');
        return fetcher(input, init);
      }),
    });
    const native = createNativeCronWorker(() => nativeRuntime);
    const nativeFetch = (path, token) =>
      native.fetch(
        new Request(brokerOrigin + path, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
        }),
        {},
      );
    assert.deepEqual(Object.keys(native), ['fetch', 'scheduled']);
    const streamPost = (token, body, extra = {}) =>
      new Request(brokerOrigin + '/issue', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, ...extra },
        body,
        duplex: 'half',
      });
    const emptyStream = () =>
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      });
    assert.equal(
      (
        await native.fetch(
          streamPost('invalid', emptyStream(), { 'content-length': '0' }),
          {},
        )
      ).status,
      401,
    );
    assert.equal(
      (await native.fetch(streamPost('invalid', emptyStream()), {})).status,
      401,
    );
    const nonempty = new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1));
        controller.close();
      },
    });
    assert.equal(
      (
        await native.fetch(
          streamPost(mint(), nonempty, { 'content-length': '0' }),
          {},
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await native.fetch(
          streamPost(mint(), emptyStream(), { 'content-length': '1' }),
          {},
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await native.fetch(
          streamPost(mint(), emptyStream(), { 'transfer-encoding': 'chunked' }),
          {},
        )
      ).status,
      400,
    );
    const used = streamPost(mint(), emptyStream());
    await used.text();
    assert.equal((await native.fetch(used, {})).status, 400);
    let cancelled = false;
    const stalled = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    assert.equal(
      (await native.fetch(streamPost(mint(), stalled), {})).status,
      400,
    );
    assert.equal(cancelled, true);
    assert.deepEqual(await counts(), ['0', '0']);
    assert.equal(await open(), '0');
    say('MATI_NATIVE_EMPTY_POST_ENVELOPE_PASS');
    assert.equal((await nativeFetch('/reap', 'a'.repeat(64))).status, 400);
    assert.equal((await nativeFetch('/scheduled', 'a')).status, 400);
    await assert.rejects(native.scheduled({ cron: '0 * * * *' }, {}));
    await assert.rejects(nativeCronWorker.scheduled(ctl, {}));
    assert.equal(
      (
        await nativeCronWorker.fetch(
          new Request(brokerOrigin + '/issue', { method: 'POST' }),
          {},
        )
      ).status,
      503,
    );
    const third = await native.fetch(
      streamPost(mint({ run_id: '392' }), emptyStream(), {
        'content-length': '0',
      }),
      {},
    );
    assert.equal(third.status, 201);
    await signIn(await third.json());
    await psql(
      "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='392';",
    );
    await native.scheduled(ctl, {});
    assert.deepEqual(await counts(), ['1', '1']);
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
    );
    await Promise.all([
      native.scheduled(ctl, {}),
      createNativeCronWorker(() => nativeRuntime).scheduled(ctl, {}),
    ]);
    await native.scheduled(ctl, {});
    assert.deepEqual(await counts(), ['0', '0']);
    assert.equal(await open(), '0');
    await psql(
      'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
    );
    say('MATI_NATIVE_CRON_REAL_AUTH_RACE_DRAIN_PASS');
    say('MATI_WORKERS_MANUAL_REDIRECT_FAIL_CLOSED_PASS');
  } finally {
    await psql(
      "DROP FUNCTION public.mati_rpc_v1(text,jsonb); REVOKE USAGE ON SCHEMA mati_private FROM service_role; DROP FUNCTION mati_private.rpc_dispatch_v1(text,jsonb); DROP FUNCTION mati_private.rpc_find_owned_fixture(uuid); DROP FUNCTION mati_private.rpc_count_owned_sessions(uuid); NOTIFY pgrst, 'reload schema';",
    );
  }
  const [gone] = await query(
    "SELECT to_regprocedure('public.mati_rpc_v1(text,jsonb)') IS NULL AS gone",
  );
  assert.equal(gone.gone, true);
  say('MATI_RPC_ROLLBACK_PASS');
}
async function main() {
  const attack = "x'; SELECT pg_sleep(100); --";
  const [bound] = await query('SELECT $1::text AS value, $2::text AS empty', [
    attack,
    null,
  ]);
  assert.equal(bound.value, attack);
  assert.equal(bound.empty, null);
  for (const [statement, args] of [
    ['SELECT $1::text', []],
    ['SELECT 1; SELECT 2', []],
    ['SELECT $1::text', [undefined]],
    ['SELECT $1::integer', ['not-an-integer']],
  ]) {
    await assert.rejects(
      query(statement, args),
      /^Error: MATI database query rejected$/,
    );
  }
  say('MATI_BOUND_PARAMETERS_NEGATIVE_PASS');
  assert.deepEqual(await counts(), ['0', '0']);
  await psql(
    readFileSync(new URL('./hosted-state.sql', import.meta.url), 'utf8'),
  );
  say('MATI_STATE_SCHEMA_READY');
  await psql(
    readFileSync(new URL('./hosted-role.sql', import.meta.url), 'utf8'),
  );
  say('MATI_ROLE_SCHEMA_READY');
  await psql(
    readFileSync(new URL('./hosted-scheduler.sql', import.meta.url), 'utf8'),
  );
  await psql('ALTER ROLE mati_scheduler LOGIN PASSWORD $1;', [
    schedulerPassword,
  ]);
  await psql('ALTER ROLE mati_broker LOGIN PASSWORD $1;', [rolePassword]);
  say('MATI_ROLE_LOGIN_READY');
  const [role] = await restrictedQuery(
    'SELECT session_user AS login, current_user AS effective',
  );
  assert.equal(role.login, 'mati_broker');
  assert.equal(role.effective, 'mati_broker');
  say('MATI_ROLE_IDENTITY_PASS');
  const [roleFlags] = await query(
    "SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,rolinherit FROM pg_roles WHERE rolname='mati_broker'",
  );
  assert.ok(Object.values(roleFlags).every((value) => value === false));
  say('MATI_ROLE_FLAGS_PASS');
  // Inspect effective privileges by explicit role from the local admin
  // connection. The restricted login cannot resolve protected Auth names.
  const [deniedPrivileges] = await query(
    "SELECT has_table_privilege('mati_broker','auth.users','SELECT') AS users_read, has_table_privilege('mati_broker','auth.sessions','SELECT') AS sessions_read, has_table_privilege('mati_broker','auth.users','UPDATE') AS users_write, has_table_privilege('mati_broker','auth.sessions','DELETE') AS sessions_write, has_table_privilege('mati_broker','mati_private.control','UPDATE') AS enable_issue, has_table_privilege('mati_broker','mati_private.replay','DELETE') AS replay_delete, has_table_privilege('mati_broker','mati_private.lease','DELETE') AS lease_delete, has_schema_privilege('mati_broker','public','CREATE') AS public_create",
  );
  for (const [name, granted] of Object.entries(deniedPrivileges)) {
    if (granted !== false) say('MATI_UNEXPECTED_PRIVILEGE_' + name);
  }
  assert.ok(Object.values(deniedPrivileges).every((value) => value === false));
  for (const [statement, args] of [
    ['SELECT id FROM auth.users LIMIT 1', []],
    ['SELECT user_id FROM auth.sessions LIMIT 1', []],
    ['UPDATE mati_private.control SET issue_enabled=true', []],
    ['SELECT * FROM mati_private.find_owned_fixture($1::uuid)', [randomUUID()]],
    [
      'SELECT * FROM mati_private.count_owned_sessions($1::uuid)',
      [randomUUID()],
    ],
  ]) {
    await assert.rejects(
      restrictedQuery(statement, args),
      /^Error: MATI database query rejected$/,
    );
  }
  say('MATI_RESTRICTED_DB_ROLE_NEGATIVE_PASS');
  const [priv] = await query(
    "SELECT count(*)::text AS n FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_schema_privilege(r,'mati_private','USAGE') OR has_table_privilege(r,'mati_private.lease','SELECT') OR has_table_privilege(r,'mati_private.replay','INSERT') OR has_function_privilege(r,'mati_private.find_owned_fixture(uuid)','EXECUTE') OR has_function_privilege(r,'mati_private.count_owned_sessions(uuid)','EXECUTE')",
  );
  assert.equal(priv.n, '0');
  // A synthetic foreign account is not a MATI fixture. Even a forged lease
  // referencing that account must not reveal its data or session count.
  const foreignEmail = 'foreign-' + randomUUID() + '@example.com';
  const adminHeaders = {
    apikey: adminKey,
    'Content-Type': 'application/json',
  };
  if (adminKey.split('.').length === 3)
    adminHeaders.Authorization = 'Bearer ' + adminKey;
  const foreignResponse = await fetch(origin + '/auth/v1/admin/users', {
    method: 'POST',
    headers: adminHeaders,
    body: JSON.stringify({
      email: foreignEmail,
      password: randomUUID() + randomUUID(),
      email_confirm: true,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(foreignResponse.ok);
  const foreignUser = await foreignResponse.json();
  const forged = randomUUID();
  try {
    await restrictedQuery(
      "INSERT INTO mati_private.lease (id,run_id,attempt,state,user_id,expires_at) VALUES ($1::uuid,'900','1','cleaning',$2::uuid,clock_timestamp()+interval '5 minutes')",
      [forged, foreignUser.id],
    );
    for (const [statement, args] of [
      ['SELECT * FROM mati_private.find_owned_fixture($1::uuid)', [forged]],
      [
        'SELECT * FROM mati_private.count_owned_sessions($1::uuid)',
        [foreignUser.id],
      ],
    ]) {
      await assert.rejects(
        restrictedQuery(statement, args),
        /^Error: MATI database query rejected$/,
      );
    }
    say('MATI_FORGED_LEASE_FOREIGN_READ_DENIED_PASS');
  } finally {
    await psql('DELETE FROM mati_private.lease WHERE id=$1::uuid;', [forged]);
    const deleted = await fetch(
      origin + '/auth/v1/admin/users/' + foreignUser.id,
      {
        method: 'DELETE',
        headers: adminHeaders,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.ok(deleted.ok);
  }
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal((await call(broker, '/issue', identity('99'))).status, 409);
  assert.deepEqual(await counts(), ['0', '0']);
  say('MATI_PORTS_PRIVATE_DISABLED_PASS');
  await psql(
    'UPDATE mati_private.control SET issue_enabled=true WHERE singleton;',
  );
  const a = identity('100'),
    b = identity('101');
  const rs = await Promise.all([
    call(broker, '/issue', a),
    call(broker, '/issue', b),
  ]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
  const idx = rs.findIndex((r) => r.status === 201),
    win = idx === 0 ? '100' : '101',
    lose = idx === 0 ? '101' : '100';
  const credentials = await rs[idx].json();
  assert.equal(await signIn(credentials), credentials.userId);
  assert.equal(await signIn(credentials), credentials.userId);
  assert.deepEqual(await counts(), ['1', '2']);
  assert.equal((await call(broker, '/issue', idx === 0 ? a : b)).status, 409);
  assert.equal((await call(broker, '/cleanup', identity(lose))).status, 409);
  assert.equal(
    (await call(broker, '/cleanup', identity(win, '2'))).status,
    409,
  );
  assert.equal((await call(broker, '/cleanup', identity(win))).status, 200);
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  assert.equal((await call(broker, '/issue', identity(win))).status, 409);
  say('MATI_PORTS_REAL_AUTH_CONCURRENT_OWNER_CLEANUP_PASS');
  let captured;
  const ambiguous = createBroker({
    verifyIdentity,
    state,
    auth: {
      ...auth,
      create: async (input) => {
        captured = input;
        throw Error('injected before delayed provider result');
      },
    },
  });
  assert.equal((await call(ambiguous, '/issue', identity('200'))).status, 503);
  await psql(
    "UPDATE mati_private.lease SET retry_at=now()-interval '1 second' WHERE state='uncertain';",
  );
  assert.equal(await broker.reapOne(), 'pending');
  assert.equal(await open(), '1');
  assert.equal((await call(broker, '/issue', identity('201'))).status, 409);
  assert.deepEqual(await counts(), ['0', '0']);
  const delayed = await auth.create(captured);
  assert.equal(await signIn(captured), delayed.id);
  await psql(
    "UPDATE mati_private.lease SET retry_at=now()-interval '1 second' WHERE state='pending';",
  );
  assert.equal(await broker.reapOne(), 'cleaned');
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  say('MATI_PORTS_LATE_CREATE_QUARANTINE_RECOVERY_PASS');
  const res = await call(broker, '/issue', identity('300'));
  assert.equal(res.status, 201);
  const cr = await res.json();
  await signIn(cr);
  const claimed = await state.claimForRun(identities.get(identity('300')));
  assert.ok(claimed);
  assert.equal(await state.isCurrent(claimed), true);
  await psql(
    "UPDATE mati_private.lease SET claimed_at=now()-interval '121 seconds' WHERE state='cleaning';",
  );
  assert.equal(await state.isCurrent(claimed), false);
  const reclaims = await Promise.all([
    state.claimExpired(),
    state.claimExpired(),
  ]);
  assert.equal(reclaims.filter(Boolean).length, 1);
  assert.equal(await state.close(claimed), false);
  await psql(
    "UPDATE mati_private.lease SET claimed_at=now()-interval '121 seconds' WHERE state='cleaning';",
  );
  assert.equal(await broker.reapOne(), 'cleaned');
  assert.deepEqual(await counts(), ['0', '0']);
  say('MATI_PORTS_DURABLE_STALE_WORKER_RECOVERY_PASS');
  const mint = async () => {
    const rows = await schedulerQuery(
      'SELECT ticket FROM mati_private.mint_reaper_ticket()',
    );
    assert.ok(rows.length <= 1);
    return rows[0]?.ticket ?? null;
  };
  const scheduled = (token, path = '/reap') =>
    broker.handleScheduled(
      new Request('https://broker.invalid' + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      }),
    );
  const [schedulerRole] = await schedulerQuery(
    'SELECT session_user AS login, current_user AS effective',
  );
  assert.equal(schedulerRole.login, 'mati_scheduler');
  assert.equal(schedulerRole.effective, 'mati_scheduler');
  for (const [statement, args] of [
    ['SELECT * FROM mati_private.lease', []],
    ['SELECT * FROM mati_private.reaper_ticket', []],
    ['SELECT * FROM auth.users LIMIT 1', []],
    ['SELECT * FROM mati_private.claim_reaper_ticket($1)', ['a'.repeat(64)]],
  ]) {
    await assert.rejects(
      schedulerQuery(statement, args),
      /^Error: MATI database query rejected$/,
    );
  }
  await assert.rejects(
    restrictedQuery('SELECT * FROM mati_private.mint_reaper_ticket()'),
    /^Error: MATI database query rejected$/,
  );
  await assert.rejects(
    restrictedQuery('SELECT * FROM mati_private.reaper_ticket'),
    /^Error: MATI database query rejected$/,
  );
  say('MATI_SCHEDULER_ROLE_ISOLATION_PASS');
  const timed = await call(broker, '/issue', identity('350'));
  assert.equal(timed.status, 201);
  const timedCredentials = await timed.json();
  await signIn(timedCredentials);
  assert.equal(await mint(), null);
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
  );
  assert.equal(await mint(), null);
  assert.equal((await scheduled('invalid')).status, 401);
  assert.equal((await scheduled('a'.repeat(64))).status, 409);
  await psql(
    "UPDATE mati_private.lease SET expires_at=now()-interval '1 second' WHERE run_id='350';",
  );
  const expired = await mint();
  assert.match(expired, /^[0-9a-f]{64}$/);
  assert.equal(await mint(), null);
  assert.equal((await call(broker, '/cleanup', expired)).status, 401);
  assert.equal((await scheduled(expired, '/issue')).status, 400);
  await psql(
    "UPDATE mati_private.reaper_ticket SET expires_at=now()-interval '1 second';",
  );
  assert.equal((await scheduled(expired)).status, 409);
  const stale = await mint();
  assert.match(stale, /^[0-9a-f]{64}$/);
  assert.notEqual(stale, expired);
  await psql("UPDATE mati_private.lease SET epoch=epoch+1 WHERE run_id='350';");
  assert.equal((await scheduled(stale)).status, 409);
  const ticket = await mint();
  assert.match(ticket, /^[0-9a-f]{64}$/);
  assert.notEqual(ticket, stale);
  const [ticketState] = await query(
    'SELECT digest,consumed FROM mati_private.reaper_ticket',
  );
  assert.equal(
    ticketState.digest,
    createHash('sha256').update(ticket).digest('hex'),
  );
  assert.equal(ticketState.consumed, false);
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
  );
  assert.equal((await scheduled(ticket)).status, 409);
  assert.equal(await mint(), null);
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=true WHERE singleton;',
  );
  assert.equal((await scheduled(ticket)).status, 409);
  const replacement = await mint();
  assert.match(replacement, /^[0-9a-f]{64}$/);
  assert.notEqual(replacement, ticket);
  const scheduledResults = await Promise.all([
    scheduled(replacement),
    scheduled(replacement),
  ]);
  assert.equal((await scheduled(replacement)).status, 409);
  say('MATI_SCHEDULER_DISABLE_INVALIDATION_PASS');
  assert.deepEqual(scheduledResults.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await scheduled(ticket)).status, 409);
  assert.equal(await mint(), null);
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  await psql(
    'UPDATE mati_private.control SET scheduler_enabled=false WHERE singleton;',
  );
  say('MATI_SCHEDULER_DUE_TICKET_FENCING_REPLAY_CLEANUP_PASS');
  await proveTransport();
  await proveRuntime();
  const final = await call(broker, '/issue', identity('400'));
  assert.equal(final.status, 201);
  await psql(
    'UPDATE mati_private.control SET issue_enabled=false WHERE singleton;',
  );
  assert.equal((await call(broker, '/issue', identity('401'))).status, 409);
  assert.equal((await call(broker, '/cleanup', identity('400'))).status, 200);
  assert.deepEqual(await counts(), ['0', '0']);
  assert.equal(await open(), '0');
  await closeRestricted();
  await psql(
    'DROP SCHEMA mati_private CASCADE; DROP ROLE mati_broker; DROP ROLE mati_scheduler;',
  );
  const [removedRole] = await query(
    "SELECT count(*)::text AS n FROM pg_roles WHERE rolname IN ('mati_broker','mati_scheduler')",
  );
  assert.equal(removedRole.n, '0');
  const [schema] = await query(
    "SELECT count(*)::text AS n FROM information_schema.schemata WHERE schema_name='mati_private'",
  );
  assert.equal(schema.n, '0');
  say('MATI_PORTS_DISABLE_DRAIN_ROLLBACK_PASS');
  say('MATI_PORTS_REAL_LOCAL_INTEGRATION_PASS');
}
main()
  .catch(() => {
    say('MATI_PORTS_INTEGRATION_FAILED');
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await closeRestricted();
      await client.end({ timeout: 5 });
    } catch {
      say('MATI_DRIVER_CLOSE_FAILED');
      process.exitCode = 1;
    }
  });
