BEGIN;

-- Scoped account status never changes the provider identity or another mosque.
CREATE TABLE mamoor_authz.local_memberships (
 mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
 user_id uuid NOT NULL REFERENCES mamoor_authz.accounts,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','archived')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
 full_name text CHECK(length(btrim(full_name)) BETWEEN 1 AND 120),
 phone text CHECK(length(phone)<=40),
 preferred_language text NOT NULL DEFAULT 'ar' CHECK(preferred_language IN ('ar','en')),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(mosque_id,user_id)
);
INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id)
 SELECT DISTINCT g.mosque_id,g.user_id FROM mamoor_authz.role_grants g
 JOIN mamoor_authz.mosques m USING(mosque_id) WHERE g.revoked_at IS NULL;
CREATE TABLE mamoor_authz.staff_profiles (
 profile_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mosque_id uuid NOT NULL,
 user_id uuid NOT NULL,
 type text NOT NULL CHECK(type IN ('teacher','supervisor')),
 name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','archived')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
 joining_date date NOT NULL DEFAULT current_date,
 notes text CHECK(length(notes)<=1000),
 FOREIGN KEY(mosque_id,user_id) REFERENCES mamoor_authz.local_memberships,
 UNIQUE(mosque_id,user_id,type), UNIQUE(mosque_id,profile_id)
);
CREATE TABLE mamoor_authz.staff_assignments (
 assignment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mosque_id uuid NOT NULL,
 profile_id uuid NOT NULL,
 halaqa_id uuid NOT NULL,
 role mamoor_authz.role_code NOT NULL CHECK(role IN ('teacher','supervisor')),
 grant_id uuid NOT NULL UNIQUE REFERENCES mamoor_authz.role_grants,
 effective_start timestamptz NOT NULL,
 effective_end timestamptz,
 ended_at timestamptz,
 FOREIGN KEY(mosque_id,profile_id) REFERENCES mamoor_authz.staff_profiles(mosque_id,profile_id),
 FOREIGN KEY(mosque_id,halaqa_id) REFERENCES mamoor_authz.halaqa_scopes,
 CHECK(isfinite(effective_start) AND (effective_end IS NULL OR (isfinite(effective_end) AND effective_end > effective_start)))
);
CREATE UNIQUE INDEX staff_one_current_assignment ON mamoor_authz.staff_assignments(profile_id,role,halaqa_id) WHERE ended_at IS NULL;
CREATE TABLE mamoor_authz.local_admin_requests (
 actor_id uuid NOT NULL REFERENCES mamoor_authz.accounts,
 request_id uuid NOT NULL,
 context_id uuid NOT NULL REFERENCES mamoor_authz.role_grants,
 mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosques,
 operation text NOT NULL,
 payload_digest bytea NOT NULL,
 result jsonb NOT NULL,
 reason text,
 recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE mamoor_authz.local_invite_details (
 request_id uuid PRIMARY KEY REFERENCES mamoor_authz.managed_invites,
 full_name text NOT NULL CHECK(length(btrim(full_name)) BETWEEN 1 AND 120),
 phone text CHECK(length(phone)<=40),
 preferred_language text NOT NULL DEFAULT 'ar' CHECK(preferred_language IN ('ar','en'))
);
ALTER TABLE mamoor_authz.local_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.staff_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.staff_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.local_admin_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE mamoor_authz.local_invite_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mamoor_authz.local_invite_details FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON mamoor_authz.local_memberships,mamoor_authz.staff_profiles,mamoor_authz.staff_assignments,mamoor_authz.local_admin_requests FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION mamoor_authz.ensure_local_membership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
 IF NEW.mosque_id IS NOT NULL AND EXISTS(SELECT FROM mamoor_authz.mosques WHERE mosque_id=NEW.mosque_id) THEN
 IF EXISTS(SELECT FROM mamoor_authz.local_memberships l WHERE l.mosque_id=NEW.mosque_id
 AND l.user_id=NEW.user_id AND l.status<>'active') THEN
   RAISE EXCEPTION 'inactive membership' USING ERRCODE='42501';
 END IF;
 INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id) VALUES(NEW.mosque_id,NEW.user_id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER task046_grant_membership AFTER INSERT ON mamoor_authz.role_grants
FOR EACH ROW EXECUTE FUNCTION mamoor_authz.ensure_local_membership();
REVOKE ALL ON FUNCTION mamoor_authz.ensure_local_membership() FROM PUBLIC,anon,authenticated,service_role;

-- Existing grants without domain profiles retain WP-008 semantics. Once a profile
-- exists, every grant of that type must have a current explicit assignment.
CREATE OR REPLACE FUNCTION mamoor_authz.eligible_grants(actor_id uuid)
RETURNS SETOF mamoor_authz.role_grants LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT g.* FROM mamoor_authz.role_grants g JOIN mamoor_authz.accounts a USING(user_id)
 JOIN auth.users u ON u.id=a.user_id
 LEFT JOIN mamoor_authz.mosque_scopes m USING(mosque_id)
 LEFT JOIN mamoor_authz.halaqa_scopes h ON (h.mosque_id,h.halaqa_id)=(g.mosque_id,g.halaqa_id)
 WHERE g.user_id=actor_id AND a.status='active' AND g.revoked_at IS NULL
 AND u.email_confirmed_at IS NOT NULL AND NOT u.is_anonymous AND u.deleted_at IS NULL
 AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
 AND (g.mosque_id IS NULL OR m.eligible) AND (g.halaqa_id IS NULL OR h.eligible)
 AND NOT EXISTS(SELECT FROM mamoor_authz.local_memberships lm WHERE lm.mosque_id=g.mosque_id AND lm.user_id=g.user_id AND lm.status<>'active')
 AND NOT EXISTS(SELECT FROM mamoor_authz.staff_profiles p WHERE p.mosque_id=g.mosque_id AND p.user_id=g.user_id AND p.type=g.role::text
 AND (p.status<>'active' OR NOT EXISTS(SELECT FROM mamoor_authz.staff_assignments s WHERE s.profile_id=p.profile_id AND s.grant_id=g.grant_id
 AND s.ended_at IS NULL AND s.effective_start<=statement_timestamp() AND (s.effective_end IS NULL OR s.effective_end>statement_timestamp()))))
$$;

-- A legacy freshly activated first MA has no membership until its separate
-- assignment. Established local accounts with no active mosque cannot sign in.
CREATE OR REPLACE FUNCTION public.mamoor_account_eligible()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
 SELECT mamoor_authz.current_actor() IS NOT NULL AND
 (NOT EXISTS(SELECT FROM mamoor_authz.local_memberships WHERE user_id=auth.uid())
 OR EXISTS(SELECT FROM mamoor_authz.local_memberships WHERE user_id=auth.uid() AND status='active'))
$$;

CREATE FUNCTION mamoor_authz.local_subject_eligible(target uuid, subject uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT EXISTS(SELECT FROM mamoor_authz.local_memberships l JOIN mamoor_authz.accounts a USING(user_id)
 JOIN auth.users u ON u.id=a.user_id WHERE l.mosque_id=target AND l.user_id=subject AND l.status='active'
 AND a.kind='local' AND a.status='active' AND u.email_confirmed_at IS NOT NULL AND NOT u.is_anonymous
 AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp()))
$$;

-- Retain WP-008 for legacy scopes. In managed mosques its public grant
-- port must not bootstrap a membership or issue profile-free staff access.
ALTER FUNCTION public.mamoor_change_role_grant(uuid,uuid,text,uuid,uuid,uuid)
 SET SCHEMA mamoor_authz;
REVOKE ALL ON FUNCTION mamoor_authz.mamoor_change_role_grant(uuid,uuid,text,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.mamoor_change_role_grant(
 context_id uuid, subject_id uuid, grant_role text, target_mosque uuid,
 target_halaqa uuid, previous_grant uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE result uuid;
BEGIN
 -- The original port locks the shared guard and validates caller and scope.
 result:=mamoor_authz.mamoor_change_role_grant(context_id,subject_id,grant_role,target_mosque,target_halaqa,previous_grant);
 IF grant_role IN ('teacher','supervisor') AND EXISTS(
   SELECT FROM mamoor_authz.mosques WHERE mosque_id=target_mosque
 ) AND NOT EXISTS(
   SELECT FROM mamoor_authz.staff_profiles p WHERE p.mosque_id=target_mosque
   AND p.user_id=subject_id AND p.type=grant_role AND p.status='active'
   AND mamoor_authz.local_subject_eligible(target_mosque,subject_id)
 ) THEN RAISE EXCEPTION 'role change denied' USING ERRCODE='42501'; END IF;
 RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.mamoor_change_role_grant(uuid,uuid,text,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mamoor_change_role_grant(uuid,uuid,text,uuid,uuid,uuid) TO authenticated;

-- A global active flag alone is insufficient evidence of a replacement
-- administrator. Check actual eligibility after either WP-008 withdrawal.
CREATE FUNCTION mamoor_authz.require_remaining_admin()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE scope_id uuid;
BEGIN
 IF TG_TABLE_NAME='role_grants' THEN scope_id:=OLD.mosque_id; END IF;
 IF EXISTS(
   SELECT FROM mamoor_authz.mosques m WHERE m.status='active'
   AND (m.mosque_id=scope_id OR (scope_id IS NULL AND EXISTS(
     SELECT FROM mamoor_authz.role_grants g WHERE g.user_id=OLD.user_id
     AND g.mosque_id=m.mosque_id AND g.role='mosque_admin' AND g.revoked_at IS NULL)))
   AND NOT EXISTS(
     SELECT FROM mamoor_authz.role_grants g
     JOIN LATERAL mamoor_authz.eligible_grants(g.user_id) e ON e.grant_id=g.grant_id
     WHERE g.mosque_id=m.mosque_id AND g.role='mosque_admin' AND g.revoked_at IS NULL)
 ) THEN RAISE EXCEPTION 'last active mosque administrator' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER task046_admin_revoked AFTER UPDATE OF revoked_at ON mamoor_authz.role_grants
 FOR EACH ROW WHEN (OLD.role='mosque_admin' AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
 EXECUTE FUNCTION mamoor_authz.require_remaining_admin();
CREATE TRIGGER task046_admin_disabled AFTER UPDATE OF status ON mamoor_authz.accounts
 FOR EACH ROW WHEN (OLD.status='active' AND NEW.status<>'active')
 EXECUTE FUNCTION mamoor_authz.require_remaining_admin();

-- Withdrawal via the original role API also closes the assignment. An
-- explicit staff withdrawal has already closed it and advances revision itself.
CREATE FUNCTION mamoor_authz.close_revoked_assignment()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 WITH closed AS (
   UPDATE mamoor_authz.staff_assignments SET ended_at=NEW.revoked_at
   WHERE grant_id=NEW.grant_id AND ended_at IS NULL RETURNING profile_id
 )
 UPDATE mamoor_authz.staff_profiles p SET revision=p.revision+1 FROM closed c
 WHERE p.profile_id=c.profile_id AND p.status='active';
 RETURN NEW;
END;
$$;
CREATE TRIGGER task046_assignment_revoked AFTER UPDATE OF revoked_at ON mamoor_authz.role_grants
 FOR EACH ROW WHEN (OLD.role IN ('teacher','supervisor') AND OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
 EXECUTE FUNCTION mamoor_authz.close_revoked_assignment();
REVOKE ALL ON FUNCTION mamoor_authz.require_remaining_admin(),mamoor_authz.close_revoked_assignment()
 FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION mamoor_authz.invite_target_open(i mamoor_authz.managed_invites)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT EXISTS(SELECT FROM mamoor_authz.mosques m WHERE m.mosque_id=i.mosque_id AND
 ((i.purpose='first_admin' AND m.status='pending' AND NOT mamoor_authz.mosque_has_admin(m.mosque_id))
 OR (i.purpose='local_account' AND m.status='active')))
$$;
CREATE OR REPLACE FUNCTION mamoor_authz.invite_authority(i mamoor_authz.managed_invites)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT EXISTS(SELECT FROM mamoor_authz.eligible_grants(i.actor_id) g JOIN mamoor_authz.accounts a ON a.user_id=g.user_id
 JOIN auth.users u ON u.id=a.user_id
 JOIN auth.sessions s ON s.user_id=a.user_id AND s.id=i.session_id
 WHERE g.grant_id=i.context_id AND s.created_at>=a.session_valid_after AND s.aal::text='aal2'
 AND u.email_confirmed_at IS NOT NULL AND NOT u.is_anonymous AND u.deleted_at IS NULL
 AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
 AND (s.not_after IS NULL OR s.not_after>statement_timestamp()) AND mamoor_authz.invite_target_open(i)
 AND ((i.purpose='first_admin' AND g.role='super_admin') OR (i.purpose='local_account' AND g.role='mosque_admin' AND g.mosque_id=i.mosque_id)))
$$;

-- Preserve the proven first-admin completion; local completion additionally
-- rechecks issuing authority and creates only membership, never a role.
ALTER FUNCTION public.mamoor_complete_invite(uuid,text) RENAME TO mamoor_complete_invite_task044;
CREATE FUNCTION public.mamoor_complete_invite(identity_id uuid, proof_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE i mamoor_authz.managed_invites; ok boolean;
BEGIN
 UPDATE mamoor_authz.admin_write_guard SET singleton=true WHERE singleton;
 IF proof_digest IS NULL OR proof_digest !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
 SELECT * INTO i FROM mamoor_authz.managed_invites WHERE token_digest=decode(proof_digest,'hex');
 IF FOUND AND i.purpose='local_account' AND NOT mamoor_authz.invite_authority(i) THEN RETURN false; END IF;
 ok := public.mamoor_complete_invite_task044(identity_id,proof_digest);
 IF ok AND i.purpose='local_account' THEN
 INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id,full_name,phone,preferred_language)
 SELECT i.mosque_id,identity_id,d.full_name,d.phone,d.preferred_language
 FROM mamoor_authz.local_invite_details d WHERE d.request_id=i.request_id ON CONFLICT DO NOTHING;
 END IF;
 RETURN ok;
END;
$$;
REVOKE ALL ON FUNCTION public.mamoor_complete_invite_task044(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.mamoor_complete_invite(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mamoor_complete_invite(uuid,text) TO service_role;

CREATE FUNCTION mamoor_authz.account_summary(target uuid, subject uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT jsonb_build_object('mosqueId',l.mosque_id,'subjectId',l.user_id,'email',u.email,'status',l.status,'revision',l.revision,
 'fullName',l.full_name,'phone',l.phone,'preferredLanguage',l.preferred_language,
 'createdAt',l.created_at,'updatedAt',l.updated_at,'lastSuccessfulLogin',u.last_sign_in_at,
 'roles',coalesce((SELECT jsonb_agg(jsonb_build_object('role',g.role,'halaqaId',g.halaqa_id) ORDER BY g.grant_id)
 FROM mamoor_authz.eligible_grants(l.user_id) g WHERE g.mosque_id=l.mosque_id),'[]'::jsonb))
 FROM mamoor_authz.local_memberships l JOIN auth.users u ON u.id=l.user_id WHERE l.mosque_id=target AND l.user_id=subject
$$;
CREATE FUNCTION mamoor_authz.staff_summary(p mamoor_authz.staff_profiles)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
 SELECT jsonb_build_object('profileId',p.profile_id,'mosqueId',p.mosque_id,'subjectId',p.user_id,'type',p.type,'name',p.name,
 'status',p.status,'revision',p.revision,'joiningDate',p.joining_date,'notes',p.notes,'assignments',coalesce((SELECT jsonb_agg(jsonb_build_object('assignmentId',s.assignment_id,
 'halaqaId',s.halaqa_id,'role',s.role,'effectiveStart',s.effective_start,'effectiveEnd',s.effective_end,'endedAt',s.ended_at) ORDER BY s.effective_start,s.assignment_id)
 FROM mamoor_authz.staff_assignments s WHERE s.profile_id=p.profile_id),'[]'::jsonb))
$$;

CREATE FUNCTION mamoor_authz.local_admin_context(context_key uuid,target uuid)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE actor uuid := mamoor_authz.current_actor();
BEGIN
 IF actor IS NULL OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' OR NOT EXISTS(
 SELECT FROM mamoor_authz.eligible_grants(actor) g JOIN mamoor_authz.mosques m USING(mosque_id)
 WHERE g.grant_id=context_key AND g.role='mosque_admin' AND g.mosque_id=target AND m.status='active')
 THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 RETURN actor;
END;
$$;

CREATE FUNCTION public.mamoor_account_operation(context_id uuid,operation text,data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; target uuid; subject uuid; req uuid; old mamoor_authz.local_admin_requests; l mamoor_authz.local_memberships;
 i mamoor_authz.managed_invites; result jsonb; keys text[]; page_size int; digest bytea;
BEGIN
 IF operation IS NULL OR operation NOT IN ('account.list','account.get','account.provision','account.transition','account.editPersonal')
 OR jsonb_typeof(data) IS DISTINCT FROM 'object' OR octet_length(data::text)>8192 THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 IF operation NOT IN ('account.list','account.get') THEN UPDATE mamoor_authz.admin_write_guard SET singleton=true WHERE singleton; END IF;
 target:=(data->>'mosqueId')::uuid;
 IF operation='account.editPersonal' THEN
 actor:=mamoor_authz.current_actor();
 IF actor IS NULL OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' OR NOT EXISTS(
 SELECT FROM mamoor_authz.eligible_grants(actor) g JOIN mamoor_authz.mosques m USING(mosque_id)
 WHERE g.grant_id=context_id AND g.mosque_id=target AND g.role<>'super_admin' AND m.status='active')
 THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 ELSE actor:=mamoor_authz.local_admin_context(context_id,target); END IF;
 IF operation='account.list' THEN
 PERFORM mamoor_authz.mosque_require_fields(data,ARRAY['mosqueId','search','status','limit','cursor'],ARRAY['mosqueId']);
 page_size:=coalesce((data->>'limit')::int,25);
 IF page_size NOT BETWEEN 1 AND 100 OR length(data->>'search')>254 OR (data ? 'status' AND data->>'status' NOT IN ('active','suspended','archived')) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 WITH page AS (SELECT lm.user_id FROM mamoor_authz.local_memberships lm JOIN auth.users u ON u.id=lm.user_id WHERE lm.mosque_id=target
 AND (NOT data ? 'cursor' OR lm.user_id>(data->>'cursor')::uuid) AND (NOT data ? 'search' OR strpos(lower(u.email),lower(data->>'search'))>0)
 AND (NOT data ? 'status' OR lm.status=data->>'status') ORDER BY lm.user_id LIMIT page_size+1), shown AS (SELECT * FROM page ORDER BY user_id LIMIT page_size)
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(mamoor_authz.account_summary(target,user_id) ORDER BY user_id),'[]'::jsonb),
 'nextCursor',CASE WHEN (SELECT count(*) FROM page)>page_size THEN (SELECT user_id FROM shown ORDER BY user_id DESC LIMIT 1) END) INTO result FROM shown;
 RETURN result;
 END IF;
 subject:=(data->>'subjectId')::uuid;
 IF operation='account.get' THEN
 PERFORM mamoor_authz.mosque_require_fields(data,ARRAY['mosqueId','subjectId'],ARRAY['mosqueId','subjectId']);
 result:=mamoor_authz.account_summary(target,subject);
 IF result IS NULL THEN RAISE EXCEPTION 'missing' USING ERRCODE='P0002'; END IF; RETURN result;
 END IF;
 keys:=ARRAY['mosqueId','requestId','expectedRevision','reason'];
 IF operation='account.provision' THEN keys:=keys||ARRAY['email','fullName','preferredLanguage'];
 ELSIF operation='account.editPersonal' THEN keys:=keys||ARRAY['fullName','preferredLanguage'];
 ELSE keys:=keys||ARRAY['subjectId','status']; END IF;
 PERFORM mamoor_authz.mosque_require_fields(data,keys||CASE WHEN operation IN ('account.provision','account.editPersonal') THEN ARRAY['phone'] ELSE ARRAY[]::text[] END,keys);
 IF (data ? 'fullName' AND length(btrim(data->>'fullName'))>120) OR length(data->>'phone')>40
 OR (data ? 'preferredLanguage' AND data->>'preferredLanguage' NOT IN ('ar','en')) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 IF length(data->>'reason')>400 THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 req:=(data->>'requestId')::uuid; digest:=sha256(convert_to(data::text,'UTF8'));
 SELECT * INTO old FROM mamoor_authz.local_admin_requests r WHERE r.actor_id=actor AND r.request_id=req;
 IF FOUND THEN
 IF old.context_id<>context_id OR old.operation<>operation OR old.payload_digest<>digest THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 IF operation<>'account.provision' THEN RETURN old.result; END IF;
 SELECT * INTO i FROM mamoor_authz.managed_invites WHERE request_id=req;
 IF i.status='expired' OR (i.status IN ('pending','sending','delivered') AND i.expires_at<=statement_timestamp()) THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 UPDATE mamoor_authz.managed_invites SET session_id=(auth.jwt()->>'session_id')::uuid WHERE request_id=req AND status IN ('pending','sending','delivered');
 -- Recover only this actor's exact durable request after Auth activation has
 -- committed but the application's completion call was interrupted. The bound
 -- proof/provider pair comes from the existing provider hook, never the caller.
 -- Global session removal is required, preserving the secure activation flow.
 IF i.purpose='local_account' AND i.status='delivered' AND i.token_digest IS NOT NULL
 AND NOT EXISTS(SELECT FROM auth.sessions WHERE user_id=i.provider_id)
 AND EXISTS(SELECT FROM auth.users u WHERE u.id=i.provider_id AND lower(u.email)=i.email
 AND u.email_confirmed_at IS NOT NULL AND coalesce(u.encrypted_password,'')<>''
 AND NOT u.is_anonymous AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())) THEN
 PERFORM public.mamoor_complete_invite(i.provider_id,encode(i.token_digest,'hex'));
 SELECT * INTO i FROM mamoor_authz.managed_invites WHERE request_id=req;
 END IF;
 ELSE
 IF operation='account.provision' THEN
 IF (data->>'expectedRevision')::int<>0 THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 PERFORM mamoor_authz.reserve_invite('local_account',target,data->>'email',req,actor,context_id);
 INSERT INTO mamoor_authz.local_invite_details VALUES(req,btrim(data->>'fullName'),data->>'phone',data->>'preferredLanguage');
 SELECT * INTO i FROM mamoor_authz.managed_invites WHERE request_id=req;
 IF i.status='eligible' THEN
 INSERT INTO mamoor_authz.local_memberships(mosque_id,user_id,full_name,phone,preferred_language)
 VALUES(target,i.provider_id,btrim(data->>'fullName'),data->>'phone',data->>'preferredLanguage');
 END IF;
 ELSIF operation='account.editPersonal' THEN
 subject:=actor;
 SELECT * INTO l FROM mamoor_authz.local_memberships WHERE mosque_id=target AND user_id=actor AND status='active';
 IF NOT FOUND THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 IF l.revision<>(data->>'expectedRevision')::int THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 UPDATE mamoor_authz.local_memberships SET full_name=btrim(data->>'fullName'),phone=data->>'phone',
 preferred_language=data->>'preferredLanguage',revision=revision+1,updated_at=statement_timestamp()
 WHERE mosque_id=target AND user_id=actor;
 result:=mamoor_authz.account_summary(target,actor)||jsonb_build_object('requestId',req);
 ELSE
 SELECT * INTO l FROM mamoor_authz.local_memberships WHERE mosque_id=target AND user_id=subject;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE='P0002'; END IF;
 IF l.revision<>(data->>'expectedRevision')::int THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 IF subject=actor OR l.status='archived' OR data->>'status' NOT IN ('active','suspended','archived') OR l.status=data->>'status' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 IF data->>'status'<>'active' AND EXISTS(SELECT FROM mamoor_authz.role_grants g WHERE g.user_id=subject AND g.mosque_id=target AND g.role='mosque_admin' AND g.revoked_at IS NULL)
 AND NOT EXISTS(SELECT FROM mamoor_authz.eligible_grants(actor) g WHERE g.mosque_id=target AND g.role='mosque_admin' AND g.user_id<>subject)
 THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 UPDATE mamoor_authz.local_memberships SET status=data->>'status',revision=revision+1,updated_at=statement_timestamp() WHERE mosque_id=target AND user_id=subject;
 IF data->>'status'<>'active' THEN
 WITH revoked AS (UPDATE mamoor_authz.role_grants SET revoked_at=statement_timestamp() WHERE mosque_id=target AND user_id=subject AND revoked_at IS NULL RETURNING grant_id)
 INSERT INTO mamoor_authz.role_grant_events(actor_id,grant_id,action) SELECT actor,grant_id,'revoke' FROM revoked;
 UPDATE mamoor_authz.staff_assignments s SET ended_at=statement_timestamp() FROM mamoor_authz.staff_profiles p WHERE p.profile_id=s.profile_id AND p.mosque_id=target AND p.user_id=subject AND s.ended_at IS NULL;
 END IF;
 result:=mamoor_authz.account_summary(target,subject)||jsonb_build_object('requestId',req);
 END IF;
 END IF;
 IF operation='account.provision' THEN
 result:=jsonb_build_object('mosqueId',target,'requestId',req,'invitation',jsonb_strip_nulls(jsonb_build_object('email',i.email,'status',CASE WHEN i.status='sending' THEN 'pending' ELSE i.status END,'subjectId',CASE WHEN i.status IN ('eligible','activated') THEN i.provider_id END)));
 END IF;
 INSERT INTO mamoor_authz.local_admin_requests VALUES(actor,req,context_id,target,operation,digest,result,btrim(data->>'reason'),statement_timestamp()) ON CONFLICT DO NOTHING;
 RETURN result;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001';
 WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
END;
$$;

CREATE FUNCTION public.mamoor_staff_operation(context_id uuid,operation text,data jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor uuid; target uuid; req uuid; old mamoor_authz.local_admin_requests; p mamoor_authz.staff_profiles;
 s mamoor_authz.staff_assignments; result jsonb; keys text[]; required text[]; page_size int; digest bytea;
 grant_key uuid; start_at timestamptz; end_at timestamptz;
BEGIN
 IF operation IS NULL OR operation NOT IN ('staff.list','staff.get','staff.create','staff.edit','staff.transition','staff.assign','staff.endAssignment')
 OR jsonb_typeof(data) IS DISTINCT FROM 'object' OR octet_length(data::text)>8192 THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 IF operation NOT IN ('staff.list','staff.get') THEN UPDATE mamoor_authz.admin_write_guard SET singleton=true WHERE singleton; END IF;
 target:=(data->>'mosqueId')::uuid; actor:=mamoor_authz.local_admin_context(context_id,target);
 IF operation='staff.list' THEN
 PERFORM mamoor_authz.mosque_require_fields(data,ARRAY['mosqueId','search','status','type','limit','cursor'],ARRAY['mosqueId']);
 page_size:=coalesce((data->>'limit')::int,25);
 IF page_size NOT BETWEEN 1 AND 100 OR length(data->>'search')>120 OR (data ? 'status' AND data->>'status' NOT IN ('active','suspended','archived'))
 OR (data ? 'type' AND data->>'type' NOT IN ('teacher','supervisor')) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 WITH page AS (SELECT sp.* FROM mamoor_authz.staff_profiles sp WHERE sp.mosque_id=target
 AND (NOT data ? 'cursor' OR sp.profile_id>(data->>'cursor')::uuid) AND (NOT data ? 'search' OR strpos(lower(sp.name),lower(data->>'search'))>0)
 AND (NOT data ? 'status' OR sp.status=data->>'status') AND (NOT data ? 'type' OR sp.type=data->>'type') ORDER BY sp.profile_id LIMIT page_size+1),
 shown AS (SELECT * FROM page ORDER BY profile_id LIMIT page_size)
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(mamoor_authz.staff_summary(shown::mamoor_authz.staff_profiles) ORDER BY profile_id),'[]'::jsonb),
 'nextCursor',CASE WHEN (SELECT count(*) FROM page)>page_size THEN (SELECT profile_id FROM shown ORDER BY profile_id DESC LIMIT 1) END) INTO result FROM shown;
 RETURN result;
 END IF;
 IF operation='staff.get' THEN
 PERFORM mamoor_authz.mosque_require_fields(data,ARRAY['mosqueId','profileId'],ARRAY['mosqueId','profileId']);
 SELECT * INTO p FROM mamoor_authz.staff_profiles WHERE mosque_id=target AND profile_id=(data->>'profileId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE='P0002'; END IF; RETURN mamoor_authz.staff_summary(p);
 END IF;
 keys:=ARRAY['mosqueId','requestId','expectedRevision'];
 CASE operation
 WHEN 'staff.create' THEN keys:=keys||ARRAY['subjectId','type','name'];
 WHEN 'staff.edit' THEN keys:=keys||ARRAY['profileId','name'];
 WHEN 'staff.transition' THEN keys:=keys||ARRAY['profileId','status','reason'];
 WHEN 'staff.assign' THEN keys:=keys||ARRAY['profileId','halaqaId','role','effectiveStart','reason'];
 WHEN 'staff.endAssignment' THEN keys:=keys||ARRAY['profileId','assignmentId','reason'];
 END CASE;
 required:=keys;
 IF operation='staff.assign' THEN keys:=keys||ARRAY['effectiveEnd']; END IF;
 IF operation IN ('staff.create','staff.edit') THEN keys:=keys||ARRAY['joiningDate','notes']; END IF;
 PERFORM mamoor_authz.mosque_require_fields(data,keys,required);
 IF length(data->>'reason')>400 OR length(btrim(data->>'name'))>120 OR length(data->>'notes')>1000
 OR (data ? 'joiningDate' AND (data->>'joiningDate' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR NOT isfinite((data->>'joiningDate')::date))) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 req:=(data->>'requestId')::uuid; digest:=sha256(convert_to(data::text,'UTF8'));
 SELECT * INTO old FROM mamoor_authz.local_admin_requests r WHERE r.actor_id=actor AND r.request_id=req;
 IF FOUND THEN
 IF old.context_id<>context_id OR old.operation<>operation OR old.payload_digest<>digest THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 RETURN old.result;
 END IF;
 IF operation='staff.create' THEN
 IF (data->>'expectedRevision')::int<>0 THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 IF NOT mamoor_authz.local_subject_eligible(target,(data->>'subjectId')::uuid) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 INSERT INTO mamoor_authz.staff_profiles(mosque_id,user_id,type,name,joining_date,notes) VALUES(target,(data->>'subjectId')::uuid,data->>'type',btrim(data->>'name'),coalesce((data->>'joiningDate')::date,current_date),data->>'notes') RETURNING * INTO p;
 ELSE
 SELECT * INTO p FROM mamoor_authz.staff_profiles WHERE mosque_id=target AND profile_id=(data->>'profileId')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE='P0002'; END IF;
 -- A waiting assignment must see withdrawn authority before a revision
 -- conflict, including when revocation also advanced the profile revision.
 IF operation='staff.assign' AND (p.status<>'active' OR NOT mamoor_authz.local_subject_eligible(target,p.user_id))
 THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 IF p.revision<>(data->>'expectedRevision')::int THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001'; END IF;
 IF p.status='archived' THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 CASE operation
 WHEN 'staff.edit' THEN UPDATE mamoor_authz.staff_profiles SET name=btrim(data->>'name'),joining_date=coalesce((data->>'joiningDate')::date,joining_date),notes=data->>'notes' WHERE profile_id=p.profile_id;
 WHEN 'staff.transition' THEN
 IF data->>'status' NOT IN ('active','suspended','archived') OR p.status=data->>'status' OR
 (data->>'status'='active' AND NOT mamoor_authz.local_subject_eligible(target,p.user_id)) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 UPDATE mamoor_authz.staff_profiles SET status=data->>'status' WHERE profile_id=p.profile_id;
 IF data->>'status'<>'active' THEN
 WITH revoked AS (UPDATE mamoor_authz.role_grants g SET revoked_at=statement_timestamp() WHERE g.mosque_id=target AND g.user_id=p.user_id AND g.role::text=p.type AND g.revoked_at IS NULL RETURNING grant_id)
 INSERT INTO mamoor_authz.role_grant_events(actor_id,grant_id,action) SELECT actor,grant_id,'revoke' FROM revoked;
 UPDATE mamoor_authz.staff_assignments SET ended_at=statement_timestamp() WHERE profile_id=p.profile_id AND ended_at IS NULL;
 END IF;
 WHEN 'staff.assign' THEN
 start_at:=(data->>'effectiveStart')::timestamptz; end_at:=(data->>'effectiveEnd')::timestamptz;
 IF data->>'role'<>p.type
 OR p.user_id=actor OR NOT EXISTS(SELECT FROM mamoor_authz.halaqa_scopes h WHERE h.mosque_id=target AND h.halaqa_id=(data->>'halaqaId')::uuid AND h.eligible FOR SHARE)
 THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
 IF NOT isfinite(start_at) OR (end_at IS NOT NULL AND (NOT isfinite(end_at) OR end_at<=start_at OR end_at<=statement_timestamp()))
 OR data->>'effectiveStart' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' OR (data ? 'effectiveEnd' AND data->>'effectiveEnd' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$')
 THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 -- End elapsed assignments before establishing a new current tuple.
 WITH elapsed AS (UPDATE mamoor_authz.staff_assignments SET ended_at=statement_timestamp() WHERE profile_id=p.profile_id AND halaqa_id=(data->>'halaqaId')::uuid AND ended_at IS NULL AND effective_end<=statement_timestamp() RETURNING grant_id),
 revoked AS (UPDATE mamoor_authz.role_grants g SET revoked_at=statement_timestamp() FROM elapsed e WHERE g.grant_id=e.grant_id AND g.revoked_at IS NULL RETURNING g.grant_id)
 INSERT INTO mamoor_authz.role_grant_events(actor_id,grant_id,action) SELECT actor,grant_id,'revoke' FROM revoked;
 grant_key:=mamoor_authz.change_role_grant(actor,context_id,p.user_id,(data->>'role')::mamoor_authz.role_code,target,(data->>'halaqaId')::uuid);
 INSERT INTO mamoor_authz.staff_assignments(mosque_id,profile_id,halaqa_id,role,grant_id,effective_start,effective_end)
 VALUES(target,p.profile_id,(data->>'halaqaId')::uuid,(data->>'role')::mamoor_authz.role_code,grant_key,start_at,end_at);
 WHEN 'staff.endAssignment' THEN
 SELECT * INTO s FROM mamoor_authz.staff_assignments WHERE profile_id=p.profile_id AND assignment_id=(data->>'assignmentId')::uuid AND ended_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing' USING ERRCODE='P0002'; END IF;
 UPDATE mamoor_authz.staff_assignments SET ended_at=statement_timestamp() WHERE assignment_id=s.assignment_id;
 WITH revoked AS (UPDATE mamoor_authz.role_grants SET revoked_at=statement_timestamp() WHERE grant_id=s.grant_id AND revoked_at IS NULL RETURNING grant_id)
 INSERT INTO mamoor_authz.role_grant_events(actor_id,grant_id,action) SELECT actor,grant_id,'revoke' FROM revoked;
 END CASE;
 UPDATE mamoor_authz.staff_profiles SET revision=revision+1 WHERE profile_id=p.profile_id RETURNING * INTO p;
 END IF;
 result:=mamoor_authz.staff_summary(p)||jsonb_build_object('requestId',req);
 INSERT INTO mamoor_authz.local_admin_requests VALUES(actor,req,context_id,target,operation,digest,result,btrim(data->>'reason'),statement_timestamp());
 RETURN result;
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'conflict' USING ERRCODE='40001';
 WHEN invalid_text_representation OR numeric_value_out_of_range OR check_violation OR invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
END;
$$;
REVOKE ALL ON FUNCTION mamoor_authz.local_subject_eligible(uuid,uuid),mamoor_authz.account_summary(uuid,uuid),
 mamoor_authz.staff_summary(mamoor_authz.staff_profiles),mamoor_authz.local_admin_context(uuid,uuid),
 public.mamoor_account_operation(uuid,text,jsonb),public.mamoor_staff_operation(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mamoor_account_operation(uuid,text,jsonb),public.mamoor_staff_operation(uuid,text,jsonb) TO authenticated;
COMMIT;
