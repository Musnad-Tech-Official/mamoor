BEGIN;

CREATE SCHEMA mamoor_authz;
REVOKE ALL ON SCHEMA mamoor_authz FROM PUBLIC, anon, authenticated;

CREATE TYPE mamoor_authz.account_kind AS ENUM ('platform', 'local');
CREATE TYPE mamoor_authz.account_status AS ENUM ('active', 'suspended', 'archived');
CREATE TYPE mamoor_authz.role_code AS ENUM (
  'super_admin', 'mosque_admin', 'supervisor', 'teacher'
);

CREATE TABLE mamoor_authz.accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE RESTRICT,
  kind mamoor_authz.account_kind NOT NULL,
  status mamoor_authz.account_status NOT NULL DEFAULT 'suspended',
  UNIQUE (user_id, kind)
);

-- Eligibility projections. Mosque and halaqa domain modules own their lifecycle.
CREATE TABLE mamoor_authz.mosque_scopes (
  mosque_id uuid PRIMARY KEY,
  eligible boolean NOT NULL DEFAULT false
);

CREATE TABLE mamoor_authz.halaqa_scopes (
  mosque_id uuid NOT NULL REFERENCES mamoor_authz.mosque_scopes (mosque_id),
  halaqa_id uuid NOT NULL,
  eligible boolean NOT NULL DEFAULT false,
  PRIMARY KEY (mosque_id, halaqa_id),
  UNIQUE (halaqa_id)
);

CREATE TABLE mamoor_authz.role_grants (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  role mamoor_authz.role_code NOT NULL,
  account_kind mamoor_authz.account_kind GENERATED ALWAYS AS (
    CASE WHEN role = 'super_admin' THEN 'platform'::mamoor_authz.account_kind
         ELSE 'local'::mamoor_authz.account_kind END
  ) STORED,
  mosque_id uuid REFERENCES mamoor_authz.mosque_scopes (mosque_id),
  halaqa_id uuid,
  granted_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  revoked_at timestamptz,
  FOREIGN KEY (user_id, account_kind)
    REFERENCES mamoor_authz.accounts (user_id, kind),
  FOREIGN KEY (mosque_id, halaqa_id)
    REFERENCES mamoor_authz.halaqa_scopes (mosque_id, halaqa_id),
  CONSTRAINT role_scope_matches_role CHECK (
    (role = 'super_admin' AND mosque_id IS NULL AND halaqa_id IS NULL) OR
    (role = 'mosque_admin' AND mosque_id IS NOT NULL AND halaqa_id IS NULL) OR
    (role IN ('supervisor', 'teacher') AND mosque_id IS NOT NULL AND halaqa_id IS NOT NULL)
  ),
  CONSTRAINT revocation_after_grant CHECK (revoked_at >= granted_at)
);

CREATE UNIQUE INDEX one_current_grant_per_scope
  ON mamoor_authz.role_grants (user_id, role, mosque_id, halaqa_id)
  NULLS NOT DISTINCT WHERE revoked_at IS NULL;

CREATE INDEX role_grants_account_history ON mamoor_authz.role_grants (user_id, account_kind);
CREATE INDEX role_grants_mosque_scope ON mamoor_authz.role_grants (mosque_id, halaqa_id);

REVOKE ALL ON ALL TABLES IN SCHEMA mamoor_authz FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TYPE mamoor_authz.account_kind, mamoor_authz.account_status,
  mamoor_authz.role_code FROM PUBLIC, anon, authenticated;

COMMIT;
