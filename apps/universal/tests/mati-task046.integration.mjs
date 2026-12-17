/* global process:readonly */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { findInvitation } from './mati-mosque.integration.mjs';

const mark = (name) => process.stdout.write(name + '\n');

// Runs while the securely activated first mosque administrator still has AAL2.
// All Auth and SQL calls are confined by the caller's disposable endpoint guard.
export async function verifyTask046({
  mosqueId,
  mosqueAdmin,
  contextId,
  platformCookie,
  platformContextId,
  request,
  body,
  nativeSession,
  origin,
  sql,
  localAddress,
  secondAddress,
  providerLoss,
  signIn,
  assure,
}) {
  const address = localAddress;
  const password = randomBytes(32).toString('base64url') + 'aA1!';
  const reason = 'Synthetic TASK046 verification';
  const invoke = (
    operation,
    data,
    cookie = mosqueAdmin,
    context = contextId,
    status = 200,
  ) =>
    body('/admin/v1/operation', request(operation, data, context), {
      cookie,
      status,
    });
  const base = {
    mosqueId,
    reason,
    expectedRevision: 0,
    requestId: randomUUID(),
    email: '  ' + address.toUpperCase() + '  ',
    fullName: 'Synthetic Local Account',
    preferredLanguage: 'ar',
  };
  const deniedFirstAdmin = await invoke(
    'mosque.inviteFirstAdmin',
    {
      mosqueId,
      email: address,
      expectedRevision: 1,
      requestId: randomUUID(),
      reason,
    },
    mosqueAdmin,
    contextId,
    403,
  );
  assert.equal(deniedFirstAdmin.kind, 'error');
  providerLoss.nextInviteResponse = true;
  const reconciled = await body(
    '/admin/v1/operation',
    request('account.provision', base, contextId),
    {
      cookie: mosqueAdmin,
    },
  );
  // The existing provider hook binds the committed identity even when its HTTP
  // response is lost; the narrow finish RPC confirms that same request.
  assert.equal(reconciled.kind, 'ok');
  assert.equal(reconciled.data.invitation.status, 'delivered');
  assert.equal(providerLoss.observed, true);
  const retry = await invoke('account.provision', base);
  assert.equal(retry.kind, 'ok');
  assert.equal(retry.data.requestId, base.requestId);
  assert.equal(retry.data.invitation.email, address);
  assert(
    ['delivered', 'eligible', 'activated'].includes(
      retry.data.invitation.status,
    ),
  );
  assert.equal(
    (
      await invoke(
        'account.provision',
        { ...base, email: 'changed-' + address },
        mosqueAdmin,
        contextId,
        409,
      )
    ).kind,
    'error',
  );
  assert.equal(
    (
      await invoke(
        'account.provision',
        { ...base, requestId: randomUUID() },
        mosqueAdmin,
        contextId,
        403,
      )
    ).kind,
    'error',
  );
  assert.equal(
    sql(`SELECT count(*) FROM auth.users WHERE lower(email)=:'address';`, {
      address,
    }),
    '1',
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM mamoor_authz.accounts a JOIN auth.users u ON a.user_id=u.id WHERE lower(u.email)=:'address';`,
      { address },
    ),
    '0',
  );
  assert.equal(
    (
      await invoke(
        'account.list',
        { mosqueId },
        platformCookie,
        platformContextId,
        403,
      )
    ).kind,
    'error',
  );
  mark('MATI_TASK046_PROVIDER_LOST_RESPONSE_RECOVERY_PASS');
  mark('MATI_TASK046_ACCOUNT_PENDING_RETRY_DENIAL_PASS');

  const tokenHash = await findInvitation(address, origin);
  providerLoss.nextCompletion = true;
  assert.equal(
    (
      await body(
        '/auth/activation/consume',
        { tokenHash, password },
        { status: 503 },
      )
    ).kind,
    'blocked',
  );
  assert.equal(providerLoss.completionObserved, true);
  assert.equal(
    sql(
      `SELECT count(*) FROM mamoor_authz.accounts a JOIN auth.users u ON a.user_id=u.id WHERE lower(u.email)=:'address';`,
      { address },
    ),
    '0',
  );
  assert.deepEqual(
    (await invoke('account.provision', base)).data.invitation.status,
    'activated',
  );
  mark('MATI_TASK046_ACTIVATION_PARTIAL_RECONCILIATION_PASS');
  assert.equal(
    (
      await body(
        '/auth/activation/consume',
        { tokenHash, password },
        { status: 503 },
      )
    ).kind,
    'blocked',
  );
  const localCookie = await signIn(address, password);
  await assure(localCookie);
  assert.deepEqual(
    (await body('/auth/contexts', {}, { cookie: localCookie })).contexts,
    [],
  );
  const account = await invoke('account.list', { mosqueId });
  assert.equal(account.kind, 'ok');
  const local = account.data.items.find((item) => item.email === address);
  assert(local?.subjectId);
  assert.equal(local.status, 'active');
  const read = await invoke('account.get', {
    mosqueId,
    subjectId: local.subjectId,
  });
  assert.equal(read.data.subjectId, local.subjectId);
  const halaqaId = randomUUID();
  sql(
    `INSERT INTO mamoor_authz.halaqa_scopes(mosque_id,halaqa_id,eligible)
       VALUES (:'mosque', :'halaqa', true);`,
    { mosque: mosqueId, halaqa: halaqaId },
  );
  const teacher = await invoke('staff.create', {
    mosqueId,
    subjectId: local.subjectId,
    type: 'teacher',
    name: 'Synthetic Teacher',
    expectedRevision: 0,
    requestId: randomUUID(),
  });
  assert.equal(teacher.kind, 'ok');
  teacher.data = (
    await invoke('staff.edit', {
      mosqueId,
      profileId: teacher.data.profileId,
      name: 'Synthetic Teacher Updated',
      joiningDate: '2026-01-01',
      notes: 'Synthetic administrative note',
      expectedRevision: teacher.data.revision,
      requestId: randomUUID(),
    })
  ).data;
  assert.equal(teacher.data.joiningDate, '2026-01-01');
  assert.equal(teacher.data.notes, 'Synthetic administrative note');
  const supervisor = await invoke('staff.create', {
    mosqueId,
    subjectId: local.subjectId,
    type: 'supervisor',
    name: 'Synthetic Supervisor',
    expectedRevision: 0,
    requestId: randomUUID(),
  });
  assert.equal(supervisor.kind, 'ok');
  const profileId = teacher.data.profileId;
  assert(profileId && supervisor.data.profileId);
  const assignment = await invoke('staff.assign', {
    mosqueId,
    profileId,
    halaqaId,
    role: 'teacher',
    effectiveStart: new Date(Date.now() - 1000).toISOString(),
    expectedRevision: teacher.data.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.equal(assignment.kind, 'ok');
  const assignmentId = assignment.data.assignments.find(
    (item) => item.halaqaId === halaqaId,
  )?.assignmentId;
  assert(assignmentId);
  const secondInvite = {
    ...base,
    email: secondAddress,
    requestId: randomUUID(),
  };
  assert.equal(
    (await invoke('account.provision', secondInvite)).data.invitation.status,
    'delivered',
  );
  const secondProof = await findInvitation(secondAddress, origin);
  assert.equal(
    (
      await body('/auth/activation/consume', {
        tokenHash: secondProof,
        password,
      })
    ).kind,
    'password-updated',
  );
  const secondAccount = (
    await invoke('account.list', { mosqueId, search: secondAddress })
  ).data.items[0];
  assert.equal(secondAccount.email, secondAddress);
  const secondTeacher = await invoke('staff.create', {
    mosqueId,
    subjectId: secondAccount.subjectId,
    type: 'teacher',
    name: 'Synthetic Second Teacher',
    expectedRevision: 0,
    requestId: randomUUID(),
  });
  assert.equal(
    (
      await invoke('staff.assign', {
        mosqueId,
        profileId: secondTeacher.data.profileId,
        halaqaId,
        role: 'teacher',
        effectiveStart: new Date(Date.now() - 1000).toISOString(),
        expectedRevision: 1,
        requestId: randomUUID(),
        reason,
      })
    ).kind,
    'ok',
  );
  assert.equal(
    sql(
      `SELECT count(*) FROM mamoor_authz.staff_assignments WHERE mosque_id=:'mosque' AND halaqa_id=:'halaqa' AND role='teacher' AND ended_at IS NULL;`,
      { mosque: mosqueId, halaqa: halaqaId },
    ),
    '2',
  );
  const localContexts = (
    await body('/auth/contexts', {}, { cookie: localCookie })
  ).contexts;
  assert.equal(localContexts.length, 1);
  assert.equal(localContexts[0].halaqaId, halaqaId);
  const personal = {
    mosqueId,
    fullName: 'Synthetic Personal Update',
    preferredLanguage: 'en',
    phone: '+0000000000',
    expectedRevision: local.revision,
    requestId: randomUUID(),
    reason,
  };
  assert.equal(
    (
      await invoke(
        'account.editPersonal',
        { ...personal, role: 'mosque_admin' },
        localCookie,
        localContexts[0].id,
        400,
      )
    ).kind,
    'error',
  );
  assert.equal(
    (
      await invoke(
        'account.editPersonal',
        { ...personal, subjectId: randomUUID() },
        localCookie,
        localContexts[0].id,
        400,
      )
    ).kind,
    'error',
  );
  const personalResult = await invoke(
    'account.editPersonal',
    personal,
    localCookie,
    localContexts[0].id,
  );
  assert.equal(personalResult.data.subjectId, local.subjectId);
  assert.equal(personalResult.data.fullName, personal.fullName);
  assert.equal(personalResult.data.roles.length, 1);
  assert.equal(personalResult.data.roles[0].role, 'teacher');
  local.revision = personalResult.data.revision;
  mark('MATI_TASK046_PERSONAL_FIELDS_NO_SELF_GRANT_PASS');
  assert.equal(
    (
      await invoke(
        'staff.list',
        { mosqueId },
        localCookie,
        localContexts[0].id,
        403,
      )
    ).kind,
    'error',
  );
  const localNative = nativeSession;
  const ended = await invoke('staff.endAssignment', {
    mosqueId,
    profileId,
    assignmentId,
    expectedRevision: assignment.data.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.equal(ended.kind, 'ok');
  assert(
    ended.data.assignments.some(
      (item) => item.assignmentId === assignmentId && item.endedAt,
    ),
  );
  assert.deepEqual(
    (await body('/auth/contexts', {}, { cookie: localCookie })).contexts,
    [],
  );
  assert.equal(
    (
      await invoke(
        'account.list',
        { mosqueId },
        localCookie,
        localContexts[0].id,
        403,
      )
    ).kind,
    'error',
  );
  mark('MATI_TASK046_STAFF_ASSIGNMENT_HISTORY_PASS');
  const secondHalaqa = randomUUID();
  sql(
    `INSERT INTO mamoor_authz.halaqa_scopes VALUES(:'mosque',:'halaqa',true);`,
    { mosque: mosqueId, halaqa: secondHalaqa },
  );
  let supervisorRevision = supervisor.data.revision;
  for (const target of [halaqaId, secondHalaqa]) {
    const linked = await invoke('staff.assign', {
      mosqueId,
      profileId: supervisor.data.profileId,
      halaqaId: target,
      role: 'supervisor',
      effectiveStart: new Date(Date.now() - 1000).toISOString(),
      expectedRevision: supervisorRevision,
      requestId: randomUUID(),
      reason,
    });
    supervisorRevision = linked.data.revision;
  }
  assert.equal(
    (await body('/auth/contexts', {}, { cookie: localCookie })).contexts.length,
    2,
  );
  const suspendedProfile = await invoke('staff.transition', {
    mosqueId,
    profileId: supervisor.data.profileId,
    status: 'suspended',
    expectedRevision: supervisorRevision,
    requestId: randomUUID(),
    reason,
  });
  assert.deepEqual(
    (await body('/auth/contexts', {}, { cookie: localCookie })).contexts,
    [],
  );
  const restoredProfile = await invoke('staff.transition', {
    mosqueId,
    profileId: supervisor.data.profileId,
    status: 'active',
    expectedRevision: suspendedProfile.data.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.equal(restoredProfile.data.assignments.length, 2);
  assert(restoredProfile.data.assignments.every((item) => item.endedAt));
  assert.deepEqual(
    (await body('/auth/contexts', {}, { cookie: localCookie })).contexts,
    [],
  );
  mark('MATI_TASK046_MULTIPLE_STAFF_SCOPES_AND_REVOCATION_PASS');

  const suspension = await invoke('account.transition', {
    mosqueId,
    subjectId: local.subjectId,
    status: 'suspended',
    expectedRevision: local.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.equal(suspension.kind, 'ok');
  assert.equal(suspension.data.status, 'suspended');
  const deniedLogin = await body('/auth/sign-in', { email: address, password });
  assert.notEqual(deniedLogin.kind, 'identity-verified');
  const restoredAccount = await invoke('account.transition', {
    mosqueId,
    subjectId: local.subjectId,
    status: 'active',
    expectedRevision: suspension.data.revision,
    requestId: randomUUID(),
    reason,
  });
  const restoredCookie = await signIn(address, password);
  assert.deepEqual(
    (await body('/auth/contexts', {}, { cookie: restoredCookie })).contexts,
    [],
  );
  await body('/auth/sign-out', {}, { cookie: restoredCookie });
  const archivedAccount = await invoke('account.transition', {
    mosqueId,
    subjectId: local.subjectId,
    status: 'archived',
    expectedRevision: restoredAccount.data.revision,
    requestId: randomUUID(),
    reason,
  });
  assert.notEqual(
    (await body('/auth/sign-in', { email: address, password })).kind,
    'identity-verified',
  );
  assert.equal(
    (
      await invoke(
        'account.transition',
        {
          mosqueId,
          subjectId: local.subjectId,
          status: 'active',
          expectedRevision: archivedAccount.data.revision,
          requestId: randomUUID(),
          reason,
        },
        mosqueAdmin,
        contextId,
        403,
      )
    ).kind,
    'error',
  );
  mark('MATI_TASK046_ACCOUNT_LIFECYCLE_NO_SCOPE_RESTORE_PASS');
  const nativeRead = await localNative(
    request('account.list', { mosqueId }, contextId),
  );
  assert.equal(nativeRead.status, 200);
  assert.equal((await nativeRead.json()).kind, 'ok');
  await body('/auth/sign-out', {}, { cookie: localCookie });
  mark('MATI_TASK046_REAL_AUTH_POSTGRES_PASS');
  return address;
}
