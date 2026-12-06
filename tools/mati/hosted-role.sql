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
  RETURN QUERY
    SELECT u.id::text, u.email::text,
      pg_catalog.jsonb_build_object(
        'mati_lease',u.raw_app_meta_data->>'mati_lease',
        'mati_purpose',u.raw_app_meta_data->>'mati_purpose')
    FROM auth.users u
    WHERE pg_catalog.lower(u.email)='mati-'||p_lease::text||'@example.com'
       OR u.id=linked
       OR u.raw_app_meta_data->>'mati_lease'=p_lease::text
    LIMIT 2;
END;
$body$;
CREATE FUNCTION mati_private.count_owned_sessions(p_user uuid)
RETURNS TABLE (n text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
BEGIN
  IF session_user <> 'mati_broker' OR NOT EXISTS (
    SELECT 1 FROM mati_private.lease l WHERE l.user_id=p_user AND l.state='cleaning'
  ) THEN
    RAISE EXCEPTION 'MATI read denied';
  END IF;
  RETURN QUERY SELECT pg_catalog.count(*)::text FROM auth.sessions s WHERE s.user_id=p_user;
END;
$body$;
REVOKE ALL ON FUNCTION mati_private.find_owned_fixture(uuid), mati_private.count_owned_sessions(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION mati_private.find_owned_fixture(uuid), mati_private.count_owned_sessions(uuid) TO mati_broker;
COMMIT;
