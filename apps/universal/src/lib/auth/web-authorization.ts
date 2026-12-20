import { createWebAdminTransport } from '../admin/transport';
import {
  isContextId,
  readAuthorizationContexts,
  type AuthorizationTransport,
} from './authorization';
import { createWebRequest } from './web-transport';

export function createWebAuthorizationTransport(
  origin: string,
  fetcher: typeof fetch,
): AuthorizationTransport {
  const call = createWebRequest(origin, fetcher);
  return Object.freeze({
    admin: createWebAdminTransport(origin, fetcher),
    async contexts() {
      const fields = await call('contexts');
      return fields?.kind === 'contexts'
        ? readAuthorizationContexts(fields.contexts)
        : null;
    },
    async validate(contextId: string) {
      if (!isContextId(contextId)) return false;
      const fields = await call('context/validate', { contextId });
      return fields?.kind === 'context-validation' && fields.allowed === true;
    },
  });
}
