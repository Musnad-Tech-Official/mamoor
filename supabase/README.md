# Supabase development foundation

This directory records versioned SQL migrations for the authorized cloud development environment. Use synthetic data only. Do not run against production or another project.

## Migration workflow

1. Confirm the authorized target, task scope, repository baseline, and remote migration history before making changes.
2. Prepare the SQL and review its exact statements, privileges, effects, and recovery plan before application.
3. Apply approved DDL once using the scoped Supabase migration operation. Do not use ad hoc SQL for persistent schema changes.
4. Read back the remote version, name, and recorded statements. Store the identical SQL in `migrations/<version>_<name>.sql` using the provider-assigned version.
5. Verify catalog state, effective privileges, migration history, security advisors, and the repository diff. Do not modify already applied migration files.

The initial migration creates a private, empty foundation schema. Neither anonymous nor authenticated client roles receive usage or creation privileges. It does not establish product authentication, tenant isolation, or business tables.

## Failure and recovery

Stop if the target, schema state, or migration history differs from expectations. If an apply response is ambiguous, inspect remote history and catalog state before taking any further action. Do not blindly retry, reset the remote database, drop objects, or repair migration history. If a migration was applied but its repository write failed, recover the exact recorded SQL and version in the authorized branch. If remote state and history disagree, stop and obtain approval for a corrective forward migration. Never silently change existing history.

No administrative credentials, real student data, or private engineering documentation belong in this repository.

## Disposable authorization validation

Run the authorization migrations in timestamp order after the foundation migration
on an empty, isolated Supabase CLI stack. Use the provider's admin test fixture
API to provision synthetic identities. Pass their generated IDs to the SQL
assertions using psql variables. The assertions roll back their app-owned
fixtures. The local harness must delete provider fixtures and verify teardown.

These additive files have no hosted apply authorization. For disposable recovery,
stop the run and remove only its own stack and volumes, create a fresh isolated
stack, reapply the ordered migrations and rerun the same assertions.
