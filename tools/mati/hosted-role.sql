-- Restricted broker database role; disposable qualification only.
-- Provision login credentials separately. Never use the project admin role at runtime.
BEGIN;
CREATE ROLE mati_broker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA mati_private TO mati_broker;
GRANT SELECT ON mati_private.control TO mati_broker;
GRANT SELECT, INSERT ON mati_private.replay TO mati_broker;
GRANT SELECT, INSERT, UPDATE ON mati_private.lease TO mati_broker;
CREATE POLICY mati_broker_control_read ON mati_private.control FOR SELECT TO mati_broker USING (true);
CREATE POLICY mati_broker_replay_read ON mati_private.replay FOR SELECT TO mati_broker USING (true);
CREATE POLICY mati_broker_replay_insert ON mati_private.replay FOR INSERT TO mati_broker WITH CHECK (true);
CREATE POLICY mati_broker_lease_read ON mati_private.lease FOR SELECT TO mati_broker USING (true);
CREATE POLICY mati_broker_lease_insert ON mati_private.lease FOR INSERT TO mati_broker WITH CHECK (true);
CREATE POLICY mati_broker_lease_update ON mati_private.lease FOR UPDATE TO mati_broker USING (true) WITH CHECK (true);

-- Private, narrow read-only functions. Do not grant raw Auth table reads.
-- Dedicated database login, not a JWT role; session_user must match exactly.
CREATE FUNCTION mati_private.find_owned_fixture(p_lease uuid)
RETURNS TABLE (id text, email text, app_metadata jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  linked uuid;
BEGIN
  IF session_user <> 'mati_broker' THEN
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
CREATE FUNCTION mati_private.count_owned_sessions(p_user uuid)
RETURNS TABLE (n text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  lease_id uuid;
BEGIN
  IF session_user <> 'mati_broker' THEN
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
REVOKE ALL ON FUNCTION mati_private.find_owned_fixture(uuid), mati_private.count_owned_sessions(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION mati_private.find_owned_fixture(uuid), mati_private.count_owned_sessions(uuid) TO mati_broker;
COMMIT;
