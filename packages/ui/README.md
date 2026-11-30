# Mamoor UI foundation

Private shared design tokens for the approved natural Islamic elegance palette.
Import semantic colors and scales from `@mamoor/ui`; do not duplicate colors in
screens. Use text or icons as well as attendance colors. Attendance and secondary
action fills carry their own contrasting text; where an essential boundary is
needed use the contrasting border token. Gold and decoration are ornamental,
not small text or standalone controls. Raw supporting palette colors are not
independently approved foreground/background combinations.

Run `pnpm --filter @mamoor/ui test` for measured contrast and scale tests. The
matrix covers declared text and essential UI pairs, not general WCAG compliance.
Font roles are defined in the shared typography module. Use the app font
provider's status with `fontFamily` to select the correct language and weight;
loading or failure deliberately falls back to platform fonts. See
[font provenance](src/typography/NOTICES.md). Theme resolution is shared; the app provider defaults to system and keeps
explicit preferences in memory. No preference persistence or account UI is
implemented in this foundation.

## Integration

The existing minimal application foundation consumes the shared semantic colors,
spacing, typography scale and the Arabic/English font roles. The root layout
uses the theme and font providers. The default theme follows the system; explicit
preferences override system changes until the provider is unmounted.

Run the package tests, workspace typecheck, lint, formatting, Expo compatibility
checks and actual platform JS exports before delivery. Browser integration checks
cover representative phone, tablet and desktop viewports, real font use,
fallback, appearance changes and keyboard interaction. Test-only controls are
not part of the delivered screen. Browser text scaling is not a substitute for
native device accessibility testing. No product screen, persistent preference,
native binary or release is delivered by this foundation.
