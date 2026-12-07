import type { IdentityResult, IdentityTransport } from './controller';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unavailable: IdentityResult = Object.freeze({ kind: 'unavailable' });

/** Same-origin browser port. No access or refresh token is ever accepted. */
export function createWebIdentityTransport(
  origin: string,
  fetcher: typeof fetch,
): IdentityTransport {
  const configured = new URL(origin);
  if (configured.protocol !== 'https:' || configured.origin !== origin)
    throw new Error('Exact HTTPS origin required');

  async function call(
    action: 'sign-in' | 'restore' | 'sign-out',
    body: Record<string, string> = {},
  ): Promise<IdentityResult> {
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
        return unavailable;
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
          if (++count > 1024 || size > 1024) return unavailable;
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
        return unavailable;
      const fields = value as Record<string, unknown>;
      const keys = Object.keys(fields).sort().join(',');
      if (fields.kind === 'signed-out' && keys === 'kind')
        return { kind: 'signed-out' };
      if (
        action !== 'sign-out' &&
        fields.kind === 'identity-verified' &&
        keys === 'kind,userId' &&
        typeof fields.userId === 'string' &&
        UUID.test(fields.userId)
      )
        return { kind: 'verified', userId: fields.userId };
      return unavailable;
    } catch {
      return unavailable;
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({
    signIn: (email: string, password: string) =>
      call('sign-in', { email, password }),
    restore: () => call('restore'),
    signOut: async () => (await call('sign-out')).kind === 'signed-out',
  });
}
