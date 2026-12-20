import { privateResponse } from '../http.mjs';
import { createAccountActions } from '../account-actions.mjs';
import { createAssuranceService } from '../assurance.mjs';
import { createAuthorizationProvider } from '../authorization.mjs';
import { createSessionService } from '../session.mjs';
import { createSupabaseProvider } from '../supabase.mjs';
import { adminStatus, parseAdminRequest } from './contracts.mjs';
import { accountOperationNames, createAccountOperations } from './accounts.mjs';
import { createStaffOperations, staffOperationNames } from './staff.mjs';
import {
  createInviteProvisioner,
  createMosqueOperations,
  mosqueOperationNames,
} from './mosques.mjs';

function failure(code) {
  return privateResponse({ kind: 'error', code }, adminStatus[code]);
}

/**
 * Dispatch after the verified session boundary. Route owners validate the
 * operation data and project response fields. SQL rechecks current authority.
 */
export function createAdminRouter(operations) {
  const handlers = new Map(Object.entries(operations));
  return async function dispatch(session, input) {
    if (!session) return failure('unauthorized');
    const request = parseAdminRequest(input);
    if (!request) return failure('invalid');
    const handle = handlers.get(request.operation);
    if (!handle) return failure('invalid');
    try {
      const result = await handle({
        session,
        contextId: request.contextId,
        operation: request.operation,
        data: request.data,
      });
      if (result?.kind === 'ok' && Object.hasOwn(result, 'data'))
        return privateResponse({ kind: 'ok', data: result.data }, 200);
      if (
        result?.kind === 'error' &&
        typeof result.code === 'string' &&
        Object.hasOwn(adminStatus, result.code)
      )
        return failure(result.code);
      return failure('unconfirmed');
    } catch {
      return failure('unconfirmed');
    }
  };
}

/**
 * Normal protected application composition. The two factories are supplied by
 * the server: caller-token and privileged clients never share credentials.
 */
export function createAdminSessionService({
  origin,
  store,
  makeClient,
  makeAdminClient,
  operations = {},
}) {
  const invite = createInviteProvisioner(makeAdminClient);
  const mosque = createMosqueOperations({
    makeClient,
    provisionInvite: invite.provisionInvite,
  });
  const handlers = Object.fromEntries([
    ...mosqueOperationNames.map((name) => [name, mosque]),
    ...accountOperationNames.map((name) => [
      name,
      createAccountOperations({
        makeClient,
        provisionInvite: invite.provisionInvite,
      }),
    ]),
    ...staffOperationNames.map((name) => [
      name,
      createStaffOperations({ makeClient }),
    ]),
  ]);
  return createSessionService({
    origin,
    store,
    provider: createSupabaseProvider(makeClient),
    assurance: createAssuranceService(makeClient),
    authorization: createAuthorizationProvider(makeClient),
    accountActions: createAccountActions({
      origin,
      makeClient,
      completeInvite: invite.completeInvite,
    }),
    admin: createAdminRouter({ ...operations, ...handlers }),
  });
}
