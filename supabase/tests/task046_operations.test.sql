-- Run-owned MATI users only. All synthetic changes roll back, including the temporary ban.
BEGIN;
CREATE FUNCTION pg_temp.check_that(pass boolean,label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF pass IS DISTINCT FROM true THEN RAISE EXCEPTION 'failed: %',label; END IF; END;
$$;
CREATE FUNCTION pg_temp.expect_error(stmt text,code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN BEGIN EXECUTE stmt; EXCEPTION WHEN others THEN IF SQLSTATE=code THEN RETURN; END IF; RAISE; END;
 RAISE EXCEPTION 'expected SQLSTATE %',code; END;
$$;
INSERT INTO mamoor_authz.accounts(user_id,kind,status) VALUES
 (:'platform_user','platform','active'),(:'local_user','local','active'),(:'subject_user','local','active');
SELECT gen_random_uuid() AS target, gen_random_uuid() AS other,gen_random_uuid() AS halaqa,gen_random_uuid() AS halaqa2,gen_random_uuid() AS foreign_halaqa \gset
INSERT INTO mamoor_authz.mosque_scopes VALUES(:'target',true),(:'other',true);
INSERT INTO mamoor_authz.mosques(mosque_id,name,country,city,time_zone,status) VALUES
 (:'target','TASK046 fixture','Test','Test','UTC','active'),(:'other','TASK046 foreign','Test','Test','UTC','active');
INSERT INTO mamoor_authz.halaqa_scopes VALUES(:'target',:'halaqa',true),(:'target',:'halaqa2',true),(:'other',:'foreign_halaqa',true);
INSERT INTO mamoor_authz.role_grants(user_id,role,mosque_id) VALUES(:'local_user','mosque_admin',:'target') RETURNING grant_id AS ctx \gset
INSERT INTO mamoor_authz.role_grants(user_id,role) VALUES(:'platform_user','super_admin') RETURNING grant_id AS sa_ctx \gset
INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id) VALUES(:'target',:'local_user') ON CONFLICT DO NOTHING;
SELECT email AS subject_email FROM auth.users WHERE id=:'subject_user' \gset
SELECT jsonb_build_object('role','authenticated','sub',:'local_user','session_id',:'local_session','is_anonymous',false,'aal','aal2') AS claims,
 jsonb_build_object('role','authenticated','sub',:'subject_user','session_id',:'subject_session','is_anonymous',false,'aal','aal2') AS subject_claims,
 jsonb_build_object('role','authenticated','sub',:'platform_user','session_id',:'platform_session','is_anonymous',false,'aal','aal2') AS sa_claims \gset
SELECT set_config('request.jwt.claims',:'claims',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error('SELECT * FROM mamoor_authz.local_memberships','42501');
SELECT pg_temp.expect_error('SELECT * FROM mamoor_authz.staff_profiles','42501');
SELECT pg_temp.expect_error('SELECT * FROM mamoor_authz.staff_assignments','42501');
SELECT pg_temp.expect_error('SELECT * FROM mamoor_authz.local_admin_requests','42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.list',jsonb_build_object('mosqueId',:'other')),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.list',jsonb_build_object('mosqueId',:'other')),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.list',jsonb_build_object('mosqueId',:'target','limit',101)),'22023');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'ctx','mosque.inviteFirstAdmin',jsonb_build_object('mosqueId',:'target')),'42501');
SELECT set_config('request.jwt.claims',(:'claims'::jsonb||'{"aal":"aal1"}')::text,true);
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.list',jsonb_build_object('mosqueId',:'target')),'42501');
SELECT set_config('request.jwt.claims',:'sa_claims',true);
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'sa_ctx','account.list',jsonb_build_object('mosqueId',:'target')),'42501');
SELECT set_config('request.jwt.claims',:'claims',true);
SELECT jsonb_build_object('mosqueId',:'target','email','  '||upper(:'subject_email')||'  ','expectedRevision',0,'requestId',gen_random_uuid(),'reason','Fixture provisioning','fullName','Synthetic Fixture','preferredLanguage','ar') AS provision \gset
SELECT public.mamoor_account_operation(:'ctx','account.provision',:'provision') AS provision_result \gset
SELECT pg_temp.check_that(:'provision_result'::jsonb#>>'{invitation,status}'='eligible' AND :'provision_result'::jsonb#>>'{invitation,subjectId}'=:'subject_user','eligible identity reconciled');
SELECT pg_temp.check_that(public.mamoor_account_operation(:'ctx','account.provision',:'provision')=:'provision_result'::jsonb,'durable provisioning retry');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.provision',:'provision'::jsonb||'{"reason":"changed"}'),'40001');
SELECT pg_temp.check_that(public.mamoor_account_operation(:'ctx','account.get',jsonb_build_object('mosqueId',:'target','subjectId',:'subject_user'))->>'status'='active','scoped account membership');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.provision',
 :'provision'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'email',lower(:'subject_email'))),'40001');
