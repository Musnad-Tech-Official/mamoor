// The port must construct a fresh publishable-key SDK client scoped to the
// supplied, server-held access token. It must never use a service-role key.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLES = new Set(['super_admin', 'mosque_admin', 'supervisor', 'teacher']);

export function createAuthorizationProvider(makeClient) {
  async function call(session, name, args) {
    const accessToken = session?.access_token;
    if (typeof accessToken !== 'string' || !accessToken)
      throw new Error('Session unavailable');
    const { data, error } = await makeClient(accessToken).rpc(name, args);
    if (error) throw new Error('Authorization unavailable');
    return data;
  }

  return Object.freeze({
    async eligible(session) {
      return (await call(session, 'mamoor_account_eligible')) === true;
    },
    async contexts(session) {
      const data = await call(session, 'mamoor_authorization_contexts');
      if (!Array.isArray(data)) throw new Error('Authorization unavailable');
      return data.map((row) => {
        if (
          !row ||
          typeof row.grant_id !== 'string' ||
          !UUID.test(row.grant_id) ||
          !ROLES.has(row.role) ||
          !(
            row.mosque_id === null ||
            (typeof row.mosque_id === 'string' && UUID.test(row.mosque_id))
          ) ||
          !(
            row.halaqa_id === null ||
            (typeof row.halaqa_id === 'string' && UUID.test(row.halaqa_id))
          )
        )
          throw new Error('Authorization unavailable');
        return {
          id: row.grant_id,
          role: row.role,
          mosqueId: row.mosque_id,
          halaqaId: row.halaqa_id,
        };
      });
    },
    async validate(session, contextId) {
      return (
        UUID.test(contextId) &&
        (await call(session, 'mamoor_validate_context', {
          context_id: contextId,
        })) === true
      );
    },
  });
}
