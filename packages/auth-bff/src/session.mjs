import {
  clearSessionCookie,
  createHttpBoundary,
  identityResponse,
  newSessionId,
  sessionCookie,
} from './http.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ABSOLUTE_MS = 8 * 60 * 60 * 1000;
const IDLE_MS = 15 * 60 * 1000;

const blocked = () => identityResponse({ kind: 'blocked' });
const signedOut = () =>
  identityResponse({ kind: 'signed-out' }, clearSessionCookie());

function verified(value) {
  return (
    value?.kind === 'verified' &&
    typeof value.userId === 'string' &&
    UUID.test(value.userId) &&
    value.session != null
  );
}

// Port contract: insert is atomic and never overwrites an existing record.
// transact serializes all work for one ID and atomically commits next before
// returning reply. The store must deny use when commit integrity is uncertain.
// Provider sessions remain opaque, server-side values.
export function createSessionService({ origin, store, provider, now = Date.now }) {
  const parse = createHttpBoundary(origin);

  function time() {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error('Clock unavailable');
    return value;
  }

  async function revoke(session) {
    try {
      return (await provider.revoke(session)) === true;
    } catch {
      return false;
    }
  }

  async function retire(record) {
    if (await revoke(record.session))
      return { next: null, reply: signedOut() };
    return {
      next: { ...record, blocked: true },
      reply: blocked(),
    };
  }

  async function signIn(input) {
    let candidate = null;
    try {
      const issued = await provider.signIn(input.email, input.password);
      if (issued?.kind === 'signed-out') return signedOut();
      if (issued?.kind !== 'session' || issued.session == null)
        return blocked();
      candidate = issued.session;
      const result = await provider.verify(candidate);
      if (result?.session != null) candidate = result.session;
      if (!verified(result)) {
        await revoke(candidate);
        return blocked();
      }
      const current = time();
      const id = newSessionId();
      const record = {
        userId: result.userId,
        session: candidate,
        absoluteUntil: current + ABSOLUTE_MS,
        idleUntil: current + IDLE_MS,
        blocked: false,
      };
      const reply = identityResponse(
        { kind: 'identity-verified', userId: record.userId },
        sessionCookie(id, ABSOLUTE_MS / 1000),
      );
      if ((await store.insert(id, record)) !== true) {
        await revoke(candidate);
        return blocked();
      }
      return reply;
    } catch {
      if (candidate !== null) await revoke(candidate);
      return blocked();
    }
  }

  async function restore(record) {
    if (!record) return { next: null, reply: signedOut() };
    if (record.blocked) return { next: record, reply: blocked() };
    if (time() >= Math.min(record.absoluteUntil, record.idleUntil))
      return retire(record);
    let result;
    try {
      result = await provider.verify(record.session);
    } catch {
      return {
        next: { ...record, blocked: true },
        reply: blocked(),
      };
    }
    const session = result?.session ?? record.session;
    if (!verified(result) || result.userId !== record.userId)
      return {
        next: { ...record, session, blocked: true },
        reply: blocked(),
      };
    const current = time();
    if (current >= Math.min(record.absoluteUntil, record.idleUntil))
      return retire({ ...record, session });
    const next = {
      ...record,
      session,
      idleUntil: Math.min(record.absoluteUntil, current + IDLE_MS),
    };
    return {
      next,
      reply: identityResponse({
        kind: 'identity-verified',
        userId: record.userId,
      }),
    };
  }

  return async function handle(request) {
    try {
      const input = await parse(request);
      if (input.action === 'sign-in') return await signIn(input);
      if (input.id === null) return signedOut();
      return await store.transact(input.id, (record) => {
        if (input.action === 'restore') return restore(record);
        return record
          ? retire(record)
          : { next: null, reply: signedOut() };
      });
    } catch {
      return blocked();
    }
  };
}
