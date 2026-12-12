# Web identity session boundary

EXEC-BATCH-007 / TASK-033. Development-only server-side design; not a deployment or grant of access.

## Trust and transport

The browser communicates with a same-origin BFF using POST JSON and an explicit non-simple request header. Require exact configured HTTPS origin, reject cross-origin and malformed requests, reject bearer headers, limit body size and reading time, and never enable CORS for these endpoints. Do not use URL tokens, browser localStorage, browser sessionStorage, or client-visible provider session tokens.

A fresh random 256-bit opaque identifier belongs in a host-only Secure HttpOnly SameSite=Strict cookie with Path=/, bounded lifetime, and no Domain attribute. Reject duplicate or invalid session cookies. Responses project only the verified identity identifier or a generic blocked/signed-out state; disable caching. Cookie possession is not application authorization.

## Session and provider contract

The HTTP boundary is not a complete session service. A later server-only provider adapter must verify identity against Supabase Auth, store the provider session only in a protected server store, and bind each opaque identifier to a single session record. Use an atomic create/replace/remove contract with exclusive or fenced updates for refresh/logout, explicit absolute and inactivity expiry, and a verified identity on restore. Rotation must not allow stale completion to resurrect a removed record. Failure or ambiguous provider revocation remains blocked; previously issued JWTs may be valid until expiry. Deny protected access until authoritative account and scope checks are implemented in WP-008.

Durable storage, rate limits, deployment origin, proxy handling, key management, redirect policy and real provider tests must be qualified before any hosted activation. No runtime server or route is exposed by this change. No host selected.

## Evidence boundary

Trace FR-017/018, AC-017/018, BR-016/018, NFR-009/011 and security/API architecture. Unit tests cover HTTP/cookie handling, origin/CSRF gates, input bounds and token-free responses. Actual isolated provider lifecycle, concurrency, rotation, expiry, durable storage, and final review remain separate evidence requirements.

References: [Supabase sessions](https://supabase.com/docs/guides/auth/sessions), [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## Portable session service

The server-only session core now defines the atomic storage and verified provider ports. Its development candidates are an eight-hour absolute lifetime and a fifteen-minute inactivity lifetime. Every restore verifies identity with the provider, retains rotated credentials server-side, and cannot change the bound user ID. Uncertain logout or failed verification blocks further restore and preserves the cleanup record. The test-only in-memory store serializes operations but is not a production storage adapter. Storage commit uncertainty and ambiguous upstream account/session creation need durable compensation and fail-closed operational handling before activation; an in-process test cannot prove either. Concurrent HTTP responses also require client-side generation fencing. The core does not run a server or grant authorization.

## Durable storage candidate

A provider-neutral SQL query port and private PostgreSQL table are proposed for persistent BFF sessions. Store only the SHA-256 digest of the random cookie ID and an AES-256-GCM encrypted server record, with random nonce and ID-bound associated data. A committed exclusive claim precedes every provider operation; finalize with a matching claim, or delete with the same fence. An interrupted operation leaves a pending claim, which denies subsequent identity restoration even across restarts. Never clear a stale claim automatically. Reconciliation must verify and revoke any upstream session before retirement. The source SQL is not a deployed migration. No credentials or keys are included. Hosted least-privilege role, encryption-key rotation, pending-claim cleanup, rate limiting and actual HTTPS remain release/readiness boundaries. The synthetic unit test does not establish real database behavior.

## Local qualification evidence — 2026-12-08

The disposable real Auth/PostgreSQL and Chrome HTTPS qualification at code revision c74a93c5f8e10c7c89f985661ddac419d041841a succeeded in [MATI 47985370497](https://github.com/Musnad-Tech-Official/mamoor/actions/runs/47985370497). Actual durable restart/rotation, logout, interrupted-claim denial, encryption-tamper denial and private grants were verified. The browser used a temporary loopback HTTPS server and verified secure HttpOnly SameSite=Strict session cookies and the absence of browser token storage. These results establish local qualification, not hosted deployment, key rotation, operational orphan reconciliation or production readiness. Earlier pending local-test statements above are superseded only for these verified cases.
