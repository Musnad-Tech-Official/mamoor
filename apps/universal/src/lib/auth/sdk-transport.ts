import type { IdentityResult, IdentityTransport } from './controller';

type User = { id: string; is_anonymous?: boolean };
type Session = { user: User };
type Reply<T> = { data: T; error: unknown };
export interface NativeAuthPort {
  signInWithPassword(input: {
    email: string;
    password: string;
  }): Promise<Reply<{ session: Session | null }>>;
  getSession(): Promise<Reply<{ session: Session | null }>>;
  getUser(): Promise<Reply<{ user: User | null }>>;
  signOut(options: { scope: 'local' }): Promise<{ error: unknown }>;
}

export function createSdkTransport(
  auth: NativeAuthPort,
  clear: () => Promise<void>,
  eligible?: () => Promise<boolean>,
): IdentityTransport {
  const unavailable: IdentityResult = Object.freeze({ kind: 'unavailable' });
  // A lost or ambiguous sign-in response can have created an upstream session.
  let uncertainSession = false;

  async function verify(session: Session | null): Promise<IdentityResult> {
    if (!session) return { kind: 'signed-out' };
    const { data, error } = await auth.getUser();
    if (
      error ||
      !data.user ||
      data.user.is_anonymous !== false ||
      data.user.id !== session.user.id
    )
      return unavailable;
    if (eligible && !(await eligible())) {
      try {
        const result = await auth.signOut({ scope: 'local' });
        if (result.error) return unavailable;
        return { kind: 'signed-out' };
      } finally {
        await clear();
      }
    }
    return { kind: 'verified', userId: data.user.id };
  }
  return Object.freeze({
    async signIn(email: string, password: string): Promise<IdentityResult> {
      try {
        const { data, error } = await auth.signInWithPassword({
          email,
          password,
        });
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'invalid_credentials' &&
          data.session === null
        ) {
          const current = await auth.getSession();
          if (!current.error && !current.data.session)
            return { kind: 'signed-out' };
        }
        if (error || !data.session) {
          uncertainSession = true;
          return unavailable;
        }
        return verify(data.session);
      } catch {
        uncertainSession = true;
        return unavailable;
      }
    },
    async restore(): Promise<IdentityResult> {
      try {
        const { data, error } = await auth.getSession();
        if (error) {
          uncertainSession = true;
          return unavailable;
        }
        return verify(data.session);
      } catch {
        uncertainSession = true;
        return unavailable;
      }
    },
    async signOut() {
      try {
        const { error } = await auth.signOut({ scope: 'local' });
        return !error && !uncertainSession;
      } finally {
        await clear();
      }
    },
  });
}
