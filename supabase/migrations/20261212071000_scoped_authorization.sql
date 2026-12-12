BEGIN;

CREATE TYPE mamoor_authz.permission_code AS ENUM (
  'select_context', 'manage_mosque_admin', 'manage_local_assignment'
);

CREATE FUNCTION mamoor_authz.eligible_grants(actor_id uuid)
RETURNS SETOF mamoor_authz.role_grants
LANGUAGE sql STABLE
SET search_path = ''
AS $function$
  SELECT g.*
  FROM mamoor_authz.role_grants AS g
  JOIN mamoor_authz.accounts AS a ON a.user_id = g.user_id
  LEFT JOIN mamoor_authz.mosque_scopes AS m ON m.mosque_id = g.mosque_id
  LEFT JOIN mamoor_authz.halaqa_scopes AS h
    ON (h.mosque_id, h.halaqa_id) = (g.mosque_id, g.halaqa_id)
  WHERE g.user_id = actor_id AND a.status = 'active' AND g.revoked_at IS NULL
    AND (g.mosque_id IS NULL OR m.eligible)
    AND (g.halaqa_id IS NULL OR h.eligible)
$function$;

CREATE FUNCTION mamoor_authz.permitted(
  actor_id uuid, context_id uuid, operation mamoor_authz.permission_code,
  target_mosque uuid, target_halaqa uuid
)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM mamoor_authz.eligible_grants(actor_id) AS g
    WHERE g.grant_id = context_id AND CASE operation
      WHEN 'select_context' THEN
        g.mosque_id IS NOT DISTINCT FROM target_mosque
        AND g.halaqa_id IS NOT DISTINCT FROM target_halaqa
      WHEN 'manage_mosque_admin' THEN
        g.role = 'super_admin' AND target_halaqa IS NULL AND EXISTS (
          SELECT 1 FROM mamoor_authz.mosque_scopes AS m
          WHERE m.mosque_id = target_mosque AND m.eligible
        )
      WHEN 'manage_local_assignment' THEN
        g.role = 'mosque_admin' AND g.mosque_id = target_mosque AND EXISTS (
          SELECT 1 FROM mamoor_authz.halaqa_scopes AS h
          WHERE (h.mosque_id, h.halaqa_id) = (target_mosque, target_halaqa) AND h.eligible
        )
      ELSE false
    END
  )
$function$;

CREATE TABLE mamoor_authz.role_grant_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts (user_id),
  grant_id uuid NOT NULL REFERENCES mamoor_authz.role_grants (grant_id),
  action text NOT NULL CHECK (action IN ('grant', 'revoke')),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE TABLE mamoor_authz.admin_write_guard (
  singleton boolean PRIMARY KEY CHECK (singleton)
);
INSERT INTO mamoor_authz.admin_write_guard VALUES (true);

-- Every privileged mutation locks this row before reading authority. Updating
-- the row also forces stale repeatable-read transactions to retry.
CREATE FUNCTION mamoor_authz.change_role_grant(
  actor_id uuid, context_id uuid, subject_id uuid, grant_role mamoor_authz.role_code,
  target_mosque uuid, target_halaqa uuid, previous_grant uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  prior mamoor_authz.role_grants%ROWTYPE;
  result_id uuid;
  operation mamoor_authz.permission_code;
  previous_operation mamoor_authz.permission_code;
BEGIN
  IF actor_id IS NULL OR subject_id IS NULL OR actor_id = subject_id THEN
    RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
  END IF;

  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;

  IF previous_grant IS NOT NULL THEN
    SELECT * INTO prior
    FROM mamoor_authz.role_grants AS g
    WHERE g.grant_id = previous_grant AND g.user_id = subject_id AND g.revoked_at IS NULL;

    previous_operation := CASE prior.role
      WHEN 'mosque_admin' THEN 'manage_mosque_admin'::mamoor_authz.permission_code
      WHEN 'supervisor' THEN 'manage_local_assignment'::mamoor_authz.permission_code
      WHEN 'teacher' THEN 'manage_local_assignment'::mamoor_authz.permission_code
    END;

    IF NOT mamoor_authz.permitted(
        actor_id, context_id, previous_operation, prior.mosque_id, prior.halaqa_id
      ) THEN
      RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
    END IF;

    IF prior.role = 'mosque_admin' AND NOT EXISTS (
      SELECT 1 FROM mamoor_authz.role_grants AS g
      JOIN mamoor_authz.accounts AS a ON a.user_id = g.user_id
      WHERE g.mosque_id = prior.mosque_id AND g.role = 'mosque_admin'
        AND g.revoked_at IS NULL AND g.grant_id <> previous_grant AND a.status = 'active'
    ) THEN
      RAISE EXCEPTION 'last active mosque administrator' USING ERRCODE = '42501';
    END IF;

    UPDATE mamoor_authz.role_grants AS g
    SET revoked_at = statement_timestamp()
    WHERE g.grant_id = previous_grant;
    INSERT INTO mamoor_authz.role_grant_events (actor_id, grant_id, action)
    VALUES (actor_id, previous_grant, 'revoke');
    result_id := previous_grant;
  END IF;

  IF grant_role IS NOT NULL THEN
    operation := CASE grant_role
      WHEN 'mosque_admin' THEN 'manage_mosque_admin'::mamoor_authz.permission_code
      WHEN 'supervisor' THEN 'manage_local_assignment'::mamoor_authz.permission_code
      WHEN 'teacher' THEN 'manage_local_assignment'::mamoor_authz.permission_code
    END;

    IF NOT mamoor_authz.permitted(actor_id, context_id, operation, target_mosque, target_halaqa)
      OR NOT EXISTS (
        SELECT 1 FROM mamoor_authz.accounts AS a
        WHERE a.user_id = subject_id AND a.kind = 'local' AND a.status = 'active'
      ) THEN
      RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
    END IF;

    INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id, halaqa_id)
    VALUES (subject_id, grant_role, target_mosque, target_halaqa)
    RETURNING grant_id INTO result_id;
    INSERT INTO mamoor_authz.role_grant_events (actor_id, grant_id, action)
    VALUES (actor_id, result_id, 'grant');
  END IF;

  IF result_id IS NULL THEN
    RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
  END IF;
  RETURN result_id;
END;
$function$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mamoor_authz FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE mamoor_authz.role_grant_events, mamoor_authz.admin_write_guard
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TYPE mamoor_authz.permission_code FROM PUBLIC, anon, authenticated;

COMMIT;
