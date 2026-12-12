import 'react-native-url-polyfill/auto';
import { createClient } from '@supabase/supabase-js';
import { parseSupabaseEnv } from '@mamoor/config';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { createIdentityController } from './controller';
import { createNativeAuthActions } from './native-actions';
import {
  createSecureSessionStorage,
  NATIVE_SESSION_KEY,
  NATIVE_STORAGE_KEYS,
} from './secure-storage';
import { createSdkTransport } from './sdk-transport';

let makeActions:
  ((origin: string) => ReturnType<typeof createNativeAuthActions>) | undefined;
let actionPort: ReturnType<typeof createNativeAuthActions> | undefined;
let actionOrigin: string | undefined;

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
    removeItem: (key) => SecureStore.deleteItemAsync(physicalKey(key), options),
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
    const transport = createSdkTransport(client.auth, async () => {
      let failed = false;
      for (const key of NATIVE_STORAGE_KEYS) {
        try {
          await storage.removeItem(key);
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error('Secure storage cleanup unconfirmed');
    });
    controller = createIdentityController({
      ...transport,
      signIn: (email, password) => {
        actionPort?.clearPending();
        return transport.signIn(email, password);
      },
      signOut: () => {
        actionPort?.clearPending();
        return transport.signOut();
      },
    });
    makeActions = (origin) =>
      createNativeAuthActions({
        auth: client.auth,
        freshAuth: () =>
          createClient(config.url, config.publishableKey, {
            auth: {
              persistSession: false,
              autoRefreshToken: false,
              detectSessionInUrl: false,
            },
          }).auth,
        origin,
        state: () => controller?.state() ?? { kind: 'blocked' },
      });
  } catch {
    controller = null;
  }
  return controller;
}

/** Only compose with the reviewed HTTPS callback origin; no default or route activation. */
export function getNativeAuthActions(origin: string) {
  if (!getNativeIdentityController() || !makeActions) return null;
  if (actionPort) return origin === actionOrigin ? actionPort.actions : null;
  try {
    actionPort = makeActions(origin);
    actionOrigin = origin;
    return actionPort.actions;
  } catch {
    return null;
  }
}
