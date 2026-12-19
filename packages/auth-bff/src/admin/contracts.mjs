const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPERATION = /^[a-z]+(?:\.[a-z][a-zA-Z]*){1,3}$/;

export const adminStatus = Object.freeze({
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  missing: 404,
  conflict: 409,
  unavailable: 503,
  unconfirmed: 503,
});

export function parseAdminRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { version, operation, contextId, data } = body;
  if (
    Object.keys(body).length !== 4 ||
    version !== 1 ||
    typeof operation !== 'string' ||
    operation.length > 64 ||
    !OPERATION.test(operation) ||
    (contextId !== null &&
      (typeof contextId !== 'string' || !UUID.test(contextId))) ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data)
  )
    return null;
  return { version, operation, contextId, data };
}
