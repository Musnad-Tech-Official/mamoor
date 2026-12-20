/* global process:readonly, URL:readonly */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Test-owned app rows and provider fixtures supplied by the disposable MATI
// runner. Two actual PostgreSQL connections exercise the shared write guard.
export async function verifyTask046Concurrency({
  databaseUrl,
  actor,
  subject,
  session,
}) {
  const db = new URL(databaseUrl);
  assert(
    ['127.0.0.1', 'localhost'].includes(db.hostname) &&
      db.port === '54322' &&
      db.pathname === '/postgres',
  );
  for (const id of [actor, subject, session])
    assert.match(id, /^[0-9a-f-]{36}$/);
  const mosque = randomUUID(),
    halaqa = randomUUID(),
    second = randomUUID(),
    context = randomUUID();
  const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
  const json = (v) => quote(JSON.stringify(v)) + '::jsonb';
  const claims = {
    role: 'authenticated',
    sub: actor,
    session_id: session,
    is_anonymous: false,
    aal: 'aal2',
  };
  const args = [
    '-XAtq',
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    'VERBOSITY=sqlstate',
    databaseUrl,
  ];
  const sql = (input) =>
    execFileSync('psql', args, {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15000,
    }).trim();
  const invoke = (op, data) =>
    `SELECT public.mamoor_${op.startsWith('staff.') ? 'staff' : 'account'}_operation('${context}',${quote(op)},${json(data)});`;
  const authenticated = `SELECT set_config('request.jwt.claims',${quote(JSON.stringify(claims))},true); SET LOCAL ROLE authenticated;`;
  const clients = new Set();
  function client() {
    const p = spawn('psql', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    clients.add(p);
    let out = '',
      err = '';
    p.stdout.on('data', (data) => {
      out += data;
    });
    p.stderr.on('data', (data) => {
      err += data;
    });
    const done = new Promise((resolve, reject) => {
      p.on('error', reject);
      p.on('close', (code) => {
        clients.delete(p);
        resolve({ code, out, err });
      });
    });
    return { p, done, output: () => out };
  }
  async function until(check) {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await delay(50);
    }
    throw Error('TASK046 concurrency barrier timeout');
  }
  try {
    sql(`BEGIN;
      INSERT INTO mamoor_authz.accounts(user_id,kind,status) VALUES('${actor}','local','active'),('${subject}','local','active');
      INSERT INTO mamoor_authz.mosque_scopes VALUES('${mosque}',true);
      INSERT INTO mamoor_authz.mosques(mosque_id,name,country,city,time_zone,status) VALUES('${mosque}','Concurrency','Test','Test','UTC','active');
      INSERT INTO mamoor_authz.halaqa_scopes VALUES('${mosque}','${halaqa}',true),('${mosque}','${second}',true);
      INSERT INTO mamoor_authz.role_grants(grant_id,user_id,role,mosque_id) VALUES('${context}','${actor}','mosque_admin','${mosque}');
      INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id) VALUES('${mosque}','${subject}'); COMMIT;`);
    const created = sql(
      `BEGIN; ${authenticated} ${invoke('staff.create', { mosqueId: mosque, subjectId: subject, type: 'teacher', name: 'Race fixture', requestId: randomUUID(), expectedRevision: 0 })} COMMIT;`,
    );
    const profile = JSON.parse(created.split('\n').at(-1));
    const assignment = {
      mosqueId: mosque,
      profileId: profile.profileId,
      halaqaId: halaqa,
      role: 'teacher',
      effectiveStart: '2026-01-01T00:00:00Z',
      expectedRevision: 1,
      reason: 'Concurrent fixture',
    };
    const contenders = [client(), client()];
    for (const c of contenders)
      c.p.stdin.end(
        `BEGIN; ${authenticated} ${invoke('staff.assign', { ...assignment, requestId: randomUUID() })} COMMIT;`,
      );
    const results = await Promise.all(contenders.map((c) => c.done));
    assert.equal(results.filter((r) => r.code === 0).length, 1);
    assert.equal(
      results.filter((r) => r.code !== 0 && r.err.includes('40001')).length,
      1,
    );
    assert.equal(
      sql(
        `SELECT count(*) FROM mamoor_authz.staff_assignments WHERE mosque_id='${mosque}' AND ended_at IS NULL;`,
      ),
      '1',
    );

    async function expectBlockedAssignmentDenied(lock, withdrawal) {
      const blocker = client();
      blocker.p.stdin.write(`BEGIN; ${lock}; SELECT 'TASK046_LOCK_HELD';\n`);
      await until(() => blocker.output().includes('TASK046_LOCK_HELD'));
      const application = 'task046_' + randomUUID();
      const waiter = client();
      waiter.p.stdin
        .end(`SET application_name=${quote(application)}; BEGIN; ${authenticated}
      ${invoke('staff.assign', { ...assignment, halaqaId: second, expectedRevision: 2, requestId: randomUUID() })} COMMIT;`);
      await until(
        () =>
          sql(
            `SELECT count(*) FROM pg_stat_activity WHERE application_name=${quote(application)} AND cardinality(pg_blocking_pids(pid))>0;`,
          ) === '1',
      );
      blocker.p.stdin.end(`${withdrawal} COMMIT;`);
      assert.equal((await blocker.done).code, 0);
      const denied = await waiter.done;
      assert(denied.code !== 0 && denied.err.includes('42501'));
    }
    // Halaqa lifecycle writers may lock only their own scope row.
    await expectBlockedAssignmentDenied(
      `UPDATE mamoor_authz.halaqa_scopes SET eligible=false WHERE mosque_id='${mosque}' AND halaqa_id='${second}'`,
      '',
    );
    sql(
      `UPDATE mamoor_authz.halaqa_scopes SET eligible=true WHERE mosque_id='${mosque}' AND halaqa_id='${second}';`,
    );
    await expectBlockedAssignmentDenied(
      'UPDATE mamoor_authz.admin_write_guard SET singleton=true WHERE singleton',
      `${authenticated} ${invoke('account.transition', { mosqueId: mosque, subjectId: subject, status: 'suspended', expectedRevision: 1, requestId: randomUUID(), reason: 'Concurrent eligibility withdrawal' })}`,
    );
    assert.equal(
      sql(
        `SELECT count(*) FROM mamoor_authz.staff_assignments WHERE mosque_id='${mosque}' AND ended_at IS NULL;`,
      ),
      '0',
    );
    assert.equal(
      sql(
        `SELECT count(*) FROM mamoor_authz.role_grants WHERE user_id='${subject}' AND mosque_id='${mosque}' AND revoked_at IS NULL;`,
      ),
      '0',
    );
    process.stdout.write(
      'MATI_TASK046_CONCURRENT_ASSIGNMENT_AND_ELIGIBILITY_PASS\n',
    );
  } finally {
    for (const p of clients) p.kill('SIGTERM');
    // Removal is bounded by this run's generated mosque and supplied users.
    sql(`BEGIN;
      DELETE FROM mamoor_authz.staff_assignments WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.staff_profiles WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.local_admin_requests WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.local_memberships WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.role_grant_events WHERE grant_id IN(SELECT grant_id FROM mamoor_authz.role_grants WHERE mosque_id='${mosque}');
      DELETE FROM mamoor_authz.role_grants WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.halaqa_scopes WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.mosques WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.mosque_scopes WHERE mosque_id='${mosque}';
      DELETE FROM mamoor_authz.accounts WHERE user_id IN('${actor}','${subject}'); COMMIT;`);
    assert.equal(
      sql(`SELECT NOT EXISTS (SELECT FROM mamoor_authz.mosque_scopes WHERE mosque_id='${mosque}')
        AND NOT EXISTS (SELECT FROM mamoor_authz.accounts WHERE user_id IN ('${actor}','${subject}'));`),
      't',
    );
    process.stdout.write('MATI_TASK046_CONCURRENCY_CLEANUP_PASS\n');
  }
}
