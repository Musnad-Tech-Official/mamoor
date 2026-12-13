// Caller-token operations and the individually injected provisioning capability
// use separate clients. Neither adapter exposes a Supabase client to its caller.
import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const read = new Set(['mosque.list', 'mosque.get', 'mosque.settings']);
export const mosqueOperationNames = Object.freeze([
  ...read,
  'mosque.create',
  'mosque.edit',
  'mosque.updateSettings',
  'mosque.inviteFirstAdmin',
  'mosque.assignAdmin',
  'mosque.transition',
]);
const commands = new Set(mosqueOperationNames);
const states = new Set(['pending', 'active', 'suspended', 'archived']);
const error = (code) => ({ kind: 'error', code });

function rpcError(err) {
  const codes = {
    22023: 'invalid',
    '22P02': 'invalid',
    42501: 'forbidden',
    P0002: 'missing',
    40001: 'conflict',
    23505: 'conflict',
    P0001: 'unconfirmed',
    PGRST301: 'unauthorized',
  };
  return error(codes[err?.code] ?? 'unavailable');
}

function isMosque(value) {
  return (
    uuid.test(value?.mosqueId) &&
    ['name', 'country', 'city', 'timeZone'].every(
      (field) => typeof value[field] === 'string' && value[field].length > 0,
    ) &&
    states.has(value.status) &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    typeof value.hasActiveAdmin === 'boolean'
  );
}

export function createMosqueOperations({ makeClient, provisionInvite }) {
  return async function mosqueOperation({
    session,
    contextId,
    operation,
    data,
  }) {
    if (!session?.access_token) return error('unauthorized');
    if (
      !uuid.test(contextId) ||
      !commands.has(operation) ||
      !data ||
      Array.isArray(data) ||
      typeof data !== 'object'
    ) {
      return error('invalid');
    }
    if (!read.has(operation) && !uuid.test(data.requestId))
      return error('invalid');
    const call = async () =>
      makeClient(session.access_token).rpc('mamoor_mosque_operation', {
        context_id: contextId,
        operation,
        data,
      });
    function checked(response) {
      if (response?.error) return rpcError(response.error);
      const value = response?.data;
      if (operation === 'mosque.list') {
        if (
          !Array.isArray(value?.items) ||
          value.items.length > (data.limit ?? 25) ||
          !value.items.every(isMosque) ||
          !(value.nextCursor === null || uuid.test(value.nextCursor))
        ) {
          return error('unconfirmed');
        }
      } else if (
        !isMosque(value) ||
        (data.mosqueId && value.mosqueId !== data.mosqueId.toLowerCase()) ||
        (!read.has(operation) &&
          value.requestId !== data.requestId.toLowerCase())
      )
        return error('unconfirmed');
      return { kind: 'ok', data: value };
    }
    try {
      const result = checked(await call());
      if (result.kind !== 'ok' || operation !== 'mosque.inviteFirstAdmin')
        return result;
      const invitation = result.data.invitation;
      if (invitation?.email !== data.email.trim().toLowerCase())
        return error('unconfirmed');
      if (['eligible', 'activated', 'delivered'].includes(invitation.status))
        return result;
      if (invitation.status === 'expired') return error('conflict');
      if (invitation.status !== 'pending') return error('unconfirmed');
      if (!provisionInvite) return error('unavailable');
      const delivery = await provisionInvite(data.requestId);
      if (delivery.kind !== 'ok') return delivery;
      // Refresh through the caller's current context and the same request ledger.
      const refreshed = checked(await call());
      if (refreshed.kind !== 'ok') return refreshed;
      const issued = refreshed.data.invitation;
      return issued?.email === invitation.email &&
        ['delivered', 'activated', 'eligible'].includes(issued.status)
        ? refreshed
        : error('unconfirmed');
    } catch {
      return error(read.has(operation) ? 'unavailable' : 'unconfirmed');
    }
  };
}

// Keep this factory exclusively on the trusted issuer / secure account-action
// server. The issuer receives a request UUID, never a caller-selected address.
export function createInviteProvisioner(makeAdminClient) {
  return Object.freeze({
    async provisionInvite(requestId) {
      if (!uuid.test(requestId)) return error('invalid');
      try {
        const client = makeAdminClient();
        const claim = await client.rpc('mamoor_claim_invite', {
          request_key: requestId,
        });
        if (claim.error) return rpcError(claim.error);
        const handoff = claim.data;
        if (['eligible', 'activated', 'delivered'].includes(handoff?.status))
          return { kind: 'ok' };
        if (handoff?.status === 'busy') return error('unconfirmed');
        if (
          handoff?.status !== 'send' ||
          !uuid.test(handoff.leaseId) ||
          !uuid.test(handoff.correlationId) ||
          typeof handoff.email !== 'string'
        )
          return error('unconfirmed');
        let userId = null;
        try {
          const invite = await client.auth.admin.inviteUserByEmail(
            handoff.email,
            {
              data: { mamoor_invite_correlation: handoff.correlationId },
            },
          );
          if (
            !invite.error &&
            uuid.test(invite.data?.user?.id) &&
            invite.data.user.email?.toLowerCase() === handoff.email
          )
            userId = invite.data.user.id;
        } catch {
          // Delivery may have committed before the provider response was lost.
        }
        const recorded = await client.rpc('mamoor_finish_invite', {
          request_key: requestId,
          lease_key: handoff.leaseId,
          delivered_user: userId,
        });
        if (recorded.error) return rpcError(recorded.error);
        return ['delivered', 'activated'].includes(recorded.data)
          ? { kind: 'ok' }
          : error('unavailable');
      } catch {
        return error('unconfirmed');
      }
    },

    async completeInvite({ userId, tokenHash } = {}) {
      if (
        !uuid.test(userId) ||
        typeof tokenHash !== 'string' ||
        !/^[A-Za-z0-9_-]{20,512}$/.test(tokenHash)
      )
        return false;
      try {
        const { data, error: failure } = await makeAdminClient().rpc(
          'mamoor_complete_invite',
          {
            identity_id: userId,
            proof_digest: createHash('sha256').update(tokenHash).digest('hex'),
          },
        );
        return !failure && data === true;
      } catch {
        return false;
      }
    },
  });
}
