import { privateResponse } from '../http.mjs';
import { adminStatus, parseAdminRequest } from './contracts.mjs';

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
