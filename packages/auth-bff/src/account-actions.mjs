// Server-only account actions. A new nonpersistent client is mandatory for
// every invocation. The provider validates the purpose and lifetime of tokens.
import { checkedOrigin } from './http.mjs';

const accepted = () => Object.freeze({ kind: 'request-accepted' });
const blocked = () => Object.freeze({ kind: 'blocked' });
const complete = () => Object.freeze({ kind: 'password-updated' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validEmail(value) {
  return (
    typeof value === 'string' &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  );
}

export function createAccountActions({ origin, makeClient, completeInvite }) {
  const redirectTo = checkedOrigin(origin) + '/auth/recovery';
  return Object.freeze({
    async requestRecovery(email) {
      const normalized =
        typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (validEmail(normalized)) {
        try {
          await makeClient().auth.resetPasswordForEmail(normalized, {
            redirectTo,
          });
        } catch {
          // Do not distinguish account existence or provider failures.
        }
      }
      return accepted();
    },

    async consume({ purpose, tokenHash, password } = {}) {
      if (
        !['invite', 'recovery'].includes(purpose) ||
        typeof tokenHash !== 'string' ||
        !/^[A-Za-z0-9_-]{20,512}$/.test(tokenHash) ||
        typeof password !== 'string' ||
        password.length < 12 ||
        password.length > 1024
      )
        return blocked();
      let auth;
      let userId;
      let updated = false;
      let revoked = false;
      try {
        auth = makeClient().auth;
        const exchange = await auth.verifyOtp({
          token_hash: tokenHash,
          type: purpose,
        });
        if (exchange.error || !exchange.data?.session?.access_token)
          return blocked();
        const verified = await auth.getUser(exchange.data.session.access_token);
        const user = verified.data?.user;
        if (
          verified.error ||
          user?.is_anonymous !== false ||
          !UUID.test(user.id) ||
          user.id !== exchange.data.session.user?.id
        )
          return blocked();
        userId = user.id;
        const result = await auth.updateUser({ password });
        updated = !result.error && result.data?.user?.id === user.id;
      } catch {
        // An uncertain password update is not reported as success.
      } finally {
        if (auth) {
          try {
            revoked = !(await auth.signOut({ scope: 'global' })).error;
          } catch {
            revoked = false;
          }
        }
      }
      if (!updated || !revoked) return blocked();
      if (purpose === 'invite' && completeInvite) {
        try {
          if ((await completeInvite({ userId, tokenHash })) !== true)
            return blocked();
        } catch {
          return blocked();
        }
      }
      return complete();
    },
  });
}
