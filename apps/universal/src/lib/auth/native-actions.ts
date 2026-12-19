import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthScreenActions } from './actions';
import type { IdentityState } from './controller';

type Auth = SupabaseClient['auth'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);

/** Native-only composition. One owner of the persistent auth client.
 * All calls share the identity lifecycle queue; no tokens are public results.
 */
export function createNativeAuthActions({
  auth,
  freshAuth,
  origin,
  state,
  consumeInvite,
  now = Date.now,
}: {
  auth: Auth;
  freshAuth: () => Auth;
  origin: string;
  state: () => IdentityState;
  consumeInvite?: (tokenHash: string, password: string) => Promise<boolean>;
  now?: () => number;
}) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin)
    throw new Error('Exact HTTPS origin required');
  let pending: { userId: string; factorId: string; expiresAt: number } | null =
    null;
  let blocked = false;

  async function signedOut() {
    if (blocked || state().kind !== 'signed-out') return false;
    const result = await auth.getSession();
    return !result.error && result.data.session === null;
  }

  async function current() {
    const identity = state();
    if (blocked || identity.kind !== 'identity-verified') return null;
    const result = await auth.getSession();
    const session = result.data.session;
    if (result.error || !session || session.user.id !== identity.userId)
      return null;
    const verified = await auth.getUser(session.access_token);
    const user = verified.data.user;
    if (
      verified.error ||
      !user ||
      user.is_anonymous !== false ||
      user.id !== identity.userId
    )
      return null;
    const aal = await auth.mfa.getAuthenticatorAssuranceLevel(
      session.access_token,
    );
    const level = aal.data?.currentLevel;
    const nextLevel = aal.data?.nextLevel;
    if (
      aal.error ||
      (level !== 'aal1' && level !== 'aal2') ||
      (nextLevel !== 'aal1' && nextLevel !== 'aal2')
    )
      return null;
    const factors = user.factors ?? [];
    if (!Array.isArray(factors) || factors.length > 10) return null;
    const factorIds = factors
      .filter((f) => f.factor_type === 'totp' && f.status === 'verified')
      .map((f) => f.id);
    if (!factorIds.every(validId)) return null;
    return {
      userId: user.id,
      level: level === 'aal2' ? ('aal2' as const) : ('aal1' as const),
      nextLevel: nextLevel === 'aal2' ? ('aal2' as const) : ('aal1' as const),
      factorIds,
    };
  }

  async function consume(
    purpose: 'invite' | 'recovery',
    tokenHash: string,
    password: string,
  ) {
    if (
      typeof tokenHash !== 'string' ||
      !/^[A-Za-z0-9_-]{20,512}$/.test(tokenHash) ||
      typeof password !== 'string' ||
      password.length < 12 ||
      password.length > 1024
    )
      return false;
    let isolated: Auth | undefined;
    let updated = false;
    let revoked = false;
    try {
      if (!(await signedOut())) return false;
      if (purpose === 'invite' && consumeInvite)
        return await consumeInvite(tokenHash, password);
      isolated = freshAuth();
      if (isolated === auth) throw new Error('Isolated client required');
      const exchange = await isolated.verifyOtp({
        token_hash: tokenHash,
        type: purpose,
      });
      const session = exchange.data.session;
      if (exchange.error || !session) return false;
      const verified = await isolated.getUser(session.access_token);
      const user = verified.data.user;
      if (
        verified.error ||
        !user ||
        user.is_anonymous !== false ||
        !validId(user.id) ||
        user.id !== session.user.id
      )
        return false;
      const result = await isolated.updateUser({ password });
      updated = !result.error && result.data.user?.id === user.id;
    } catch {
      blocked = true;
    } finally {
      if (isolated && isolated !== auth) {
        try {
          revoked = !(await isolated.signOut({ scope: 'global' })).error;
          if (!revoked) blocked = true;
        } catch {
          blocked = true;
        }
      }
    }
    return updated && revoked && !blocked;
  }

  const actions: AuthScreenActions = Object.freeze({
    async requestRecovery(email: string) {
      try {
        if (!(await signedOut())) return false;
        const normalized = email.trim().toLowerCase();
        if (normalized.length <= 254 && EMAIL.test(normalized)) {
          const isolated = freshAuth();
          if (isolated === auth) return false;
          await isolated.resetPasswordForEmail(normalized, {
            redirectTo: origin + '/auth/recovery',
          });
        }
      } catch {
        // Generic result; do not reveal account existence.
      }
      return true;
    },
    activate: (tokenHash: string, password: string) =>
      consume('invite', tokenHash, password),
    resetPassword: (tokenHash: string, password: string) =>
      consume('recovery', tokenHash, password),
    async inspectMfa() {
      try {
        const value = await current();
        if (!value) return null;
        return {
          level: value.level,
          nextLevel: value.nextLevel,
          factorIds: value.factorIds,
        };
      } catch {
        return null;
      }
    },
    async enrollMfa() {
      try {
        const value = await current();
        if (
          !value ||
          pending ||
          (value.level !== 'aal2' && value.nextLevel === 'aal2')
        )
          return null;
        const result = await auth.mfa.enroll({ factorType: 'totp' });
        if (result.error) return null;
        const data = result.data;
        if (
          !data ||
          !validId(data.id) ||
          data.type !== 'totp' ||
          !/^[A-Z2-7]{16,128}$/.test(data.totp.secret)
        ) {
          blocked = true;
          return null;
        }
        pending = {
          userId: value.userId,
          factorId: data.id,
          expiresAt: now() + 600000,
        };
        return { factorId: data.id, secret: data.totp.secret };
      } catch {
        blocked = true;
        return null;
      }
    },
    async verifyMfa(factorId: string, code: string) {
      if (!validId(factorId) || !/^\d{6}$/.test(code)) return false;
      try {
        const value = await current();
        if (!value) return false;
        const ownedPending =
          pending?.userId === value.userId &&
          pending.factorId === factorId &&
          now() < pending.expiresAt;
        if (!ownedPending && !value.factorIds.includes(factorId)) return false;
        const challenge = await auth.mfa.challenge({ factorId });
        if (challenge.error || !validId(challenge.data?.id)) return false;
        const result = await auth.mfa.verify({
          factorId,
          challengeId: challenge.data.id,
          code,
        });
        if (result.error) {
          if (result.error.code !== 'mfa_verification_failed') blocked = true;
          return false;
        }
        const checked = await current();
        if (
          !checked ||
          checked.userId !== value.userId ||
          checked.level !== 'aal2'
        ) {
          blocked = true;
          return false;
        }
        if (ownedPending) pending = null;
        return true;
      } catch {
        blocked = true;
        return false;
      }
    },
  });

  return Object.freeze({
    actions,
    /** Clear only local pending factor context. Never remove a provider factor. */
    clearPending() {
      pending = null;
    },
  });
}
