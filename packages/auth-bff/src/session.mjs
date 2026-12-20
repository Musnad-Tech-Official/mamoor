/* global URL:readonly */
import {
  actionResponse,
  clearSessionCookie,
  createAdminHttpBoundary,
  createHttpBoundary,
  createNativeAdminHttpBoundary,
  identityResponse,
  newSessionId,
  privateResponse,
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
export function createSessionService({
  origin,
  store,
  provider,
  accountActions,
  assurance,
  authorization,
  admin,
  now = Date.now,
}) {
  const parse = createHttpBoundary(origin);
  const parseAdmin = createAdminHttpBoundary(origin);
  const parseNativeAdmin = createNativeAdminHttpBoundary(origin);
  const adminDenied = () =>
    privateResponse({ kind: 'error', code: 'unauthorized' }, 401);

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
    if (await revoke(record.session)) return { next: null, reply: signedOut() };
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
      if (authorization && !(await authorization.eligible(candidate))) {
        return (await revoke(candidate)) ? signedOut() : blocked();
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
    try {
      if (authorization && !(await authorization.eligible(session)))
        return retire({ ...record, session });
    } catch {
      return { next: { ...record, session, blocked: true }, reply: blocked() };
    }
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

  async function mfa(record, input) {
    if (!assurance || !record)
      return { next: record ?? null, reply: blocked() };
    const refreshed = await restore(record);
    if (!refreshed.next || refreshed.next.blocked) return refreshed;
    let next = refreshed.next;
    const denied = () => ({
      next: { ...next, blocked: true },
      reply: blocked(),
    });
    let inspected;
    try {
      inspected = await assurance.inspect(next.session, next.userId);
      if (inspected?.session != null)
        next = { ...next, session: inspected.session };
      if (time() >= Math.min(next.absoluteUntil, next.idleUntil))
        return retire(next);
      if (
        inspected?.kind !== 'verified' ||
        !['aal1', 'aal2'].includes(inspected.level) ||
        !['aal1', 'aal2'].includes(inspected.nextLevel) ||
        !Array.isArray(inspected.factorIds) ||
        inspected.factorIds.length > 10 ||
        inspected.factorIds.some(
          (id) => typeof id !== 'string' || !UUID.test(id),
        )
      )
        return denied();
      if (input.action === 'mfa-status')
        return {
          next,
          reply: actionResponse({ ...inspected, kind: 'mfa-status' }),
        };
      if (input.action === 'mfa-enroll') {
        if (
          next.mfaPending ||
          (inspected.level !== 'aal2' && inspected.nextLevel === 'aal2')
        )
          return { next, reply: blocked() };
        const result = await assurance.enroll(next.session, next.userId);
        if (result?.session != null)
          next = { ...next, session: result.session };
        if (time() >= Math.min(next.absoluteUntil, next.idleUntil))
          return retire(next);
        if (
          result?.kind !== 'enrollment' ||
          typeof result.factorId !== 'string' ||
          !UUID.test(result.factorId) ||
          typeof result.secret !== 'string' ||
          !/^[A-Z2-7]{16,128}$/.test(result.secret)
        )
          return denied();
        next = {
          ...next,
          mfaPending: { factorId: result.factorId, expiresAt: time() + 600000 },
        };
        return {
          next,
          reply: actionResponse({ ...result, kind: 'mfa-enrollment' }),
        };
      }
      const pending =
        next.mfaPending?.factorId === input.factorId &&
        time() < next.mfaPending.expiresAt;
      if (!pending && !inspected.factorIds.includes(input.factorId))
        return { next, reply: blocked() };
      const result = await assurance.verify(
        next.session,
        next.userId,
        input.factorId,
        input.code,
      );
      if (result?.session != null) next = { ...next, session: result.session };
      if (time() >= Math.min(next.absoluteUntil, next.idleUntil))
        return retire(next);
      if (result?.kind !== 'verified' || result.level !== 'aal2')
        return result?.retryable === true
          ? { next, reply: actionResponse({ kind: 'mfa-rejected' }) }
          : denied();
      if (pending) {
        const { mfaPending, ...retained } = next;
        if (!mfaPending) return denied();
        next = retained;
      }
      return {
        next,
        reply: actionResponse({ kind: 'mfa-verified', level: 'aal2' }),
      };
    } catch {
      return denied();
    }
  }

  return async function handle(request) {
    try {
      const pathname = new URL(request.url).pathname;
      if (pathname === '/admin/v1/operation') {
        if (!admin || !authorization) return adminDenied();
        const submission = await parseAdmin(request);
        if (!submission) return adminDenied();
        return await store.transact(submission.id, async (record) => {
          const refreshed = await restore(record);
          const next = refreshed.next;
          if (!next || next.blocked) return { next, reply: adminDenied() };
          const reply = await admin(next.session, submission.input);
          if (time() >= Math.min(next.absoluteUntil, next.idleUntil))
            return retire(next);
          return { next, reply };
        });
      }
      if (pathname === '/admin/v1/native-operation') {
        if (!admin || !authorization) return adminDenied();
        const { session, input } = await parseNativeAdmin(request);
        if (!(await authorization.eligible(session))) return adminDenied();
        return await admin(session, input);
      }
      const input = await parse(request);
      if (input.action === 'sign-in') return await signIn(input);
      if (input.action === 'recovery-request')
        return accountActions
          ? actionResponse(await accountActions.requestRecovery(input.email))
          : blocked();
      if (
        input.action === 'activation-consume' ||
        input.action === 'recovery-consume'
      )
        return accountActions
          ? actionResponse(
              await accountActions.consume({
                purpose:
                  input.action === 'activation-consume' ? 'invite' : 'recovery',
                tokenHash: input.tokenHash,
                password: input.password,
              }),
            )
          : blocked();
      if (input.id === null) return signedOut();
      return await store.transact(input.id, async (record) => {
        if (input.action === 'restore') return restore(record);
        if (input.action.startsWith('mfa-')) return mfa(record, input);
        if (
          input.action === 'contexts' ||
          input.action === 'validate-context'
        ) {
          if (!authorization) return { next: record, reply: blocked() };
          const refreshed = await restore(record);
          if (!refreshed.next || refreshed.next.blocked) return refreshed;
          const session = refreshed.next.session;
          try {
            const result =
              input.action === 'contexts'
                ? {
                    kind: 'contexts',
                    contexts: await authorization.contexts(session),
                  }
                : {
                    kind: 'context-validation',
                    allowed: await authorization.validate(
                      session,
                      input.contextId,
                    ),
                  };
            if (
              time() >=
              Math.min(refreshed.next.absoluteUntil, refreshed.next.idleUntil)
            )
              return retire(refreshed.next);
            return {
              next: refreshed.next,
              reply: privateResponse(result, 200),
            };
          } catch {
            return { next: refreshed.next, reply: blocked() };
          }
        }
        return record ? retire(record) : { next: null, reply: signedOut() };
      });
    } catch {
      return blocked();
    }
  };
}
