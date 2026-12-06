-- Disposable qualification only. No hosted scheduling or network side effects.
BEGIN;
CREATE ROLE mati_scheduler NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER TABLE mati_private.control ADD COLUMN scheduler_enabled boolean NOT NULL DEFAULT false;
CREATE TABLE mati_private.reaper_ticket (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  lease_id uuid NOT NULL REFERENCES mati_private.lease(id),
  epoch bigint NOT NULL,
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  consumed boolean NOT NULL DEFAULT false
);
ALTER TABLE mati_private.reaper_ticket ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mati_private.reaper_ticket FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
GRANT USAGE ON SCHEMA mati_private TO mati_scheduler;

-- Serialize disable with mint/redemption via the control row lock.
-- Once disabled, an outstanding ticket cannot revive after re-enable.
CREATE FUNCTION mati_private.invalidate_reaper_ticket()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
BEGIN
  IF OLD.scheduler_enabled AND NOT NEW.scheduler_enabled THEN
    UPDATE mati_private.reaper_ticket SET consumed=true WHERE NOT consumed;
  END IF;
  RETURN NEW;
END;
$body$;
REVOKE ALL ON FUNCTION mati_private.invalidate_reaper_ticket()
  FROM PUBLIC, anon, authenticated, service_role, mati_broker, mati_scheduler;
CREATE TRIGGER mati_scheduler_disable
AFTER UPDATE OF scheduler_enabled ON mati_private.control
FOR EACH ROW EXECUTE FUNCTION mati_private.invalidate_reaper_ticket();

-- The only scheduler capability is minting a short-lived ticket for a due lease.
-- Lock ordering is control -> lease -> ticket in both functions.
CREATE FUNCTION mati_private.mint_reaper_ticket()
RETURNS TABLE (ticket text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  target mati_private.lease%ROWTYPE;
  secret text;
BEGIN
  IF session_user <> 'mati_scheduler' THEN
    RAISE EXCEPTION 'MATI scheduler denied';
  END IF;
  PERFORM 1 FROM mati_private.control c
    WHERE c.singleton AND c.scheduler_enabled FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT l.* INTO target FROM mati_private.lease l
    WHERE (l.state IN ('reserved','active') AND l.expires_at<=clock_timestamp())
       OR (l.state IN ('uncertain','pending') AND l.retry_at<=clock_timestamp())
       OR (l.state='cleaning' AND l.claimed_at<=clock_timestamp()-interval '2 minutes')
    FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  secret := pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-','')
         || pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-','');
  INSERT INTO mati_private.reaper_ticket AS t
    (singleton,lease_id,epoch,digest,expires_at,consumed)
    VALUES (true,target.id,target.epoch,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(secret,'UTF8')),'hex'),
      clock_timestamp()+interval '30 seconds',false)
    ON CONFLICT (singleton) DO UPDATE SET
      lease_id=EXCLUDED.lease_id,epoch=EXCLUDED.epoch,digest=EXCLUDED.digest,
      expires_at=EXCLUDED.expires_at,consumed=false
    WHERE t.consumed OR t.expires_at<=clock_timestamp()
      OR t.lease_id<>EXCLUDED.lease_id OR t.epoch<>EXCLUDED.epoch;
  IF FOUND THEN RETURN QUERY SELECT secret; END IF;
END;
$body$;

-- Redemption consumes the ticket and advances the exact due lease atomically.
CREATE FUNCTION mati_private.claim_reaper_ticket(p_digest text)
RETURNS TABLE (id text, "runId" text, attempt text, state text, "userId" text, epoch text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $body$
DECLARE
  candidate mati_private.reaper_ticket%ROWTYPE;
BEGIN
  IF session_user <> 'mati_broker' OR p_digest IS NULL
     OR p_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'MATI scheduler denied';
  END IF;
  PERFORM 1 FROM mati_private.control c
    WHERE c.singleton AND c.scheduler_enabled FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT t.* INTO candidate FROM mati_private.reaper_ticket t
    WHERE t.digest=p_digest AND NOT t.consumed AND t.expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM mati_private.lease l
    WHERE l.id=candidate.lease_id AND l.epoch=candidate.epoch AND (
      (l.state IN ('reserved','active') AND l.expires_at<=clock_timestamp())
      OR (l.state IN ('uncertain','pending') AND l.retry_at<=clock_timestamp())
      OR (l.state='cleaning' AND l.claimed_at<=clock_timestamp()-interval '2 minutes'))
    FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE mati_private.reaper_ticket t SET consumed=true
    WHERE t.singleton AND t.digest=p_digest AND t.lease_id=candidate.lease_id
      AND t.epoch=candidate.epoch AND NOT t.consumed AND t.expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY UPDATE mati_private.lease l
    SET state='cleaning',epoch=l.epoch+1,claimed_at=clock_timestamp()
    WHERE l.id=candidate.lease_id AND l.epoch=candidate.epoch
    RETURNING l.id::text,l.run_id,l.attempt,l.state,l.user_id::text,l.epoch::text;
END;
$body$;
REVOKE ALL ON FUNCTION mati_private.mint_reaper_ticket(), mati_private.claim_reaper_ticket(text)
  FROM PUBLIC, anon, authenticated, service_role, mati_scheduler, mati_broker;
GRANT EXECUTE ON FUNCTION mati_private.mint_reaper_ticket() TO mati_scheduler;
GRANT EXECUTE ON FUNCTION mati_private.claim_reaper_ticket(text) TO mati_broker;
COMMIT;
