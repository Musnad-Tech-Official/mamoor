/* global TextEncoder:readonly, TextDecoder:readonly, crypto:readonly, atob:readonly, btoa:readonly, fetch:readonly, AbortSignal:readonly, Response:readonly, URL:readonly */
// MATI hosted broker core. No provider credentials, deployment, or public route.
// The server constructs the verifier and ports; callers cannot supply trust policy.
// State port MUST implement atomic replay, one open lease, compare-and-set and fencing.
// Auth port MUST use supported Admin API, exact email/metadata ownership and read-only session counts.
const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS = ISSUER + '/.well-known/jwks';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DECIMAL = /^[1-9][0-9]{0,19}$/;
const PURPOSE = 'mamoor-mati-hosted-v1';
const enc = new TextEncoder();
const bad = () => {
  throw new Error('MATI rejected');
};
const must = (x) => {
  if (!x) bad();
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const hash = async (value) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value))),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
function b64url(s) {
  must(
    typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s) && s.length % 4 !== 1,
  );
  const bytes = Uint8Array.from(
    atob(s.replaceAll('-', '+').replaceAll('_', '/')),
    (c) => c.charCodeAt(0),
  );
  must(
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '') === s,
  );
  return bytes;
}
const json = (s) =>
  JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b64url(s)));
