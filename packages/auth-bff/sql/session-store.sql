-- Candidate private server session storage. Do not apply to a hosted project.
begin;
create schema mamoor_auth_private;
revoke all on schema mamoor_auth_private from public, anon, authenticated, service_role;
create table mamoor_auth_private.sessions (
  session_key text primary key check (session_key ~ '^[0-9a-f]{64}$'),
  payload text not null check (length(payload) between 60 and 65600),
  claim text check (claim is null or claim ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((claim is null) = (claimed_at is null))
);
alter table mamoor_auth_private.sessions enable row level security;
revoke all on table mamoor_auth_private.sessions from public, anon, authenticated, service_role;
commit;
