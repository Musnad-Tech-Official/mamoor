# Mamoor (معمور)

Mamoor is a cross-platform, multi-mosque management platform for Quran memorization circles. Its intended MVP supports mosque administration, staff and students, circle schedules, session attendance, memorization and revision tracking, educational progress, and role-scoped reporting.

## Project status

The application foundation, shared configuration and design assets, development-only Supabase foundation, portable identity controller and native secure-session adapter are available. Permanent GitHub Actions quality, JavaScript export and isolated Auth integration checks are available. Account and web session work remains unmerged; native UI qualification is outstanding. No production deployment or protected business-data activation is claimed. The approved system baseline is documentary; release readiness requires applicable actual evidence.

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

Start the development server with `pnpm --filter @mamoor/universal start`, or use the workspace's `web`, `android`, or `ios` scripts. Native execution requires compatible local tooling and a compatible Expo client/development build. Prior disposable Android and iOS storage-runtime qualification is recorded separately; this does not establish full native UI, physical device or release readiness.

For dependency and configuration checks:

```sh
pnpm --filter @mamoor/universal exec expo install --check
pnpm --filter @mamoor/universal run doctor
pnpm --filter @mamoor/universal exec expo export --platform web
```

The application uses Expo SDK 57, Expo Router, and a minimal placeholder screen importing the shared `@mamoor/config` package. Android and iOS JavaScript bundle exports are foundation checks, not signed native builds or release artifacts. Use synthetic data only.

## Supabase development connection

Copy `apps/universal/.env.example` to `apps/universal/.env.local` and populate it only with the authorized development project's HTTPS URL and modern publishable key. Both values are client-visible; never supply secret keys, service-role keys, management tokens, or database passwords. The app does not require these values to start. Missing or invalid configuration disables the optional client; native session adapters are available, but the product route and web BFF activation remain subject to approved integration and deployment qualification.

See [Supabase migration workflow](supabase/README.md) for authorized database changes. Never commit environment files containing actual values.

## Continuous integration

The `Mamoor CI` workflow runs on pull requests targeting `main` and pushes to `main`, without path filters. The `mamoor-quality` job runs frozen installation, type checking, lint, formatting, unit tests, Expo compatibility, Expo Doctor and dependency audit. The `mamoor-build` job exports Android, iOS and web JavaScript bundles in separate temporary directories, verifies their non-empty entry bundles and runs without real Supabase configuration. To reproduce an export locally, use `pnpm --filter @mamoor/universal exec expo export --platform android` (or `ios` or `web`) with a fresh output directory. These checks are not native binary, device, signing, distribution or deployment tests. CI does not deploy or migrate the database.

The `MATI - isolated Auth lifecycle` workflow runs actual Supabase Auth and PostgreSQL in a disposable runner with synthetic fixtures and cleanup. Retained hosted qualification sources are inactive; no permanent hosted broker is authorized. Supplementary native execution is not yet fully qualified. JavaScript exports and SDK integration are not native UI runtime evidence.

## Engineering workflow

Read [AGENTS.md](AGENTS.md) before making changes. ACES V4 applies only after verified project compatibility and scoped authorization; use project-native tests and risk-appropriate review. [Project references](.aces/PROJECT_REFERENCE.md) and the [baseline manifest](.aces/BASELINE_MANIFEST.json) identify approved engineering references; authoritative specifications and approvals remain in the restricted documentation workspace.

Use synthetic data only during development. Work on an authorized task branch and open a pull request. Do not push directly to main, disclose secrets, or deploy without separate authorization.

## Licensing

No open-source license has been selected. Public repository visibility is not a grant of an open-source license. Verify third-party licenses before importing code, fonts, datasets, or other assets.
