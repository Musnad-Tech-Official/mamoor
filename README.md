# Mamoor (معمور)

Mamoor is a cross-platform, multi-mosque management platform for Quran memorization circles. Its intended MVP supports mosque administration, staff and students, circle schedules, session attendance, memorization and revision tracking, educational progress, and role-scoped reporting.

## Project status

Repository foundation only. No runnable application, database, deployed service, or executable CI pipeline exists at this stage. The approved system baseline is documentary; feasibility, security, performance, and release tests remain to be carried out under their respective tasks.

## Approved technical direction

- Expo Universal, React Native, React Native Web, TypeScript, and Expo Router for Android, iOS, and web.
- pnpm workspaces and a shared modular architecture.
- Supabase Cloud, PostgreSQL, Supabase Auth, and tenant-scoped row-level security.
- GitHub Actions for controlled verification and builds. Hosting and distribution remain conditional on verified free-tier feasibility and approval.
- Arabic-first RTL experience with light, dark, and system themes.

Exact dependency versions and setup commands will be established by authorized foundation tasks. No installation, build, or run command is available yet.

## Engineering workflow

Read [AGENTS.md](AGENTS.md) before making changes. [Project references](.aces/PROJECT_REFERENCE.md) and the [baseline manifest](.aces/BASELINE_MANIFEST.json) identify approved engineering references; authoritative specifications and approvals remain in the restricted documentation workspace.

Use synthetic data only during development. Work on an authorized task branch and open a pull request. Do not push directly to main, disclose secrets, or deploy without separate authorization.

## Licensing

No open-source license has been selected. Public repository visibility is not a grant of an open-source license. Verify third-party licenses before importing code, fonts, datasets, or other assets.
