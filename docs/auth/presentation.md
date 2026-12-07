# Authentication presentation

TASK-036. SCR-001 initialization, SCR-002 login, SCR-003 activation, SCR-004 forgot password, SCR-005 reset password, SCR-006 MFA. Identity-only presentation, no role selection or protected data navigation before WP-008. Arabic default and English, existing semantic colors, font and control tokens, keyboard and screen reader labels.

The browser identity port uses the configured exact HTTPS origin, same-origin credentials and a custom POST header. It rejects redirects, non-JSON or cacheable replies, excess body size and any fields outside the public identity contract. It does not store tokens, set browser cookies manually or enable the existing web stub. A real HTTPS BFF deployment must be qualified separately. Lifecycle coordination hides identity immediately when inactive or logging out, discards stale completions and revalidates on foreground. Pending logout still executes when the screen is disposed. No identity result alone confers application access.

The actual screen component and account/MFA transport wiring must be reviewed and tested separately. No production route or hosting activation by these files.
