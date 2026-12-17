/* global process:readonly, Buffer:readonly */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { verifyTask046Concurrency } from '../../../supabase/tests/task046-concurrency.mjs';

const marker = (name) => process.stdout.write(name + '\n');
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

// The caller verifies the exact disposable MATI endpoint and restricts the
// network client to the provider fixture methods and authorization RPCs.
export async function runAuthorizationProof({ admin, make, databaseUrl }) {
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const users = [];
  const mosque = randomUUID();
  const halaqa = randomUUID();
  const grant = randomUUID();
  const firstAdminGrant = randomUUID();
  const secondAdminGrant = randomUUID();
  const platformGrant = randomUUID();

  function sql(args, input) {
    return execFileSync(
      'psql',
      ['-XAtq', '-v', 'ON_ERROR_STOP=1', databaseUrl, ...args],
      {
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: 15000,
      },
    );
  }

  async function rpc(client, name, args) {
    const result = await client.rpc(name, args);
    assert.equal(result.error, null);
    return result.data;
  }

  async function createFixture() {
    const email = 'mati-authorization-' + randomUUID() + '@example.com';
    const user = { email, id: null };
    users.push(user);
    const result = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    assert.equal(result.error, null);
    assert.match(result.data.user.id, UUID);
    user.id = result.data.user.id;
    return user;
  }

  try {
    for (const file of [
      '20261212070000_authorization_foundation.sql',
      '20261212071000_scoped_authorization.sql',
      '20261212072000_authorization_rls.sql',
      '20261212073000_authorization_sessions.sql',
      '20261212151919_mosque_operations.sql',
      '20261213100000_task046_accounts_staff.sql',
    ])
      sql(['-f', 'supabase/migrations/' + file]);
    sql(['-c', "NOTIFY pgrst, 'reload schema'"]);

    const local = await createFixture();
    const platform = await createFixture();
    const subject = await createFixture();
    async function signIn(user) {
      const client = make();
      const result = await client.auth.signInWithPassword({
        email: user.email,
        password,
      });
      assert.equal(result.error, null);
      const token = result.data.session.access_token;
      const { session_id: session } = JSON.parse(
        Buffer.from(token.split('.')[1], 'base64url'),
      );
      assert.match(session, UUID);
      return { client, token, session };
    }

    const { client, token, session } = await signIn(local);
    const platformAuth = await signIn(platform);
    const subjectAuth = await signIn(subject);

    const fixture = [
      '-v',
      'local_user=' + local.id,
      '-v',
      'platform_user=' + platform.id,
      '-v',
      'subject_user=' + subject.id,
      '-v',
      'local_session=' + session,
      '-v',
      'platform_session=' + platformAuth.session,
      '-v',
      'subject_session=' + subjectAuth.session,
    ];
    for (const [file, expected] of [
      ['authorization_foundation', 'AUTHORIZATION_FOUNDATION_PASS'],
      ['scoped_authorization', 'SCOPED_AUTHORIZATION_PASS'],
      ['authorization_rls', 'AUTHORIZATION_RLS_PASS'],
      ['mosque_operations', 'MOSQUE_OPERATIONS_PASS'],
      ['task046_operations', 'TASK046_DATABASE_PASS'],
    ]) {
      const log = sql([
        ...fixture,
        '-f',
        'supabase/tests/' + file + '.test.sql',
      ]);
      assert(log.split(/\r?\n/).includes(expected));
      if (file === 'authorization_rls')
        assert(
          log.split(/\r?\n/).includes('AUTHORIZATION_ACCOUNT_LIFECYCLE_PASS'),
        );
    }
    marker('MATI_AUTHORIZATION_DATABASE_PASS');
    await verifyTask046Concurrency({
      databaseUrl,
      actor: local.id,
      subject: subject.id,
      session,
    });

    const scopes = [
      ...fixture,
      '-v',
      'mosque=' + mosque,
      '-v',
      'halaqa=' + halaqa,
      '-v',
      'grant=' + grant,
      '-v',
      'first_admin=' + firstAdminGrant,
      '-v',
      'second_admin=' + secondAdminGrant,
      '-v',
      'platform_grant=' + platformGrant,
    ];
    sql(
      scopes,
      `BEGIN;
       INSERT INTO mamoor_authz.accounts (user_id, kind, status)
       VALUES (:'local_user', 'local', 'active'), (:'subject_user', 'local', 'active'),
         (:'platform_user', 'platform', 'active');
       INSERT INTO mamoor_authz.mosque_scopes VALUES (:'mosque', true);
       INSERT INTO mamoor_authz.halaqa_scopes VALUES (:'mosque', :'halaqa', true);
       INSERT INTO mamoor_authz.role_grants (grant_id, user_id, role, mosque_id, halaqa_id)
       VALUES (:'grant', :'local_user', 'teacher', :'mosque', :'halaqa'),
         (:'first_admin', :'local_user', 'mosque_admin', :'mosque', NULL),
         (:'second_admin', :'subject_user', 'mosque_admin', :'mosque', NULL),
         (:'platform_grant', :'platform_user', 'super_admin', NULL, NULL);
       COMMIT;`,
    );

    function race(subject, previousGrant) {
      return new Promise((resolve, reject) => {
        const child = spawn(
          'psql',
          [
            '-XAtq',
            '-v',
            'ON_ERROR_STOP=1',
            databaseUrl,
            ...scopes,
            '-v',
            'candidate=' + subject,
            '-v',
            'previous=' + previousGrant,
          ],
          { stdio: ['pipe', 'ignore', 'ignore'], timeout: 15000 },
        );
        child.once('error', reject);
        child.once('exit', (code) => resolve(code));
        child.stdin.once('error', reject);
        child.stdin.end(`BEGIN;
          SELECT mamoor_authz.change_role_grant(
            :'platform_user', :'platform_grant', :'candidate', NULL, NULL, NULL, :'previous'
          );
          SELECT pg_sleep(0.25);
          COMMIT;`);
      });
    }

    assert.deepEqual(
      (
        await Promise.all([
          race(local.id, firstAdminGrant),
          race(subject.id, secondAdminGrant),
        ])
      ).sort(),
      [0, 3],
    );
    assert.equal(
      sql(
        scopes,
        `SELECT count(*) FROM mamoor_authz.role_grants
        WHERE mosque_id = :'mosque' AND role = 'mosque_admin' AND revoked_at IS NULL;`,
      ).trim(),
      '1',
    );
    marker('MATI_AUTHORIZATION_LAST_ADMIN_CONCURRENCY_PASS');

    const caller = make(token);
    assert.equal(await rpc(caller, 'mamoor_account_eligible'), true);
    assert.deepEqual(await rpc(caller, 'mamoor_authorization_contexts'), [
      {
        grant_id: grant,
        role: 'teacher',
        mosque_id: mosque,
        halaqa_id: halaqa,
      },
    ]);
    assert.equal(
      await rpc(caller, 'mamoor_validate_context', { context_id: grant }),
      true,
    );
    assert.equal(
      await rpc(caller, 'mamoor_validate_context', {
        context_id: randomUUID(),
      }),
      false,
    );
    assert((await make().rpc('mamoor_authorization_contexts')).error);

    sql(
      ['-v', 'grant=' + grant],
      `UPDATE mamoor_authz.role_grants
      SET revoked_at = statement_timestamp() WHERE grant_id = :'grant';`,
    );
    assert.equal(
      await rpc(caller, 'mamoor_validate_context', { context_id: grant }),
      false,
    );
    assert.deepEqual(await rpc(caller, 'mamoor_authorization_contexts'), []);

    assert.equal((await client.auth.signOut({ scope: 'local' })).error, null);
    assert.equal(await rpc(caller, 'mamoor_account_eligible'), false);
    for (const fixture of [platformAuth, subjectAuth])
      assert.equal(
        (await fixture.client.auth.signOut({ scope: 'local' })).error,
        null,
      );
    marker('MATI_AUTHORIZATION_REAL_PROVIDER_PASS');
  } finally {
    if (users.length === 3 && users.every((user) => user.id)) {
      sql(
        [
          '-v',
          'owner=' + users[0].id,
          '-v',
          'platform=' + users[1].id,
          '-v',
          'subject=' + users[2].id,
          '-v',
          'mosque=' + mosque,
        ],
        `BEGIN;
         DELETE FROM mamoor_authz.role_grant_events WHERE actor_id = :'platform';
         DELETE FROM mamoor_authz.role_grants WHERE user_id IN (:'owner', :'platform', :'subject');
         DELETE FROM mamoor_authz.accounts WHERE user_id IN (:'owner', :'platform', :'subject');
         DELETE FROM mamoor_authz.halaqa_scopes WHERE mosque_id = :'mosque';
         DELETE FROM mamoor_authz.mosque_scopes WHERE mosque_id = :'mosque';
         COMMIT;`,
      );
    }

    if (users.length) {
      const listed = await admin.auth.admin.listUsers({ page: 1, perPage: 20 });
      assert.equal(listed.error, null);
      const synthetic = new Set(users.map(({ email }) => email));
      for (const user of listed.data.users) {
        if (synthetic.has(user.email))
          assert.equal(
            (await admin.auth.admin.deleteUser(user.id)).error,
            null,
          );
      }
    }
    const remaining = sql([
      '-c',
      'SELECT (SELECT count(*) FROM auth.users), (SELECT count(*) FROM auth.sessions), (SELECT count(*) FROM mamoor_authz.accounts);',
    ]);
    assert.equal(remaining.trim(), '0|0|0');
    marker('MATI_AUTHORIZATION_FIXTURE_CLEANUP_PASS');
  }
}
