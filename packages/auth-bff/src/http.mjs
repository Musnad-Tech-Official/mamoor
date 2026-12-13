/* global URL:readonly, Response:readonly, TextDecoder:readonly, crypto:readonly, setTimeout:readonly, clearTimeout:readonly */
// Server-only HTTP boundary. No hosting, provider, or storage implementation.
import { parseAdminRequest } from './admin/contracts.mjs';
const COOKIE = '__Host-mamoor-session';
const SID = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BODY = 8192;
const BODY_TIMEOUT = 5000;
const MAX_AGE = 28800;

export function checkedOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || value !== url.origin)
    throw new Error('Exact HTTPS origin required');
  return url.origin;
}

export function newSessionId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
}

export function sessionCookie(id, maxAge) {
  if (
    !SID.test(id) ||
    !Number.isSafeInteger(maxAge) ||
    maxAge < 1 ||
    maxAge > MAX_AGE
  )
    throw new Error('Invalid session cookie');
  return (
    COOKIE +
    '=' +
    id +
    '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' +
    maxAge
  );
}

export function clearSessionCookie() {
  return COOKIE + '=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0';
}

// Duplicate or malformed session cookies must not be treated as signed out.
export function readSessionCookie(header) {
  if (!header) return null;
  if (header.length > 8192) throw new Error('Cookie header rejected');
  let id = null;
  for (const part of header.split(';')) {
    const value = part.trim();
    const separator = value.indexOf('=');
    if (separator < 0) {
      if (value === COOKIE) throw new Error('Malformed session cookie');
      continue;
    }
    if (value.slice(0, separator).trim() !== COOKIE) continue;
    const candidate = value.slice(separator + 1);
    if (id !== null || !SID.test(candidate))
      throw new Error('Invalid session cookie');
    id = candidate;
  }
  return id;
}

async function readBoundedJson(request) {
  const length = request.headers.get('content-length');
  if (
    length !== null &&
    (!/^(0|[1-9][0-9]{0,4})$/.test(length) || Number(length) > MAX_BODY)
  )
    throw new Error('Body rejected');
  if (!request.body || request.bodyUsed) throw new Error('Body required');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  let reads = 0;
  let timer;
  let complete = false;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Body timeout')), BODY_TIMEOUT);
  });
  try {
    for (;;) {
      const item = await Promise.race([reader.read(), timeout]);
      if (item.done) break;
      if (++reads > MAX_BODY) throw new Error('Body rejected');
      if (item.value.byteLength === 0) continue;
      size += item.value.byteLength;
      if (size > MAX_BODY) throw new Error('Body rejected');
      chunks.push(item.value);
    }
    if (length !== null && size !== Number(length))
      throw new Error('Body length mismatch');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const result = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    if (!result || typeof result !== 'object' || Array.isArray(result))
      throw new Error('Object required');
    complete = true;
    return result;
  } finally {
    clearTimeout(timer);
    if (!complete) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function checkedCookiePost(request, origin) {
  const url = new URL(request.url);
  if (
    url.origin !== origin ||
    url.search ||
    url.hash ||
    request.method !== 'POST' ||
    request.headers.get('origin') !== origin ||
    request.headers.get('x-mamoor-auth') !== '1' ||
    !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
      request.headers.get('content-type') || '',
    ) ||
    (request.headers.has('sec-fetch-site') &&
      request.headers.get('sec-fetch-site') !== 'same-origin') ||
    request.headers.has('authorization') ||
    request.headers.has('content-encoding')
  )
    throw new Error('Request rejected');
  return url.pathname;
}

export function createAdminHttpBoundary(expectedOrigin) {
  const origin = checkedOrigin(expectedOrigin);
  return async (request) => {
    if (checkedCookiePost(request, origin) !== '/admin/v1/operation')
      throw new Error('Route rejected');
    const id = readSessionCookie(request.headers.get('cookie'));
    if (id === null) return null;
    const input = parseAdminRequest(await readBoundedJson(request));
    if (!input) throw new Error('Invalid administration request');
    return { id, input };
  };
}

export function createNativeAdminHttpBoundary(expectedOrigin) {
  const origin = checkedOrigin(expectedOrigin);
  return async (request) => {
    const url = new URL(request.url);
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(
      request.headers.get('authorization') ?? '',
    )?.[1];
    if (
      url.origin !== origin ||
      url.pathname !== '/admin/v1/native-operation' ||
      url.search ||
      url.hash ||
      request.method !== 'POST' ||
      !token ||
      token.length > 8192 ||
      request.headers.has('cookie') ||
      request.headers.has('sec-fetch-site') ||
      request.headers.has('content-encoding') ||
      (request.headers.has('origin') &&
        request.headers.get('origin') !== origin) ||
      !/^application\/json(?:;\s*charset=utf-8)?$/i.test(
        request.headers.get('content-type') ?? '',
      )
    )
      throw new Error('Request rejected');
    const input = parseAdminRequest(await readBoundedJson(request));
    if (!input) throw new Error('Invalid administration request');
    return { session: { access_token: token }, input };
  };
}

