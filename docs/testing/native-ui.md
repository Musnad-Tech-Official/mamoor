# Native UI qualification

Status: both platforms passed the full synthetic AuthScreen flow, JUnit, and cleanup at commit `321ea9293b9456e0e00764c4410b4c811ed04231`: [Android run 48853808601](https://github.com/Musnad-Tech-Official/mamoor/actions/runs/48853808601) and [iOS run 48853808659](https://github.com/Musnad-Tech-Official/mamoor/actions/runs/48853808659). Final consolidated workflow and product PR qualification remain pending. Scope: TASK-036 presentation regression and reusable native CI. GitHub Actions is the sole approved test provider (DEC-223/224). The shared test contract is independent of the executor. This documentation does not deploy an application.

## Boundaries

Run the actual React Native AuthScreen on a disposable Android emulator and iOS simulator, using synthetic identity and action ports in the existing native UI fixture. Never ship that fixture, use a real account or provider secret, change a hosted environment, or infer that a synthetic UI test proves provider behavior. Real SDK, browser, and BFF integration evidence remains separate. Do not enable the default app route or protected access. Public CI logs must contain only synthetic data and bounded evidence markers. Preserve product labels, roles, masking, translations, design tokens, and lifecycle behavior.

## Stable selector contract

The current screen renders the same visible login label for the form heading and submit control. A first-text-match query is ambiguous. Stable, locale-independent React Native test identifiers were added in the scoped presentation change. Android and iOS synthetic UI runs have exercised the identifiers; the final integrated workflow remains pending. Keep accessibility labels independent; do not replace user-facing labels with test identifiers.

| Element                         | Identifier          |
| ------------------------------- | ------------------- |
| Language switch                 | `auth-language`     |
| Mode heading                    | `auth-heading`      |
| Email input                     | `auth-email`        |
| Password input                  | `auth-password`     |
| Activation/recovery token input | `auth-token`        |
| New password input              | `auth-new-password` |
| Verification code input         | `auth-code`         |
| Mode-specific submit button     | `auth-submit`       |
| Forgot password navigation      | `auth-forgot`       |
| Activate account navigation     | `auth-activate`     |
| Reset password navigation       | `auth-reset`        |
| Back to login                   | `auth-back`         |
| Verified identity heading       | `auth-verified`     |
| Identity-only disclaimer        | `auth-no-access`    |
| MFA navigation                  | `auth-mfa`          |
| Factor inspection               | `auth-factors`      |
| Enroll authenticator            | `auth-enroll`       |
| Setup instructions              | `auth-setup`        |
| Displayed setup key             | `auth-setup-key`    |
| Operation feedback              | `auth-message`      |
| Sign out                        | `auth-logout`       |
| Blocked state                   | `auth-blocked`      |
| Recheck session                 | `auth-recheck`      |

Factor controls must use a stable local ordinal, never a provider identifier or token. Selectors must identify the actual interactive control, not a sibling text label. Assert localized visible strings separately from ID-based interactions. No coordinate-only or ambiguous text selection for input or submission.

## Shared scenario matrix

Each platform executes all scenarios on its own disposable instance. Use condition-based waits with a finite deadline and fail on missing or ambiguous controls. Synthetic UI evidence must be distinguished from real provider integration evidence.

| Scenario        | Required observation                                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial screen  | Arabic default; signed-out login form; no protected content                                                                                  |
| Language switch | English login title, and switch back to Arabic and again to English                                                                          |
| Activation      | Activation heading, token and new password inputs; return to login                                                                           |
| Recovery        | Forgot-password heading and email field; generic response after submission; return to login                                                  |
| Reset           | Reset heading, token and new password inputs; return to login                                                                                |
| Invalid login   | Generic error, stays signed out; masked password cleared                                                                                     |
| Valid login     | Verified identity heading and explicit no-access disclaimer; no protected navigation                                                         |
| MFA             | Inspect factors; enroll synthetic authenticator; wrong code fails; correct code succeeds; setup material disappears                          |
| Foreground      | Background via home; resume without terminating process; restored identity visible; no stale setup material                                  |
| Logout          | Signed-out login form; verified identity disappears; resume remains signed out                                                               |
| Cleanup         | Uninstall only fixture app; remove disposable device, generated native build, logs and temporary files; verify source and lockfile unchanged |

For MFA use only the fixed synthetic values defined by the fixture. A UI fixture that returns false for activation/reset is not evidence of a successful provider-side password update; MATI supplies the actual provider coverage. Do not weaken expectations to make a failed run pass.

## Execution and budget policy

- Preserve the shared Android/iOS scenario contract and existing CI/MATI coverage. Native UI uses the approved minimal architecture; require both platforms to pass on the final workflow revision.
- Pin reviewed tool versions and installation integrity; validate configuration and flow syntax before any permitted execution.
- Use only eligible standard free GitHub-hosted runners, bounded wall-clock time, least privilege and synthetic data. No real credentials, paid upgrades, persistent test server, automatic release or automatic retry.
- Qualify Android and iOS separately; require actual device assertions and cleanup for both platforms. Do not treat exports or static selectors as device evidence.
- Legacy CircleCI artifacts are historical or inactive. Retirement remains conditional on verified replacement and authorized cleanup. This document changes no executable configuration and does not establish clearance of a previously refused operation.

## Evidence and retirement

The paired runs above used the same source revision and the same shared Maestro scenario. Android reported `1/1 Flow Passed`, JUnit `cases=1`, fixture uninstall, and process, ADB, KVM ACL, fixture tree, scratch, and temporary report cleanup; retained JUnit artifact `16559664309` expires 2026-12-18. iOS reported `1/1 Flow Passed`, JUnit `cases=1`, application build, simulator boot/install/launch/recheck, simulator and temporary report cleanup; retained JUnit artifact `16562678469` expires 2026-12-18. These runs qualify the synthetic screen behavior. The final combined workflow, product branch, and post-merge checks need their own exact-revision evidence.

For each actual run retain the exact commit, platform and image, tool versions, unique run reference, test outcome and cleanup outcome. Require all scenario assertions, zero failed tests, and separately confirmed cleanup; a generic successful CI status without the expected evidence is insufficient. Preserve failure records. Never print real credentials or session material. Review the final source and exact-head CI/MATI before G4; retire temporary qualification-only harnesses after verified runtime proof while retaining the approved reusable infrastructure. Revert only scoped candidate changes if qualification fails. No merge or release is implied.

## References

- [Maestro React Native support](https://docs.maestro.dev/get-started/supported-platform/react-native)
- [Maestro selectors](https://docs.maestro.dev/reference/selectors/core-selectors)
- [Maestro launchApp](https://docs.maestro.dev/reference/commands-available/launchapp)
