import { readAdminResult, type AdminTransport } from './contracts';

const maxResponseBytes = 262144;

/** Same-origin, cookie-authenticated web port. Native uses the caller's SDK. */
export function createWebAdminTransport(
  origin: string,
  fetcher: typeof fetch,
): AdminTransport {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin)
    throw new Error('Exact HTTPS origin required');
  const target = origin + '/admin/v1/operation';

  return async (request) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const response = await fetcher(target, {
        method: 'POST',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          'x-mamoor-auth': '1',
        },
        body: JSON.stringify(request),
        signal: abort.signal,
      });
      if (
        response.redirected ||
        response.url !== target ||
        !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
          response.headers.get('content-type') ?? '',
        ) ||
        !response.headers
          .get('cache-control')
          ?.split(',')
          .some((directive) => directive.trim().toLowerCase() === 'no-store') ||
        !response.body
      )
        return { kind: 'error', code: 'unconfirmed' };

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let text = '';
      let size = 0;
      let complete = false;
      try {
        for (let i = 0; i < 1024; i++) {
          const part = await reader.read();
          if (part.done) {
            complete = true;
            break;
          }
          size += part.value.byteLength;
          if (size > maxResponseBytes) break;
          text += decoder.decode(part.value, { stream: true });
        }
      } finally {
        if (!complete) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (complete) {
        const result = readAdminResult(JSON.parse(text + decoder.decode()));
        if (result && (result.kind === 'ok') === response.ok) return result;
      }
    } catch {
      // A lost or invalid reply leaves a mutation's outcome unconfirmed.
    } finally {
      clearTimeout(timer);
    }
    return { kind: 'error', code: 'unconfirmed' };
  };
}
