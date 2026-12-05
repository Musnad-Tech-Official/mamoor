import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import { parseSupabaseEnv } from '@mamoor/config';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { createIdentityController } from './controller';
import {
  createSecureSessionStorage,
  NATIVE_SESSION_KEY,
} from './secure-storage';
import { createSdkTransport } from './sdk-transport';

let controller: ReturnType<typeof createIdentityController> | null | undefined;

/** Not connected to routes until eligibility and lifecycle integration are implemented. */
export function getNativeIdentityController() {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  if (controller !== undefined) return controller;
  const config = parseSupabaseEnv(
    process.env.EXPO_PUBLIC_SUPABASE_URL,
    process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
  if (!config) {
    controller = null;
    return controller;
  }
  const options = {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  };
  const physicalKey = (key: string) =>
    'mamoor.' + config.url.slice(8, 28) + '.' + key;
  const storage = createSecureSessionStorage({
    getItem: (key) => SecureStore.getItemAsync(physicalKey(key), options),
    setItem: (key, value) =>
      SecureStore.setItemAsync(physicalKey(key), value, options),
    removeItem: (key) =>
      SecureStore.deleteItemAsync(physicalKey(key), options),
  });
  try {
    const client = createClient(config.url, config.publishableKey, {
      auth: {
        storage,
        storageKey: NATIVE_SESSION_KEY,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'pkce',
      },
    });
    controller = createIdentityController(
      createSdkTransport(client.auth, async () => {
        let failed = false;
        for (const key of [
          NATIVE_SESSION_KEY,
          NATIVE_SESSION_KEY + '-user',
          NATIVE_SESSION_KEY + '-code-verifier',
        ]) {
          try {
            await storage.removeItem(key);
          } catch {
            failed = true;
          }
        }
        if (failed) throw new Error('Secure storage cleanup unconfirmed');
      }),
    );
  } catch {
    controller = null;
  }
  return controller;
}
