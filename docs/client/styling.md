# Styling

- **Angular Material** and the Angular CDK supply the UI components.
- The **SCSS architecture** has the abstracts, the base styles, the theme, the app shell and the
  Material overrides (the tree below).
- **One theme** (`client/src/styles/theme/_theme.scss`) serves light and dark. `mat.theme` with
  `theme-type: color-scheme` emits each Material M3 system token (`--mat-sys-*`) once as a
  `light-dark()` value. The semantic tokens of the app (`--app-*` for success, info, warning
  and the grounds) use `light-dark()` too. The `color-scheme` property of `:root` picks the
  scheme: `light dark` (the system scheme) until `ThemeService` sets `data-theme` on `<html>`, so a
  dark system shows no light flash before the app starts. Scrollbars, autofill and native controls
  follow it. A text colour on a `--mat-sys-primary` ground is `--mat-sys-on-primary`, never a
  fixed white.
- The [UI standard](./ui-standard.md) states which ground, spacing, button and left edge a page uses.
- **Form fields** are filled boxes with no outline. A ring shows the focus and the error. From
  density level 2, a field keeps the height of level 1, because Material hides its label there.
- **Typography** comes from the M3 type scale of `mat.theme`: the body font, the heading sizes and
  the `$font-size-*` variables are `--mat-sys-*` tokens. `npm run check:styles` refuses a literal
  text size; a glyph box of an icon or an avatar may keep `func.rem()`.
- **Stylelint** rejects a literal duration in `transition` and `animation`
  (`declaration-property-unit-disallowed-list`). Use `$transition-fast`, `-medium` or `-slow`.
- **Stylelint** rejects a colour literal (`color-no-hex`, `color-named`) outside
  `client/src/styles/theme/`. Use a `--mat-sys-*` or `--app-*` token. The light ground of the
  two-factor QR code is the one exception, with a disable comment.
- **Stylelint** applies the recess property order. A `unit-disallowed-list` rule rejects a `px` unit.
  A breakpoint media feature is the exception.
- **Stylelint** rejects `!important` (`declaration-no-important`). Override Angular Material with a
  CSS variable, a `mat.<component>-overrides()` mixin, or matched specificity. The reduced-motion
  block in `client/src/styles/base/_reset.scss` is the exception.
- **Stylelint** rejects a literal border radius, font weight and app z-index
  (`declaration-property-value-disallowed-list`). Use `$border-radius-*` (the M3 shape scale),
  `$font-weight-*` and `$z-index-*`; a z-index of 1 or 2 inside one component stays local.
  The same rule rejects a scale size in `func.rem()` as a margin, a padding or a gap, and a
  `--mat-sys-surface*` background.
- **Stylelint** rejects a `--mat-dialog-*` token outside `client/src/styles/material/_dialogs.scss`
  (`property-disallowed-list`). A dialog that needs other tokens gets an opt-in panelClass there,
  for example `app-dialog-tall` or `app-dialog-flush-content`.
- **Stylelint** rejects a state or attribute selector on a bare `a` or `button` (`a:hover`,
  `button[disabled]`) in `client/src/styles/**` outside `:where()` (`nxs/element-state-in-where`,
  `client/scripts/stylelint-element-state-in-where.mjs`). Such a selector outranks the class that colours a
  Material button on an `<a>` or `<button>` host.

```
client/src/styles/
├── abstracts/        # Variables, functions, mixins
├── base/             # Reset, typography
├── theme/            # One Material theme for light and dark, the CSS
│                     # variables, density
├── layout/           # The sidenav shell; .spacer, the flex filler of toolbars
│                     # and card headers
└── material/         # Overrides of Material components and their app-
                      # variants: card overrides; the select overlay in
                      # _select.scss.
                      # _dialogs.scss holds the global dialog overrides.
                      # _buttons.scss holds .app-btn-danger, the destructive
                      # utility, with the colour of the progress indicator of a
                      # filled danger button.
                      # _chips.scss holds .app-chip-danger, the destructive
                      # utility, and .app-chip-wrap, which wraps a long name.
                      # _tables.scss sets the padding of the table cells.
                      # _form-fields.scss sets the fill and the ring of a
                      # form field.
```

A style of one component stays in its component SCSS, and a mixin with one user goes into that
user.

`npm run check:styles` (part of `npm run lint`) keeps this layer small. It refuses these forms:

- a global class that no template uses
- a global class without the `app-` prefix (a short list in the script keeps its reason)
- a class built by `&__` or by interpolation (no search finds its uses)
- a relative `@use` of a partial of `client/src/styles` (load it through `includePaths`:
  `@use 'abstracts/variables' as vars`)
- a `min-width` or `max-width` media query
- a literal text size
- a `@use` whose namespace is never read
- a component rule with the ground of a card and no `border` (use `<mat-card appearance="outlined">`)

Each size value uses `func.rem(N)`, which converts pixels to rem. Never write a `px` or `rem` literal.
Stylelint applies this rule with `unit-disallowed-list`. There are three narrow exceptions: the
`rem()` helper itself, the `$width-*` breakpoints, and the `env(safe-area-inset-bottom, 0px)`
fallback. A breakpoint stays in `px`, because a browser and Angular Material evaluate a media query
in `px`. Each `$width-*` is the first width of a CDK `Breakpoints` class (`$width-small: 600px`), and
a query uses the range form: `(width < vars.$width-small)` is the handset. So a SCSS query and a
`BreakpointObserver` query agree at a fractional width.

The global dialog styles are in `_dialogs.scss`. That file holds the title padding, the `::before`
reset and the room between the title and the first field. It also holds two panel classes that a dialog can select.
`.app-dialog-fullscreen-mobile` gives an edge-to-edge dialog on a handset. `.app-dialog-tall`
increases the `max-height` of the content from 65vh to 80vh.

