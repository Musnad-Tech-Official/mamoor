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
