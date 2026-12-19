BEGIN;

CREATE TABLE mamoor_authz.mosques (
  mosque_id uuid PRIMARY KEY REFERENCES mamoor_authz.mosque_scopes(mosque_id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  country text NOT NULL CHECK (length(country) BETWEEN 1 AND 100),
  city text NOT NULL CHECK (length(city) BETWEEN 1 AND 100),
  time_zone text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','archived')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);

-- A retention decision is supplied by the retention authority for one archive
-- revision only. No decision or write port is provisioned for product clients.
CREATE TABLE mamoor_authz.mosque_restore_decisions (
  mosque_id uuid REFERENCES mamoor_authz.mosques,
  archive_revision integer NOT NULL CHECK (archive_revision > 0),
  decision_id uuid NOT NULL UNIQUE,
  valid_until timestamptz NOT NULL,
  PRIMARY KEY (mosque_id, archive_revision)
);

CREATE TABLE mamoor_authz.mosque_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts(user_id),
  context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants(grant_id),
  action text NOT NULL,
  request_id uuid NOT NULL,
  revision integer NOT NULL,
  reason text,
  previous_status text,
  next_status text,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (actor_id, request_id)
);
CREATE INDEX mosque_events_history ON mamoor_authz.mosque_events(mosque_id, event_id DESC);

CREATE TABLE mamoor_authz.mosque_requests (
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts(user_id),
  request_id uuid NOT NULL,
  context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants(grant_id),
  operation text NOT NULL,
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
  payload_digest bytea NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (actor_id, request_id)
);

-- A pending invitation is an app-owned handoff. A new principal has no
-- authorization account or grant until the secure account action completes.
CREATE TABLE mamoor_authz.managed_invites (
  request_id uuid PRIMARY KEY,
  purpose text NOT NULL,
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts(user_id),
  context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants(grant_id),
  session_id uuid NOT NULL,
  provider_id uuid REFERENCES auth.users(id),
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  token_digest bytea,
  status text NOT NULL CHECK (status IN ('pending','sending','delivered','eligible','activated','expired')),
  lease_id uuid,
  lease_until timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (statement_timestamp() + interval '24 hours')
);
CREATE UNIQUE INDEX first_admin_live_candidate ON mamoor_authz.managed_invites(mosque_id)
  WHERE purpose = 'first_admin' AND status <> 'expired';
CREATE UNIQUE INDEX managed_invites_live_email ON mamoor_authz.managed_invites(email)
  WHERE status IN ('pending','sending','delivered');
CREATE INDEX managed_invites_provider ON mamoor_authz.managed_invites(provider_id);
CREATE UNIQUE INDEX managed_invites_token ON mamoor_authz.managed_invites(token_digest) WHERE token_digest IS NOT NULL;

ALTER TABLE mamoor_authz.mosques ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.mosque_restore_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.mosque_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.mosque_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.managed_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mamoor_authz.mosques, mamoor_authz.mosque_restore_decisions,
  mamoor_authz.mosque_events, mamoor_authz.mosque_requests, mamoor_authz.managed_invites
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION mamoor_authz.mosque_has_admin(target uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM mamoor_authz.role_grants g JOIN mamoor_authz.accounts a USING (user_id)
    JOIN auth.users u ON u.id = a.user_id
    WHERE g.mosque_id = target AND g.role = 'mosque_admin' AND g.revoked_at IS NULL
      AND a.kind = 'local' AND a.status = 'active' AND u.email_confirmed_at IS NOT NULL
      AND NOT u.is_anonymous AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
  )
$$;

CREATE FUNCTION mamoor_authz.mosque_summary(m mamoor_authz.mosques)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('mosqueId', m.mosque_id, 'name', m.name,
    'country', m.country, 'city', m.city, 'timeZone', m.time_zone,
    'status', m.status, 'revision', m.revision, 'hasActiveAdmin', mamoor_authz.mosque_has_admin(m.mosque_id))
$$;

CREATE FUNCTION mamoor_authz.mosque_detail(m mamoor_authz.mosques, platform boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT mamoor_authz.mosque_summary(m) || jsonb_build_object(
    'history', coalesce((SELECT jsonb_agg(item ORDER BY seq DESC) FROM (
      SELECT event_id AS seq, jsonb_build_object('from', previous_status, 'to', next_status,
        'at', recorded_at, 'reason', reason, 'revision', revision) AS item
      FROM mamoor_authz.mosque_events WHERE mosque_id = m.mosque_id AND next_status IS NOT NULL
      ORDER BY event_id DESC LIMIT 50
    ) history), '[]'::jsonb),
    'invitation', CASE WHEN platform THEN (
      SELECT jsonb_strip_nulls(jsonb_build_object('email', i.email, 'status',
        CASE WHEN i.status IN ('pending','sending','delivered') AND i.expires_at <= statement_timestamp() THEN 'expired'
          WHEN i.status = 'sending' THEN 'pending' ELSE i.status END,
        'subjectId', CASE WHEN i.status IN ('eligible','activated') THEN i.provider_id END))
      FROM mamoor_authz.managed_invites i WHERE i.mosque_id = m.mosque_id
        AND i.purpose = 'first_admin' AND i.status <> 'expired'
    ) END)
$$;

CREATE FUNCTION mamoor_authz.mosque_require_fields(d jsonb, allowed text[], required text[])
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
BEGIN
  IF jsonb_typeof(d) IS DISTINCT FROM 'object' OR d - allowed <> '{}' OR NOT (d ?& required)
    OR EXISTS (SELECT FROM jsonb_each(d) x WHERE
      CASE WHEN x.key IN ('expectedRevision','limit') THEN
        jsonb_typeof(x.value) <> 'number' OR (d->>x.key) !~ '^[0-9]{1,9}$'
      ELSE jsonb_typeof(x.value) <> 'string' OR length(btrim(d->>x.key)) = 0 END)
  THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
END;
$$;

CREATE FUNCTION mamoor_authz.mosque_list(d jsonb, scope_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  page_size integer := coalesce((d->>'limit')::integer, 25);
  after_id uuid := (d->>'cursor')::uuid;
BEGIN
  PERFORM mamoor_authz.mosque_require_fields(d, ARRAY['search','country','city','status','limit','cursor'], ARRAY[]::text[]);
  IF page_size NOT BETWEEN 1 AND 100 OR length(d->>'search') > 120 OR length(d->>'city') > 100
    OR length(d->>'country') > 100 OR (d ? 'status' AND d->>'status' NOT IN ('pending','active','suspended','archived'))
  THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  RETURN (
    WITH page AS (
      SELECT m.* FROM mamoor_authz.mosques m WHERE (scope_id IS NULL OR m.mosque_id = scope_id)
        AND (after_id IS NULL OR m.mosque_id > after_id)
        AND (NOT d ? 'search' OR strpos(lower(m.name), lower(btrim(d->>'search'))) > 0)
        AND (NOT d ? 'country' OR lower(m.country) = lower(btrim(d->>'country')))
        AND (NOT d ? 'city' OR lower(m.city) = lower(btrim(d->>'city')))
        AND (NOT d ? 'status' OR m.status = d->>'status')
      ORDER BY m.mosque_id LIMIT page_size + 1
    ), visible AS (SELECT * FROM page ORDER BY mosque_id LIMIT page_size)
    SELECT jsonb_build_object('items', coalesce(jsonb_agg(mamoor_authz.mosque_summary(v::mamoor_authz.mosques)
      ORDER BY v.mosque_id), '[]'::jsonb),
      'nextCursor', CASE WHEN (SELECT count(*) FROM page) > page_size
        THEN (SELECT mosque_id FROM visible ORDER BY mosque_id DESC LIMIT 1) END)
    FROM visible v
  );
END;
$$;

-- Call only after the operation-specific authority, target, revision and guard
-- checks. Never adopt an unowned existing provider identity as a new invite.
CREATE FUNCTION mamoor_authz.reserve_invite(
  purpose_code text, target uuid, address text, request_key uuid, actor uuid, context_key uuid
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  identity_id uuid;
  was_eligible boolean := false;
  prior mamoor_authz.managed_invites;
  normalized text := lower(btrim(address));
BEGIN
  IF normalized IS NULL OR length(normalized) > 254 OR normalized !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
  THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE mamoor_authz.managed_invites SET status = 'expired', lease_id = NULL
    WHERE status IN ('pending','sending','delivered') AND expires_at <= statement_timestamp()
      AND (email = normalized OR (purpose = 'first_admin' AND mosque_id = target));

  SELECT u.id, EXISTS (SELECT FROM mamoor_authz.accounts a WHERE a.user_id = u.id AND
    a.kind = 'local' AND a.status = 'active' AND u.email_confirmed_at IS NOT NULL)
    INTO identity_id, was_eligible FROM auth.users u WHERE lower(u.email) = normalized
    AND u.deleted_at IS NULL AND NOT u.is_anonymous AND (u.banned_until IS NULL OR u.banned_until <= now());
  IF identity_id IS NOT NULL AND NOT was_eligible THEN
    SELECT i.* INTO prior FROM mamoor_authz.managed_invites i
      WHERE i.purpose = purpose_code AND i.mosque_id = target AND i.email = normalized
        AND i.provider_id = identity_id AND i.status = 'expired'
      ORDER BY i.expires_at DESC LIMIT 1;
    IF NOT FOUND OR EXISTS (SELECT FROM auth.users WHERE id = identity_id AND email_confirmed_at IS NOT NULL)
    THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  ELSIF identity_id IS NULL AND EXISTS (SELECT FROM auth.users WHERE lower(email) = normalized) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO mamoor_authz.managed_invites
    (request_id, purpose, mosque_id, email, actor_id, context_id, session_id, provider_id, correlation_id, status)
  VALUES (request_key, purpose_code, target, normalized, actor, context_key,
    (auth.jwt()->>'session_id')::uuid, identity_id, coalesce(prior.correlation_id, gen_random_uuid()),
    CASE WHEN was_eligible THEN 'eligible' ELSE 'pending' END);
END;
$$;

CREATE FUNCTION public.mamoor_mosque_operation(context_id uuid, operation text, data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  g mamoor_authz.role_grants;
  m mamoor_authz.mosques;
  old_request mamoor_authz.mosque_requests;
  actor uuid;
  target uuid;
  subject uuid;
  grant_key uuid;
  req uuid;
  keys text[] := ARRAY['mosqueId','expectedRevision','requestId'];
  required text[];
  old_status text;
  new_status text;
  why text;
  result jsonb;
  want_zone text;
  payload_digest bytea;
  is_write boolean := operation NOT IN ('mosque.list','mosque.get','mosque.settings');
BEGIN
  IF operation IS NULL OR operation NOT IN ('mosque.list','mosque.get','mosque.settings','mosque.create',
    'mosque.edit','mosque.updateSettings','mosque.assignAdmin','mosque.transition','mosque.inviteFirstAdmin')
    OR jsonb_typeof(data) IS DISTINCT FROM 'object' OR octet_length(data::text) > 8192
  THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF is_write THEN UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton; END IF;
  actor := mamoor_authz.current_actor();
  SELECT * INTO g FROM mamoor_authz.eligible_grants(actor) WHERE grant_id = context_id
    AND role IN ('super_admin','mosque_admin');
  IF actor IS NULL OR NOT FOUND OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2'
  THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF operation = 'mosque.list' THEN RETURN mamoor_authz.mosque_list(data, g.mosque_id); END IF;
  target := (data->>'mosqueId')::uuid;
  IF g.role = 'mosque_admin' AND (g.mosque_id IS DISTINCT FROM target OR operation NOT IN (
    'mosque.get','mosque.edit','mosque.settings','mosque.updateSettings'))
  THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF operation <> 'mosque.create' AND target IS NULL THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;

  IF operation IN ('mosque.get','mosque.settings') THEN
    PERFORM mamoor_authz.mosque_require_fields(data, ARRAY['mosqueId'], ARRAY['mosqueId']);
    SELECT * INTO m FROM mamoor_authz.mosques WHERE mosque_id = target;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE = 'P0002'; END IF;
    RETURN mamoor_authz.mosque_detail(m, g.role = 'super_admin');
  END IF;

  required := keys;
  CASE operation
    WHEN 'mosque.create' THEN
      keys := ARRAY['expectedRevision','requestId','name','country','city','timeZone'];
      required := keys;
    WHEN 'mosque.edit' THEN
      keys := keys || ARRAY['name','country','city','timeZone'];
      IF NOT (data ?| ARRAY['name','country','city','timeZone']) THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
    WHEN 'mosque.updateSettings' THEN keys := keys || ARRAY['timeZone']; required := keys;
    WHEN 'mosque.inviteFirstAdmin' THEN keys := keys || ARRAY['email','reason']; required := keys;
    WHEN 'mosque.assignAdmin' THEN keys := keys || ARRAY['subjectId','reason']; required := keys;
    WHEN 'mosque.transition' THEN keys := keys || ARRAY['status','reason']; required := keys;
  END CASE;
  PERFORM mamoor_authz.mosque_require_fields(data, keys, required);
  req := (data->>'requestId')::uuid;
  why := btrim(data->>'reason');
  want_zone := btrim(data->>'timeZone');
  IF length(why) > 400 OR length(btrim(data->>'name')) > 120 OR length(btrim(data->>'country')) > 100
    OR length(btrim(data->>'city')) > 100 OR (want_zone IS NOT NULL AND
      (length(want_zone) > 100 OR want_zone IN ('localtime','posixrules') OR want_zone ~ '^(posix|right)/'
        OR NOT EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name = want_zone)))
  THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;

  payload_digest := sha256(convert_to(data::text, 'UTF8'));
  SELECT r.* INTO old_request FROM mamoor_authz.mosque_requests r WHERE r.actor_id = actor AND r.request_id = req;
  IF FOUND THEN
    IF old_request.context_id <> context_id OR old_request.operation <> operation OR old_request.payload_digest <> payload_digest
    THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
    -- Retrying an invitation can reconcile a completed provider delivery.
    IF operation = 'mosque.inviteFirstAdmin' THEN
      IF EXISTS (SELECT FROM mamoor_authz.managed_invites i WHERE i.request_id = req AND
        (i.status = 'expired' OR (i.status IN ('pending','sending','delivered') AND i.expires_at <= statement_timestamp())))
      THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
      UPDATE mamoor_authz.managed_invites SET session_id = (auth.jwt()->>'session_id')::uuid
        WHERE request_id = req AND status IN ('pending','sending');
      SELECT * INTO m FROM mamoor_authz.mosques WHERE mosque_id = old_request.mosque_id;
      RETURN mamoor_authz.mosque_detail(m, true) || jsonb_build_object('requestId',req);
    END IF;
    RETURN old_request.result;
  END IF;
  IF operation = 'mosque.create' THEN
    IF (data->>'expectedRevision')::integer <> 0 THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
    target := gen_random_uuid();
    INSERT INTO mamoor_authz.mosque_scopes VALUES (target, false);
    INSERT INTO mamoor_authz.mosques(mosque_id, name, country, city, time_zone)
      VALUES (target,btrim(data->>'name'),btrim(data->>'country'),btrim(data->>'city'),want_zone);
    new_status := 'pending';
  ELSE
    SELECT * INTO m FROM mamoor_authz.mosques WHERE mosque_id = target;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE = 'P0002'; END IF;
    IF m.revision <> (data->>'expectedRevision')::integer THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
    IF m.status = 'archived' AND operation <> 'mosque.transition' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
    CASE operation
      WHEN 'mosque.inviteFirstAdmin' THEN
        IF m.status <> 'pending' OR mamoor_authz.mosque_has_admin(target)
        THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
        PERFORM mamoor_authz.reserve_invite('first_admin', target, data->>'email', req, actor, context_id);
      WHEN 'mosque.assignAdmin' THEN
        subject := (data->>'subjectId')::uuid;
        IF m.status NOT IN ('active','pending','suspended') OR subject = actor OR NOT EXISTS (
          SELECT FROM mamoor_authz.accounts a JOIN auth.users u ON u.id = a.user_id
          WHERE a.user_id = subject AND a.kind = 'local' AND a.status = 'active'
            AND u.email_confirmed_at IS NOT NULL AND NOT u.is_anonymous AND u.deleted_at IS NULL
            AND (u.banned_until IS NULL OR u.banned_until <= now())
        ) OR (m.status = 'pending' AND EXISTS (
          SELECT FROM mamoor_authz.managed_invites i WHERE i.mosque_id = target
            AND i.purpose = 'first_admin' AND i.status <> 'expired'
        ) AND NOT mamoor_authz.mosque_has_admin(target) AND NOT EXISTS (
          SELECT FROM mamoor_authz.managed_invites i WHERE i.mosque_id = target AND i.provider_id = subject
            AND i.purpose = 'first_admin' AND i.status IN ('eligible','activated')
        )) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
        IF m.status = 'active' THEN
          PERFORM mamoor_authz.change_role_grant(actor, context_id, subject, 'mosque_admin', target, NULL);
        ELSE
          -- Eligibility stays closed during Pending/Suspended. Use the same guard,
          -- grant constraints and role audit without opening a local context.
          INSERT INTO mamoor_authz.role_grants(user_id, role, mosque_id) VALUES (subject,'mosque_admin',target)
            RETURNING grant_id INTO grant_key;
          INSERT INTO mamoor_authz.role_grant_events(actor_id, grant_id, action) VALUES (actor,grant_key,'grant');
        END IF;
      WHEN 'mosque.transition' THEN
        old_status := m.status;
        new_status := data->>'status';
        IF NOT ((old_status IN ('pending','suspended','archived') AND new_status = 'active')
          OR (old_status = 'active' AND new_status = 'suspended')
          OR (old_status IN ('pending','active','suspended') AND new_status = 'archived'))
        THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
        IF new_status = 'active' AND NOT mamoor_authz.mosque_has_admin(target)
        THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
        IF old_status = 'archived' AND NOT EXISTS (SELECT FROM mamoor_authz.mosque_restore_decisions rd
          WHERE rd.mosque_id = target AND rd.archive_revision = m.revision AND rd.valid_until > statement_timestamp())
        THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
        UPDATE mamoor_authz.mosque_scopes SET eligible = new_status = 'active' WHERE mosque_id = target;
      ELSE NULL; -- Metadata and settings are applied below.
    END CASE;
    UPDATE mamoor_authz.mosques SET name = coalesce(btrim(data->>'name'),name),
      country = coalesce(btrim(data->>'country'),country), city = coalesce(btrim(data->>'city'),city),
      time_zone = coalesce(want_zone,time_zone), status = coalesce(new_status,status), revision = revision + 1
    WHERE mosque_id = target;
  END IF;

  SELECT * INTO m FROM mamoor_authz.mosques WHERE mosque_id = target;
  INSERT INTO mamoor_authz.mosque_events(mosque_id, actor_id, context_id, action, request_id, revision, reason, previous_status, next_status)
    VALUES (target, actor, context_id, CASE WHEN operation = 'mosque.inviteFirstAdmin' THEN 'mosque.nomineeReserved'
      ELSE operation END, req, m.revision, why, old_status, new_status);
  result := mamoor_authz.mosque_detail(m, g.role = 'super_admin') || jsonb_build_object('requestId',req);
  INSERT INTO mamoor_authz.mosque_requests VALUES (actor, req, context_id, operation, target, payload_digest, result);
  RETURN result;
EXCEPTION
  WHEN unique_violation THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001';
  WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
END;
$$;

-- Recheck the requesting session and grant after leaving the caller transaction.
-- The worker can send only a previously authorized request; it cannot select a recipient.
CREATE FUNCTION mamoor_authz.invite_target_open(i mamoor_authz.managed_invites)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT FROM mamoor_authz.mosques m WHERE m.mosque_id = i.mosque_id
    AND i.purpose = 'first_admin' AND m.status = 'pending' AND NOT mamoor_authz.mosque_has_admin(m.mosque_id))
$$;

CREATE FUNCTION mamoor_authz.invite_authority(i mamoor_authz.managed_invites)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM mamoor_authz.eligible_grants(i.actor_id) g
    JOIN mamoor_authz.accounts a ON a.user_id = g.user_id
    JOIN auth.sessions s ON s.user_id = a.user_id AND s.id = i.session_id
    WHERE g.grant_id = i.context_id AND s.created_at >= a.session_valid_after AND s.aal::text = 'aal2'
      AND (s.not_after IS NULL OR s.not_after > statement_timestamp())
      AND i.purpose = 'first_admin' AND g.role = 'super_admin' AND mamoor_authz.invite_target_open(i)
  )
$$;

CREATE FUNCTION public.mamoor_claim_invite(request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i mamoor_authz.managed_invites;
BEGIN
  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;
  SELECT * INTO i FROM mamoor_authz.managed_invites WHERE request_id = request_key FOR UPDATE;
  IF NOT FOUND OR NOT mamoor_authz.invite_authority(i)
  THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  IF i.status IN ('eligible','activated') OR (i.status = 'delivered' AND i.expires_at > statement_timestamp())
  THEN RETURN jsonb_build_object('status',i.status); END IF;
  IF i.status = 'expired' OR i.expires_at <= statement_timestamp()
  THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
  IF i.status = 'sending' AND i.lease_until > statement_timestamp()
  THEN RETURN jsonb_build_object('status','busy'); END IF;
  UPDATE mamoor_authz.managed_invites SET status = 'sending', lease_id = gen_random_uuid(),
    lease_until = statement_timestamp() + interval '90 seconds' WHERE request_id = request_key
    RETURNING * INTO i;
  RETURN jsonb_build_object('status','send','email',i.email,'correlationId',i.correlation_id,'leaseId',i.lease_id);
END;
$$;

-- GoTrue writes the provider-issued invite token and invited_at together after
-- sending the invitation. Bind them inside that same transaction. User-editable
-- metadata alone is never authority. No bearer token is stored in app tables.
CREATE TABLE mamoor_authz.invite_delivery_events (
  request_id uuid PRIMARY KEY REFERENCES mamoor_authz.managed_invites(request_id),
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts(user_id),
  context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants(grant_id),
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE mamoor_authz.invite_delivery_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mamoor_authz.invite_delivery_events FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION mamoor_authz.bind_provider_invite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE bound mamoor_authz.managed_invites;
BEGIN
  IF NEW.invited_at IS NOT NULL AND NEW.invited_at IS DISTINCT FROM OLD.invited_at
    AND length(NEW.confirmation_token) > 0 AND NEW.email_confirmed_at IS NULL
    AND NOT NEW.is_anonymous THEN
    UPDATE mamoor_authz.managed_invites i SET status = 'delivered', provider_id = NEW.id,
      token_digest = sha256(convert_to(NEW.confirmation_token,'UTF8'))
      WHERE i.status IN ('pending','sending','delivered') AND i.expires_at > statement_timestamp()
        AND i.email = lower(NEW.email) AND (i.provider_id IS NULL OR i.provider_id = NEW.id)
        AND i.correlation_id::text = NEW.raw_user_meta_data->>'mamoor_invite_correlation'
      RETURNING i.* INTO bound;
    IF FOUND THEN
      INSERT INTO mamoor_authz.invite_delivery_events(request_id,actor_id,context_id,mosque_id)
        VALUES (bound.request_id,bound.actor_id,bound.context_id,bound.mosque_id)
        ON CONFLICT (request_id) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER mamoor_bind_provider_invite AFTER UPDATE OF invited_at, confirmation_token ON auth.users
FOR EACH ROW EXECUTE FUNCTION mamoor_authz.bind_provider_invite();

CREATE FUNCTION public.mamoor_finish_invite(request_key uuid, lease_key uuid, delivered_user uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i mamoor_authz.managed_invites;
BEGIN
  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;
  SELECT * INTO i FROM mamoor_authz.managed_invites WHERE request_id = request_key FOR UPDATE;
  IF NOT FOUND OR i.lease_id IS DISTINCT FROM lease_key OR lease_key IS NULL
  THEN RAISE EXCEPTION 'conflict' USING ERRCODE = '40001'; END IF;
  IF i.status IN ('delivered','activated') AND (delivered_user IS NULL OR delivered_user = i.provider_id)
  THEN RETURN i.status; END IF;
  IF i.status <> 'sending' OR delivered_user IS NOT NULL
  THEN RAISE EXCEPTION 'unconfirmed' USING ERRCODE = 'P0001'; END IF;
  UPDATE mamoor_authz.managed_invites SET status = 'pending', lease_id = NULL, lease_until = NULL
    WHERE request_id = request_key;
  RETURN 'pending';
END;
$$;

CREATE TABLE mamoor_authz.invite_activation_events (
  request_id uuid PRIMARY KEY REFERENCES mamoor_authz.managed_invites(request_id),
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts(user_id),
  context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants(grant_id),
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
ALTER TABLE mamoor_authz.invite_activation_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mamoor_authz.invite_activation_events FROM PUBLIC, anon, authenticated, service_role;

-- The WP-007 server calls this restricted port after purpose-specific OTP
-- exchange, identity validation, password update and global signout.
CREATE FUNCTION public.mamoor_complete_invite(identity_id uuid, proof_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i mamoor_authz.managed_invites;
BEGIN
  IF identity_id IS NULL OR proof_digest IS NULL OR proof_digest !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;
  SELECT * INTO i FROM mamoor_authz.managed_invites WHERE token_digest = decode(proof_digest,'hex') FOR UPDATE;
  IF NOT FOUND THEN
    -- Existing WP-007 invitations predate this handoff and have no app activation.
    RETURN NOT EXISTS (SELECT FROM mamoor_authz.managed_invites WHERE provider_id = identity_id)
      AND NOT EXISTS (SELECT FROM auth.users u JOIN mamoor_authz.managed_invites p ON p.email = lower(u.email)
        WHERE u.id = identity_id AND p.status IN ('pending','sending','delivered'));
  END IF;
  IF i.provider_id IS DISTINCT FROM identity_id OR i.status <> 'delivered' OR i.expires_at <= statement_timestamp()
    OR NOT EXISTS (SELECT FROM auth.users u WHERE u.id = identity_id AND lower(u.email) = i.email AND
      u.email_confirmed_at IS NOT NULL AND NOT u.is_anonymous AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= now()) AND coalesce(u.encrypted_password,'') <> '')
    OR EXISTS (SELECT FROM mamoor_authz.accounts a WHERE a.user_id = identity_id)
    OR NOT mamoor_authz.invite_target_open(i)
  THEN RETURN false; END IF;
  INSERT INTO mamoor_authz.accounts (user_id,kind,status,session_valid_after)
    VALUES (identity_id,'local','active',clock_timestamp());
  UPDATE mamoor_authz.managed_invites SET status = 'activated' WHERE request_id = i.request_id;
  INSERT INTO mamoor_authz.invite_activation_events VALUES (i.request_id,identity_id,i.context_id,i.mosque_id,statement_timestamp());
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION mamoor_authz.mosque_has_admin(uuid), mamoor_authz.mosque_summary(mamoor_authz.mosques),
  mamoor_authz.mosque_detail(mamoor_authz.mosques,boolean), mamoor_authz.mosque_require_fields(jsonb,text[],text[]),
  mamoor_authz.mosque_list(jsonb,uuid), mamoor_authz.reserve_invite(text,uuid,text,uuid,uuid,uuid),
  mamoor_authz.invite_authority(mamoor_authz.managed_invites), mamoor_authz.invite_target_open(mamoor_authz.managed_invites),
  mamoor_authz.bind_provider_invite(),
  public.mamoor_mosque_operation(uuid,text,jsonb), public.mamoor_claim_invite(uuid),
  public.mamoor_finish_invite(uuid,uuid,uuid), public.mamoor_complete_invite(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mamoor_mosque_operation(uuid,text,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.mamoor_claim_invite(uuid), public.mamoor_finish_invite(uuid,uuid,uuid),
  public.mamoor_complete_invite(uuid,text) TO service_role;
COMMIT;
