-- Use only run-owned provider identities and sessions from the disposable MATI
-- environment. Claim installation exercises Postgres permissions, not Auth OTP.
BEGIN;

CREATE FUNCTION pg_temp.check_that(pass boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF pass IS DISTINCT FROM true THEN RAISE EXCEPTION 'failed: %',label; END IF; END;
$$;
CREATE FUNCTION pg_temp.expect_error(stmt text, code text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt;
  EXCEPTION WHEN others THEN
    IF SQLSTATE = code THEN RETURN; END IF;
    RAISE;
  END;
  RAISE EXCEPTION 'expected SQLSTATE %',code;
END;
$$;

INSERT INTO mamoor_authz.accounts (user_id,kind,status)
VALUES (:'platform_user','platform','active'),(:'local_user','local','active'),(:'subject_user','local','active');
INSERT INTO mamoor_authz.role_grants (user_id,role) VALUES (:'platform_user','super_admin')
  RETURNING grant_id AS platform_ctx \gset
SELECT jsonb_build_object('role','authenticated','sub',:'platform_user','session_id',:'platform_session',
  'is_anonymous',false,'aal','aal2') AS platform_claims,
  jsonb_build_object('role','authenticated','sub',:'local_user','session_id',:'local_session',
  'is_anonymous',false,'aal','aal2') AS local_claims \gset
SELECT set_config('request.jwt.claims', :'platform_claims',true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_error('SELECT * FROM mamoor_authz.mosques','42501');
SELECT pg_temp.expect_error('SELECT public.mamoor_claim_invite(gen_random_uuid())','42501');
SELECT pg_temp.expect_error('SELECT public.mamoor_finish_invite(gen_random_uuid(),gen_random_uuid(),NULL)','42501');
SELECT pg_temp.expect_error('SELECT public.mamoor_complete_invite(gen_random_uuid(),NULL)','42501');
SELECT jsonb_build_object('name','Fixture mosque','country','Test country','city','Test city',
 'timeZone','Asia/Riyadh','requestId',gen_random_uuid(),'expectedRevision',0) AS create_data \gset
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.create',:'create_data') AS first \gset
SELECT (:'first'::jsonb->>'mosqueId') AS target \gset
SELECT pg_temp.check_that(:'first'::jsonb->>'status' = 'pending' AND (:'first'::jsonb->>'revision')::int = 1,'pending create');
SELECT pg_temp.check_that(public.mamoor_mosque_operation(:'platform_ctx','mosque.create',:'create_data') = :'first'::jsonb,'idempotent create');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.create',
  :'create_data'::jsonb || '{"name":"Different"}'), '40001');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.create',
  :'create_data'::jsonb || jsonb_build_object('timeZone','Invalid/Zone','requestId',gen_random_uuid())), '22023');
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.create',:'create_data'::jsonb || jsonb_build_object('requestId',gen_random_uuid()))->>'mosqueId' AS other \gset
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.list','{"limit":1,"search":"Fixture","country":"Test country","city":"Test city","status":"pending"}') AS list \gset
SELECT pg_temp.check_that(jsonb_array_length(:'list'::jsonb->'items') = 1 AND :'list'::jsonb->>'nextCursor' IS NOT NULL,'filtered first page');
SELECT pg_temp.check_that(jsonb_array_length(public.mamoor_mosque_operation(:'platform_ctx','mosque.list',
  jsonb_build_object('limit',1,'search','Fixture','cursor',:'list'::jsonb->>'nextCursor'))->'items') = 1,'second page');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.list','{"limit":101}'),'22023');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.education','{}'),'22023');
SELECT jsonb_build_object('mosqueId',:'target','expectedRevision',1,'requestId',gen_random_uuid(),'status','active','reason','Fixture') AS activate \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.transition',:'activate'),'40001');
SELECT set_config('request.jwt.claims',(:'platform_claims'::jsonb || '{"aal":"aal1"}')::text,true);
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.list','{}'),'42501');
SELECT set_config('request.jwt.claims',:'platform_claims',true);

-- Existing identity: reuse that exact eligible local account; no mail worker.
RESET ROLE;
SELECT email AS local_email FROM auth.users WHERE id = :'local_user' \gset
SET LOCAL ROLE authenticated;
SELECT jsonb_build_object('mosqueId',:'target','expectedRevision',1,'email',upper(:'local_email'),
 'requestId',gen_random_uuid(),'reason','Initial administrator') AS invite_data \gset
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.inviteFirstAdmin',:'invite_data') AS existing_invite \gset
SELECT pg_temp.check_that(:'existing_invite'::jsonb#>>'{invitation,status}' = 'eligible'
 AND :'existing_invite'::jsonb#>>'{invitation,subjectId}' = :'local_user','existing local nominee');
SELECT jsonb_build_object('mosqueId',:'target','expectedRevision',2,'requestId',gen_random_uuid(),
 'subjectId',:'local_user','reason','Assign nominee') AS assign_data \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.assignAdmin',
 :'assign_data'::jsonb || jsonb_build_object('subjectId',:'subject_user')),'42501');
