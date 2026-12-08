export type AuthCallback = Readonly<{
  purpose: 'invite' | 'recovery';
  tokenHash: string;
}>;

/** Trusted HTTPS app links only. The fragment never enters an HTTP request. */
export function parseAuthCallback(
  value: unknown,
  expectedOrigin: string,
): AuthCallback | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const origin = new URL(expectedOrigin);
    if (origin.protocol !== 'https:' || origin.origin !== expectedOrigin)
      return null;
    const url = new URL(value);
    if (
      url.origin !== expectedOrigin ||
      url.username ||
      url.password ||
      url.search
    )
      return null;
    const purpose =
      url.pathname === '/auth/activate'
        ? 'invite'
        : url.pathname === '/auth/recovery'
          ? 'recovery'
          : null;
    const token = /^#token_hash=([A-Za-z0-9_-]{20,512})$/.exec(url.hash);
    if (
      !purpose ||
      !token ||
      value !== expectedOrigin + url.pathname + url.hash
    )
      return null;
    return Object.freeze({ purpose, tokenHash: token[1] });
  } catch {
    return null;
  }
}

/** The browser entry owns history replacement before returning the secret.
 * Never pass location.href to logging, navigation state or analytics.
 */
export function takeBrowserAuthCallback(
  value: string,
  expectedOrigin: string,
  replace: (cleanPath: string) => void,
): AuthCallback | null {
  const result = parseAuthCallback(value, expectedOrigin);
  if (!result) return null;
  try {
    replace(result.purpose === 'invite' ? '/auth/activate' : '/auth/recovery');
    return result;
  } catch {
    return null;
  }
}
