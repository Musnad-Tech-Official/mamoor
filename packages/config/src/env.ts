export type SupabasePublicConfig = Readonly<{
  url: string;
  publishableKey: string;
}>;

const SUPABASE_URL = /^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/;
const PUBLISHABLE_KEY = /^sb_publishable_[A-Za-z0-9_-]{20,256}$/;

/** Accept only hosted HTTPS URLs and modern publishable keys. Never log input. */
export function parseSupabaseEnv(
  url: unknown,
  publishableKey: unknown,
): SupabasePublicConfig | null {
  if (
    typeof url !== 'string' ||
    !SUPABASE_URL.test(url) ||
    typeof publishableKey !== 'string' ||
    !PUBLISHABLE_KEY.test(publishableKey)
  ) {
    return null;
  }

  return {
    url: url.replace(/\/$/, ''),
    publishableKey,
  };
}
