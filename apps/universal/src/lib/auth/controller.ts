export type IdentityResult =
  | Readonly<{ kind: 'verified'; userId: string }>
  | Readonly<{ kind: 'signed-out' | 'unavailable' }>;

export interface IdentityTransport {
  signIn(email: string, password: string): Promise<IdentityResult>;
  restore(): Promise<IdentityResult>;
  signOut(): Promise<boolean>;
}

export type IdentityState =
  | Readonly<{ kind: 'signed-out' | 'checking' | 'blocked' }>
  | Readonly<{ kind: 'identity-verified'; userId: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Identity is not authorization. No session, credential or role is exposed here. */
export function createIdentityController(transport: IdentityTransport) {
  let state: IdentityState = Object.freeze({ kind: 'blocked' });
  let pending: Promise<void> | null = null;
  let logout: Promise<boolean> | null = null;
  let generation = 0;
  let recoveryRequired = false;
  let logoutUncertain = false;

  function currentState(): IdentityState {
    return state;
  }

  function publish(result: IdentityResult) {
    if (
      result?.kind === 'verified' &&
      typeof result.userId === 'string' &&
      UUID.test(result.userId)
    ) {
      state = Object.freeze({
        kind: 'identity-verified',
        userId: result.userId,
      });
    } else if (result?.kind === 'signed-out') {
      state = Object.freeze({ kind: 'signed-out' });
    } else {
      state = Object.freeze({ kind: 'blocked' });
      recoveryRequired = true;
    }
  }

  async function run(
    operation: () => Promise<IdentityResult>,
  ): Promise<boolean> {
    if (pending || logout || recoveryRequired) return false;
    const current = ++generation;
    state = Object.freeze({ kind: 'checking' });
    const work = (async () => {
      let result: IdentityResult;
      try {
        result = await operation();
      } catch {
        result = { kind: 'unavailable' };
      }
      if (current === generation) publish(result);
    })();
    pending = work;
    try {
      await work;
      return (
        current === generation && currentState().kind === 'identity-verified'
      );
    } finally {
      if (pending === work) pending = null;
    }
  }

  return Object.freeze({
    state: (): IdentityState => state,
    restore: () => run(() => transport.restore()),
    async signIn(email: string, password: string) {
      if (
        state.kind !== 'signed-out' ||
        typeof email !== 'string' ||
        typeof password !== 'string'
      )
        return false;
      const normalized = email.trim().toLowerCase();
      if (
        normalized.length > 254 ||
        !EMAIL.test(normalized) ||
        !password ||
        password.length > 1024
      )
        return false;
      return run(() => transport.signIn(normalized, password));
    },
    signOut(): Promise<boolean> {
      if (logout) return logout;
      if (logoutUncertain) return Promise.resolve(false);
      ++generation;
      recoveryRequired = true;
      state = Object.freeze({ kind: 'blocked' });
      const previous = pending;
      const work = (async () => {
        if (previous) await previous;
        try {
          if (!(await transport.signOut())) {
            logoutUncertain = true;
            return false;
          }
          recoveryRequired = false;
          state = Object.freeze({ kind: 'signed-out' });
          return true;
        } catch {
          logoutUncertain = true;
          return false;
        }
      })();
      logout = work;
      void work.finally(() => {
        if (logout === work) logout = null;
      });
      return work;
    },
  });
}
