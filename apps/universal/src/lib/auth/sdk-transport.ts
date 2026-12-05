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
): IdentityTransport {
  const unavailable: IdentityResult = Object.freeze({ kind: 'unavailable' });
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
    return { kind: 'verified', userId: data.user.id };
  }
  return Object.freeze({
    async signIn(email: string, password: string) {
      const { data, error } = await auth.signInWithPassword({
        email,
        password,
      });
      if (error || !data.session) return unavailable;
      return verify(data.session);
    },
    async restore() {
      const { data, error } = await auth.getSession();
      if (error) return unavailable;
      return verify(data.session);
    },
    async signOut() {
      let confirmed = false;
      try {
        confirmed = !(await auth.signOut({ scope: 'local' })).error;
      } finally {
        await clear();
      }
      return confirmed;
    },
  });
}