export function createHttpBoundary(expectedOrigin) {
  const origin = checkedOrigin(expectedOrigin);
  return async function parse(request) {
    const pathname = checkedCookiePost(request, origin);
    const action = {
      '/auth/sign-in': 'sign-in',
      '/auth/restore': 'restore',
      '/auth/sign-out': 'sign-out',
      '/auth/recovery/request': 'recovery-request',
      '/auth/activation/consume': 'activation-consume',
      '/auth/recovery/consume': 'recovery-consume',
      '/auth/mfa/status': 'mfa-status',
      '/auth/mfa/enroll': 'mfa-enroll',
      '/auth/mfa/verify': 'mfa-verify',
      '/auth/contexts': 'contexts',
      '/auth/context/validate': 'validate-context',
    }[pathname];
    if (!action) throw new Error('Route rejected');
    const id = readSessionCookie(request.headers.get('cookie'));
    const body = await readBoundedJson(request);
    const keys = Object.keys(body);
    const exact = (...fields) =>
      keys.length === fields.length &&
      fields.every((field) => Object.hasOwn(body, field));
    if (action === 'validate-context') {
      if (
        !id ||
        !exact('contextId') ||
        typeof body.contextId !== 'string' ||
        !UUID.test(body.contextId)
      )
        throw new Error('Request rejected');
      return { action, id, contextId: body.contextId };
    }
    if (action === 'recovery-request') {
      if (
        id !== null ||
        !exact('email') ||
        typeof body.email !== 'string' ||
        body.email.length > 254
      )
        throw new Error('Request rejected');
      return { action, id, email: body.email };
    }
    if (action === 'activation-consume' || action === 'recovery-consume') {
      if (
        id !== null ||
        !exact('tokenHash', 'password') ||
        typeof body.tokenHash !== 'string' ||
        !/^[A-Za-z0-9_-]{20,512}$/.test(body.tokenHash) ||
        typeof body.password !== 'string' ||
        body.password.length < 12 ||
        body.password.length > 1024
      )
        throw new Error('Request rejected');
      return { action, id, tokenHash: body.tokenHash, password: body.password };
    }
    if (action === 'mfa-verify') {
      if (
        id === null ||
        !exact('factorId', 'code') ||
        typeof body.factorId !== 'string' ||
        !UUID.test(body.factorId) ||
        typeof body.code !== 'string' ||
        !/^\d{6}$/.test(body.code)
      )
        throw new Error('Request rejected');
      return { action, id, factorId: body.factorId, code: body.code };
    }
    if (action !== 'sign-in') {
      if (keys.length !== 0 || (action.startsWith('mfa-') && id === null))
        throw new Error('Unexpected fields');
      return { action, id };
    }
    if (
      id !== null ||
      keys.length !== 2 ||
      !Object.hasOwn(body, 'email') ||
      !Object.hasOwn(body, 'password') ||
      typeof body.email !== 'string' ||
      typeof body.password !== 'string'
    )
      throw new Error('Invalid sign-in');
    const email = body.email.trim().toLowerCase();
    if (
      email.length > 254 ||
      !EMAIL.test(email) ||
      !body.password ||
      body.password.length > 1024
    )
      throw new Error('Invalid sign-in');
    return { action, id, email, password: body.password };
  };
}

// Explicitly project public identity state; never serialize provider responses.
export function identityResponse(state, cookie = null) {
  let body;
  let status;
  if (
    state?.kind === 'identity-verified' &&
    typeof state.userId === 'string' &&
    UUID.test(state.userId)
  ) {
    body = { kind: 'identity-verified', userId: state.userId };
    status = 200;
  } else if (state?.kind === 'signed-out') {
    body = { kind: 'signed-out' };
    status = 200;
  } else {
    body = { kind: 'blocked' };
    status = 503;
  }
  return privateResponse(body, status, cookie);
}

export function privateResponse(body, status, cookie = null) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, private',
    Pragma: 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (cookie !== null) headers['Set-Cookie'] = cookie;
  return new Response(JSON.stringify(body), { status, headers });
}

// Only explicit public response shapes. Never pass provider objects through.
export function actionResponse(result) {
  if (
    ['request-accepted', 'password-updated', 'mfa-rejected'].includes(
      result?.kind,
    )
  )
    return privateResponse({ kind: result.kind }, 200);
  if (result?.kind === 'mfa-verified' && result.level === 'aal2')
    return privateResponse({ kind: 'mfa-verified', level: 'aal2' }, 200);
  if (
    result?.kind === 'mfa-status' &&
    ['aal1', 'aal2'].includes(result.level) &&
    ['aal1', 'aal2'].includes(result.nextLevel) &&
    Array.isArray(result.factorIds) &&
    result.factorIds.length <= 10 &&
    result.factorIds.every((id) => typeof id === 'string' && UUID.test(id))
  )
    return privateResponse(
      {
        kind: 'mfa-status',
        level: result.level,
        nextLevel: result.nextLevel,
        factorIds: [...result.factorIds],
      },
      200,
    );
  if (
    result?.kind === 'mfa-enrollment' &&
    typeof result.factorId === 'string' &&
    UUID.test(result.factorId) &&
    typeof result.secret === 'string' &&
    /^[A-Z2-7]{16,128}$/.test(result.secret)
  )
    return privateResponse(
      {
        kind: 'mfa-enrollment',
        factorId: result.factorId,
        secret: result.secret,
      },
      200,
    );
  return identityResponse({ kind: 'blocked' });
}
