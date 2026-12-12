-- Synthetic provider identity IDs are supplied by the disposable test harness.
BEGIN;

SELECT set_config('mamoor_test.local_user', :'local_user', true);
SELECT set_config('mamoor_test.platform_user', :'platform_user', true);
SELECT set_config('mamoor_test.subject_user', :'subject_user', true);

DO $test$
DECLARE
  admin_id uuid := current_setting('mamoor_test.local_user')::uuid;
  platform_id uuid := current_setting('mamoor_test.platform_user')::uuid;
  subject_id uuid := current_setting('mamoor_test.subject_user')::uuid;
  mosque_a uuid := gen_random_uuid();
  mosque_b uuid := gen_random_uuid();
  halaqa_a uuid := gen_random_uuid();
  halaqa_b uuid := gen_random_uuid();
  platform_grant uuid;
  mosque_grant uuid;
  other_grant uuid;
  teacher_grant uuid;
BEGIN
  INSERT INTO mamoor_authz.accounts (user_id, kind, status)
  VALUES (admin_id, 'local', 'active'), (subject_id, 'local', 'active'),
    (platform_id, 'platform', 'active');
  INSERT INTO mamoor_authz.mosque_scopes VALUES (mosque_a, true), (mosque_b, true);
  INSERT INTO mamoor_authz.halaqa_scopes VALUES
    (mosque_a, halaqa_a, true), (mosque_b, halaqa_b, true);
  INSERT INTO mamoor_authz.role_grants (user_id, role)
  VALUES (platform_id, 'super_admin') RETURNING grant_id INTO platform_grant;
  INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id)
  VALUES (admin_id, 'mosque_admin', mosque_a) RETURNING grant_id INTO mosque_grant;
  INSERT INTO mamoor_authz.role_grants (user_id, role, mosque_id, halaqa_id)
  VALUES (admin_id, 'teacher', mosque_b, halaqa_b) RETURNING grant_id INTO other_grant;

  teacher_grant := mamoor_authz.change_role_grant(
    admin_id, mosque_grant, subject_id, 'teacher', mosque_a, halaqa_a
  );
  IF NOT mamoor_authz.permitted(subject_id, teacher_grant, 'select_context', mosque_a, halaqa_a) OR
     mamoor_authz.permitted(subject_id, teacher_grant, 'select_context', mosque_b, halaqa_b) OR
     mamoor_authz.permitted(admin_id, other_grant, 'manage_local_assignment', mosque_b, halaqa_b) OR
     mamoor_authz.permitted(admin_id, mosque_grant, 'manage_local_assignment', mosque_b, halaqa_b) OR
     mamoor_authz.permitted(platform_id, platform_grant, 'manage_local_assignment', mosque_a, halaqa_a) OR
     mamoor_authz.permitted(admin_id, mosque_grant, NULL, mosque_a, halaqa_a) THEN
    RAISE EXCEPTION 'unexpected scoped permission';
  END IF;

  BEGIN
    PERFORM mamoor_authz.change_role_grant(admin_id, mosque_grant, admin_id, 'teacher', mosque_a, halaqa_a);
    RAISE EXCEPTION 'self-grant accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM mamoor_authz.change_role_grant(admin_id, mosque_grant, subject_id, 'mosque_admin', mosque_a, NULL);
    RAISE EXCEPTION 'MA granted MA';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM mamoor_authz.change_role_grant(platform_id, platform_grant, admin_id, NULL, NULL, NULL, mosque_grant);
    RAISE EXCEPTION 'last eligible MA removed';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  UPDATE mamoor_authz.halaqa_scopes SET eligible = false WHERE halaqa_id = halaqa_a;
  IF mamoor_authz.permitted(subject_id, teacher_grant, 'select_context', mosque_a, halaqa_a) THEN
    RAISE EXCEPTION 'inactive halaqa context accepted';
  END IF;
  UPDATE mamoor_authz.halaqa_scopes SET eligible = true WHERE halaqa_id = halaqa_a;

  PERFORM mamoor_authz.change_role_grant(admin_id, mosque_grant, subject_id, NULL, NULL, NULL, teacher_grant);
  IF mamoor_authz.permitted(subject_id, teacher_grant, 'select_context', mosque_a, halaqa_a) OR
     (SELECT count(*) FROM mamoor_authz.role_grant_events WHERE grant_id = teacher_grant) <> 2 THEN
    RAISE EXCEPTION 'revocation or audit history missing';
  END IF;
END;
$test$;

ROLLBACK;
SELECT 'SCOPED_AUTHORIZATION_PASS';
