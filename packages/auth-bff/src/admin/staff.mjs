import {
  error,
  lifecycleStates,
  rpcError,
  uuid,
  validFields,
  validPage,
} from './accounts.mjs';

const read = new Set(['staff.list', 'staff.get']);
export const staffOperationNames = Object.freeze([
  ...read,
  'staff.create',
  'staff.edit',
  'staff.transition',
  'staff.assign',
  'staff.endAssignment',
]);
const types = new Set(['teacher', 'supervisor']);
const timestamp = (value) =>
  typeof value === 'string' &&
  value.length <= 40 &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(
    value,
  ) &&
  Number.isFinite(Date.parse(value));
const optionalTimestamp = (value) => value === null || timestamp(value);
const base = ['mosqueId', 'profileId', 'requestId', 'expectedRevision'];
const mutationFields = {
  'staff.create': [
    'mosqueId',
    'subjectId',
    'type',
    'name',
    'requestId',
    'expectedRevision',
    'joiningDate',
    'notes',
  ],
  'staff.edit': [...base, 'name', 'joiningDate', 'notes'],
  'staff.transition': [...base, 'status', 'reason'],
  'staff.assign': [
    ...base,
    'halaqaId',
    'role',
    'effectiveStart',
    'effectiveEnd',
    'reason',
  ],
  'staff.endAssignment': [...base, 'assignmentId', 'reason'],
};

function profile(value, mosqueId, profileId) {
  if (
    !uuid.test(value?.profileId) ||
    !uuid.test(value.subjectId) ||
    value.mosqueId !== mosqueId.toLowerCase() ||
    (profileId && value.profileId !== profileId.toLowerCase()) ||
    !types.has(value.type) ||
    !lifecycleStates.has(value.status) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 120 ||
    typeof value.joiningDate !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(value.joiningDate) ||
    !(
      value.notes === null ||
      (typeof value.notes === 'string' && value.notes.length <= 1000)
    ) ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1 ||
    !Array.isArray(value.assignments) ||
    !value.assignments.every(
      (a) =>
        uuid.test(a?.assignmentId) &&
        uuid.test(a.halaqaId) &&
        a.role === value.type &&
        timestamp(a.effectiveStart) &&
        optionalTimestamp(a.effectiveEnd) &&
        optionalTimestamp(a.endedAt),
    )
  )
    return null;
  return {
    profileId: value.profileId,
    subjectId: value.subjectId,
    mosqueId: value.mosqueId,
    type: value.type,
    name: value.name,
    status: value.status,
    revision: value.revision,
    joiningDate: value.joiningDate,
    notes: value.notes,
    assignments: value.assignments.map(
      ({
        assignmentId,
        halaqaId,
        role,
        effectiveStart,
        effectiveEnd,
        endedAt,
      }) => ({
        assignmentId,
        halaqaId,
        role,
        effectiveStart,
        effectiveEnd,
        endedAt,
      }),
    ),
  };
}

export function createStaffOperations({ makeClient }) {
  return async function staffOperation({
    session,
    contextId,
    operation,
    data,
  }) {
    if (!session?.access_token) return error('unauthorized');
    const allowed =
      operation === 'staff.list'
        ? ['mosqueId', 'search', 'status', 'type', 'limit', 'cursor']
        : operation === 'staff.get'
          ? ['mosqueId', 'profileId']
          : Object.hasOwn(mutationFields, operation)
            ? mutationFields[operation]
            : null;
    const required =
      operation === 'staff.list'
        ? ['mosqueId']
        : allowed?.filter(
            (key) => !['effectiveEnd', 'joiningDate', 'notes'].includes(key),
          );
    if (
      !uuid.test(contextId) ||
      !allowed ||
      !validFields(data, allowed, required) ||
      (data.type && !types.has(data.type)) ||
      (data.role && !types.has(data.role)) ||
      (data.status && !lifecycleStates.has(data.status)) ||
      (data.joiningDate &&
        (!/^\d{4}-\d\d-\d\d$/.test(data.joiningDate) ||
          !Number.isFinite(Date.parse(data.joiningDate)))) ||
      (operation === 'staff.create' && data.expectedRevision !== 0) ||
      (operation === 'staff.assign' &&
        (!timestamp(data.effectiveStart) ||
          (data.effectiveEnd !== undefined &&
            (!timestamp(data.effectiveEnd) ||
              Date.parse(data.effectiveEnd) <=
                Date.parse(data.effectiveStart)))))
    )
      return error('invalid');
    try {
      const response = await makeClient(session.access_token).rpc(
        'mamoor_staff_operation',
        {
          context_id: contextId,
          operation,
          data,
        },
      );
      if (response?.error) return rpcError(response.error);
      const value = response?.data;
      const projected =
        operation === 'staff.list'
          ? validPage(value, data.limit, (item) => profile(item, data.mosqueId))
          : profile(value, data.mosqueId, data.profileId);
      if (
        !projected ||
        (operation === 'staff.assign' &&
          (projected.type !== data.role ||
            !projected.assignments.some(
              (item) =>
                item.halaqaId === data.halaqaId.toLowerCase() &&
                item.endedAt === null &&
                Date.parse(item.effectiveStart) ===
                  Date.parse(data.effectiveStart) &&
                (data.effectiveEnd === undefined
                  ? item.effectiveEnd === null
                  : Date.parse(item.effectiveEnd) ===
                    Date.parse(data.effectiveEnd)),
            ))) ||
        (operation === 'staff.create' &&
          (projected.subjectId !== data.subjectId.toLowerCase() ||
            projected.type !== data.type))
      )
        return error('unconfirmed');
      if (!read.has(operation)) {
        if (value.requestId !== data.requestId.toLowerCase())
          return error('unconfirmed');
        projected.requestId = value.requestId;
      }
      return { kind: 'ok', data: projected };
    } catch {
      return error(read.has(operation) ? 'unavailable' : 'unconfirmed');
    }
  };
}
