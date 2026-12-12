# Scoped authorization

Mamoor uses the authenticated provider session and app-owned account, mosque,
role, and halaqa eligibility to decide protected access. Each context is one
explicit grant. Selecting a context never adds permissions from another grant.
Administrative contexts and grant or lifecycle mutations require AAL2.

The web BFF composes `createSessionService` with `createAuthorizationProvider`.
The provider factory receives the server-held access token and constructs a
fresh Supabase client using the project's publishable key. Browser calls use
the existing same-origin, no-store HTTP boundary and opaque cookie. Native uses
the session-bound SDK and secure storage. Use only the approved app origin for
`EXPO_PUBLIC_MAMOOR_CALLBACK_ORIGIN` when configuring native account actions.

The context panel requests only current eligible tuples and verifies the
selected context on the server before showing the protected panel. Backgrounding
and identity changes clear its rendered state. Any future protected operation
must enforce its own scope and lifecycle at the request and data boundaries.

Production activation and hosted database migration require separate authority.
See [disposable SQL validation](../../supabase/README.md) for recovery.
