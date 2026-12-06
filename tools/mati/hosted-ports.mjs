/* global fetch:readonly, URL:readonly, AbortSignal:readonly */
// MATI actual service adapters. Query port must use bound parameters in production.
// No deployed entry point. Credentials are supplied only by a trusted server.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PURPOSE = 'mamoor-mati-hosted-v1';
const check = (x) => {
  if (!x) throw Error('MATI adapter rejected');
};
const emailFor = (id) => {
  check(typeof id === 'string' && UUID.test(id));
  return 'mati-' + id + '@example.com';
};
const cols =
  'id::text, run_id AS "runId", attempt, state, user_id::text AS "userId", epoch::text';
export function createStatePort(query) {
  check(typeof query === 'function');
  const one = async (sql, args = []) => {
    const r = await query(sql, args);
    check(Array.isArray(r) && r.length <= 1);
    return r[0] ?? null;
  };
  const tokenArgs = (i) => [i.jtiHash, i.expiresAt, i.runId, i.attempt];
  const consume = String.raw`WITH consumed AS (
    INSERT INTO mati_private.replay(jti_hash,expires_at)
    SELECT $1,to_timestamp($2::double precision)
    WHERE to_timestamp($2::double precision)>clock_timestamp()
    ON CONFLICT DO NOTHING RETURNING 1
  )`;
  const match = 'id=$1::uuid AND epoch=$2::bigint';
  const current = match + " AND state='cleaning'";
  return Object.freeze({
    reserve: async (i, id) =>
      one(
        consume +
          " INSERT INTO mati_private.lease(id,run_id,attempt,state,expires_at) SELECT $5::uuid,$3,$4,'reserved',clock_timestamp()+interval '5 minutes' FROM consumed CROSS JOIN mati_private.control WHERE singleton AND issue_enabled ON CONFLICT DO NOTHING RETURNING " +
          cols,
        [...tokenArgs(i), id],
      ),
    activate: async (l, id) =>
      !!(await one(
        "UPDATE mati_private.lease SET state='active',user_id=$3::uuid,expires_at=clock_timestamp()+interval '15 minutes' WHERE " +
          match +
          " AND state='reserved' AND expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM mati_private.control WHERE singleton AND issue_enabled) RETURNING id::text",
        [l.id, l.epoch, id],
      )),
    uncertain: async (l) => {
      await one(
        "UPDATE mati_private.lease SET state='uncertain',retry_at=greatest(expires_at,clock_timestamp()+interval '60 seconds') WHERE " +
          match +
          " AND state='reserved' RETURNING id::text",
        [l.id, l.epoch],
      );
    },
    claimForRun: async (i) =>
      one(
        consume +
          " UPDATE mati_private.lease SET state='cleaning',epoch=epoch+1,claimed_at=clock_timestamp() WHERE run_id=$3 AND attempt=$4 AND (state='active' OR (state IN ('uncertain','pending') AND retry_at<=clock_timestamp())) AND EXISTS(SELECT 1 FROM consumed) RETURNING " +
          cols,
        tokenArgs(i),
      ),
    claimScheduled: async (digest) =>
      one(
        'SELECT * FROM mati_private.claim_reaper_ticket($1)',
        [digest],
      ),
    claimExpired: async () =>
      one(
        "UPDATE mati_private.lease SET state='cleaning',epoch=epoch+1,claimed_at=clock_timestamp() WHERE (state IN ('reserved','active') AND expires_at<=clock_timestamp()) OR (state IN ('uncertain','pending') AND retry_at<=clock_timestamp()) OR (state='cleaning' AND claimed_at<=clock_timestamp()-interval '2 minutes') RETURNING " +
          cols,
      ),
    isCurrent: async (l) =>
      !!(await one(
        'SELECT id::text FROM mati_private.lease WHERE ' +
          current +
          " AND claimed_at>clock_timestamp()-interval '2 minutes'",
        [l.id, l.epoch],
      )),
    recordFound: async (l, id) =>
      one(
        'UPDATE mati_private.lease SET user_id=$3::uuid WHERE ' +
          current +
          " AND claimed_at>clock_timestamp()-interval '2 minutes' AND user_id IS NULL RETURNING " +
          cols,
        [l.id, l.epoch, id],
      ),
    defer: async (l) => {
      await one(
        "UPDATE mati_private.lease SET state='pending',retry_at=clock_timestamp()+interval '60 seconds' WHERE " +
          current +
          ' RETURNING id::text',
        [l.id, l.epoch],
      );
    },
    close: async (l) =>
      !!(await one(
        "UPDATE mati_private.lease SET state='closed',closed_at=clock_timestamp() WHERE " +
          current +
          " AND user_id IS NOT NULL AND claimed_at>clock_timestamp()-interval '2 minutes' RETURNING id::text",
        [l.id, l.epoch],
      )),
  });
}
export function createAuthPort({
  query,
  origin,
  expectedOrigin,
  adminKey,
  publishableKey,
  fetcher = fetch,
}) {
  // expectedOrigin is immutable deployment configuration, never supplied by a caller.
  check(
    typeof query === 'function' &&
      typeof origin === 'string' &&
      origin === expectedOrigin,
  );
  const u = new URL(origin);
  check(
    u.origin === origin &&
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        ['http://127.0.0.1:54321', 'http://localhost:54321'].includes(origin)),
  );
  check(
    typeof adminKey === 'string' &&
      adminKey.length > 20 &&
      typeof publishableKey === 'string' &&
      publishableKey.length > 20 &&
      adminKey !== publishableKey,
  );
  async function api(path, method, body, admin = false, token) {
    const adminPath = /^admin\/users(?:\/[0-9a-f-]{36})?$/;
    check(
      admin
        ? adminPath.test(path) &&
            ['GET', 'POST', 'PUT', 'DELETE'].includes(method)
        : method === 'POST' &&
            ['token?grant_type=password', 'logout?scope=global'].includes(path),
    );
    const key = admin ? adminKey : publishableKey;
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    else if (key.split('.').length === 3)
      headers.Authorization = 'Bearer ' + key;
    const url = new URL('/auth/v1/' + path, origin);
    check(url.origin === origin);
    const res = await fetcher(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    check(res.ok);
    const text = await res.text();
    check(text.length < 200000);
    return text ? JSON.parse(text) : {};
  }
  function owned(user, l, id) {
    check(
      user &&
        UUID.test(user.id) &&
        user.email === emailFor(l.id) &&
        user.app_metadata?.mati_lease === l.id &&
        user.app_metadata?.mati_purpose === PURPOSE,
    );
    check((!l.userId || user.id === l.userId) && (!id || user.id === id));
    return user;
  }
  async function findExact(l) {
    // Read-only, exact deterministic synthetic email, persisted ID or ownership marker.
    // A changed email/metadata or duplicate match fails closed rather than deleting it.
    const rows = await query(
      'SELECT id,email,app_metadata FROM mati_private.find_owned_fixture($1::uuid)',
      [l.id],
    );
    check(Array.isArray(rows) && rows.length <= 1);
    if (rows.length === 0) return null;
    const found = owned(rows[0], l);
    return owned(
      await api('admin/users/' + found.id, 'GET', undefined, true),
      l,
      found.id,
    );
  }
  async function countSessions(id) {
    check(UUID.test(id));
    const r = await query(
      'SELECT n FROM mati_private.count_owned_sessions($1::uuid)',
      [id],
    );
    check(r.length === 1 && /^[0-9]+$/.test(r[0].n));
    return Number(r[0].n);
  }
  return Object.freeze({
    create: async (input) => {
      const l = { id: input.app_metadata?.mati_lease };
      check(
        input.email === emailFor(l.id) &&
          input.email_confirm === true &&
          input.app_metadata.mati_purpose === PURPOSE &&
          typeof input.password === 'string' &&
          input.password.length > 32,
      );
      return owned(await api('admin/users', 'POST', input, true), l);
    },
    findExact,
    countSessions,
    revokeAll: async (id, email, password) => {
      check(
        UUID.test(id) &&
          typeof email === 'string' &&
          /^mati-[0-9a-f-]{36}@example\.com$/.test(email) &&
          typeof password === 'string' &&
          password.length > 32,
      );
      const l = { id: email.slice(5, -12), userId: id };
      owned(await api('admin/users/' + id, 'GET', undefined, true), l, id);
      owned(await api('admin/users/' + id, 'PUT', { password }, true), l, id);
      const session = await api('token?grant_type=password', 'POST', {
        email,
        password,
      });
      check(
        session.user?.id === id &&
          typeof session.access_token === 'string' &&
          session.access_token.length > 0,
      );
      await api(
        'logout?scope=global',
        'POST',
        undefined,
        false,
        session.access_token,
      );
    },
    deleteOwned: async (l, id) => {
      const found = await findExact(l);
      owned(found, l, id);
      check((await countSessions(id)) === 0);
      await api('admin/users/' + id, 'DELETE', undefined, true);
    },
  });
}
