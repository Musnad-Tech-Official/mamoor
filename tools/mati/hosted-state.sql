-- MATI private operational state, initially disabled.
-- Qualification schema only. Do not apply to a hosted project without G3 and rollback.
BEGIN;
CREATE SCHEMA mati_private;
REVOKE ALL ON SCHEMA mati_private FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE mati_private.control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  issue_enabled boolean NOT NULL DEFAULT false
);
INSERT INTO mati_private.control(singleton) VALUES (true);
CREATE TABLE mati_private.replay (
  jti_hash text PRIMARY KEY CHECK (jti_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL
);
CREATE TABLE mati_private.lease (
  id uuid PRIMARY KEY,
  run_id text NOT NULL CHECK (run_id ~ '^[1-9][0-9]{0,19}$'),
  attempt text NOT NULL CHECK (attempt ~ '^[1-9][0-9]{0,19}$'),
  state text NOT NULL CHECK (state IN ('reserved','active','uncertain','cleaning','pending','closed')),
  user_id uuid UNIQUE,
  epoch bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  expires_at timestamptz NOT NULL,
  retry_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  closed_at timestamptz,
  UNIQUE(run_id,attempt),
  CHECK (state <> 'active' OR user_id IS NOT NULL),
  CHECK ((state = 'closed') = (closed_at IS NOT NULL))
);
-- At most one open fixture, including a quarantined ambiguous creation.
CREATE UNIQUE INDEX mati_single_open ON mati_private.lease ((true)) WHERE state <> 'closed';
ALTER TABLE mati_private.control ENABLE ROW LEVEL SECURITY;
ALTER TABLE mati_private.replay ENABLE ROW LEVEL SECURITY;
ALTER TABLE mati_private.lease ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA mati_private FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
