-- LOCAL DISPOSABLE qualification only. Never install on a hosted project.
-- The local runner provisions one private Docker gateway address.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net;
-- A raw one-use ticket is transiently present in the extension queue.
-- Do not grant queue access or arbitrary outbound requests to runtime roles.
REVOKE ALL ON SCHEMA net FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
REVOKE ALL ON ALL TABLES IN SCHEMA net FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA net FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA net FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
CREATE TABLE mati_private.reaper_transport (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  target text NOT NULL CHECK (target ~ '^http://(172\.(1[6-9]|2[0-9]|3[01])|192\.168|10\.[0-9]{1,3})\.[0-9]{1,3}\.[0-9]{1,3}:18765/reap$'),
  dispatched bigint NOT NULL DEFAULT 0,
  last_request bigint
);
ALTER TABLE mati_private.reaper_transport ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mati_private.reaper_transport FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
CREATE FUNCTION mati_private.dispatch_reaper()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  secret text;
  destination text;
  request_id bigint;
BEGIN
  IF session_user <> 'mati_scheduler' THEN
    RAISE EXCEPTION 'MATI scheduler denied';
  END IF;
  SELECT t.target INTO destination FROM mati_private.reaper_transport t WHERE t.singleton;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT m.ticket INTO secret FROM mati_private.mint_reaper_ticket() m;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT net.http_post(url:=destination,
    headers:=pg_catalog.jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||secret),
    body:='{}'::jsonb,timeout_milliseconds:=10000) INTO request_id;
  UPDATE mati_private.reaper_transport SET dispatched=dispatched+1,last_request=request_id WHERE singleton;
  RETURN true;
END;
$body$;
REVOKE ALL ON FUNCTION mati_private.dispatch_reaper() FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
GRANT EXECUTE ON FUNCTION mati_private.dispatch_reaper() TO mati_scheduler;
COMMIT;
