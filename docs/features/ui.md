# UI, UX and legal documents

## UI and UX

- The Angular Material M3 component library. The project uses the `mat.theme()` API with the Azure and
  Violet palette, the M3 design tokens (`--mat-sys-*`), and pill-shaped active indicators in the
  navigation.
- A light theme and a dark theme, with detection of the system preference. A person verified the
  contrast ratios of the dark mode, which are 7.9:1 to 14.4:1.
- **WCAG 2.1 AA.** The app has a skip link. The sidenav has `aria-label`, `aria-current` and
  `aria-expanded`. A decorative icon has `aria-hidden`. Each `aria-label` of a toolbar control binds
  to a Transloco string.
- **Multilingual support at run time (EN and RU).** The app uses `@jsverse/transloco` with a scope for
  each feature that loads on demand. A language switcher with flag icons is in the toolbar, and the
  app keeps the selection in `localStorage`. The client translates a server error key through the
  shared `ErrorKeys` constant. A text with a count uses the ICU plural form of its language (`one`,
  `few`, `many` and `other` in Russian). `IcuTranspiler` gives only a text with an ICU plural to
  `intl-messageformat`, which builds no code at run time, so the Content-Security-Policy needs no
  `'unsafe-eval'`. Each other text keeps the `{{ }}` interpolation, so a value with a brace stays
  plain text. A Vitest spec formats each ICU text for sample counts while code from a string is
  refused. It also checks the plural cases of each language and refuses a count in a `{{ }}` value.
- **Interface density preference.** The Preferences section of the Profile page has an "Interface
  density" slider with the Material density levels 0 to 5. The app applies the level at run time
  through `data-ui-density` on `<html>` and keeps it in `localStorage` for each device. The browser
  zoom controls the full size, which is intentional.
- **Keyboard shortcuts.** `Ctrl+S` and `Cmd+S` save the active form. `?` and `Ctrl+/` open a
  contextual reference dialog of the shortcuts. The registration is a stack, thus a dialog overlay
  scopes the shortcuts automatically.
- A responsive SCSS architecture.
- Snackbar error notifications.
- Form validation with error messages. The client applies the same password length rules as the
  server: the shared `MIN_PASSWORD_LENGTH` and `MAX_PASSWORD_LENGTH` (8 to 128 characters, in any
  script). Thus a password that is too short gets a translated message on the field, and it does not
  need a server round trip. There is no composition rule. The server refuses one of the 10 000 most common passwords,
  a password that contains the user's name, email local part or the product name, and a password
  that appears in a public breach corpus. Those verdicts need a round trip: the common list is too
  large for the bundle, and only the server may query the corpus.
  A reusable password strength indicator (`<nxs-password-strength>`) has a visual meter of 4 bars,
  an aria-live label and a hint that advises on length while the typed value scores low.
  The register page, the profile page and the reset-password page show it.
- A 404 page and a 403 page.
- The toolbar shows the version and the git hash through a `MatTooltip`.
- **Collapsible side navigation.** The left panel is persistent, and it is 64 px narrow or 220 px
  wide. The app keeps the state in `localStorage` for each user. Below 599 px the panel becomes an
  overlay automatically, through `BreakpointObserver`. The hamburger button in the toolbar opens the
  drawer.

  The links come from a tree of up to three levels on `SidenavStateService` (a rail link, a page,
  a tab of the page), which the app filters by permission. The narrow rail opens the pages of a
  link in a panel on hover or keyboard focus; the wide rail and the drawer show the tree. The root route goes to the first available navigation link, or to `/profile` as the
  fallback, through `defaultRoute()`.
- **A standard dialog system.** The `DialogSize` enum has the values `Confirm`, `Form` and `Wide`, and
  the `dialogSizeConfig()` helper applies them. Each dialog uses the responsive Material Design 3
  pattern `{ width: '90vw', maxWidth }`. The global `_dialogs.scss` file owns the title padding, the
  correction for Angular Material bug #26352 (a clipped floating label), and the `::before` spacer
  reset.

  **Adaptive confirm dialogs.** `AdaptiveDialogService.openConfirm()` opens a confirm dialog as a
  bottom sheet on a handset viewport, and as a standard dialog on a larger screen.

## Legal documents

- A public page `/legal/:jurisdiction/:kind` shows the terms, the privacy policy, the refund policy
  and the contacts of the seller. There is one set for each jurisdiction: `ru` (YooKassa, 152-FZ)
  and `intl` (Paddle, GDPR), each in English and Russian. The texts are JSON files in
  `client/src/assets/legal/`, and the page renders them as text.
- The app footer, the registration card and the pricing page link the documents. A signed-in user
  follows the billing region, and an anonymous visitor follows the UI language.
- `LEGAL_DOCUMENTS` (`shared/src/constants`) holds the version and the status of each document. A
  production build shows only a `published` version, so the current drafts show only in a
  development build.
