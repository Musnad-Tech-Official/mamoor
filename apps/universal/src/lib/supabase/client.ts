import 'react-native-url-polyfill/auto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { parseSupabaseEnv } from '@mamoor/config';

let client: SupabaseClient | null | undefined;

/** Foundation only: no persisted sessions, refresh, or URL-based sign-in. */
export function getSupabaseClient(): SupabaseClient | null {
  if (client !== undefined) {
    return client;
  }

  const config = parseSupabaseEnv(
    process.env.EXPO_PUBLIC_SUPABASE_URL,
    process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );

  if (!config) {
    client = null;
    return client;
  }

  try {
    client = createClient(config.url, config.publishableKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  } catch {
    // Fail closed; avoid logging configuration or credentials.
    client = null;
  }

  return client;
}
