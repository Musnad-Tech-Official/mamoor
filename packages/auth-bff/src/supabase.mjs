// Server-only. Factory must construct a fresh nonpersistent publishable-key SDK client.
function tokens(session) {
  if (
    typeof session?.access_token !== 'string' ||
    !session.access_token ||
    typeof session.refresh_token !== 'string' ||
    !session.refresh_token
  )
    return null;
  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
  };
}

export function createSupabaseProvider(makeClient) {
  const blocked = () => ({ kind: 'unavailable' });

  return Object.freeze({
    async signIn(email, password) {
      try {
        const { data, error } = await makeClient().auth.signInWithPassword({
          email,
          password,
        });
        if (error) {
          if (error.code === 'invalid_credentials' && data?.session === null)
            return { kind: 'signed-out' };
          return blocked();
        }
        const session = tokens(data?.session);
        return session ? { kind: 'session', session } : blocked();
      } catch {
        return blocked();
      }
    },
    async verify(previous) {
      let session = tokens(previous);
      if (!session) return blocked();
      try {
        const auth = makeClient().auth;
        const { data, error } = await auth.refreshSession({
          refresh_token: session.refresh_token,
        });
        const refreshed = tokens(data?.session);
        if (refreshed) session = refreshed;
        if (error || !refreshed) return { ...blocked(), session };
        const verified = await auth.getUser(session.access_token);
        const user = verified.data?.user;
        if (
          verified.error ||
          user?.is_anonymous !== false ||
          typeof user.id !== 'string' ||
          user.id !== data.session.user?.id
        )
          return { ...blocked(), session };
        return { kind: 'verified', userId: user.id, session };
      } catch {
        return { ...blocked(), session };
      }
    },
    async revoke(previous) {
      const session = tokens(previous);
      if (!session) return false;
      try {
        const auth = makeClient().auth;
        const restored = await auth.setSession(session);
        if (restored.error || !tokens(restored.data?.session)) return false;
        const result = await auth.signOut({ scope: 'local' });
        return !result.error;
      } catch {
        return false;
      }
    },
  });
}
