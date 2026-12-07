-- Candidate alternative transport: local qualification ONLY until G3 review.
-- No database password, dynamic SQL, generic table access or Auth writes.
BEGIN;
CREATE FUNCTION mati_private.rpc_find_owned_fixture(p_lease uuid)
RETURNS TABLE (id text, email text, app_metadata jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  linked uuid;
BEGIN
  IF session_user <> 'authenticator' OR current_setting('role',true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  SELECT l.user_id INTO linked FROM mati_private.lease l
    WHERE l.id=p_lease AND l.state='cleaning';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  -- Do not trust a lease's stored user_id alone. Detect collisions without
  -- returning foreign account data, even if an operational lease is forged.
  IF EXISTS (
    SELECT 1 FROM auth.users u
    WHERE (pg_catalog.lower(u.email)='mati-'||p_lease::text||'@example.com'
       OR u.id=linked
       OR u.raw_app_meta_data->>'mati_lease'=p_lease::text)
      AND (u.email IS DISTINCT FROM 'mati-'||p_lease::text||'@example.com'
       OR u.raw_app_meta_data->>'mati_lease' IS DISTINCT FROM p_lease::text
       OR u.raw_app_meta_data->>'mati_purpose' IS DISTINCT FROM 'mamoor-mati-hosted-v1'
       OR (linked IS NOT NULL AND u.id<>linked))
  ) THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  RETURN QUERY
    SELECT u.id::text, u.email::text,
      pg_catalog.jsonb_build_object(
        'mati_lease',u.raw_app_meta_data->>'mati_lease',
        'mati_purpose',u.raw_app_meta_data->>'mati_purpose')
    FROM auth.users u
    WHERE u.email='mati-'||p_lease::text||'@example.com'
      AND u.raw_app_meta_data->>'mati_lease'=p_lease::text
      AND u.raw_app_meta_data->>'mati_purpose'='mamoor-mati-hosted-v1'
      AND (linked IS NULL OR u.id=linked)
    LIMIT 2;
END;
$body$;
CREATE FUNCTION mati_private.rpc_count_owned_sessions(p_user uuid)
RETURNS TABLE (n text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  lease_id uuid;
BEGIN
  IF session_user <> 'authenticator' OR current_setting('role',true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  SELECT l.id INTO lease_id FROM mati_private.lease l
    WHERE l.user_id=p_user AND l.state='cleaning';
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM auth.users u WHERE u.id=p_user AND (
      u.email IS DISTINCT FROM 'mati-'||lease_id::text||'@example.com'
      OR u.raw_app_meta_data->>'mati_lease' IS DISTINCT FROM lease_id::text
      OR u.raw_app_meta_data->>'mati_purpose' IS DISTINCT FROM 'mamoor-mati-hosted-v1')
  ) THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  -- When the acknowledged owned account has been deleted, count remaining
  -- sessions for that exact persisted ID only to verify cleanup.
  RETURN QUERY SELECT pg_catalog.count(*)::text FROM auth.sessions s WHERE s.user_id=p_user;
END;
$body$;

REVOKE ALL ON FUNCTION mati_private.rpc_find_owned_fixture(uuid),
  mati_private.rpc_count_owned_sessions(uuid)
  FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;

CREATE FUNCTION mati_private.rpc_dispatch_v1(p_op text,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  result jsonb;
  expected integer;
BEGIN
  IF session_user <> 'authenticator'
     OR current_setting('role',true) IS DISTINCT FROM 'service_role'
     OR (current_setting('request.jwt.claims',true)::jsonb->>'role') IS DISTINCT FROM 'service_role'
     OR p_args IS NULL OR jsonb_typeof(p_args) <> 'array'
     OR pg_catalog.octet_length(p_args::text)>2048 THEN
    RAISE EXCEPTION 'MATI RPC denied';
  END IF;
  expected := CASE p_op
    WHEN 'reserve' THEN 5
    WHEN 'activate' THEN 3
    WHEN 'uncertain' THEN 2
    WHEN 'claim_run' THEN 4
    WHEN 'claim_due' THEN 0
    WHEN 'is_current' THEN 2
    WHEN 'record_found' THEN 3
    WHEN 'defer' THEN 2
    WHEN 'close' THEN 2
    WHEN 'find_owned' THEN 1
    WHEN 'count_sessions' THEN 1
    ELSE -1 END;
  IF expected < 0 OR jsonb_array_length(p_args)<>expected
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_args) v WHERE jsonb_typeof(v) NOT IN ('string','number')) THEN
    RAISE EXCEPTION 'MATI RPC denied';
  END IF;
  IF p_op='reserve' THEN
    WITH consumed AS (
      INSERT INTO mati_private.replay(jti_hash,expires_at)
      SELECT p_args->>0,to_timestamp((p_args->>1)::double precision)
      WHERE to_timestamp((p_args->>1)::double precision)>clock_timestamp()
      ON CONFLICT DO NOTHING RETURNING 1
    ), changed AS ( INSERT INTO mati_private.lease(id,run_id,attempt,state,expires_at) SELECT (p_args->>4)::uuid,p_args->>2,p_args->>3,'reserved',clock_timestamp()+interval '5 minutes' FROM consumed CROSS JOIN mati_private.control WHERE singleton AND issue_enabled ON CONFLICT DO NOTHING RETURNING id::text, run_id AS "runId", attempt, state, user_id::text AS "userId", epoch::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='activate' THEN
    WITH changed AS (UPDATE mati_private.lease SET state='active',user_id=(p_args->>2)::uuid,expires_at=clock_timestamp()+interval '15 minutes' WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='reserved' AND expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM mati_private.control WHERE singleton AND issue_enabled) RETURNING id::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='uncertain' THEN
    WITH changed AS (UPDATE mati_private.lease SET state='uncertain',retry_at=greatest(expires_at,clock_timestamp()+interval '60 seconds') WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='reserved' RETURNING id::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='claim_run' THEN
    WITH consumed AS (
      INSERT INTO mati_private.replay(jti_hash,expires_at)
      SELECT p_args->>0,to_timestamp((p_args->>1)::double precision)
      WHERE to_timestamp((p_args->>1)::double precision)>clock_timestamp()
      ON CONFLICT DO NOTHING RETURNING 1
    ), changed AS ( UPDATE mati_private.lease SET state='cleaning',epoch=epoch+1,claimed_at=clock_timestamp() WHERE run_id=p_args->>2 AND attempt=p_args->>3 AND (state='active' OR (state IN ('uncertain','pending') AND retry_at<=clock_timestamp())) AND EXISTS(SELECT 1 FROM consumed) RETURNING id::text, run_id AS "runId", attempt, state, user_id::text AS "userId", epoch::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='claim_due' THEN
    PERFORM 1 FROM mati_private.control WHERE singleton AND scheduler_enabled FOR SHARE;
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
    WITH changed AS (UPDATE mati_private.lease SET state='cleaning',epoch=epoch+1,claimed_at=clock_timestamp() WHERE (state IN ('reserved','active') AND expires_at<=clock_timestamp()) OR (state IN ('uncertain','pending') AND retry_at<=clock_timestamp()) OR (state='cleaning' AND claimed_at<=clock_timestamp()-interval '2 minutes') RETURNING id::text, run_id AS "runId", attempt, state, user_id::text AS "userId", epoch::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='is_current' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM (SELECT id::text FROM mati_private.lease WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='cleaning' AND claimed_at>clock_timestamp()-interval '2 minutes') x;
  ELSIF p_op='record_found' THEN
    WITH changed AS (UPDATE mati_private.lease SET user_id=(p_args->>2)::uuid WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='cleaning' AND claimed_at>clock_timestamp()-interval '2 minutes' AND user_id IS NULL RETURNING id::text, run_id AS "runId", attempt, state, user_id::text AS "userId", epoch::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='defer' THEN
    WITH changed AS (UPDATE mati_private.lease SET state='pending',retry_at=clock_timestamp()+interval '60 seconds' WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='cleaning' RETURNING id::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='close' THEN
    WITH changed AS (UPDATE mati_private.lease SET state='closed',closed_at=clock_timestamp() WHERE id=(p_args->>0)::uuid AND epoch=(p_args->>1)::bigint AND state='cleaning' AND user_id IS NOT NULL AND claimed_at>clock_timestamp()-interval '2 minutes' RETURNING id::text)
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM changed x;
  ELSIF p_op='find_owned' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM (SELECT * FROM mati_private.rpc_find_owned_fixture((p_args->>0)::uuid)) x;
  ELSIF p_op='count_sessions' THEN
    SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO result FROM (SELECT * FROM mati_private.rpc_count_owned_sessions((p_args->>0)::uuid)) x;
  ELSE RAISE EXCEPTION 'MATI RPC denied';
  END IF;
  RETURN result;
END;
$body$;

-- The exposed function is SECURITY INVOKER. Private definer is not exposed.
CREATE FUNCTION public.mati_rpc_v1(p_op text,p_args jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $body$
BEGIN
  IF current_user <> 'service_role' THEN
    RAISE EXCEPTION 'MATI RPC denied';
  END IF;
  RETURN mati_private.rpc_dispatch_v1(p_op,p_args);
END;
$body$;
REVOKE ALL ON FUNCTION public.mati_rpc_v1(text,jsonb),
  mati_private.rpc_dispatch_v1(text,jsonb)
  FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
GRANT USAGE ON SCHEMA mati_private TO service_role;
GRANT EXECUTE ON FUNCTION public.mati_rpc_v1(text,jsonb),
  mati_private.rpc_dispatch_v1(text,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
