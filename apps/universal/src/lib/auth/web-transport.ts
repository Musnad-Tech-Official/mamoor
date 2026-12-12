import type { IdentityResult, IdentityTransport } from './controller';
import type { AuthScreenActions } from './actions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable: IdentityResult = Object.freeze({ kind: 'unavailable' });

/** Same-origin browser port. No access or refresh token is ever accepted. */
export function createWebRequest(origin: string, fetcher: typeof fetch) {
  const configured = new URL(origin);
  if (configured.protocol !== 'https:' || configured.origin !== origin)
    throw new Error('Exact HTTPS origin required');

  async function call(
    action:
      | 'sign-in'
      | 'restore'
      | 'sign-out'
      | 'recovery/request'
      | 'activation/consume'
      | 'recovery/consume'
      | 'mfa/status'
      | 'mfa/enroll'
      | 'mfa/verify'
      | 'contexts'
      | 'context/validate',
    body: Record<string, string> = {},
  ): Promise<Record<string, unknown> | null> {
    const maxBytes = action === 'contexts' ? 262144 : 1024;
    const target = origin + '/auth/' + action;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const reply = await fetcher(target, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          'x-mamoor-auth': '1',
        },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (
        reply.status !== 200 ||
        reply.redirected ||
        reply.url !== target ||
        !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
          reply.headers.get('content-type') ?? '',
        ) ||
        !reply.headers
          .get('cache-control')
          ?.split(',')
          .some((value) => value.trim().toLowerCase() === 'no-store') ||
        !reply.body
      )
        return null;
      const reader = reply.body.getReader();
      let size = 0;
      let count = 0;
      const chunks: Uint8Array[] = [];
      let complete = false;
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (++count > 1024 || size > maxBytes) return null;
          chunks.push(part.value);
        }
        complete = true;
      } finally {
        if (!complete) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const value: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      );
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return null;
      return value as Record<string, unknown>;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return call;
}

function keys(value: Record<string, unknown>) {
  return Object.keys(value).sort().join(',');
}

export function createWebIdentityTransport(
  origin: string,
  fetcher: typeof fetch,
): IdentityTransport {
  const request = createWebRequest(origin, fetcher);
  async function call(
    action: 'sign-in' | 'restore' | 'sign-out',
    body: Record<string, string> = {},
  ): Promise<IdentityResult> {
    const fields = await request(action, body);
    if (!fields) return unavailable;
    if (fields.kind === 'signed-out' && keys(fields) === 'kind')
      return { kind: 'signed-out' };
    if (
      action !== 'sign-out' &&
      fields.kind === 'identity-verified' &&
      keys(fields) === 'kind,userId' &&
      typeof fields.userId === 'string' &&
      UUID.test(fields.userId)
    )
      return { kind: 'verified', userId: fields.userId };
    return unavailable;
  }
  return Object.freeze({
    signIn: (email: string, password: string) =>
      call('sign-in', { email, password }),
    restore: () => call('restore'),
    signOut: async () => (await call('sign-out')).kind === 'signed-out',
  });
}

export function createWebAuthActions(
  origin: string,
  fetcher: typeof fetch,
): AuthScreenActions {
  const call = createWebRequest(origin, fetcher);
  const exact = (value: Record<string, unknown> | null, kind: string) =>
    value !== null && value.kind === kind && keys(value) === 'kind';
  return Object.freeze({
    requestRecovery: async (email: string) =>
      exact(await call('recovery/request', { email }), 'request-accepted'),
    activate: async (tokenHash: string, password: string) =>
      exact(
        await call('activation/consume', { tokenHash, password }),
        'password-updated',
      ),
    resetPassword: async (tokenHash: string, password: string) =>
      exact(
        await call('recovery/consume', { tokenHash, password }),
        'password-updated',
      ),
    async inspectMfa() {
      const value = await call('mfa/status');
      if (
        !value ||
        keys(value) !== 'factorIds,kind,level,nextLevel' ||
        value.kind !== 'mfa-status' ||
        (value.level !== 'aal1' && value.level !== 'aal2') ||
        (value.nextLevel !== 'aal1' && value.nextLevel !== 'aal2') ||
        !Array.isArray(value.factorIds) ||
        value.factorIds.length > 10 ||
        value.factorIds.some((id) => typeof id !== 'string' || !UUID.test(id))
      )
        return null;
      return Object.freeze({
        level: value.level,
        nextLevel: value.nextLevel,
        factorIds: Object.freeze([...value.factorIds] as string[]),
      });
    },
    async enrollMfa() {
      const value = await call('mfa/enroll');
      if (
        !value ||
        keys(value) !== 'factorId,kind,secret' ||
        value.kind !== 'mfa-enrollment' ||
        typeof value.factorId !== 'string' ||
        !UUID.test(value.factorId) ||
        typeof value.secret !== 'string' ||
        !/^[A-Z2-7]{16,128}$/.test(value.secret)
      )
        return null;
      return Object.freeze({ factorId: value.factorId, secret: value.secret });
    },
    async verifyMfa(factorId: string, code: string) {
      if (!UUID.test(factorId) || !/^\d{6}$/.test(code)) return false;
      const value = await call('mfa/verify', { factorId, code });
      return (
        value !== null &&
        keys(value) === 'kind,level' &&
        value.kind === 'mfa-verified' &&
        value.level === 'aal2'
      );
    },
  });
}
