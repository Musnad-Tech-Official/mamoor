export const adminFailures = [
  'invalid',
  'unauthorized',
  'forbidden',
  'missing',
  'conflict',
  'unavailable',
  'unconfirmed',
] as const;

export type AdminFailure = (typeof adminFailures)[number];
export type AdminRequest = Readonly<{
  version: 1;
  operation: string;
  contextId: string | null;
  data: Record<string, unknown>;
}>;
export type AdminResult =
  { kind: 'ok'; data: unknown } | { kind: 'error'; code: AdminFailure };

export type AdminTransport = (request: AdminRequest) => Promise<AdminResult>;

export function readAdminResult(value: unknown): AdminResult | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).length !== 2) return null;
  if (fields.kind === 'ok' && Object.hasOwn(fields, 'data'))
    return { kind: 'ok', data: fields.data };
  if (
    fields.kind === 'error' &&
    adminFailures.some((code) => code === fields.code)
  )
    return { kind: 'error', code: fields.code as AdminFailure };
  return null;
}