**A standard dialog system.** The `DialogSize` enum has the values `Confirm`, `Form` and `Wide`, and
the `dialogSizeConfig()` helper applies them (`client/src/app/shared/utils/dialog.utils.ts`). Each dialog uses the responsive Material Design 3
pattern `{ width: '90vw', maxWidth }`.

**Adaptive confirm dialogs.** `AdaptiveDialogService.openConfirm()` opens a confirm dialog as a
bottom sheet on a handset viewport, and as a standard dialog on a larger screen.

**Spacing tokens.** `_variables.scss` supplies a primitive scale
(`$spacing-xxs/xs/sm/md/lg/xl/xxl`) and a semantic layer above it (`$space-component-gap`,
`$space-form-row-gap`, `$space-section-gap`). The mixins and the shared component styles use the
semantic tokens. Thus you can tune the scale in one place. The primitives stay available for a
non-semantic value.

**Runtime density.** `client/src/styles/theme/_density.scss` makes the `[data-ui-density="1..5"]` classes in advance.
Each class contains `@include mat.theme((density: -N))`, which emits only the M3 density tokens.
`mat.all-component-densities` with a number gives the M2 sizes: a 32px button at level 1, not 36px.
`client/e2e/visual/density.spec.ts` checks the M3 heights. Thus you can change the compactness
of the layout at run time. `DisplayPreferencesService` sets the attribute on `<html>` from the
"Interface density" preference of the user. Without these classes, the Material density is a
build-time mixin only.

**M3 color API.** The project uses an M3 theme through `@include mat.theme(...)`. The M2 attribute
`color="primary|accent|warn"` does nothing. `lint:no-mat-color`
(`client/scripts/lint-no-mat-color.mjs`) bans it, thus CI fails if a person adds it again. The script also bans each `[color]` binding.

For a destructive action, apply `class="app-btn-danger"` to a `matButton` or a `matIconButton`. For a
`<mat-chip>`, apply `class="app-chip-danger"`. The two classes use tokens (`var(--mat-sys-error)` and
`var(--mat-sys-error-container)`). Thus they obey the light theme and the dark theme automatically.

**Plain Material components.** A status, a badge or a label on a card is a `<mat-chip>`. Use `highlighted`
for a positive state, `app-chip-danger` for a negative state and the plain chip for a neutral state.
`statusChipTone()` in `client/src/app/features/billing/utils/billing-format.ts` gives the tone of a
billing status.
Never write a pill from a `<span>`. A section that opens and closes is a `mat-expansion-panel`, which
sets `aria-expanded` itself. A component stylesheet does not set a size (`height`, `font-size`,
`line-height`, `padding`, `border-radius`) on a Material component or on a class that its template puts
on one (a `mat-*` element, or an element with `matButton`, `matIconButton`, `mat-menu-item` or
`matInput`), and does not set an `--mdc-*` property, which Material 22 does not read. A size that the
design needs goes through a `--mat-*` token. `check:material-overrides`
(`client/scripts/check-material-overrides.mjs`, part of `npm run lint`, with `--self-test`) enforces this; the
glyph box of a `mat-icon` is exempt. A pill drawn from a `<span>` is a review finding: no check can tell
it from a notice or an avatar by its styles.

**Accessibility (WCAG 2.1 AA).** `app.component.html` shows a skip link at the top. The link uses the
`common.skipToContent` translation and points to `id="main"` on `<main role="main">`. This satisfies
WCAG 2.4.1 *Bypass Blocks*. Each navigation link in the sidenav has an `aria-label` and an
`aria-current`. The sidenav toggle has an `aria-label` and an `aria-expanded`. Each decorative
`mat-icon` has `aria-hidden="true"`. Each `aria-label` of a toolbar control binds to a Transloco
string.

**Sentence case.** Each English label, title and button capitalises only its first word ("Edit role",
"Page not found"). `check:i18n-case` (`client/scripts/check-i18n-case.mjs`, part of `npm run lint`) checks
each `en.json` value that has no sentence punctuation. A proper noun or the name of a UI control
goes into its `ALLOWED_CAPITALISED` set.

**Key names and key checks.** A failure message key is `error<X>` (`errorLoadFailed`), a success
message key is `success<Result>` (`successCancelled`). The key goes in the section of the screen that
shows it; a message that a store shows goes in a `store` section (`billing.store.errorLoadFailed`).
A feature file has no `errors` group, because the root `errors.*` group holds the server error keys.
`check:i18n-keys` (`client/scripts/check-i18n-keys.mjs`, part of `npm run lint`) checks these names. It also
checks that each single-quoted key in a non-spec `.ts` or `.html` file, and each key in a static
template attribute (`label="auth.login.email"`), is in `en.json` and `ru.json` of its scope, and that
the two files of a scope hold the same keys. A dynamic key is a literal prefix that ends with `.` or
`_`. Every key of `en.json` must be read by the code: a literal names it or a literal prefix covers it.
The root `errors` group is exempt, because the server sends those keys. A group whose keys the code
builds from data goes into `DYNAMIC_GROUPS` with the file that builds them (`billing.catalog`).
The check also refuses a key that one object of a language file holds twice. `JSON.parse` keeps the
last value and gives no error, so the first text is lost.

A short message of one sentence has no period at the end: "Role not found". A short message of two or
more sentences has a mark after each one: "Too many requests. Please slow down and try again."
This rule is for failures, successes, empty states and hints under a field, in each language.
A longer text, such as a paragraph of a card or a dialog, keeps its periods. The same check finds a
wrong end. It finds a hint under a field by its `<mat-hint>` element.
