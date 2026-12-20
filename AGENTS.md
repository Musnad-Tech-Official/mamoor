# Mamoor — agent instructions

Mamoor is an Arabic-first, multi-mosque Quran-circle management platform for Android, iOS and web. Use Expo, React Native, TypeScript, pnpm workspaces and Supabase. Preserve RTL, light/dark/system themes, accessibility and approved product behavior.

## Repository map

- `apps/universal/`: Expo application, routes, platform adapters and integration tests.
- `packages/auth-bff/`: server-side authentication, sessions and administrative operations.
- `packages/config/`, `packages/ui/`: shared configuration and UI.
- `supabase/`: database migrations and database tests; follow its README.
- `.github/workflows/`: project-native CI and disposable integration/native verification.

## Commands

Use Node 22.23.5 and pnpm 11.29.0 from the root.

- Install: `pnpm install --frozen-lockfile --ignore-scripts --strict-peer-dependencies`
- Typecheck: `pnpm typecheck`
- Lint: `pnpm lint`
- Formatting: `pnpm format:check`
- Unit tests: `pnpm test`
- Dependency audit: `pnpm audit`
- App: `pnpm --filter @mamoor/universal start`
- Expo compatibility: `pnpm --filter @mamoor/universal exec expo install --check`

Run the checks relevant to the supplied task. Use qualified GitHub Actions for actual disposable Supabase Auth/PostgreSQL and native UI checks when required. Exports are not native runtime evidence. Do not claim tests passed if not run.

## Working rules

- Follow the supplied task ID, scope, acceptance criteria and verification instructions. Inspect relevant files only; ask for missing material requirements. No private documentation access is required by default.
- Verify branch, baseline and working changes before editing. Preserve unrelated edits and prior evidence. Use isolated branches or worktrees for concurrent work. Never force-push or write directly to protected main.
- Follow existing module boundaries and conventions. Keep tenant isolation, RLS, server-side authorization, session security and synthetic-only data intact. Never weaken tests or security controls.
- Public repository: never publish secrets, private documentation links, real student data or unapproved assets. Verify third-party licensing. Do not provision services, incur costs, run hosted mutations or deploy without explicit authority. GitHub Actions is the approved test platform; do not reactivate retired hosted MATI or CircleCI resources.
- Escalate material scope or architecture changes and unresolved blockers. The owner chooses execution tools, grouping and any additional reviewer. Honor task-specific mandatory checks and binding assurance obligations.

## Delivery

Self-review the diff and verify acceptance criteria with proportionate actual checks. Report task ID, changed paths, commit or handoff reference, test outcomes (including failures and NOT_RUN), blockers and remaining risks. Preserve exact-revision evidence. Do not equate task completion with merge or release authorization; protected merge and production deployment require their applicable approvals and checks.
