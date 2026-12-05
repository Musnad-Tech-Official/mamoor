# Identity foundation

EXEC-BATCH-006 / TASK-030–032. This is a development implementation boundary, not a release authorization.

## Trust and lifecycle

Supabase Auth verifies identity; the application does not grant access based on a cached session, client metadata or an identity-only result. An active account, current session, administrative assurance, mosque and role scope must be verified by authoritative backend checks before protected operations. Those checks and their database policies belong to the subsequent approved work packages. No public registration or account provisioning is exposed in this batch.

The shared controller starts blocked until restoration is checked. It publishes only signed-out, checking, identity-verified or blocked states; an identity-verified state contains a verified user identifier, never a password, session or token. Operations are serialized; sign-out clears the visible identity before waiting for any pending operation, and invalidates stale completions. An uncertain logout blocks further sign-in, restoration and repeat logout for the current controller instance; a subsequent empty local session cannot prove prior upstream revocation. Recovery across restarts requires an authoritative server-side policy and is not asserted here. No automatic retry of ambiguous authentication. Definitive invalid credentials permit a fresh user-initiated attempt only after checking the SDK has no session; an ambiguous sign-in remains unconfirmed even if local cleanup succeeds. Passwords are transient, emails are trimmed and lowercased, and errors are generic. A provider error does not prove absence of an upstream session.

Native Auth uses the official SDK, a publishable key, project-separated encrypted SecureStore keys and explicit session verification. Browser integration remains disabled: no native storage or browser token fallback. Session restoration asks the SDK to load or refresh its stored session, then obtains the user from the Auth server and checks identity consistency. It does not authorize application data. Automatic background refresh and URL detection are disabled. Later lifecycle/UI integration must revalidate on foreground, block access while verification is pending and enforce the current account and MFA policy.

The secure storage adapter serializes bounded chunk writes, deletes the manifest before mutation, commits the manifest last and rejects incomplete or malformed records. Secure storage errors block the current instance; no plaintext fallback. Deletion attempts all owned chunks even after an individual failure. A native storage failure that prevents manifest invalidation cannot guarantee deletion across a restart; the application must not claim logout confirmation in that case. Uninstall/reinstall and platform backup behavior require actual device verification. Local logout requests revocation of the current session, not all other devices; network failure and JWT lifetime limitations remain distinct from local denial.

## Trace and verification

FR-016–019, AC-016–019, BR-015–020, NFR-009/011; security and API architecture; SCR-001–006 and FLW-001. Activation, recovery, MFA, UI navigation, role/tenant authorization, provider configuration and web BFF are deferred to their assigned tasks. No protected routes or server access controls are installed by this batch.

Test state transitions, generic error behavior, stale completion and logout concurrency, malformed identity, chunk boundaries and missing/corrupt storage, write/delete failure and native platform isolation. Use frozen installation, lint, formatting, unit tests, Expo compatibility, dependency audit and Android/iOS/web exports. Actual native runtime and synthetic live Auth evidence are separate from unit tests and JavaScript exports. No real users or credentials in public artifacts. No production host selected.

References: [Supabase getUser](https://supabase.com/docs/reference/javascript/auth-getuser), [sign-out scopes](https://supabase.com/docs/guides/auth/signout), [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/).
