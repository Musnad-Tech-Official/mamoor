/* global crypto:readonly, TextEncoder:readonly, TextDecoder:readonly */
import { newSessionId } from './http.mjs';

const ID = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const rejected = () => new Error('Session storage unavailable');
const encoder = new TextEncoder();

const statements = Object.freeze({
  insert:
    'insert into mamoor_auth_private.sessions (session_key,payload) values ($1,$2) on conflict do nothing returning session_key',
  claim:
    'update mamoor_auth_private.sessions set claim=$2,claimed_at=now() where session_key=$1 and claim is null returning payload',
  exists:
    'select session_key from mamoor_auth_private.sessions where session_key=$1',
  replace:
    'update mamoor_auth_private.sessions set payload=$3,claim=null,claimed_at=null,updated_at=now() where session_key=$1 and claim=$2 returning session_key',
  remove:
    'delete from mamoor_auth_private.sessions where session_key=$1 and claim=$2 returning session_key',
});

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
}

function unhex(value) {
  if (
    typeof value !== 'string' ||
    value.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(value)
  )
    throw rejected();
  return Uint8Array.from(value.match(/../g), (pair) => parseInt(pair, 16));
}

function recordValue(record) {
  if (
    typeof record?.userId !== 'string' ||
    !UUID.test(record.userId) ||
    !Number.isSafeInteger(record.absoluteUntil) ||
    !Number.isSafeInteger(record.idleUntil) ||
    record.idleUntil < 0 ||
    record.absoluteUntil < record.idleUntil ||
    typeof record.blocked !== 'boolean'
  )
    throw rejected();
  const { access_token, refresh_token } = record.session ?? {};
  if (
    typeof access_token !== 'string' ||
    !access_token ||
    access_token.length > 16384 ||
    typeof refresh_token !== 'string' ||
    !refresh_token ||
    refresh_token.length > 8192
  )
    throw rejected();
  const pending = record.mfaPending;
  if (
    pending !== undefined &&
    (typeof pending?.factorId !== 'string' ||
      !UUID.test(pending.factorId) ||
      !Number.isSafeInteger(pending.expiresAt) ||
      pending.expiresAt < 0)
  )
    throw rejected();
  return {
    userId: record.userId,
    session: { access_token, refresh_token },
    absoluteUntil: record.absoluteUntil,
    idleUntil: record.idleUntil,
    blocked: record.blocked,
    ...(pending
      ? {
          mfaPending: {
            factorId: pending.factorId,
            expiresAt: pending.expiresAt,
          },
        }
      : {}),
  };
}

// All statements are fixed and all values must be bound by the trusted driver.
// Each query is a committed atomic database operation, not a shared transaction.
export async function createDurableSessionStore({ query, encryptionKey }) {
  if (
    typeof query !== 'function' ||
    !(encryptionKey instanceof Uint8Array) ||
    encryptionKey.byteLength !== 32
  )
    throw rejected();
  const key = await crypto.subtle.importKey(
    'raw',
    encryptionKey,
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  );

  async function run(statement, values) {
    const rows = await query(statement, values);
    if (!Array.isArray(rows) || rows.length > 1) throw rejected();
    return rows;
  }

  async function digest(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw rejected();
    return hex(
      new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(id))),
    );
  }

  const aad = (id) => encoder.encode('mamoor-session-v1:' + id);

  async function encrypt(id, record) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = encoder.encode(JSON.stringify(recordValue(record)));
    if (plain.byteLength > 32768) throw rejected();
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad(id) },
      key,
      plain,
    );
    return 'v1.' + hex(iv) + '.' + hex(new Uint8Array(sealed));
  }

  async function decrypt(id, value) {
    if (
      typeof value !== 'string' ||
      value.length > 65600 ||
      !/^v1\.[0-9a-f]{24}\.[0-9a-f]{32,65568}$/.test(value)
    )
      throw rejected();
    const [, iv, ciphertext] = value.split('.');
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unhex(iv), additionalData: aad(id) },
      key,
      unhex(ciphertext),
    );
    return recordValue(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)),
    );
  }

  return Object.freeze({
    async insert(id, record) {
      try {
        const hashed = await digest(id);
        const rows = await run(statements.insert, [
          hashed,
          await encrypt(hashed, record),
        ]);
        if (!rows.length) return false;
        if (rows[0].session_key !== hashed) throw rejected();
        return true;
      } catch {
        throw rejected();
      }
    },
    async transact(id, work) {
      try {
        const hashed = await digest(id);
        const claim = newSessionId();
        const rows = await run(statements.claim, [hashed, claim]);
        if (!rows.length) {
          if ((await run(statements.exists, [hashed])).length) throw rejected();
          const result = await work(null);
          if (result?.next !== null) throw rejected();
          return result.reply;
        }
        // The claim was committed before any provider operation. Any failure
        // below leaves it pending and blocks subsequent restores. Never unlock
        // a stale claim automatically; reconcile the provider session first.
        const record = await decrypt(hashed, rows[0].payload);
        const { next, reply } = await work(record);
        const done =
          next === null
            ? await run(statements.remove, [hashed, claim])
            : await run(statements.replace, [
                hashed,
                claim,
                await encrypt(hashed, next),
              ]);
        if (done.length !== 1 || done[0].session_key !== hashed)
          throw rejected();
        return reply;
      } catch {
        throw rejected();
      }
    },
  });
}