function validatePolicy(p) {
  must(
    p &&
      typeof p.repository === 'string' &&
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(p.repository),
  );
  must(
    typeof p.repositoryId === 'string' &&
      typeof p.ownerId === 'string' &&
      typeof p.workflowSha === 'string' &&
      DECIMAL.test(p.repositoryId) &&
      DECIMAL.test(p.ownerId) &&
      SHA.test(p.workflowSha),
  );
  must(
    typeof p.ref === 'string' && /^refs\/heads\/[A-Za-z0-9_./-]+$/.test(p.ref),
  );
  must(
    typeof p.workflowPath === 'string' &&
      /^\.github\/workflows\/[A-Za-z0-9_.-]+\.yml$/.test(p.workflowPath),
  );
  must(
    typeof p.audience === 'string' &&
      /^urn:mamoor:mati:hosted:[a-z0-9-]+$/.test(p.audience),
  );
  return Object.freeze({ ...p });
}
export function createGitHubVerifier(
  policy,
  { fetcher = fetch, clock = nowSeconds } = {},
) {
  const p = validatePolicy(policy);
  const [owner, repo] = p.repository.split('/');
  const expected = {
    iss: ISSUER,
    aud: p.audience,
    repository: p.repository,
    repository_id: p.repositoryId,
    repository_owner: owner,
    repository_owner_id: p.ownerId,
    ref: p.ref,
    ref_type: 'branch',
    event_name: 'push',
    runner_environment: 'github-hosted',
    workflow_ref: p.repository + '/' + p.workflowPath + '@' + p.ref,
    workflow_sha: p.workflowSha,
    sha: p.workflowSha,
  };
  const subjects = [
    'repo:' + p.repository + ':ref:' + p.ref,
    'repo:' +
      owner +
      '@' +
      p.ownerId +
      '/' +
      repo +
      '@' +
      p.repositoryId +
      ':ref:' +
      p.ref,
  ];
  return async function verifyIdentity(token) {
    must(typeof token === 'string' && token.length > 0 && token.length < 16000);
    const segments = token.split('.');
    must(segments.length === 3);
    const [h, c, s] = segments;
    const header = json(h);
    must(
      header.alg === 'RS256' &&
        typeof header.kid === 'string' &&
        header.kid.length > 0 &&
        header.kid.length < 256,
    );
    must(
      !('jku' in header) &&
        !('jwk' in header) &&
        !('x5u' in header) &&
        !('crit' in header),
    );
    const claims = json(c);
    // Cheap preliminary denial before fetching keys; signature is still mandatory.
    for (const [key, value] of Object.entries(expected))
      must(claims[key] === value);
    must(
      subjects.includes(claims.sub) &&
        typeof claims.run_id === 'string' &&
        DECIMAL.test(claims.run_id),
    );
    must(
      typeof claims.run_attempt === 'string' &&
        DECIMAL.test(claims.run_attempt),
    );
    must(
      typeof claims.jti === 'string' &&
        claims.jti.length > 0 &&
        claims.jti.length <= 256,
    );
    const time = clock();
    for (const key of ['iat', 'nbf', 'exp'])
      must(Number.isSafeInteger(claims[key]));
    must(
      claims.iat <= time + 30 &&
        claims.nbf <= time + 30 &&
        claims.exp > time &&
        claims.iat >= time - 600,
    );
    must(
      claims.exp > claims.iat &&
        claims.exp > claims.nbf &&
        claims.exp - claims.iat <= 600,
    );
    const res = await fetcher(JWKS, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    must(res.ok);
    const raw = await res.text();
    must(raw.length <= 100000);
    const { keys } = JSON.parse(raw);
    must(Array.isArray(keys) && keys.length > 0 && keys.length < 100);
    const matches = keys.filter(
      (k) =>
        k.kid === header.kid &&
        k.kty === 'RSA' &&
        (!k.alg || k.alg === 'RS256') &&
        (!k.use || k.use === 'sig'),
    );
    must(matches.length === 1);
    const key = await crypto.subtle.importKey(
      'jwk',
      matches[0],
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    must(
      await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        key,
        b64url(s),
        enc.encode(h + '.' + c),
      ),
    );
    must(claims.exp > clock());
    return Object.freeze({
      runId: claims.run_id,
      attempt: claims.run_attempt,
      jtiHash: await hash(claims.jti),
      expiresAt: claims.exp,
    });
  };
}
const emailFor = (id) => {
  must(UUID.test(id));
  return 'mati-' + id + '@example.com';
};
function password() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return (
    btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '') + 'aA1!'
  );
}
function owned(user, lease) {
  must(user && UUID.test(user.id) && user.email === emailFor(lease.id));
  must(
    user.app_metadata?.mati_lease === lease.id &&
      user.app_metadata?.mati_purpose === PURPOSE,
  );
  must(!lease.userId || user.id === lease.userId);
  return user.id;
}
function response(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
// Ports: reserve(identity,id) returns new lease or null and consumes replay atomically;
// activate(lease,userId) CAS before expiry; uncertain(lease) retains quarantine;
// claimForRun(identity) atomically consumes replay and claims owned lease;
// claimExpired() claims one expired/interrupted lease; isCurrent(lease) validates epoch;
// recordFound(lease,userId) CAS persists discovered identity before provider mutations;
// defer(lease) retains unresolved lease; close(lease) CAS and retains tombstone.
// All persisted records are synthetic identifiers only, never passwords or bearer tokens.
// An ambiguous create with no matching user MUST NOT close or reissue automatically.
// auth.findExact(lease) returns null only on successful exact read, throws on any ambiguity.
// auth.revokeAll(userId, email, replacementPassword) rotates password, obtains a fresh
// session and requests global logout, using the supported provider APIs.
export function createBroker({ verifyIdentity, state, auth }) {
  must(typeof verifyIdentity === 'function' && state && auth);
  async function issue(identity) {
    const id = crypto.randomUUID();
    const lease = await state.reserve(identity, id);
    if (!lease) return response(409, { status: 'denied' });
    let issued = false;
    try {
      must(
        lease.id === id &&
          lease.runId === identity.runId &&
          lease.attempt === identity.attempt,
      );
      const email = emailFor(id),
        secret = password();
      const user = await auth.create({
        email,
        password: secret,
        email_confirm: true,
        app_metadata: { mati_lease: id, mati_purpose: PURPOSE },
      });
      const userId = owned(user, lease);
      must(await state.activate(lease, userId));
      issued = true;
      return response(201, { email, password: secret, userId });
    } finally {
      if (!issued) await state.uncertain(lease);
    }
  }
  async function clean(lease) {
    try {
      must(await state.isCurrent(lease));
      const found = await auth.findExact(lease);
      if (!found) {
        // Only an acknowledged, persisted creation can be treated as absent.
        // Unrecorded/ambiguous creation remains quarantined for future checks.
        if (!lease.userId) {
          await state.defer(lease);
          return false;
        }
        must((await auth.countSessions(lease.userId)) === 0);
        must(await state.close(lease));
        return true;
      }
      const uid = owned(found, lease);
      if (!lease.userId) {
        const recorded = await state.recordFound(lease, uid);
        must(
          recorded &&
            recorded.id === lease.id &&
            recorded.epoch === lease.epoch &&
            recorded.userId === uid,
        );
        lease = recorded;
      }
      must(await state.isCurrent(lease));
      await auth.revokeAll(uid, emailFor(lease.id), password());
      must((await auth.countSessions(uid)) === 0);
      must(await state.isCurrent(lease));
      // Adapter rechecks exact ownership immediately before delete; it never deletes
      // an arbitrary caller-provided identifier. Stale cleanup does not create users.
      await auth.deleteOwned(lease, uid);
      must(
        (await auth.findExact(lease)) === null &&
          (await auth.countSessions(uid)) === 0,
      );
      must(await state.close(lease));
      return true;
    } catch {
      // A failed/uncertain cleanup is retained; no success inferred from exceptions.
      await state.defer(lease);
      return false;
    }
  }
  async function handle(req) {
    try {
      if (req.method !== 'POST') return response(405, { status: 'denied' });
      const url = new URL(req.url);
      if (
        url.search ||
        !['/issue', '/cleanup'].includes(url.pathname) ||
        req.body !== null
      )
        return response(400, { status: 'denied' });
      const header = req.headers.get('Authorization') || '';
      if (!/^Bearer [A-Za-z0-9_.-]{1,16000}$/.test(header))
        return response(401, { status: 'denied' });
      let identity;
      try {
        identity = await verifyIdentity(header.slice(7));
      } catch {
        return response(401, { status: 'denied' });
      }
      if (url.pathname === '/issue') return await issue(identity);
      const lease = await state.claimForRun(identity);
      if (!lease) return response(409, { status: 'denied' });
      return (await clean(lease))
        ? response(200, { status: 'cleaned' })
        : response(503, { status: 'pending' });
    } catch {
      return response(503, { status: 'pending' });
    }
  }
  // Internal scheduler entry point ONLY; not exposed by handle().
  async function reapOne() {
    const lease = await state.claimExpired();
    if (!lease) return 'idle';
    return (await clean(lease)) ? 'cleaned' : 'pending';
  }
  // Separate scheduler endpoint. Never route ordinary GitHub credentials here.
  async function handleScheduled(req) {
    try {
      if (req.method !== 'POST') return response(405, { status: 'denied' });
      const url = new URL(req.url);
      if (url.pathname !== '/reap' || url.search || req.body !== null)
        return response(400, { status: 'denied' });
      const header = req.headers.get('Authorization') || '';
      if (!/^Bearer [0-9a-f]{64}$/.test(header))
        return response(401, { status: 'denied' });
      const lease = await state.claimScheduled(await hash(header.slice(7)));
      if (!lease) return response(409, { status: 'denied' });
      return (await clean(lease))
        ? response(200, { status: 'cleaned' })
        : response(503, { status: 'pending' });
    } catch {
      return response(503, { status: 'pending' });
    }
  }
  return Object.freeze({ handle, reapOne, handleScheduled });
}