SELECT pg_temp.check_that((public.mamoor_mosque_operation(:'platform_ctx','mosque.assignAdmin',:'assign_data')->>'hasActiveAdmin')::boolean,'assigned');
SELECT set_config('request.jwt.claims',:'local_claims',true);
SELECT pg_temp.check_that(NOT EXISTS (SELECT FROM public.mamoor_authorization_contexts()),'pending access denied');
SELECT set_config('request.jwt.claims',:'platform_claims',true);
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.transition',:'activate'::jsonb || '{"expectedRevision":3}');
SELECT set_config('request.jwt.claims',:'local_claims',true);
SELECT grant_id AS local_ctx FROM public.mamoor_authorization_contexts() WHERE mosque_id = :'target' \gset
SELECT pg_temp.check_that(jsonb_array_length(public.mamoor_mosque_operation(:'local_ctx','mosque.list','{}')->'items') = 1,'MA list scope');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'local_ctx','mosque.get',jsonb_build_object('mosqueId',:'other')),'42501');
SELECT pg_temp.check_that(public.mamoor_mosque_operation(:'local_ctx','mosque.get',jsonb_build_object('mosqueId',:'target'))->'invitation' = 'null'::jsonb,'private nominee address');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'local_ctx','mosque.inviteFirstAdmin',:'invite_data'),'42501');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'local_ctx','mosque.transition',:'activate'),'42501');
SELECT jsonb_build_object('mosqueId',:'target','expectedRevision',4,'requestId',gen_random_uuid(),'timeZone','Europe/London') AS settings \gset
SELECT pg_temp.check_that(public.mamoor_mosque_operation(:'local_ctx','mosque.updateSettings',:'settings')->>'timeZone' = 'Europe/London','MA settings');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'local_ctx','mosque.updateSettings',
 :'settings'::jsonb || jsonb_build_object('requestId',gen_random_uuid())),'40001');
SELECT set_config('request.jwt.claims',:'platform_claims',true);
SELECT pg_temp.expect_error(format('SELECT public.mamoor_change_role_grant(%L,%L,NULL,NULL,NULL,%L)',:'platform_ctx',:'local_user',:'local_ctx'),'42501');
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.assignAdmin',:'assign_data'::jsonb ||
 jsonb_build_object('expectedRevision',5,'requestId',gen_random_uuid(),'subjectId',:'subject_user'));
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.transition',:'activate'::jsonb ||
 jsonb_build_object('expectedRevision',6,'status','suspended','requestId',gen_random_uuid()));
SELECT set_config('request.jwt.claims',:'local_claims',true);
SELECT pg_temp.check_that(NOT public.mamoor_validate_context(:'local_ctx'),'suspension closes existing MA context');
SELECT set_config('request.jwt.claims',:'platform_claims',true);
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.transition',:'activate'::jsonb ||
 jsonb_build_object('expectedRevision',7,'requestId',gen_random_uuid()));
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.transition',:'activate'::jsonb ||
 jsonb_build_object('expectedRevision',8,'status','archived','requestId',gen_random_uuid()));
SELECT :'activate'::jsonb || jsonb_build_object('expectedRevision',9,'requestId',gen_random_uuid()) AS restore \gset
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.transition',:'restore'),'42501');
RESET ROLE;
-- Explicit synthetic permission for this archive revision, in this rollback only.
INSERT INTO mamoor_authz.mosque_restore_decisions VALUES (:'target',9,gen_random_uuid(),now() + interval '1 minute');
SET LOCAL ROLE authenticated;
SELECT pg_temp.check_that(public.mamoor_mosque_operation(:'platform_ctx','mosque.transition',:'restore')->>'status' = 'active','authorized restore');
RESET ROLE;
SELECT pg_temp.check_that((SELECT count(*) FROM mamoor_authz.mosque_events WHERE mosque_id = :'target') = 10,'one event per successful mutation');
SELECT pg_temp.check_that((SELECT count(*) FROM mamoor_authz.role_grant_events e JOIN mamoor_authz.role_grants g USING(grant_id)
 WHERE g.mosque_id = :'target') = 2,'both grants audited');

-- Exercise worker leases and provider transaction binding with a synthetic
-- Auth-row update. The delivered-link exchange is separately proved in MATI.
UPDATE auth.sessions SET aal = 'aal2' WHERE id = :'platform_session';
SELECT gen_random_uuid() AS new_user, gen_random_uuid() AS invite_key,
  'wp009-' || gen_random_uuid()::text || '@example.test' AS new_email \gset