RESET ROLE;
SELECT pg_temp.check_that((SELECT count(*)=1 FROM mamoor_authz.local_memberships WHERE mosque_id=:'target' AND user_id=:'subject_user'),'normalized existing identity no duplicate membership');
SELECT pg_temp.check_that((SELECT count(*)=1 FROM mamoor_authz.local_admin_requests WHERE operation='account.provision'),'duplicate created no success audit');
SELECT pg_temp.check_that((SELECT count(*)=1 FROM mamoor_authz.managed_invites WHERE mosque_id=:'target'),'duplicate created no invitation');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_role_grant(%L,%L,%L,%L,%L)',:'ctx',:'subject_user','teacher',:'target',:'halaqa'),'42501');
SELECT jsonb_build_object('mosqueId',:'target','subjectId',:'subject_user','type','teacher','name','Fixture Teacher','requestId',gen_random_uuid(),'expectedRevision',0) AS create_profile \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.create',
 :'create_profile'::jsonb||jsonb_build_object('subjectId',:'platform_user')),'42501');
SELECT public.mamoor_staff_operation(:'ctx','staff.create',:'create_profile') AS profile \gset
SELECT :'profile'::jsonb->>'profileId' AS profile_id \gset
SELECT pg_temp.check_that(public.mamoor_staff_operation(:'ctx','staff.create',:'create_profile')=:'profile'::jsonb,'profile retry');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.create',:'create_profile'::jsonb||jsonb_build_object('requestId',gen_random_uuid())),'40001');
SELECT pg_temp.check_that(jsonb_array_length(public.mamoor_staff_operation(:'ctx','staff.list',jsonb_build_object('mosqueId',:'target','type','teacher','search','fixture','limit',1))->'items')=1,'scoped search');
-- The older grant port must not bypass explicit profile assignments.
SELECT public.mamoor_change_role_grant(:'ctx',:'subject_user','teacher',:'target',:'halaqa2') AS bypass_grant \gset
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that(NOT EXISTS(SELECT FROM public.mamoor_authorization_contexts()),'unlinked role grant grants no staff authority');
SELECT set_config('request.jwt.claims',:'claims',true);
SELECT public.mamoor_change_role_grant(:'ctx',:'subject_user',NULL,:'target',:'halaqa2',:'bypass_grant');
SELECT jsonb_build_object('mosqueId',:'target','profileId',:'profile_id','halaqaId',:'halaqa','role','teacher','effectiveStart','2026-01-01T00:00:00Z','requestId',gen_random_uuid(),'expectedRevision',1,'reason','Fixture assignment') AS assign_data \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('halaqaId',:'foreign_halaqa')),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||'{"role":"supervisor"}'),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||'{"effectiveEnd":"2025-01-01T00:00:00Z"}'),'22023');
RESET ROLE;
UPDATE mamoor_authz.halaqa_scopes SET eligible=false WHERE halaqa_id=:'halaqa';
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'),'42501');
RESET ROLE;
UPDATE mamoor_authz.halaqa_scopes SET eligible=true WHERE halaqa_id=:'halaqa';
SET LOCAL ROLE authenticated;
SELECT public.mamoor_staff_operation(:'ctx','staff.assign',:'assign_data') AS assigned \gset
SELECT pg_temp.check_that(public.mamoor_staff_operation(:'ctx','staff.assign',:'assign_data')=:'assigned'::jsonb,'assignment retry');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('requestId',gen_random_uuid())),'40001');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',2)),'40001');
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that((SELECT count(*)=1 FROM public.mamoor_authorization_contexts()),'assignment grants exact context');
SELECT grant_id AS teacher_ctx FROM public.mamoor_authorization_contexts() \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'teacher_ctx','staff.list',jsonb_build_object('mosqueId',:'target')),'42501');
SELECT set_config('request.jwt.claims',:'claims',true);
SAVEPOINT legacy_withdrawal;
SELECT public.mamoor_change_role_grant(:'ctx',:'subject_user',NULL,:'target',:'halaqa',:'teacher_ctx');
SELECT pg_temp.check_that(public.mamoor_staff_operation(:'ctx','staff.get',jsonb_build_object('mosqueId',:'target','profileId',:'profile_id'))
 #>>'{assignments,0,endedAt}' IS NOT NULL,'role withdrawal ends assignment');
SELECT pg_temp.check_that(jsonb_array_length(public.mamoor_staff_operation(:'ctx','staff.assign',:'assign_data'::jsonb||
 jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',3))->'assignments')=2,'explicit reassignment preserves history');
ROLLBACK TO SAVEPOINT legacy_withdrawal;
SELECT public.mamoor_staff_operation(:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',2,'halaqaId',:'halaqa2','effectiveStart','2099-01-01T00:00:00Z'));
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that((SELECT count(*)=1 FROM public.mamoor_authorization_contexts()),'future assignment not yet effective');
SELECT set_config('request.jwt.claims',:'claims',true);
SELECT pg_temp.check_that(jsonb_array_length(public.mamoor_account_operation(:'ctx','account.get',
 jsonb_build_object('mosqueId',:'target','subjectId',:'subject_user'))->'roles')=1,'future role omitted from current authority');
SELECT jsonb_build_object('mosqueId',:'target','profileId',:'profile_id','requestId',gen_random_uuid(),'expectedRevision',3,'status','suspended','reason','Suspend fixture') AS suspend_profile \gset
SELECT public.mamoor_staff_operation(:'ctx','staff.transition',:'suspend_profile');
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that(NOT EXISTS(SELECT FROM public.mamoor_authorization_contexts()),'profile suspension immediate');
SELECT set_config('request.jwt.claims',:'claims',true);
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',4)),'42501');
SELECT public.mamoor_staff_operation(:'ctx','staff.transition',:'suspend_profile'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',4,'status','active'));
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that(NOT EXISTS(SELECT FROM public.mamoor_authorization_contexts()),'reactivation does not propagate scopes');
SELECT set_config('request.jwt.claims',:'claims',true);
SELECT public.mamoor_staff_operation(:'ctx','staff.assign',:'assign_data'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'expectedRevision',5)) AS reassigned \gset
SELECT jsonb_build_object('mosqueId',:'target','profileId',:'profile_id','requestId',gen_random_uuid(),'expectedRevision',6,'assignmentId',
 (SELECT e->>'assignmentId' FROM jsonb_array_elements(:'reassigned'::jsonb->'assignments') e WHERE e->>'endedAt' IS NULL),'reason','Withdraw') AS end_data \gset
SELECT public.mamoor_staff_operation(:'ctx','staff.endAssignment',:'end_data') AS ended \gset
SELECT pg_temp.check_that(jsonb_array_length(:'ended'::jsonb->'assignments')=3,'withdraw preserves full history');
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that(NOT EXISTS(SELECT FROM public.mamoor_authorization_contexts()),'withdraw revokes authority');
SELECT set_config('request.jwt.claims',:'claims',true);
RESET ROLE;
-- An independent foreign membership/grant must survive ordinary MA lifecycle.
INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id) VALUES(:'other',:'subject_user');
INSERT INTO mamoor_authz.role_grants(user_id,role,mosque_id,halaqa_id) VALUES(:'subject_user','teacher',:'other',:'foreign_halaqa');
SET LOCAL ROLE authenticated;
SELECT jsonb_build_object('mosqueId',:'target','subjectId',:'subject_user','requestId',gen_random_uuid(),'expectedRevision',1,'status','suspended','reason','Scoped suspension') AS suspend_account \gset
SELECT public.mamoor_account_operation(:'ctx','account.transition',:'suspend_account');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_account_status(%L,%L,%L)',:'ctx',:'subject_user','suspended'),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.transition',:'suspend_account'::jsonb||jsonb_build_object('requestId',gen_random_uuid(),'subjectId',:'local_user')),'42501');
SELECT set_config('request.jwt.claims',:'subject_claims',true);
SELECT pg_temp.check_that((SELECT count(*)=1 AND bool_and(mosque_id=:'other') FROM public.mamoor_authorization_contexts()),'other mosque eligibility preserved');
RESET ROLE;
SELECT pg_temp.check_that((SELECT status='active' FROM mamoor_authz.accounts WHERE user_id=:'subject_user'),'global identity unchanged');
SELECT pg_temp.check_that((SELECT count(*)=1 FROM mamoor_authz.local_admin_requests WHERE actor_id=:'local_user' AND request_id=(:'assign_data'::jsonb->>'requestId')::uuid),'single audit success for retry');
SELECT set_config('request.jwt.claims',:'claims',true);
SAVEPOINT stale_session;
UPDATE mamoor_authz.accounts SET session_valid_after=clock_timestamp()+interval '1 minute' WHERE user_id=:'local_user';
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.list',jsonb_build_object('mosqueId',:'target')),'42501');
RESET ROLE;
ROLLBACK TO SAVEPOINT stale_session;
SELECT set_config('request.jwt.claims',:'sa_claims',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_role_grant(%L,%L,%L,%L,NULL)',:'sa_ctx',:'subject_user','mosque_admin',:'target'),'42501');
RESET ROLE;
-- Simulate a previously issued backup grant with an ineligible provider.
UPDATE mamoor_authz.local_memberships SET status='active' WHERE mosque_id=:'target' AND user_id=:'subject_user';
INSERT INTO mamoor_authz.role_grants(user_id,role,mosque_id) VALUES(:'subject_user','mosque_admin',:'target');
SAVEPOINT unavailable_backup;
UPDATE auth.users SET banned_until=clock_timestamp()+interval '1 day' WHERE id=:'subject_user';
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_role_grant(%L,%L,NULL,NULL,NULL,%L)',:'sa_ctx',:'local_user',:'ctx'),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_account_status(%L,%L,%L)',:'sa_ctx',:'local_user','suspended'),'42501');
ROLLBACK TO SAVEPOINT unavailable_backup;
SET LOCAL ROLE authenticated;
SELECT public.mamoor_change_role_grant(:'sa_ctx',:'local_user',NULL,NULL,NULL,:'ctx');
SELECT set_config('request.jwt.claims',:'claims',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error(format('SELECT public.mamoor_staff_operation(%L,%L,%L)',:'ctx','staff.get',jsonb_build_object('mosqueId',:'target','profileId',:'profile_id')),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_account_operation(%L,%L,%L)',:'ctx','account.provision',:'provision'),'42501');
RESET ROLE;
ROLLBACK;
SELECT 'TASK046_DATABASE_PASS' AS result;
