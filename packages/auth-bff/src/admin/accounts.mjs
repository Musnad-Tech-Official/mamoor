// Ordinary operations use the caller token. Provisioning receives only a
// database-owned request key through the existing isolated invite capability.
export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const error = (code) => ({ kind: 'error', code });
export const lifecycleStates = new Set(['active', 'suspended', 'archived']);
const invitationStates = new Set([
  'pending',
  'delivered',
  'eligible',
  'activated',
  'expired',
]);
const roleNames = new Set(['mosque_admin', 'teacher', 'supervisor']);
const read = new Set(['account.list', 'account.get']);
export const accountOperationNames = Object.freeze([
  ...read,
  'account.provision',
  'account.transition',
]);

export function rpcError(failure) {
  return error(
    {
      22023: 'invalid',
      '22P02': 'invalid',
      42501: 'forbidden',
      P0002: 'missing',
      40001: 'conflict',
      23505: 'conflict',
      P0001: 'unconfirmed',
      PGRST301: 'unauthorized',
    }[failure?.code] ?? 'unavailable',
  );
}

export function validFields(data, allowed, required) {
  return (
    data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.keys(data).every((key) => allowed.includes(key)) &&
    required.every((key) => Object.hasOwn(data, key)) &&
    Object.entries(data).every(([key, value]) => {
      if (key === 'limit')
        return Number.isInteger(value) && value >= 1 && value <= 100;
      if (key === 'expectedRevision')
        return Number.isSafeInteger(value) && value >= 0;
      if (key.endsWith('Id') || key === 'cursor')
        return typeof value === 'string' && uuid.test(value);
      return (
        typeof value === 'string' &&
        value.trim().length > 0 &&
        value.length <= (key === 'email' ? 254 : key === 'reason' ? 400 : 120)
      );
    })
  );
}

export function validPage(value, limit, project) {
  if (
    !Array.isArray(value?.items) ||
    value.items.length > (limit ?? 25) ||
    !(value.nextCursor === null || uuid.test(value.nextCursor))
  )
    return null;
  const items = value.items.map(project);
  return items.every(Boolean) ? { items, nextCursor: value.nextCursor } : null;
}

function account(value, mosqueId, subjectId) {
  if (
    !uuid.test(value?.subjectId) ||
    value.mosqueId !== mosqueId.toLowerCase() ||
    (subjectId && value.subjectId !== subjectId.toLowerCase()) ||
    typeof value.email !== 'string' ||
    value.email.length > 254 ||
    !['pending', ...lifecycleStates].includes(value.status) ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !Array.isArray(value.roles) ||
    !value.roles.every(
      (role) =>
        roleNames.has(role?.role) &&
        (role.halaqaId === null || uuid.test(role.halaqaId)),
    )
  )
    return null;
  return {
    subjectId: value.subjectId,
    mosqueId: value.mosqueId,
    email: value.email,
    status: value.status,
    revision: value.revision,
    roles: value.roles.map(({ role, halaqaId }) => ({ role, halaqaId })),
  };
}

const listFields = ['mosqueId', 'search', 'status', 'limit', 'cursor'];
const commonMutation = ['mosqueId', 'requestId', 'expectedRevision', 'reason'];
export function createAccountOperations({ makeClient, provisionInvite }) {
  return async function accountOperation({
    session,
    contextId,
    operation,
    data,
  }) {
    if (!session?.access_token) return error('unauthorized');
    const fields =
      operation === 'account.list'
        ? [listFields, ['mosqueId']]
        : operation === 'account.get'
          ? [
              ['mosqueId', 'subjectId'],
              ['mosqueId', 'subjectId'],
            ]
          : operation === 'account.provision'
            ? [
                [...commonMutation, 'email'],
                [...commonMutation, 'email'],
              ]
            : operation === 'account.transition'
              ? [
                  [...commonMutation, 'subjectId', 'status'],
                  [...commonMutation, 'subjectId', 'status'],
                ]
              : null;
    if (
      !uuid.test(contextId) ||
      !fields ||
      !validFields(data, ...fields) ||
      (data.status && !lifecycleStates.has(data.status)) ||
      (operation === 'account.provision' &&
        (data.expectedRevision !== 0 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email.trim())))
    )
      return error('invalid');
    const call = () =>
      makeClient(session.access_token).rpc('mamoor_account_operation', {
        context_id: contextId,
        operation,
        data,
      });
    function checked(response) {
      if (response?.error) return rpcError(response.error);
      const value = response?.data;
      let projected;
      if (operation === 'account.list')
        projected = validPage(value, data.limit, (item) =>
          account(item, data.mosqueId),
        );
      else if (operation === 'account.provision') {
        const invite = value?.invitation;
        if (
          value?.mosqueId !== data.mosqueId.toLowerCase() ||
          invite?.email !== data.email.trim().toLowerCase() ||
          !invitationStates.has(invite.status) ||
          (invite.subjectId !== undefined && !uuid.test(invite.subjectId))
        )
          return error('unconfirmed');
        projected = {
          mosqueId: value.mosqueId,
          invitation: {
            email: invite.email,
            status: invite.status,
            ...(invite.subjectId === undefined
              ? {}
              : { subjectId: invite.subjectId }),
          },
        };
      } else projected = account(value, data.mosqueId, data.subjectId);
      if (!projected) return error('unconfirmed');
      if (!read.has(operation)) {
        if (value.requestId !== data.requestId.toLowerCase())
          return error('unconfirmed');
        projected.requestId = value.requestId;
      }
      return { kind: 'ok', data: projected };
    }
    try {
      const result = checked(await call());
      if (result.kind !== 'ok' || operation !== 'account.provision')
        return result;
      const status = result.data.invitation.status;
      if (['delivered', 'activated', 'eligible'].includes(status))
        return result;
      if (status === 'expired') return error('conflict');
      if (!provisionInvite) return error('unavailable');
      const delivery = await provisionInvite(data.requestId);
      if (delivery.kind !== 'ok') return delivery;
      // Recheck current scope/authority after the external provider operation.
      const refreshed = checked(await call());
      if (refreshed.kind !== 'ok') return refreshed;
      return ['delivered', 'activated', 'eligible'].includes(
        refreshed.data.invitation.status,
      )
        ? refreshed
        : error('unconfirmed');
    } catch {
      return error(read.has(operation) ? 'unavailable' : 'unconfirmed');
    }
  };
}
