-- Run in the disposable stack as the setup role. User IDs must come from
-- separately provisioned synthetic provider identities.

BEGIN;

SELECT set_config('mamoor_test.local_user', :'local_user', true);
SELECT set_config('mamoor_test.platform_user', :'platform_user', true);

DO $test$
DECLARE
  local_id uuid := current_setting('mamoor_test.local_user')::uuid;
  platform_id uuid := current_setting('mamoor_test.platform_user')::uuid;
  mosque_a uuid := gen_random_uuid();
  mosque_b uuid := gen_random_uuid();
  halaqa_a uuid := gen_random_uuid();
  halaqa_b uuid := gen_random_uuid();
BEGIN
  INSERT INTO mamoor_authz.accounts (user_id, kind, status)
  VALUES (local_id, 'local', 'active'), (platform_id, 'platform', 'active');
  INSERT INTO mamoor_authz.mosque_scopes VALUES (mosque_a, true), (mosque_b, true);
  INSERT INTO mamoor_authz.halaqa_scopes VALUES
    (mosque_a, halaqa_a, true), (mosque_b, halaqa_b, true);
  INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id, halaqa_id)
  VALUES
    (platform_id, 'super_admin', NULL, NULL),
    (local_id, 'teacher', mosque_a, halaqa_a),
    (local_id, 'supervisor', mosque_a, halaqa_a),
    (local_id, 'teacher', mosque_b, halaqa_b),
    (local_id, 'mosque_admin', mosque_b, NULL);

  BEGIN
    INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id, halaqa_id)
    VALUES (local_id, 'teacher', mosque_a, halaqa_b);
    RAISE EXCEPTION 'cross-mosque halaqa accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
    VALUES (local_id, 'supervisor', mosque_a);
    RAISE EXCEPTION 'unscoped supervisor accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO mamoor_authz.role_grants (user_id, role)
    VALUES (local_id, 'super_admin');
    RAISE EXCEPTION 'local account granted platform role';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
    VALUES (platform_id, 'mosque_admin', mosque_a);
    RAISE EXCEPTION 'platform account granted local role';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
    VALUES (local_id, 'mosque_admin', mosque_b);
    RAISE EXCEPTION 'duplicate current grant accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  UPDATE mamoor_authz.role_grants SET revoked_at = statement_timestamp()
  WHERE user_id = local_id AND role = 'mosque_admin';
  INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
  VALUES (local_id, 'mosque_admin', mosque_b);
  IF (SELECT count(*) FROM mamoor_authz.role_grants
      WHERE user_id = local_id AND role = 'mosque_admin') <> 2 THEN
    RAISE EXCEPTION 'revocation history missing';
  END IF;

  IF has_schema_privilege('anon', 'mamoor_authz', 'USAGE') OR
     has_table_privilege('authenticated', 'mamoor_authz.accounts', 'SELECT') OR
     has_table_privilege('authenticated', 'mamoor_authz.role_grants', 'INSERT') THEN
    RAISE EXCEPTION 'private foundation data exposed to a client role';
  END IF;
END;
$test$;

ROLLBACK;
SELECT 'AUTHORIZATION_FOUNDATION_PASS';
