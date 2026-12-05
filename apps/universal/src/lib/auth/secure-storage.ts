export interface EncryptedKeyValue {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export const NATIVE_SESSION_KEY = 'mamoor-native-session-v1';
const CHUNK = 400;
const LIMIT = 32;
export const NATIVE_STORAGE_KEYS = Object.freeze([
  NATIVE_SESSION_KEY,
  NATIVE_SESSION_KEY + '-code-verifier',
  NATIVE_SESSION_KEY + '-user',
  NATIVE_SESSION_KEY + '-flows-code-verifier',
]);
const keys = new Set(NATIVE_STORAGE_KEYS);

/** Only one adapter instance may own this fixed storage namespace. */
export function createSecureSessionStorage(port: EncryptedKeyValue) {
  let tail: Promise<unknown> = Promise.resolve();
  let poisoned = false;
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work);
    tail = next.catch(() => undefined);
    return next;
  }
  function check(key: string) {
    if (!keys.has(key)) throw new Error('Unknown secure storage key');
  }
  async function clear(key: string) {
    let failed = false;
    for (const part of [
      key + '.manifest',
      ...Array.from({ length: LIMIT }, (_, i) => key + '.part.' + i),
    ]) {
      try {
        await port.removeItem(part);
      } catch {
        failed = true;
      }
    }
    if (failed) {
      poisoned = true;
      throw new Error('Secure storage cleanup unconfirmed');
    }
  }

  return Object.freeze({
    getItem(key: string): Promise<string | null> {
      return serial(async () => {
        check(key);
        if (poisoned) throw new Error('Secure storage unavailable');
        try {
          const manifest = await port.getItem(key + '.manifest');
          if (manifest === null) return null;
          if (!/^[1-9][0-9]?$/.test(manifest) || Number(manifest) > LIMIT)
            throw new Error('Invalid record');
          const parts: string[] = [];
          for (let i = 0; i < Number(manifest); i++) {
            const part = await port.getItem(key + '.part.' + i);
            if (!part || Array.from(part).length > CHUNK)
              throw new Error('Invalid record');
            parts.push(part);
          }
          return parts.join('');
        } catch {
          poisoned = true;
          throw new Error('Secure storage read failed');
        }
      });
    },
    setItem(key: string, value: string): Promise<void> {
      return serial(async () => {
        check(key);
        if (poisoned) throw new Error('Secure storage unavailable');
        const chars = Array.from(value);
        if (chars.length === 0 || chars.length > CHUNK * LIMIT) {
          await clear(key);
          poisoned = true;
          throw new Error('Secure storage size rejected');
        }
        try {
          await clear(key);
          let count = 0;
          for (let i = 0; i < chars.length; i += CHUNK) {
            await port.setItem(
              key + '.part.' + count++,
              chars.slice(i, i + CHUNK).join(''),
            );
          }
          await port.setItem(key + '.manifest', String(count));
        } catch {
          poisoned = true;
          try {
            await clear(key);
          } catch {
            // The operation remains unconfirmed; never recover from plaintext.
          }
          throw new Error('Secure storage write failed');
        }
      });
    },
    removeItem(key: string): Promise<void> {
      return serial(async () => {
        check(key);
        await clear(key);
      });
    },
  });
}
