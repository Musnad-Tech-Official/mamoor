BEGIN;

ALTER TABLE mamoor_authz.accounts
  ADD COLUMN session_valid_after timestamptz NOT NULL DEFAULT '-infinity';

CREATE OR REPLACE FUNCTION mamoor_authz.current_actor()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT a.user_id
  FROM mamoor_authz.accounts AS a
  JOIN auth.sessions AS s ON s.user_id = a.user_id
  WHERE a.user_id = auth.uid() AND a.status = 'active'
    AND auth.jwt() ->> 'is_anonymous' = 'false'
    AND s.id = CASE
      WHEN pg_input_is_valid(auth.jwt() ->> 'session_id', 'uuid')
      THEN (auth.jwt() ->> 'session_id')::uuid
    END
    AND s.created_at >= a.session_valid_after
    AND (s.not_after IS NULL OR s.not_after > statement_timestamp())
$function$;

CREATE FUNCTION public.mamoor_account_eligible()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT mamoor_authz.current_actor() IS NOT NULL
$function$;

CREATE FUNCTION public.mamoor_change_role_grant(
  context_id uuid, subject_id uuid, grant_role text, target_mosque uuid,
  target_halaqa uuid, previous_grant uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid;
BEGIN
  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;
  actor_id := mamoor_authz.current_actor();

  IF actor_id IS NULL OR auth.jwt() ->> 'aal' IS DISTINCT FROM 'aal2' THEN
    RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
  END IF;

  RETURN mamoor_authz.change_role_grant(
    actor_id, context_id, subject_id, grant_role::mamoor_authz.role_code,
    target_mosque, target_halaqa, previous_grant
  );
EXCEPTION WHEN invalid_text_representation OR check_violation OR foreign_key_violation OR unique_violation THEN
  RAISE EXCEPTION 'role change denied' USING ERRCODE = '42501';
END;
$function$;

CREATE TABLE mamoor_authz.account_lifecycle_events (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts (user_id),
  subject_id uuid NOT NULL REFERENCES mamoor_authz.accounts (user_id),
  previous_status mamoor_authz.account_status NOT NULL,
  next_status mamoor_authz.account_status NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

ALTER TABLE mamoor_authz.account_lifecycle_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE mamoor_authz.account_lifecycle_events FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.mamoor_change_account_status(
  context_id uuid, subject_id uuid, next_status text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  actor_id uuid;
  prior mamoor_authz.account_status;
  desired mamoor_authz.account_status;
BEGIN
  UPDATE mamoor_authz.admin_write_guard SET singleton = true WHERE singleton;
  actor_id := mamoor_authz.current_actor();
  IF actor_id IS NULL OR actor_id = subject_id OR auth.jwt() ->> 'aal' IS DISTINCT FROM 'aal2'
    OR NOT EXISTS (
      SELECT 1 FROM mamoor_authz.eligible_grants(actor_id) AS g
      WHERE g.grant_id = context_id AND g.role = 'super_admin'
    ) THEN
    RAISE EXCEPTION 'lifecycle change denied' USING ERRCODE = '42501';
  END IF;

  SELECT a.status INTO prior FROM mamoor_authz.accounts AS a
  WHERE a.user_id = subject_id AND a.kind = 'local';
  desired := next_status::mamoor_authz.account_status;
  IF prior IS NULL OR desired IS NULL OR prior = 'archived' OR prior = desired THEN
    RAISE EXCEPTION 'lifecycle change denied' USING ERRCODE = '42501';
  END IF;

  IF prior = 'active' AND EXISTS (
    SELECT 1
    FROM mamoor_authz.role_grants AS g
    JOIN mamoor_authz.mosque_scopes AS m ON m.mosque_id = g.mosque_id AND m.eligible
    WHERE g.user_id = subject_id AND g.role = 'mosque_admin' AND g.revoked_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM mamoor_authz.role_grants AS other
        JOIN mamoor_authz.accounts AS a ON a.user_id = other.user_id AND a.status = 'active'
        WHERE other.mosque_id = g.mosque_id AND other.role = 'mosque_admin'
          AND other.revoked_at IS NULL AND other.user_id <> subject_id
      )
  ) THEN
    RAISE EXCEPTION 'lifecycle change denied' USING ERRCODE = '42501';
  END IF;

  UPDATE mamoor_authz.accounts AS a
  SET status = desired, session_valid_after = clock_timestamp()
  WHERE a.user_id = subject_id;
  INSERT INTO mamoor_authz.account_lifecycle_events (actor_id, subject_id, previous_status, next_status)
  VALUES (actor_id, subject_id, prior, desired);
  RETURN true;
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION 'lifecycle change denied' USING ERRCODE = '42501';
END;
$function$;

REVOKE ALL ON FUNCTION public.mamoor_account_eligible(),
  public.mamoor_change_role_grant(uuid, uuid, text, uuid, uuid, uuid),
  public.mamoor_change_account_status(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mamoor_account_eligible(),
  public.mamoor_change_role_grant(uuid, uuid, text, uuid, uuid, uuid),
  public.mamoor_change_account_status(uuid, uuid, text) TO authenticated;

COMMIT;
