# Mamoor (معمور)

Mamoor is a cross-platform, multi-mosque management platform for Quran memorization circles. Its intended MVP supports mosque administration, staff and students, circle schedules, session attendance, memorization and revision tracking, educational progress, and role-scoped reporting.

## Project status

A minimal Expo Universal application foundation and shared workspace configuration are available. A development-only Supabase database foundation is available; no business-domain tables, product authentication, or production deployment exists at this stage. GitHub Actions provides permanent quality and JavaScript export verification. The approved system baseline is documentary; feasibility, security, performance, and release tests remain to be carried out under their respective tasks.

## Approved technical direction

- Expo Universal, React Native, React Native Web, TypeScript, and Expo Router for Android, iOS, and web.
- pnpm workspaces and a shared modular architecture.
- Supabase Cloud, PostgreSQL, Supabase Auth, and tenant-scoped row-level security.
- GitHub Actions for controlled verification and builds. Hosting and distribution remain conditional on verified free-tier feasibility and approval.
- Arabic-first RTL experience with light, dark, and system themes.

## Development setup

Use Node.js 22.23.5 and pnpm 11.29.0. From the repository root:

```sh
node --version
npm install --global pnpm@11.29.0
pnpm install --frozen-lockfile --ignore-scripts --strict-peer-dependencies
pnpm run typecheck
pnpm run lint
pnpm run format:check
pnpm test
pnpm audit
```

Start the development server with `pnpm --filter @mamoor/universal start`, or use the workspace's `web`, `android`, or `ios` scripts. Native execution requires compatible local tooling and a compatible Expo client/development build. No device or native binary verification is claimed.

For dependency and configuration checks:

```sh
pnpm --filter @mamoor/universal exec expo install --check
pnpm --filter @mamoor/universal run doctor
pnpm --filter @mamoor/universal exec expo export --platform web
```

The application uses Expo SDK 57, Expo Router, and a minimal placeholder screen importing the shared `@mamoor/config` package. Android and iOS JavaScript bundle exports are foundation checks, not signed native builds or release artifacts. Use synthetic data only.

## Supabase development connection

Copy `apps/universal/.env.example` to `apps/universal/.env.local` and populate it only with the authorized development project's HTTPS URL and modern publishable key. Both values are client-visible; never supply secret keys, service-role keys, management tokens, or database passwords. The app does not require these values to start. Missing or invalid configuration disables the optional client; sessions are not persisted, refreshed, or detected from URLs in this foundation. Product authentication and web BFF session handling are deferred.

See [Supabase migration workflow](supabase/README.md) for authorized database changes. Never commit environment files containing actual values.

## Continuous integration

The `Mamoor CI` workflow runs on pull requests targeting `main` and pushes to `main`, without path filters. The `mamoor-quality` job runs frozen installation, type checking, lint, formatting, unit tests, Expo compatibility, Expo Doctor and dependency audit. The `mamoor-build` job exports Android, iOS and web JavaScript bundles in separate temporary directories, verifies their non-empty entry bundles and runs without real Supabase configuration. To reproduce an export locally, use `pnpm --filter @mamoor/universal exec expo export --platform android` (or `ios` or `web`) with a fresh output directory. These checks are not native binary, device, signing, distribution or deployment tests. CI does not deploy or migrate the database.

## Engineering workflow

Read [AGENTS.md](AGENTS.md) before making changes. [Project references](.aces/PROJECT_REFERENCE.md) and the [baseline manifest](.aces/BASELINE_MANIFEST.json) identify approved engineering references; authoritative specifications and approvals remain in the restricted documentation workspace.

Use synthetic data only during development. Work on an authorized task branch and open a pull request. Do not push directly to main, disclose secrets, or deploy without separate authorization.

## Licensing

No open-source license has been selected. Public repository visibility is not a grant of an open-source license. Verify third-party licenses before importing code, fonts, datasets, or other assets.
