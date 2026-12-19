import type { AdminTransport } from '../admin/contracts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ACCOUNT_ROLES = [
  'super_admin',
  'mosque_admin',
  'supervisor',
  'teacher',
] as const;

export type AuthorizationContext = {
  id: string;
  role: (typeof ACCOUNT_ROLES)[number];
  mosqueId: string | null;
  halaqaId: string | null;
};

export interface AuthorizationTransport {
  contexts(): Promise<AuthorizationContext[] | null>;
  validate(contextId: string): Promise<boolean>;
  admin?: AdminTransport;
}

export function isContextId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

export function readAuthorizationContexts(
  value: unknown,
): AuthorizationContext[] | null {
  if (!Array.isArray(value)) return null;
  const contexts: AuthorizationContext[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const { id, role, mosqueId, halaqaId } = item as Record<string, unknown>;
    if (!isContextId(id) || ids.has(id)) return null;
    if (role === 'super_admin') {
      if (mosqueId !== null || halaqaId !== null) return null;
      contexts.push({ id, role, mosqueId, halaqaId });
    } else if (role === 'mosque_admin') {
      if (!isContextId(mosqueId) || halaqaId !== null) return null;
      contexts.push({ id, role, mosqueId, halaqaId });
    } else if (role === 'supervisor' || role === 'teacher') {
      if (!isContextId(mosqueId) || !isContextId(halaqaId)) return null;
      contexts.push({ id, role, mosqueId, halaqaId });
    } else {
      return null;
    }
    ids.add(id);
  }
  return contexts;
}
