import { readAdminResult, type AdminTransport } from './contracts';

const maxResponseBytes = 262144;

/** Same-origin, cookie-authenticated web port. Native uses the caller's SDK. */
export function createWebAdminTransport(
  origin: string,
  fetcher: typeof fetch,
): AdminTransport {
  return createAdminTransport(origin, fetcher);
}

export function createNativeAdminTransport(
  origin: string,
  fetcher: typeof fetch,
  accessToken: () => Promise<string | null>,
): AdminTransport {
  return createAdminTransport(origin, fetcher, accessToken);
}

function createAdminTransport(
  origin: string,
  fetcher: typeof fetch,
  accessToken?: () => Promise<string | null>,
): AdminTransport {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin)
    throw new Error('Exact HTTPS origin required');
  const target =
    origin +
    (accessToken ? '/admin/v1/native-operation' : '/admin/v1/operation');

  return async (request) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      const token = await accessToken?.();
      if (accessToken && !token) return { kind: 'error', code: 'unauthorized' };
      const response = await fetcher(target, {
        method: 'POST',
        credentials: accessToken ? 'omit' : 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          'x-mamoor-auth': '1',
          ...(token ? { authorization: 'Bearer ' + token } : {}),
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
        (!response.body && !accessToken)
      )
        return { kind: 'error', code: 'unconfirmed' };

      if (accessToken && !response.body) {
        // React Native fetch may expose text but no WHATWG readable stream.
        const text = await response.text();
        if (text.length > maxResponseBytes)
          return { kind: 'error', code: 'unconfirmed' };
        const result = readAdminResult(JSON.parse(text));
        return result && (result.kind === 'ok') === response.ok
          ? result
          : { kind: 'error', code: 'unconfirmed' };
      }

      const reader = response.body?.getReader();
      if (!reader) return { kind: 'error', code: 'unconfirmed' };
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

export async function activateNativeInvitation(
  origin: string,
  tokenHash: string,
  password: string,
  fetcher: typeof fetch,
): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15000);
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) return false;
    const target = origin + '/auth/activation/consume';
    const response = await fetcher(target, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        origin,
        'content-type': 'application/json',
        'x-mamoor-auth': '1',
      },
      body: JSON.stringify({ tokenHash, password }),
      signal: abort.signal,
    });
    if (
      !response.ok ||
      response.redirected ||
      response.url !== target ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
        response.headers.get('content-type') ?? '',
      ) ||
      !response.headers
        .get('cache-control')
        ?.split(',')
        .some((x) => x.trim().toLowerCase() === 'no-store')
    )
      return false;
    const text = await response.text();
    if (text.length > 1024) return false;
    const result = JSON.parse(text);
    return (
      result?.kind === 'password-updated' && Object.keys(result).length === 1
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