SELECT jsonb_build_object('mosqueId',:'other','expectedRevision',1,'requestId',:'invite_key',
  'email',:'new_email','reason','Fixture invitation') AS new_invite \gset
SET LOCAL ROLE authenticated;
SELECT public.mamoor_mosque_operation(:'platform_ctx','mosque.inviteFirstAdmin',:'new_invite') AS pending \gset
SELECT pg_temp.check_that(:'pending'::jsonb#>>'{invitation,status}' = 'pending','new candidate pending');
SELECT pg_temp.expect_error(format('SELECT public.mamoor_mosque_operation(%L,%L,%L)',:'platform_ctx','mosque.inviteFirstAdmin',
 :'new_invite'::jsonb || jsonb_build_object('expectedRevision',2,'requestId',gen_random_uuid())),'40001');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT public.mamoor_claim_invite(:'invite_key') AS first_claim \gset
SELECT pg_temp.check_that(public.mamoor_claim_invite(:'invite_key')->>'status' = 'busy','worker lease excludes second send');
SELECT pg_temp.check_that(public.mamoor_finish_invite(:'invite_key',(:'first_claim'::jsonb->>'leaseId')::uuid,NULL) = 'pending','provider failed');
SELECT public.mamoor_claim_invite(:'invite_key') AS retry_claim \gset
SELECT pg_temp.check_that(:'first_claim'::jsonb->>'correlationId' = :'retry_claim'::jsonb->>'correlationId'
 AND :'first_claim'::jsonb->>'leaseId' <> :'retry_claim'::jsonb->>'leaseId','retry same recipient, new lease');
RESET ROLE;
SELECT pg_temp.check_that(NOT EXISTS (SELECT FROM mamoor_authz.invite_delivery_events WHERE request_id = :'invite_key'),'no success on provider failure');
INSERT INTO auth.users(id,email,is_anonymous,raw_user_meta_data)
  VALUES (:'new_user',:'new_email',false,jsonb_build_object('mamoor_invite_correlation',:'retry_claim'::jsonb->>'correlationId'));
SELECT encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex') AS synthetic_hash \gset
UPDATE auth.users SET confirmation_token = :'synthetic_hash', invited_at = clock_timestamp() WHERE id = :'new_user';
SELECT pg_temp.check_that(EXISTS (SELECT FROM mamoor_authz.invite_delivery_events WHERE request_id = :'invite_key'),'one transactional delivery event');
SET LOCAL ROLE service_role;
SELECT pg_temp.check_that(public.mamoor_finish_invite(:'invite_key',(:'retry_claim'::jsonb->>'leaseId')::uuid, NULL)='delivered','lost provider response reconciled');
SELECT pg_temp.check_that(public.mamoor_claim_invite(:'invite_key')->>'status'='delivered','retry does not send again');
SELECT encode(sha256(convert_to(:'synthetic_hash','UTF8')),'hex') AS digest \gset
SELECT pg_temp.check_that(NOT public.mamoor_complete_invite(:'new_user',:'digest'),'unconfirmed provider');
RESET ROLE;
UPDATE auth.users SET email_confirmed_at=clock_timestamp(),encrypted_password='synthetic-already-set',confirmation_token=''
 WHERE id = :'new_user';
UPDATE mamoor_authz.managed_invites SET expires_at = clock_timestamp() - interval '1 minute' WHERE request_id = :'invite_key';
SET LOCAL ROLE service_role;
SELECT pg_temp.check_that(NOT public.mamoor_complete_invite(:'new_user',:'digest'),'expired request');
RESET ROLE;
UPDATE mamoor_authz.managed_invites SET expires_at = clock_timestamp() + interval '1 minute' WHERE request_id = :'invite_key';
SET LOCAL ROLE service_role;
SELECT pg_temp.check_that(NOT public.mamoor_complete_invite(:'subject_user',:'digest'),'wrong identity');
SELECT pg_temp.check_that(NOT public.mamoor_complete_invite(:'new_user',repeat('0',64)),'wrong proof');
SELECT pg_temp.check_that(public.mamoor_complete_invite(:'new_user',:'digest'),'activate verified nominee');
SELECT pg_temp.check_that(NOT public.mamoor_complete_invite(:'new_user',:'digest'),'bound proof is one-use');
RESET ROLE;
SELECT pg_temp.check_that(EXISTS (SELECT FROM mamoor_authz.accounts WHERE user_id = :'new_user' AND kind='local' AND status='active')
 AND NOT EXISTS (SELECT FROM mamoor_authz.role_grants WHERE user_id = :'new_user'),'activation grants no product role');
SELECT pg_temp.check_that((SELECT count(*) FROM mamoor_authz.invite_activation_events WHERE request_id = :'invite_key')=1,'one activation event');
ROLLBACK;
SELECT 'MOSQUE_OPERATIONS_PASS';
