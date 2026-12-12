-- Use fresh synthetic provider identities. JWT claims are installed only for
-- exercising the database role in psql. HTTP JWT verification is tested in MATI.
BEGIN;

SELECT set_config('mamoor_test.subject_user', :'subject_user', true);

INSERT INTO mamoor_authz.accounts (user_id, kind, status)
VALUES
  (:'local_user', 'local', 'active'),
  (:'subject_user', 'local', 'active'),
  (:'platform_user', 'platform', 'active');

INSERT INTO mamoor_authz.mosque_scopes (mosque_id, eligible)
VALUES
  ('00000000-0000-4000-8000-000000000001', true),
  ('00000000-0000-4000-8000-000000000002', true);

INSERT INTO mamoor_authz.role_grants (grant_id, user_id, role, mosque_id)
VALUES
  ('00000000-0000-4000-8000-000000000011', :'local_user', 'mosque_admin', '00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000012', :'subject_user', 'mosque_admin', '00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000013', :'platform_user', 'super_admin', NULL);

SET LOCAL ROLE anon;
DO $test$
BEGIN
  BEGIN
    PERFORM public.mamoor_authorization_contexts();
    RAISE EXCEPTION 'anonymous RPC allowed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
RESET ROLE;

SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', :'local_user', 'session_id', :'local_session', 'is_anonymous', false, 'role', 'authenticated', 'aal', 'aal2'
)::text, true);
SET LOCAL ROLE authenticated;

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.mamoor_authorization_contexts()) <> 1 OR
     NOT public.mamoor_account_eligible() OR
     NOT public.mamoor_validate_context('00000000-0000-4000-8000-000000000011') OR
     public.mamoor_validate_context('00000000-0000-4000-8000-000000000012') OR
     public.mamoor_validate_context('00000000-0000-4000-8000-000000000013') THEN
    RAISE EXCEPTION 'incorrect RLS context isolation';
  END IF;

  BEGIN
    PERFORM user_id FROM mamoor_authz.role_grants;
    RAISE EXCEPTION 'hidden field exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE mamoor_authz.role_grants SET revoked_at = statement_timestamp();
    RAISE EXCEPTION 'client updated protected grants';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM mamoor_authz.current_actor();
    RAISE EXCEPTION 'private function exposed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.mamoor_change_account_status(
      '00000000-0000-4000-8000-000000000011',
      current_setting('mamoor_test.subject_user')::uuid,
      'suspended'
    );
    RAISE EXCEPTION 'tenant admin gained account-wide lifecycle access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;

SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', :'local_user', 'session_id', :'local_session', 'is_anonymous', false, 'role', 'authenticated', 'aal', 'aal1'
)::text, true);
DO $test$
BEGIN
  IF EXISTS (SELECT 1 FROM public.mamoor_authorization_contexts()) THEN
    RAISE EXCEPTION 'admin context approved without AAL2';
  END IF;
END;
$test$;

RESET ROLE;

UPDATE mamoor_authz.accounts SET status = 'suspended'
WHERE user_id = :'local_user';
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.mamoor_account_eligible() OR
     EXISTS (SELECT 1 FROM public.mamoor_authorization_contexts()) THEN
    RAISE EXCEPTION 'suspended account accepted';
  END IF;
END;
$test$;
RESET ROLE;

UPDATE mamoor_authz.accounts SET status = 'active', session_valid_after = clock_timestamp()
WHERE user_id = :'local_user';
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.mamoor_account_eligible() THEN
    RAISE EXCEPTION 'stale provider session accepted after reactivation';
  END IF;
END;
$test$;
RESET ROLE;

SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', :'subject_user', 'session_id', :'local_session', 'is_anonymous', false,
  'role', 'authenticated', 'aal', 'aal2'
)::text, true);
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.mamoor_account_eligible() THEN
    RAISE EXCEPTION 'session bound to another account accepted';
  END IF;
END;
$test$;
RESET ROLE;
ROLLBACK;
SELECT 'AUTHORIZATION_RLS_PASS';

-- Account-wide lifecycle must enforce the same session and role boundaries.
BEGIN;

SELECT set_config('mamoor_test.subject_user', :'subject_user', true);

INSERT INTO mamoor_authz.accounts (user_id, kind, status)
VALUES (:'platform_user', 'platform', 'active'), (:'subject_user', 'local', 'active');

INSERT INTO mamoor_authz.role_grants (grant_id, user_id, role)
VALUES ('00000000-0000-4000-8000-000000000023', :'platform_user', 'super_admin');

SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', :'platform_user', 'session_id', :'platform_session', 'is_anonymous', false,
  'role', 'authenticated', 'aal', 'aal1'
)::text, true);
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF NOT public.mamoor_account_eligible() THEN
    RAISE EXCEPTION 'platform identity fixture unavailable';
  END IF;
  BEGIN
    PERFORM public.mamoor_change_account_status(
      '00000000-0000-4000-8000-000000000023',
      current_setting('mamoor_test.subject_user')::uuid, 'suspended'
    );
    RAISE EXCEPTION 'lifecycle mutation accepted without administrative MFA';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
RESET ROLE;

SELECT set_config('request.jwt.claims',
  jsonb_set(current_setting('request.jwt.claims')::jsonb, '{aal}', '"aal2"')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.mamoor_change_account_status(
  '00000000-0000-4000-8000-000000000023', :'subject_user', 'suspended');
SELECT public.mamoor_change_account_status(
  '00000000-0000-4000-8000-000000000023', :'subject_user', 'active');
SELECT public.mamoor_change_account_status(
  '00000000-0000-4000-8000-000000000023', :'subject_user', 'archived');
DO $test$
BEGIN
  BEGIN
    PERFORM public.mamoor_change_account_status(
      '00000000-0000-4000-8000-000000000023',
      current_setting('mamoor_test.subject_user')::uuid, 'active'
    );
    RAISE EXCEPTION 'archived account reactivated by ordinary lifecycle path';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF (SELECT next_status FROM mamoor_authz.account_lifecycle_events
      ORDER BY event_id DESC LIMIT 1) IS DISTINCT FROM 'archived' OR
     (SELECT count(*) FROM mamoor_authz.account_lifecycle_events) <> 3 THEN
    RAISE EXCEPTION 'lifecycle audit missing or unexpected';
  END IF;
END;
$test$;

SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', :'subject_user', 'session_id', :'subject_session', 'is_anonymous', false,
  'role', 'authenticated', 'aal', 'aal2'
)::text, true);
SET LOCAL ROLE authenticated;
DO $test$
BEGIN
  IF public.mamoor_account_eligible() OR
     EXISTS (SELECT 1 FROM public.mamoor_authorization_contexts()) THEN
    RAISE EXCEPTION 'archived account remains eligible';
  END IF;
END;
$test$;
RESET ROLE;

ROLLBACK;
SELECT 'AUTHORIZATION_ACCOUNT_LIFECYCLE_PASS';
