// Server-only MFA port. Never use client-supplied AAL or role claims.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const denied = () => ({ kind: 'blocked' });

// Only the server-side session service sees this retained cleanup material.
// It never confers verified identity or assurance.
function retainLatest(previous) {
  let latest;
  return {
    retain(value) {
      if (
        typeof value?.access_token === 'string' &&
        value.access_token &&
        typeof value.refresh_token === 'string' &&
        value.refresh_token
      )
        latest =
          value.access_token === previous?.access_token &&
          value.refresh_token === previous?.refresh_token
            ? undefined
            : {
                access_token: value.access_token,
                refresh_token: value.refresh_token,
              };
    },
    denied: () => (latest ? { ...denied(), session: latest } : denied()),
  };
}

export function createAssuranceService(makeClient) {
  async function current(session, userId, retain) {
    if (
      typeof userId !== 'string' ||
      !UUID.test(userId) ||
      typeof session?.access_token !== 'string' ||
      !session.access_token ||
      typeof session.refresh_token !== 'string' ||
      !session.refresh_token
    )
      return null;
    const auth = makeClient().auth;
    const restored = await auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    retain(restored.data?.session);
    if (restored.error || !restored.data?.session) return null;
    const active = restored.data.session;
    const verified = await auth.getUser(active.access_token);
    if (
      verified.error ||
      verified.data?.user?.is_anonymous !== false ||
      verified.data.user.id !== userId ||
      active.user?.id !== userId
    )
      return null;
    const aal = await auth.mfa.getAuthenticatorAssuranceLevel(
      active.access_token,
    );
    if (
      aal.error ||
      !['aal1', 'aal2'].includes(aal.data?.currentLevel) ||
      !['aal1', 'aal2'].includes(aal.data?.nextLevel)
    )
      return null;
    const factors = verified.data.user.factors ?? [];
    if (!Array.isArray(factors) || factors.length > 10) return null;
    const factorIds = factors
      .filter(
        (factor) =>
          factor.factor_type === 'totp' && factor.status === 'verified',
      )
      .map((factor) => factor.id);
    if (factorIds.some((id) => typeof id !== 'string' || !UUID.test(id)))
      return null;
    return {
      auth,
      factorIds,
      session: {
        access_token: active.access_token,
        refresh_token: active.refresh_token,
      },
      level: aal.data.currentLevel,
      nextLevel: aal.data.nextLevel,
    };
  }

  return Object.freeze({
    async inspect(session, userId) {
      const latest = retainLatest(session);
      try {
        const state = await current(session, userId, latest.retain);
        return state
          ? {
              kind: 'verified',
              level: state.level,
              nextLevel: state.nextLevel,
              factorIds: state.factorIds,
              session: state.session,
            }
          : latest.denied();
      } catch {
        return latest.denied();
      }
    },
    async enroll(session, userId) {
      const latest = retainLatest(session);
      try {
        const state = await current(session, userId, latest.retain);
        if (!state || (state.level !== 'aal2' && state.nextLevel === 'aal2'))
          return latest.denied();
        const result = await state.auth.mfa.enroll({ factorType: 'totp' });
        const data = result.data;
        if (
          result.error ||
          !UUID.test(data?.id) ||
          data.type !== 'totp' ||
          typeof data.totp?.secret !== 'string' ||
          !/^[A-Z2-7]{16,128}$/.test(data.totp.secret)
        )
          return latest.denied();
        // Secret is transient enrollment material, not normal identity state.
        return {
          kind: 'enrollment',
          factorId: data.id,
          secret: data.totp.secret,
          session: state.session,
        };
      } catch {
        return latest.denied();
      }
    },
    async verify(session, userId, factorId, code) {
      if (
        typeof factorId !== 'string' ||
        !UUID.test(factorId) ||
        typeof code !== 'string' ||
        !/^\d{6}$/.test(code)
      )
        return denied();
      const latest = retainLatest(session);
      try {
        const state = await current(session, userId, latest.retain);
        if (!state) return latest.denied();
        const challenge = await state.auth.mfa.challenge({ factorId });
        if (challenge.error || !UUID.test(challenge.data?.id))
          return latest.denied();
        const verification = await state.auth.mfa.verify({
          factorId,
          challengeId: challenge.data.id,
          code,
        });
        latest.retain(verification.data);
        if (verification.error)
          return {
            ...denied(),
            session: latest.denied().session ?? state.session,
            retryable: verification.error.code === 'mfa_verification_failed',
          };
        if (
          typeof verification.data?.access_token !== 'string' ||
          typeof verification.data.refresh_token !== 'string'
        )
          return latest.denied();
        const upgraded = await current(
          verification.data,
          userId,
          latest.retain,
        );
        return upgraded?.level === 'aal2'
          ? { kind: 'verified', level: 'aal2', session: upgraded.session }
          : latest.denied();
      } catch {
        return latest.denied();
      }
    },
  });
}
