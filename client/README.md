# Client

Angular 22 SPA. It uses standalone components, an Angular Material M3 UI, JWT authentication, and a
light theme and a dark theme.

## Getting Started

```bash
npm install
npm start             # Dev server at http://localhost:4200 (proxies /api to backend)
```

The dev proxy (`proxy.conf.mjs`) sends `/api` requests to `BACKEND_URL`. The default value
of `BACKEND_URL` is `http://localhost:3000`.

## Commands

| Task | Command |
|------|---------|
| Dev server | `npm start` |
| Build | `npm run build` |
| Typecheck | `npm run typecheck` runs `tsc --noEmit` on the `app` project and the `spec` project. Do not point it at the base `tsconfig.json`. That file is a shared base and not a compilable program. The `app` project needs `types: []`, the specs need `lib: esnext.disposable`, and e2e needs `types: ["node"]` |
| Typecheck e2e | `npm run typecheck:e2e` uses `tsconfig.e2e.json`, which covers `e2e/**` and `playwright.config.ts`. This gate is separate because the fixtures import mock-server sources. Thus the gate needs `mock-server/` installed. `ng build` covers the `app` project only, and Playwright transpiles the tests without a typecheck. Thus no other gate typechecks `e2e/` |
| Lint (TS + SCSS + checks) | `npm run lint` (`ng lint` examines `src/` and `e2e/`) |
| Lint fix (TS + SCSS) | `npm run lint:fix` |
| Lint SCSS only | `npm run lint:styles` |
| Format check | `npm run format:check` examines `src/` (`.ts`, `.html` and `.scss`), `e2e/`, `scripts/` and the root-level configuration files. ESLint does not run Prettier: Prettier is a separate gate, as in the other workspaces |
| Format | `npm run format` uses the same scope and writes the corrections |
| Unit tests | `npm test` (Vitest) |
| E2E tests | `npm run test:e2e` (builds, then Playwright against `dist/`) |
| E2E tests (UI) | `npm run test:e2e:ui` (builds, then interactive UI) |
| Audit dependencies | `npm run audit:ci` runs `npm audit --json --omit=dev` through `scripts/audit-ci.mjs` and fails on a high or critical advisory that no entry of `security/accepted-risks.json` accepts. This is the same gate that CI applies. The script retries a failed registry endpoint, with each attempt bounded by `--fetch-timeout=30000`, but it never retries a true finding |
| Release | `npm run release` increases the versions, makes `CHANGELOG.md`, and makes a git tag |

## Architecture

### Component Structure

All components are standalone components. No component uses an NgModule. All components use `OnPush`
change detection, and the router loads the routes on demand. The client has no zone.js: change
detection is zoneless (the Angular default), so a change shows on screen only after a signal write,
a template event or `markForCheck`. The unit tests run zoneless too.

<!-- doc-inventory: tree root=client/src/app complete=client/src/app/features -->
```
src/app/
├── core/                   # Header, sidenav, theme toggle, storage and session-storage services,
│                           # error interceptor, 404 page, NotificationsService (SSE).
│                           # LayoutService maps CDK Breakpoints to the isHandset, isTablet and
│                           # isWeb signals.
│                           # RoleCatalogService reads GET /api/v1/roles. This is the unpaginated
│                           # role catalog for each picker and filter. It stays out of
│                           # features/admin, so that users and admin do not depend on each other.
├── features/
│   ├── auth/               # Login, register, profile, OAuth callback, verify-email,
│   │                       # forgot-password, reset-password, forbidden,
│   │                       # linked-providers and preferences-card (two more cards
│   │                       # of the profile page: provider link and unlink, and the
│   │                       # language and density settings),
│   │                       # two-factor (the enrolment card on the profile page,
│   │                       # which also replaces the recovery set;
│   │                       # components/mfa-challenge holds the code step, and the login
│   │                       # card and the OAuth callback page both render it, because a
│   │                       # provider sign-in on an enrolled account asks for a code too;
│   │                       # components/oauth-residence asks the country of residence on
│   │                       # the OAuth callback page before a provider sign-up creates
│   │                       # the account; components/residence asks it once of an
│   │                       # account that has none (not staff), before any other
│   │                       # signed-in page;
│   │                       # components/residence-card shows it on the profile page and
│   │                       # changes it with a step-up; components/residence-country-field
│   │                       # is the country select that they and the register form share)
│   │   ├── casl/           # app-ability.ts holds AppAbility, Actions and Subjects.
│   │   │                   # Subjects contains the generated KnownSubjects and AnyObject.
│   │   │                   # PermissionCheck holds action, subject and an optional instance.
│   │   ├── directives/     # RequirePermissionsDirective supplies
│   │   │                   # *appRequirePermissions="check; else fallbackTpl".
│   │   │                   # The optional else template shows a fallback view when access is
│   │   │                   # denied, for example a disabled button with a tooltip.
│   │   ├── guards/         # authGuard, guestGuard and permissionGuard(action, subject).
│   │   │                   # Every permission guard first calls mfaEnrolmentRedirect(): an account
│   │   │                   # that owes the two-factor enrolment its role demands goes to /profile,
│   │   │                   # where the enrolment card is, because the server refuses the same
│   │   │                   # routes with 403 errors.auth.mfaEnrolmentRequired.
│   │   │                   # All guards use ensureAuthenticated(). If no user was persisted, that
│   │   │                   # function goes directly to /login. It does not start a refresh, which
│   │   │                   # can only answer 401.
│   │   │                   # Each redirect returns a UrlTree. No guard uses router.navigate() with
│   │   │                   # a false result, because the Angular CanActivate contract forbids it.
│   │   │                   # Thus a guard stays a pure function of the store.
│   │   ├── utils/          # ensureAuthenticated is the guard funnel.
│   │   │                   # safeReturnUrl keeps a post-login redirect on our own origin.
│   │   │                   # isSameOriginUrl, loginUrlTree (the value a guard returns),
│   │   │                   # navigateToLogin (imperative, for the logout paths in a service),
│   │   │                   # and the token-refresh predicates.
│   │   ├── interceptors/   # jwtInterceptor; regionInterceptor (last: sends an /api/ call
│   │   │                   # to the API host of the region of the request context,
│   │   │                   # else of the session)
│   │   ├── services/       # AuthService owns the HTTP calls, the refresh schedule and
│   │   │                   # fetchPermissions(): Promise<void>.
│   │   │                   # OAuthIntentService holds the proof that this tab started a
│   │   │                   # provider round trip (return URL and region), for one page
│   │   │                   # load; the callback page exchanges nothing without it.
│   │   └── store/          # AuthStore is an NgRx Signal Store. Its state holds accessToken (in
│   │                       # memory), user (in localStorage as auth_user),
│   │                       # ability: AppAbility | null and mfaMandatory (the server policy, read
│   │                       # from GET /auth/permissions, never persisted). The computed
│   │                       # mustEnrolMfa() is mfaMandatory AND a profile with no factor.
│   ├── feature-flags/      # Client core of the feature-flags subsystem
│   │   ├── services/       # FeatureFlagService calls HttpClient.get('/api/v1/feature-flags').
│   │   │                   # It uses the silent-error context, thus a
│   │   │                   # bootstrap failure does not show a toast.
│   │   ├── store/          # FeatureFlagsStore is an NgRx Signal Store with { providedIn: 'root' }.
│   │   │                   # State: { flags: Record<string, boolean>; loaded: boolean }.
│   │   │                   # Methods: load(), reload(), clear(), and isEnabled(key), which returns
│   │   │                   # a new computed signal on each call.
│   │   ├── guards/         # featureFlagGuard(key, redirectTo = '/forbidden') first calls
│   │   │                   # ensureAuthenticated(), thus an expired token gets a refresh before
│   │   │                   # the flag check. On a miss it returns the redirectTo UrlTree.
│   │   ├── directives/     # HasFeatureDirective supplies *nxsHasFeature="'flag-key'". It uses
│   │   │                   # effect(). The optional nxsHasFeatureElse input takes a TemplateRef
│   │   │                   # fallback, for example a "coming soon" placeholder.
│   │   └── pipes/          # FeatureEnabledPipe supplies {{ 'flag-key' | featureEnabled }} for an
│   │                       # attribute binding. It sets pure: false, because the value comes from
│   │                       # the store signal. The cost is one property read for each check cycle.
│   ├── users/              # User list with inline filters, detail, edit, and effective
│   │   │                   # permissions (admin)
│   │   ├── services/       # UserService reads /api/v1/users. UserRoleService assigns a role to
│   │   │                   # one user, or removes it, through
│   │   │                   # /roles/assign/:userId[/:roleId].
│   │   ├── components/
│   │   │   ├── user-table/        # UserTableComponent is the shared table. It has sorting and
│   │   │   │                      # actions, and no paginator. It shows on a tablet or a desktop.
│   │   │   ├── user-card-list/    # UserCardListComponent is a mat-card grid with an action menu
│   │   │   │                      # for each user. It shows on a handset, through
│   │   │   │                      # LayoutService.isHandset().
│   │   │   └── user-permissions/  # UserPermissionsComponent is a read-only preview of the
│   │   │                          # effective permissions. It groups them by resource in a
│   │   │                          # mat-accordion and shows a deny indicator.
│   │   ├── store/          # UsersStore is an NgRx Signal Store at route level.
│   │   └── users.routes.ts # userRoutes: list, detail and edit with their guards. /users and
│   │                       # /admin/users use the same array.
│   ├── admin/              # Admin panel: roles, resources and users
│       ├── admin.routes.ts # Child routes below /admin. The router loads them on demand.
│       ├── components/
│       │   ├── admin-panel/             # AdminPanelComponent holds the outlet of the admin
│       │   │                            # sections, which the sidenav opens (ADMIN_SECTIONS of
│       │   │                            # features/auth/casl). If the session loses the admin
│       │   │                            # permissions, an effect() sends the user to /forbidden.
│       │   │                            # The effect calls the shared canAccessAdminPanel helper,
│       │   │                            # which adminPanelGuard and the admin entry in
│       │   │                            # SidenavStateService.navLinks also use. That helper is
│       │   │                            # false while mustEnrolMfa() is true, so the entry point
│       │   │                            # is hidden instead of failing.
│       │   │                            # The effect runs only when isAuthenticated() is true,
│       │   │                            # thus a logout does not flash the /forbidden page.
│       │   ├── roles/
│       │   │   ├── role-list/           # RoleListComponent is a data table with create, edit and
│       │   │   │                        # delete actions.
│       │   │   ├── role-form-dialog/    # RoleFormDialogComponent creates and edits a role. It
│       │   │   │                        # has a name field and a description field.
│       │   │   └── role-permissions-dialog/ # RolePermissionsDialogComponent is the permission
│       │   │                                # matrix. It holds the CASL condition editors and an
│       │   │                                # Allow and Deny toggle (effect) for each permission.
│       │   └── resources/
│       │       ├── resource-list/       # ResourceListComponent is the Resources table.
│       │       └── resource-form-dialog/ # ResourceFormDialogComponent edits the displayName,
│       │                                 # the description and the offered actions of a resource.
│       │                                 # It offers only resource.actionNames, labelled through
│       │                                 # the rbacActions.<name> translations.
│       │   └── feature-flags/
│       │       ├── feature-flag-list/        # FeatureFlagListComponent shows a mat-table on a
│       │       │                             # desktop and a card list on a handset, through
│       │       │                             # LayoutService.isHandset(). Each row has a toggle,
│       │       │                             # an edit action and a delete action. A handset also
│       │       │                             # shows a mat-fab.
│       │       ├── feature-flag-form-dialog/ # FeatureFlagFormDialogComponent has a top form and
│       │       │                             # an embedded rules editor. The top form holds key,
│       │       │                             # description, an environments chip grid (options
│       │       │                             # only), enabled and public. The dialog uses the
│       │       │                             # Wide size on a desktop and the
│       │       │                             # .app-dialog-fullscreen-mobile panel class on a
│       │       │                             # handset. The flag and its rules save in one
│       │       │                             # POST or PATCH; the rules go in the body only
│       │       │                             # when the rule set changed. The dialog reads
│       │       │                             # RoleCatalogService.getAll() once and gives the
│       │       │                             # roles to each rule row and to the preview.
│       │       └── feature-flag-rule-row/    # FeatureFlagRuleRowComponent edits one rule. Each
│       │                                     # rule type has its own payload editor. A user rule
│       │                                     # uses a chip field with an autocomplete fed by
│       │                                     # UserService.searchCursor with a 250 ms debounce.
│       │                                     # A role rule uses a chip field fed by the
│       │                                     # roleOptions input. A percentage rule
│       │                                     # uses a discrete slider with a 5% step and a static
│       │                                     # value label. An attribute rule has field, op,
│       │                                     # value and customKey. The customKey box is an
│       │                                     # autocomplete over the keys that
│       │                                     # GET /admin/feature-flags/attribute-keys reports.
│       │                                     # It shows chips for op=in and
│       │                                     # a mat-datepicker for op=before and op=after. The
│       │                                     # value box keeps the primitive type of the stored
│       │                                     # value: true, false and an exact number stay
│       │                                     # scalars, because the evaluator compares with ===.
│       │                                     # The dialog passes the reason the server would
│       │                                     # reject the row, and the row shows it in .rule-error.
│       │                                     # The [data-effect] attribute shows the include or
│       │                                     # exclude effect with a colored left border. An
│       │                                     # exclude rule also gets a tinted background. A
│       │                                     # handset adds the .vertical class.
│       │   ├── audit-log/
│       │   │   └── audit-log-list.component.ts # AuditLogListComponent lists the audit log of
│       │   │                                  # the pool, newest first: a search, an action
│       │   │                                  # select, a mat-table on a desktop (a row opens
│       │   │                                  # its details, actor ID and request ID) and a
│       │   │                                  # card list on a handset.
│       │   └── billing/
│       │       └── billing-admin-list.component.ts # BillingAdminListComponent shows read-only
│       │                                      # Subscriptions and Invoices tables. It uses a
│       │                                      # mat-table on a desktop and a card list on a
│       │                                      # handset. Each list has its own store, its own
│       │                                      # cursor pagination and its own infinite-scroll
│       │                                      # sentinel. Each row has a cancel action (a menu
│       │                                      # with period-end and immediate, plus a
│       │                                      # confirmation; period-end only for a paid row
│       │                                      # with no scheduled cancel) and a refund action (a
│       │                                      # confirmation; only for a paid invoice with an
│       │                                      # amount above zero). A status is a mat-chip; its
│       │                                      # tone comes from statusChipTone() of billing-format.
│       ├── services/       # RoleService reads /api/v1/roles for role administration only. To
│       │                   # read the catalog, use the core RoleCatalogService.
│       │                   # RbacAdminService reads /api/v1/rbac/*.
│       │                   # FeatureFlagsAdminService reads /api/v1/admin/feature-flags/* and
│       │                   # sends an If-Match version on a PATCH.
│       │                   # BillingAdminService reads /api/v1/admin/billing/*: subscriptions,
│       │                   # invoices, cancel and refund.
│       │                   # AuditLogAdminService reads /api/v1/admin/audit-logs.
│       └── store/          # RolesStore (route level).
│                           # ResourcesStore (route level: resources, actions, loading).
│                           # FeatureFlagsAdminStore (route level: signalStore with
│                           # withEntities<FeatureFlagResponse>).
│                           # BillingSubscriptionsStore and BillingInvoicesStore (route level, one
│                           # store for each list: withList, plus cancel and refund).
│                           # AuditLogStore (route level of /admin/audit-log: withList, urlKey
│                           # 'audit').
│   ├── legal/              # Legal documents for each jurisdiction (`ru` for YooKassa and
│   │                       # 152-FZ, `intl` for Paddle and GDPR): terms, privacy, refund and
│   │                       # contacts. The texts are JSON assets in
│   │                       # assets/legal/<jurisdiction>/<kind>.<locale>.json, shaped
│   │                       # { title, updatedAt, sections: [{ heading, paragraphs }] }.
│   │                       # The page renders them with text bindings only, no innerHTML.
│   │                       # LEGAL_DOCUMENTS (shared constants) holds the version and the
│   │                       # status of each document. A draft is on show only outside a
│   │                       # production build (LEGAL_DRAFTS_VISIBLE), so a production user
│   │                       # sees no page and no link until a version is published.
│   │                       # legal-documents.spec.ts keeps each file in step with its version.
│   │   ├── components/     # LegalDocumentComponent (/legal/:jurisdiction/:kind) and
│   │   │                   # LegalLinksComponent (the links in the app footer, on the
│   │   │                   # registration card and on the pricing page).
│   │   ├── guards/         # legalDocumentGuard (canMatch): a known document that is on show,
│   │   │                   # else the route falls through to the not-found page.
│   │   └── services/       # LegalJurisdictionService: a signed-in user follows the billing
│   │                       # region (GET /billing/region, and each region that BillingStore
│   │                       # loads or sets); an anonymous visitor follows the UI language.
│   │                       # LegalDocumentsService loads one document asset.
│   └── billing/            # Self-service billing: pricing, checkout return and settings. The
│       │                   # routes and the navigation entry are gated on the public `billing`
│       │                   # flag, thus they stay hidden until a provider is configured.
│       ├── billing.routes.ts # Child routes below /billing, loaded on demand.
│       │                     # The parent route uses billingAvailableGuard, which checks the flag
│       │                     # and does not require authentication.
│       │                     # The settings, success and cancel routes also use authGuard.
│       │                     # The parent route provides BillingStore.
│       ├── components/
│       │   ├── pricing-page/      # PricingPageComponent shows the plan cards, with Pro as the
│       │   │                      # featured card. The header holds the region control and,
│       │   │                      # for an authenticated user, the "Manage billing" link to
│       │   │                      # /billing/settings. The
│       │   │                      # Choose button
│       │   │                      # starts the checkout. An anonymous visitor goes to /login.
│       │   │                      # While the region reports a termsVersion, a terms checkbox
│       │   │                      # holds Choose, Buy and Pay until it is checked, and each
│       │   │                      # checkout and purchase sends that version.
│       │   │                      # A subscriber sees "Change plan", which opens
│       │   │                      # /billing/settings and starts no checkout.
│       │   │                      # An authenticated user with a non-empty catalog also sees the
│       │   │                      # one-time purchases section, which holds the product cards and
│       │   │                      # the donation cards. The Buy and Pay buttons put the session
│       │   │                      # reference in sessionStorage. Then the browser goes to the
│       │   │                      # provider. If the provider gives no URL (Paddle), the app
│       │   │                      # goes to /billing/success?_ptxn=<transaction id>.
│       │   │                      # When the region's provider is not available,
│       │   │                      # a notice shows and the cards are disabled.
│       │   ├── region-control/    # RegionControlComponent is the Auto, Russia and International
│       │   │                      # toggle of the pricing and settings headers. It shows for an
│       │   │                      # authenticated user when GET /billing/region lists two
│       │   │                      # available providers, or one available provider that the
│       │   │                      # stored region does not resolve to. A refused change returns
│       │   │                      # the toggle to the stored region.
│       │   ├── plan-card/         # PlanCardComponent is a presentational tier card. A featured
│       │   │                      # card is raised, uses the accent color and shows a "Most
│       │   │                      # popular" chip. The component emits choose.
│       │   ├── product-card/      # ProductCardComponent is the ticket card for a one-time sku or
│       │   │                      # for credits. It has a tonal icon and shows the unlocked
│       │   │                      # entitlement and its duration. A dashed rule divides the price
│       │   │                      # from the Buy button. The component emits buy.
│       │   ├── donation-card/     # DonationCardComponent is the form for a product with a custom
│       │   │                      # amount. It has quick presets at 3 times and 5 times the
│       │   │                      # catalog minimum. Signal Forms validates the custom amount
│       │   │                      # against the catalog bounds. An optional note goes to the
│       │   │                      # receipt. The pay button shows the live amount. The component
│       │   │                      # emits donate.
│       │   ├── notifications-page/ # NotificationsPageComponent (/billing/notifications): the
│       │   │                      # stored notices of the user, newest first, through
│       │   │                      # UserNotificationsStore (withList, URL key `notices`), with
│       │   │                      # "Mark as read" on an unread notice. It reloads on
│       │   │                      # notification_created and reconnected$. UnreadNoticesService
│       │   │                      # (services/) holds the count of the header bell, which shows
│       │   │                      # only for a signed-in user while the billing flag is on.
│       │   ├── billing-settings/  # BillingSettingsComponent shows the region control in the
│       │   │                      # header, and the current plan and a status chip. It opens the change-plan dialog, which stays hidden for
│       │   │                      # the past_due status and for a pending cancellation. The
│       │   │                      # cancel action opens a confirmation dialog. For a metered plan
│       │   │                      # that dialog says that the closing period is charged. The page
│       │   │                      # also shows the credits wallet card, the payment method with
│       │   │                      # its update action (a redirect to the provider; a Paddle
│       │   │                      # change comes back with _ptxn and opens the Paddle.js
│       │   │                      # overlay here), the usage
│       │   │                      # meter for a usage-mode subscription, and the invoices. The
│       │   │                      # invoices use cursor pagination with infinite scroll. They
│       │   │                      # show as a table on a desktop and as cards on a handset.
│       │   ├── credits-card/      # CreditsCardComponent is the wallet card for prepaid credits.
│       │   │                      # It has a tonal toll icon and a display-size unit figure. It
│       │   │                      # shares the ticket vocabulary of product-card and puts a
│       │   │                      # dashed punch line before the action. The zero state shows "0
│       │   │                      # credits - top up" and a filled Top up button to the pricing
│       │   │                      # page. The overdrawn state uses the error palette and shows a
│       │   │                      # usage-paused hint. The positive state shows an outlined Buy
│       │   │                      # credits button.
│       │   ├── change-plan-dialog/ # ChangePlanDialogComponent has a billing-mode toggle for
│       │   │                       # fixed and pay-as-you-go. It shows the plan targets of the
│       │   │                       # same mode, priced for the provider of the subscription. A
│       │   │                       # live proration mini-ledger comes from /change/preview. For
│       │   │                       # YooKassa the ledger splits the credit and the charge. For
│       │   │                       # Paddle it shows the net value only. A negative net shows
│       │   │                       # "Refund due". A trial shows a note. A switch from a usage
│       │   │                       # plan to a fixed plan shows a note that the closing
│       │   │                       # window is charged now. The dialog closes with
│       │   │                       # the selected plan key, and the settings page applies it.
│       │   ├── usage-meter/       # UsageMeterComponent is the usage card for the current period.
│       │   │                      # It shows the unit readout and a quota gauge. The included
│       │   │                      # quantity uses the primary tone and the overage uses the error
│       │   │                      # tone. If the plan includes no units, the gauge stays hidden.
│       │   │                      # A money mini-ledger ends with the accrued amount.
│       │   └── checkout-return/   # CheckoutReturnComponent shows /billing/success and
│       │                          # /billing/cancel. The route data supplies the mode.
│       │                          # On success it polls the subscription until the status is
│       │                          # active. If sessionStorage holds a pending one-time purchase,
│       │                          # it polls the invoices for the paid one_time invoice with that
│       │                          # provider payment reference. Then it shows a thank-you card.
│       │                          # The cancel mode shows a neutral state and removes any pending
│       │                          # purchase. With a _ptxn query parameter the success mode first
│       │                          # opens the Paddle.js overlay of that transaction: completed
│       │                          # polls, closed goes to /billing/cancel, and no client token
│       │                          # shows "Payment form unavailable".
│       ├── directives/     # HasEntitlementDirective supplies *nxsHasEntitlement="'reports'". It
│       │                   # has the same surface as HasFeatureDirective, but on the entitlement
│       │                   # axis. The optional nxsHasEntitlementElse TemplateRef can show an
│       │                   # upgrade prompt. The directive starts the lazy load of the store. It
│       │                   # denies access while the store is not loaded. It is advisory only,
│       │                   # because the server EntitlementGuard is the boundary.
│       ├── services/       # BillingService reads /api/v1/billing/*: plans, products,
│       │                   # subscription, invoices, payment-method (GET, POST, DELETE), usage,
│       │                   # credits, entitlements, checkout, purchase, subscription/change with
│       │                   # /preview, subscription/cancel, region and paddle-config.
│       │                   # PaddleCheckoutService loads the Paddle.js CDN script on the first
│       │                   # use (through shared/utils/external-script.utils.ts, which the
│       │                   # CAPTCHA service also uses) and opens the overlay of a txn_ id.
│       │                   # CheckoutRedirectService is the only owner of the navigation to a
│       │                   # hosted checkout. It follows a session URL only when the URL is https
│       │                   # or same-origin. It blocks javascript:, data: and cross-origin http,
│       │                   # and shows a translated error.
│       ├── store/          # EntitlementsStore is a root signalStore. It mirrors
│       │                   # GET /billing/entitlements: { planKey, capabilities, limits, loaded }.
│       │                   # load() is lazy and starts on the first consumer, not at bootstrap,
│       │                   # because the read needs authentication and most sessions never use
│       │                   # it. reload() runs on the entitlements SSE push. clear() runs on
│       │                   # login and on both logout branches. has(capability) and limit(key)
│       │                   # are computed signals for each key. limit() takes the shared
│       │                   # EntitlementLimitKey union and not a free-form string.
│       │                   # The first consumer of limit() is the billing settings page. It shows
│       │                   # the concurrent-device allowance of the plan as
│       │                   # limit('sessions') ?? MAX_CONCURRENT_SESSIONS. It reads this mirror
│       │                   # and not PlanResponse.limits, which cannot express the Free fallback.
│       │                   # BillingStore is a route-level signalStore. It holds plans, products,
│       │                   # subscription, paymentMethod, usage, credits and region, plus the
│       │                   # invoice collection through withCursorList. Its methods are
│       │                   # loadPricing, loadSettings, checkout, purchase, refreshInvoices,
│       │                   # loadMoreInvoices, changePlan, startPaymentMethodUpdate, cancel and
│       │                   # setRegion. Each region that it holds goes to
│       │                   # LegalJurisdictionService, so the legal links follow it.
│       ├── guards/         # billingAvailableGuard waits for the flag load. It permits access
│       │                   # when the `billing` flag is true. If not, it goes to the home page.
│       │                   # It does not require authentication, thus the pricing page is public.
│       ├── pipes/          # CatalogTextPipe is the template form of catalogText (see utils/).
│       └── utils/          # catalog-text translates the name or the description of a plan or a
│                           # product by the key billing.catalog.<plans|products>.<key>.<field>.
│                           # Without a translation it returns the database text.
│                           # billing-format holds formatMoney (minor units to an Intl currency),
│                           # formatUnits (locale-grouped credit units that keep the sign),
│                           # resolveDisplayProvider (a heuristic on the region or the language),
│                           # planPriceFor, productPriceFor, parseAmountToMinor,
│                           # lowestUnitPrice (the cheapest credit-pack unit) and
│                           # formatUnitPrice (a unit price below one minor unit).
│                           # pending-purchase transfers data through sessionStorage between the
│                           # start of a purchase and the checkout return.
└── shared/
    ├── components/
    │   ├── confirm-dialog/            # ConfirmDialogComponent for a desktop and
    │   │                              # ConfirmBottomSheetComponent for a handset
    │   ├── list-empty/                # ListEmptyComponent is the empty state of every list page.
    │   │                              # With active filters it shows the "nothing matches" text.
    │   ├── list-skeleton/             # ListSkeletonComponent shows shimmer rows on the first
    │   │                              # load of every cursor list, one cell per column.
    │   ├── keyboard-shortcuts-help/   # KeyboardShortcutsHelpComponent is a Material dialog. It
    │   │                              # lists the active shortcuts in category groups.
    │   ├── password-strength/         # PasswordStrengthComponent is a meter with 4 bars and an
    │   │                              # aria-live label. Length carries the score and character
    │   │                              # variety only shortens the way to the top, because the
    │   │                              # composition rules are gone. It advises on length while
    │   │                              # the value scores low. The register, profile and
    │   │                              # reset-password pages use it.
    │   ├── password-toggle/           # PasswordToggleComponent is the reusable toggle for
    │   │                              # password visibility.
    │   └── captcha-widget/            # CaptchaWidgetComponent is the soft-trigger widget for
    │                                  # Cloudflare Turnstile. It renders only when the register,
    │                                  # forgot-password or resend-verification endpoint returns
    │                                  # CAPTCHA_REQUIRED. It uses the CaptchaService configuration
    │                                  # and the lazy script loader.
    ├── forms/              # NxsFormFieldComponent (<nxs-form-field>) is the Signal Forms
    │                       # wrapper. NxsChipsAutocompleteComponent
    │                       # (<nxs-chips-autocomplete>) is a mat-chip-grid with a
    │                       # mat-autocomplete. It has a free-text mode and a mode with static or
    │                       # asynchronous option lists. DEFAULT_ERROR_KEYS is the error registry.
    │                       # NxsListFiltersComponent (<nxs-list-filters>) is the search and filter
    │                       # bar of every list page. It renders a search field and one select or
    │                       # checkbox per ListFilterControl, and emits the next filters: the
    │                       # search after LIST_SEARCH_DEBOUNCE_MS (350 ms), a control at once.
    │                       # This directory has no barrel. Import each module directly. Refer to
    │                       # "Import hygiene and barrels" in the root README.
    ├── models/             # user.types
    ├── directives/         # InfiniteScrollDirective (nxsInfiniteScroll) is the sentinel that
    │                       # each list page puts after its rows. It emits loadMore while hasMore
    │                       # is true and busy is false. It arms itself again after each page,
    │                       # thus a short first page still fills the viewport.
    │                       # TemplateBranch is the abstract base of the three gating directives:
    │                       # nxsRequirePermissions, nxsHasFeature and nxsHasEntitlement. It owns
    │                       # the then and else view-container bookkeeping. Thus each directive
    │                       # supplies only its predicate and its else template.
    │                       # TemplateRowOfDirective ([nxsTemplateRowOf]="rows()") gives let-row
    │                       # on an ng-template the item type of the list. Use it on a row
    │                       # template that ngTemplateOutlet shows, thus the template is type-checked.
    ├── pipes/              # LocalizedDatePipe supplies {{ value | localizedDate: 'mediumDate' :
    │                       # 'UTC' }}. Use it for all dates, not Angular's DatePipe. It formats
    │                       # with Intl in the active LanguageService language, thus a language
    │                       # switch changes the dates at runtime. It is impure for this reason.
    ├── services/           # AdaptiveDialogService opens a confirm dialog as a bottom sheet on a
    │                       # handset and as a dialog on a desktop.
    ├── store/              # withList({ spec, urlKey, fallbackKey, fetcher }) is the feature that
    │                       # each list store composes: withEntities, withCursorList, withListFilters
    │                       # and load()/loadMore(). withCursorList owns the cursor bookkeeping, the
    │                       # in-flight guards, the append of the next page and the stale-response
    │                       # guard. withListFilters holds filters and hasActiveFilters; load()
    │                       # sends filters() through listQueryParams (shared/utils/pagination.utils).
    │                       # bindListToUrl(store) keeps the filters and the sort of a list in the
    │                       # URL (<urlKey>.<param>, list-url-state.ts); the page calls it.
    └── utils/              # css.utils.
                            # dialog.utils holds the DialogSize enum and dialogSizeConfig().
                            # http-error.utils holds parseHttpErrorMessage, the single funnel for
                            # server error text.
                            # deep-equal.utils does a structural compare of JSON-shaped values and
                            # ignores the key order.
                            # pagination.utils holds CursorPageRequest, the cursorParams()
                            # HttpParams builder and CURSOR_PAGE_SIZE.
                            # role-display.utils holds roleIcon, isAdminRole,
                            # sortRolesForDisplay and overflowRoleNames.
```

### Routes

| Path | Component | Guard |
|------|-----------|-------|
| `/login` | LoginComponent | guestGuard |
| `/register` | RegisterComponent | guestGuard |
| `/profile` | ProfileComponent | authGuard |
| `/users` | UserListComponent | permissionGuard('search', 'User') |
| `/users/:id` | UserDetailComponent | permissionGuard('read', 'User') |
| `/users/:id/edit` | UserEditComponent | permissionGuard('update', 'User') |
| `/admin` | AdminPanelComponent | adminPanelGuard (search/User OR read/Role OR read/Permission OR search/FeatureFlag OR search/Billing OR search/AuditLog) |
| `/admin/users` | UserListComponent | permissionGuard('search', 'User') |
| `/admin/users/:id` | UserDetailComponent | permissionGuard('read', 'User') |
| `/admin/users/:id/edit` | UserEditComponent | permissionGuard('update', 'User') |
| `/admin/users/:id/permissions` | UserPermissionsComponent | permissionGuard('read', 'User') |
| `/admin/roles` | RoleListComponent | permissionGuard('read', 'Role') |
| `/admin/resources` | ResourceListComponent | permissionGuard('read', 'Permission') |
| `/admin/feature-flags` | FeatureFlagListComponent | permissionGuard('search', 'FeatureFlag') |
| `/admin/billing` | BillingAdminListComponent | permissionGuard('search', 'Billing') |
| `/admin/audit-log` | AuditLogListComponent | permissionGuard('search', 'AuditLog') |
| `/billing` | redirect to `/billing/plans` | billingAvailableGuard |
| `/billing/plans` | PricingPageComponent | billingAvailableGuard (public: anonymous pricing) |
| `/billing/settings` | BillingSettingsComponent | billingAvailableGuard + authGuard |
| `/billing/notifications` | NotificationsPageComponent (opened by the bell of the header) | billingAvailableGuard + authGuard |
| `/billing/success` | CheckoutReturnComponent | billingAvailableGuard + authGuard |
| `/billing/cancel` | CheckoutReturnComponent | billingAvailableGuard + authGuard |
| `/verify-email` | MailedTokenComponent (`data.action: verifyEmail`) | - |
| `/confirm-email-change` | MailedTokenComponent (`data.action: confirmEmailChange`) | - |
| `/forgot-password` | ForgotPasswordComponent | guestGuard |
| `/reset-password` | ResetPasswordComponent | guestGuard |
| `/oauth/callback` | OAuthCallbackComponent | - |
| `/residence` | ResidenceComponent | residenceGuard (signed in; an account with a country goes on to its `returnUrl`). `ensureAuthenticated`, which every guard of a signed-in page calls, sends an account with `residenceCountry: null` here first. Staff is not sent here: `AuthStore.mustDeclareResidence` is false when the ability grants one of `ADMIN_PANEL_CHECKS` (`features/auth/casl/admin-panel-checks.ts`), the list that `canAccessAdminPanel` reads too |
| `/legal/:jurisdiction/:kind` | LegalDocumentComponent | legalDocumentGuard (canMatch; public; a draft only outside a production build) |
| `/forbidden` | ForbiddenComponent | - |
| `/**` | PageNotFoundComponent | - |

Every row that names `permissionGuard` or `adminPanelGuard` also carries
the two-factor gate: while `MFA_REQUIRED_FOR_ADMINS` is on and the account holds a super role with
no enrolment, the guard answers with a redirect to `/profile` instead of the route.

### State Management

The project uses the NgRx Signal Store (`@ngrx/signals`).

#### AuthStore

`AuthStore` uses `providedIn: 'root'`. It is a pure state container and has no `HttpClient`
dependency.

State:

- `accessToken` is an in-memory signal. The app never persists it.
- `user` goes to `localStorage` with the key `auth_user`, for the detection of a page reload. The
  app reads the value back through the `isPersistedUser` guard in `store/storage-guards.ts`. Thus
  the app ignores a stale or malformed entry. It then starts in the logged-out state. It does not
  show a partial user.
- `region` is the data region whose API holds the session. It goes to `localStorage` with the key
  `auth_region`, beside `auth_user`, and a missing or unknown value is the home region. The
  `regionInterceptor` sends each `/api/` call of a region with an `apiSubdomain` (the shared
  region constants) to `<apiSubdomain>.<SPA host>` with `withCredentials`, so the refresh after a
  reload reaches the host that holds the refresh cookie. A mailed link names the region of the
  pool that holds its token (`?token=...&region=...`): the verification, email-change and reset
  pages read it with `linkRegion` (no value is the home region, a value that is not a region of
  the code is refused) and send the call with `API_REGION_HTTP_CONTEXT_TOKEN`
  (`core/context-tokens/api-region.ts`). When that region is not the region of the session, the
  interceptor removes the bearer token. A registration goes the same way to the pool of the
  region of the declared country, but only while `publicRegions` of `GET /config/region` lists
  that region (`RegionConfigService.registrationRegion`); else, and when the read fails, it goes
  to the home pool, which refuses a country of another region with its own key. A provider round
  trip stores the region of its start in the OAuth intent (`oauth_intent` in `sessionStorage`,
  written by `AuthService.startOAuth`), and the callback page sets it with `setSignInRegion`
  (no effect while a session exists), so the exchange, the second factor, the country form and
  the new session use the host that holds the OAuth cookies. A failed callback sets the home region
  again. The country form of a provider sign-up reads the region of the country as the
  registration does; for another region than the round trip, the callback page sets that region
  and starts the round trip again on its host (`startOAuth` with the provider of the intent and
  the declared country, which the next form shows already).
  A flow with no session that names an account (the sign-in, the resend of the verification
  mail, the OAuth sign-in, the forgot-password request) takes its region from
  `nxs-sign-in-region` on `/login` and `/forgot-password` (`SignInRegionService`). It shows only
  while `publicRegions` lists more than one region; the registry is read from the home API
  (`RegionConfigService.publicRegions`). The preset is the region that this browser chose last
  (`sign_in_region` in `localStorage`, kept by the session teardown, and written after a
  registration with the region of the new account), else the region of the country of the browser
  languages, else the home region, each only while it is public. The service sets it with
  `setSignInRegion`, so the calls of the page go to its host. The submit and provider buttons
  stay disabled while the registry loads (`SignInRegionService.pending`), so no request goes home
  before the preset.
  `client/nginx.conf` allows each such host in `connect-src`, and `npm run check:regions` refuses a missing one. The e2e fixture
  `e2e/fixtures/regions.fixture.ts` runs the SPA on `nexus.localhost` and one mock instance for
  each such region on its host.
- `ability` is an `AppAbility` or `null`.
- `mfaMandatory` is the server policy from `GET /auth/permissions`. It is true when the account
  holds a super role and the deployment demands a second factor from such an account. The app never
  persists it: a stale copy would gate a session the server admits, or open one it refuses.

Computed signals: `isAuthenticated` (an access token is present), `user`, `roles`, and
`mustEnrolMfa` (`mfaMandatory` and a profile that carries no factor). Every permission guard reads
`mustEnrolMfa` and redirects to `/profile`, where the enrolment card is.

Methods: `hasPermissions(check)`, `setRules(rules)`, `setMfaMandatory(flag)`, `hasPersistedUser()`,
`saveAuthResponse()` and `clearSession()`.

`hasPermissions(check)` accepts one check or an array of checks. **An empty array denies access.**
Without this rule, `[].every()` gives access to all callers. The method reads the ability signal
before that exit, thus a caller that reacts to the signal keeps its subscription.

For an actor without `manage all`, `setRules` adds one deny rule after the server rules: `update`
and `delete` on a `User` whose `roles` hold one with `isSuper`. It mirrors the server rule
`assertNotSuperTarget`. Thus the Edit, Delete and Restore controls of a super account are hidden or
disabled for such an actor, and `UserEditComponent` sends a direct visit back to the detail page with
a notice. A type-level check such as `{ action: 'update', subject: 'User' }` is not affected.

On the editor's own record, `UserEditComponent` hides the moderation controls, shows the email as
text instead of a field, hides the new-password field and links to `/profile`. The server refuses those fields
there (`errors.users.moderationSelf`, `errors.users.credentialSelf`).

Each RBAC check must use `hasPermissions`. Never compare a role name with the `'admin'` literal. For
a rare display-only label, use `SYSTEM_ROLES.ADMIN` from `@app/shared/constants`.

#### CaptchaService

`CaptchaService` uses `providedIn: 'root'`. It reads `/api/v1/auth/captcha-config` one time for
each region and keeps the promise: `loadConfig(region)` asks the pool of that region, the region of
the session by default, because each pool checks the tokens of its own keys. The registration page
passes the region of the pool that asked for the captcha to `CaptchaWidgetComponent` (`region`
input), and drops the token when the next attempt goes to another region. It also injects the Cloudflare Turnstile script on demand
from `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit`. It supplies
`loadConfig()` and `loadScript()` to `CaptchaWidgetComponent`.

**Neither method keeps a failure in the cache.** A failed configuration read rejects and removes the
in-flight promise. Thus the next widget retries the read. A cached `enabled: false` fallback would
keep the captcha off for the full tab. The server would then continue to answer `CAPTCHA_REQUIRED`
to a widget that can no longer get a site key.

A failed script load also removes the cached promise. The dead `<script>` element goes out of the
DOM, because an element that gave one `error` event never gives a second event. Thus a retry must
append a new element. `CaptchaWidgetComponent` shows `status: 'error'` after each of the two
rejections.

#### AuthService

`AuthService` uses `providedIn: 'root'`. It owns the HTTP operations: login, register, logout,
refresh, profile, the OAuth accounts and `fetchPermissions(): Promise<void>`.

`register(data, captchaToken?)` and `forgotPassword(email, captchaToken?)` accept an optional
Turnstile token. If the caller supplies the token, the method puts it in the body.

`login()` uses `switchMap` and waits for `fetchPermissions()` before it emits. Thus the permissions
are available before the route guards run.

`refreshTokens()` sends a POST with an empty body. The browser sends the `refresh_token` HttpOnly
cookie automatically. The app cannot abort this request, because the promise inside the Web Locks
callback owns it. Thus `TokenService.cancelRefresh()` increases a session epoch instead. A response
that arrives after a logout, a forced logout or a `session_invalidated` push resolves to `null`. Such
a response never writes the session back.

`logout()` does a refresh first when the in-memory access token has expired. A tab that slept through
the lifetime of its token wakes in that state. The refresh is necessary because `POST /auth/logout`
uses the JWT guard, and the interceptor does not apply its refresh-and-retry to that route. A POST
with a stale token answers 401. The refresh token then stays live on the server behind a logged-out
UI. If the refresh fails, the session is already invalid, and the code continues to the local
teardown.

A refresh can also be refused for the age of the session. The server caps the absolute lifetime of
one session at `SESSION_ABSOLUTE_MAX_MS`, which is 30 days by default, and a rotation does not extend
it. Past that bound `POST /auth/refresh-token` answers 401 `errors.auth.sessionExpired`. That route is
in `AUTH_EXCLUDED_URLS`, thus the interceptor does not retry it, and the failed refresh runs
`TokenService.forceLogout`. The person lands on the login page, and no client branch is specific to
this refusal. `session-absolute-lifetime.spec.ts` drives the flow against the mock through
`POST /__control/age-session`, because no test can wait 30 days out.

An open tab also ends its session after `SESSION_IDLE_TIMEOUT_MS` (30 minutes) without user input.
`IdleTimeoutService` listens for `pointerdown`, `keydown`, `wheel` and `touchstart` outside the
Angular zone. It writes the time of the last input to the `auth_last_activity` key in `localStorage`,
at most once in 30 s, thus input in one tab keeps all tabs alive. It compares that time with the
clock each 60 s and when the tab becomes visible, because a hidden tab runs about one timer each
minute and a frozen tab runs none. On a timeout it emits `timedOut$`, and `AuthService` calls
`logout()` with the `session_ended=idle` marker. The logout revokes the session on the server, and
the removal of `auth_user` signs out the other tabs. `completeAuthentication()` starts the service, and the session teardown stops it. A start counts as input. Thus a
browser that opens again inside the refresh window is not signed out at once: a closed browser is
bound by `JWT_REFRESH_EXPIRATION` only. `idle-timeout.spec.ts` drives the three cases with
`page.clock`.

The session teardown is one routine. `logout()` runs it on both branches.
`TokenService.forceLogout()` reaches it through the `sessionCleared$` subject, because `TokenService`
cannot import `AuthService`. Such an import closes a dependency cycle. Thus each exit path
disconnects the SSE stream. It also clears the session, the feature flags and the entitlements.

Four exit paths never reach `logout()`: `ensureAuthenticated` and `guestGuard` after a failed
refresh, the `catch` block in `restoreSession` (the bootstrap initializer), and `ProfileComponent` after a successful
password change. They run the same routine through the public `clearSession()` delegate. The
profile path cannot call `logout()`: the server already revoked every session, so
`POST /auth/logout` would get a 401. It opens `/login?password_changed=1` (or `=email-pending`
when the same submit started an email change), and the login page shows a banner that says why.
`ResetPasswordComponent` opens `/login?password_changed=1` after a successful reset for the same
reason. A call to `AuthStore.clearSession()` clears only the token and the
persisted user.

**The server sign-out is per device.** `POST /auth/logout` ends the session that the
`refresh_token` cookie names and leaves the other devices of the account signed in, so the
cross-tab teardown below is what covers the other tabs of **this** browser. It is a client-side
mechanism and does not depend on the server revoking anything.

**Signed-in devices.** `ActiveSessionsComponent` (`nxs-active-sessions`) on the profile page lists
the sessions from `GET /auth/sessions`, names each device with `describeUserAgent` (the major
browsers and systems, with the raw header as the fallback, rendered as text only), shows the IP
address of the latest sign-in or refresh with its location (`describeLocation`: the city from the
server and the country named in the UI language through `Intl.DisplayNames`), credits DB-IP when
any location is shown (its CC BY 4.0 license demands it), and ends one other device or all of them. It asks for the factor the account holds: the password, else a code
from the authenticator, else a provider round trip that the page starts and resumes through the
`pending_reauth` session-storage key (one record for every step-up round trip on the page). After a sign-in method changes on the page, the card
offers "Sign out all other devices"; it never signs anything out on its own.

**One step-up form.** The six prompts that ask for the password or an authenticator code (the
two-factor card, the signed-in devices card, the residence card, the linked providers card, the MFA
reset dialog and the user edit page) build their fields with `createStepUpFactorForm` from
`features/auth/utils/step-up-factor-form.ts`. `stepUpFactorOf(user)` picks the factor: `password`,
else `code`, else `none`. The helper sends exactly one of `{ currentPassword }` or `{ code }`, and
its reset also clears the touched state, so a prompt that opens again shows no stale error. A prompt whose
only field is the factor (two-factor, devices, linked providers, MFA reset) confirms with
`submit(action)`, which submits the field of the current factor, so a second press while the request
runs sends nothing; its `submitting` signal drives the progress state of the confirm button. The
residence card and the user edit page submit their own form instead.

A logout in one tab also ends the session in the other tabs. The constructor listens for the
`storage` event. That event fires in each other tab of the same origin, and never in the tab that
made the change. When `auth_user` goes away, the listener calls
`TokenService.forceLogout(router.url)`. This does a full teardown and makes no HTTP call, because the
other tab already revoked the session on the server. The tab then goes to `/login?returnUrl=`.
Without this listener, the access token of each other tab kept that tab operational, because the
token lives in the memory of the tab.

The listener is intentionally narrow. It reacts only when that one key in `localStorage` becomes
`null`. Thus a login or a profile save in another tab does not disturb this tab, because both
operations *write* the key. A change to another persisted key also does not disturb it. A tab with no
session stays where it is and does not go to `/login`.

The bootstrap initializer (`features/auth/utils/restore-session.ts`) runs only for a page reload,
because the access token lives in memory and a bootstrap never holds one. If `hasPersistedUser()` is
true, it does a cookie refresh and then awaits `completeAuthentication()`. That is the one
session-start routine: every sign-in (password, second factor, provider) and the restore run it. It
awaits the feature flags and `fetchPermissions()` together, so a caller that navigates next lands
on a fully evaluated page.

A failed `fetchPermissions()` resolves and does not reject, because the sign-in awaits it. The
failure is not silent. The app reports it through
`NotifyService.error(err, 'errors.general.permissionsUnavailable')`. This report is necessary because
the ability stays `null`. Each `permissionGuard` then goes to `/forbidden`, which looks the same as a
true denial.

The fallback key is a root key and not a key of the `features/auth` scope. `fetchPermissions()` also
runs from the app initializer and from `features/admin`, where that scope is not loaded. In the app
initializer the root translation is not loaded either; `NotifyService` waits for it before it opens
the message (see NotifyService). The failure path does not wait, so a failed translation load cannot
reach `restoreSession` and end the session.

A session start loads no resource catalog. The one screen that needs it, the user permissions page
(`/admin/users/:id/permissions`), reads `GET /rbac/resources` through
`RbacAdminService.getResources()` when it opens, and shows the display name of each resource. The
route needs `read:User` only, and the server gates the catalog with `read:Permission`. Thus the page
makes no request for a viewer without `read:Permission`, and the groups show the resource names. A
failed request is silent, and the groups also show the resource names.

#### UsersStore

`UsersStore` is a route-level store at `/users`. It composes
`withList({ spec: USER_LIST_QUERY, urlKey: 'users' })`, which holds the entities and `filters`.
An empty filter shows all users. A filled filter starts a search through
`GET /users/search/cursor`.

The store has one `load()` and `loadMore()` pair with **infinite scroll**. The page size is 20.
`upsertEntities` appends each page. The `hasMore` computed signal controls the sentinel. The
`isLoadingMore` signal shows the spinner.

A live event never reloads the list, because a reload drops the pages that the admin scrolled
through. `applyUserEvent` reads an updated or restored row with `GET /users/:id` and replaces it,
and removes a deleted row. A row that is not loaded is left alone. A created user, a
`user_list_stale` event, a reopened stream (`reconnected$`, because an event sent while the stream
was down is lost), and a read that fails with a status other than 404 call `markStale()`,
and the page then shows the banner "The user list has changed." with a Refresh action. The next
first-page load clears the mark.

The filters and the sort live in the URL (`users.q`, `users.sortBy`, ...). The component calls
`bindListToUrl(store)`: the filter bar and the table sort write the URL, and the binding calls
`setFilters()`, `setSorting()` and `load()` once for each URL change.

The list renders its filters with `<nxs-list-filters>`: the search, the selects Role, Status,
Email, Two-factor, Lock and Sign-in, and the Include deleted checkbox. Each change applies at once
(the search after 350 ms of idle time); there is no Search or Clear button. The search field has a
limit of 255 characters (`MAX_LIST_FILTER_LENGTH`). The search endpoint answers a longer filter with
a 400, thus the bar does not send it and the field shows the error.

A select option can name a `group`: adjacent options of one group show under one `mat-optgroup`
heading. A select with `fitOptions` sizes its panel by the longest option, not by the field, and
takes two grid tracks, as the search does. A literal option can break after each `_` (`<wbr>`).
Each `mat-select` panel stops 16px before the right edge of the viewport (`MAT_SELECT_CONFIG` in
`app.config.ts`, class `app-select-overlay` in `styles/material/_select.scss`). The action filter of the audit log uses both: `auditActionOptions` (`audit-action-groups.ts`) puts each
`AuditAction` in a group through a `Record`, so a new action does not compile until it has one.

#### Other services

- **ThemeService** has the `theme` signal with the value `'light'` or `'dark'`. It detects the
  system preference and writes the value to `localStorage`. If the persisted value is not one of the
  two modes, the service ignores it and does not apply it to `data-theme`.
- **LocalStorageService** and **SessionStorageService** are thin wrappers on the shared
  `web-storage.ts` helper. The helper owns the parse and serialize rules. It writes a string without
  quotation marks, thus a plain value stays readable outside Angular. For example, `main.ts` reads
  the language preference before the bootstrap. `getItem` accepts an optional type guard. If a value
  fails the guard, the method returns `null` and does not cast the value.
- **LanguageService** has the `language` signal with the value `'en'` or `'ru'`. It reads
  `localStorage` first, then `navigator.language`, and then uses `'en'` as the fallback.
  `setLanguage()` changes the active Transloco language, registers the Angular locale data, and sets
  `document.documentElement.lang`. The app does not provide `LOCALE_ID`, thus Angular's `DatePipe`
  always formats in `en-US`. Dates use `LocalizedDatePipe` (`shared/pipes/`), which reads this
  signal and formats with `Intl`, so no locale data must be registered first.
- **DisplayPreferencesService** has the `density` signal with a level of `0` to `5`. The default
  level is `0`. The service writes the level to `localStorage` with the key `display-density`. An
  `effect` applies it as the `data-ui-density` attribute on `<html>`. `provideAppInitializer` makes
  the service at bootstrap, thus the saved value applies before the first paint. The Profile page
  shows this preference as the "Interface density" slider. This preference controls the compactness
  of the layout only. The browser zoom controls the full size.

#### NotificationsService

`NotificationsService` uses `providedIn: 'root'`. It is the SSE client. It uses `HttpClient` with
`observe: 'events'`, thus the JWT interceptor attaches the `Authorization: Bearer` header
automatically. The service parses `HttpDownloadProgressEvent.partialText` and keeps the offset.

The service supplies three streams:

- `sessionInvalidated$`: `AuthService` calls `tokenService.forceLogout(router.url)`, so the login
  page gets the current page as `returnUrl`.
- `permissionsUpdated$` starts `authService.fetchPermissions()`.
- `userCrudEvents$` refreshes the user list. The server sends these events only to a client whose
  ability permits `users:search` on the changed user.

`connect()` runs after a login and after a session restore, before the flags and the permissions
load, thus a change pushed during those loads is not lost. `disconnect()` runs on each session
teardown. This includes an explicit logout and a forced logout.

When the stream ends or fails, the service connects again while the user stays authenticated. One
loop does this. The delay starts at 3 s, doubles on each failure and has a limit of 60 s. A random
factor from 0.5 to 1 multiplies it, thus the clients that a deploy disconnects do not reconnect at
the same time. The first frame of a stream resets the delay. The server sends an empty `data:`
frame when the stream opens, and then a heartbeat every 30 s. The heartbeat prevents an idle
timeout in a proxy. It also checks the session: when the session has ended, the server sends
`session_invalidated` and ends the stream. If that frame is lost, the reconnect gets 401, its
refresh gets 401, and the tab signs out.

The server keeps no event history, thus an event sent while the tab was not connected is lost.
`reconnected$` emits when a reopened stream sends its first frame (not for the first stream after
`connect()`). On it, `AuthService` waits a random 0 to 5 s and then reloads the feature flags, the
permissions and, when they are loaded, the entitlements. The user list marks itself stale and
shows its banner. `UnreadNoticesService` and the notices page read the stored notices again, on
`reconnected$` and on `notificationCreated$`.

The service recycles the connection each 4 h to 8 h. The interval has jitter for each client, thus
the clients do not reconnect at the same time. The recycle closes the stream and opens a new one,
which discards the buffers. This is necessary because an Angular HTTP backend keeps the
full response body for the full life of a request. The body includes each raw chunk and the
cumulative `partialText`. Thus a stream with no end increases the memory without a limit. The service
does not recycle while it is disconnected or while the user is not authenticated.

#### NotifyService

`NotifyService` uses `providedIn: 'root'`. It is the central helper for `MatSnackBar`.

Methods: `success(messageKey, params?)`, `info(messageKey, params?)`, `warn(messageKey, params?)`,
`error(messageKey, params?)`, `error(httpError, fallbackKey?)`, `reportLater(httpError, show)` and
`markReported(httpError)`.

**One refused request shows one message.** `error(httpError)` records the error object in a
`WeakSet`. The error interceptor does not open its snackbar at once: it calls `reportLater`, which
waits one macrotask and then shows the message only when no caller recorded the same object. A
caller that reports through `error(httpError, fallbackKey)` thus replaces the interceptor message,
with no flag at the call site. A macrotask is necessary, because the `catch` of an
`await firstValueFrom(...)` caller runs in a later microtask. A caller that shows the refusal in
another way (a fixed text, an inline message) calls `markReported(httpError)`, or sends the request
with `silentContext()`. `src/app/core/interceptors/error-report-once.spec.ts` holds this behaviour
with the real interceptor and the real service.

The service translates the message with `TranslocoService`. It uses the translated `common.close`
action. It takes the duration and the position from `MAT_SNACK_BAR_DEFAULT_OPTIONS`. Thus a call site
does not repeat the configuration.

**A message opens after its translations load.** The root file and a feature translation file
are fetched lazily, so a call from an app initializer or from `ngOnInit` can run before the file
lands, and `translate()` then answers with the key. The service therefore loads the active language
and, when the first segment of the key is a scope (`TRANSLATION_SCOPES` of `transloco-loader.ts`),
that scope, and opens the snackbar after both. For `error(httpError, fallbackKey)` the scope comes
from the fallback key; a server `errorKey` is a root key. A loaded file emits from the Transloco cache
at once, so the wait costs nothing on the ordinary load. A failed load still opens the message. A
sequence counter keeps the order of the calls: an earlier message that waits for its scope does not
cover a later one. A call site does not wait for a translation itself.
`e2e/auth/profile-init-toast-i18n.spec.ts` and `e2e/auth/permissions-unavailable-message.spec.ts`
delay a translation file and assert that the key never reaches the screen.

The `HttpErrorResponse` overload goes through `parseHttpErrorMessage`. It uses the translated
`errorKey` first. A 429 then gets `errors.general.tooManyRequests`, because the throttle sends no key
and the fallback of a form would name another cause. A validation list gets the generic translated
text. Then come the translated `fallbackKey`, the single-string server `message`, and the status code.

**The app never shows a server `errorKey` outside this funnel.** An `errorKey` is a translation key
only when a translation for it exists. A direct translation puts a raw dot-path on the screen the
first time the server sends a key before the client i18n file has it. This occurred three times in
`features/auth`.

A `no-restricted-syntax` selector in `eslint.config.mjs` bans each form of `translate(errorKey)`. It
also bans an `errorKey` as a `NotifyService` message key, also in its optional-chain form
(`notify.error(err.error?.errorKey)`). `http-error.utils.ts` holds the single
`eslint-disable-next-line` for the funnel itself. This is permitted, because the funnel compares the
result with the key and continues when no translation was found.

A spec file or an `e2e/` file writes a server error key as `ErrorKeys.*`, never as a string. The
selector `errorKeyLiteralSyntax` of `eslint.base.config.mjs` refuses the string form there, because
a test with a wrong key passes on the fallback message. Production files are not in its scope:
`npm run check:i18n-keys` already resolves each key literal in them. A test that needs a key that
`ErrorKeys` does not hold (a client key in the `errors` group, or a key the client does not know
yet) keeps the string with an `eslint-disable-next-line` and the reason.

A client-owned fallback key has the name `fallbackKey` and never the name `errorKey`. Thus the word
has exactly one meaning.

### HTTP Interceptors

1. **errorInterceptor** catches the errors and shows a snackbar through
   `NotifyService.reportLater`, one macrotask later, unless the caller reported the same error
   first (see NotifyService). It ignores a 401. `NotifyService` does the parse
   sequence of `errorKey`, then `message`, then the status. On the first 403 with `errors.general.insufficientPermissions`, the
   interceptor reads `GET /auth/permissions` silently. Any other 403 (a step-up refusal, a
   self-target, a system role) goes to the caller at once, because new permissions cannot change it. Then it calls `AuthStore.setRules()`, which starts
   `RequirePermissionsDirective` through `effect()`, and `AuthStore.setMfaMandatory()` with the
   policy the same answer carries. Then it retries the original request one time.
   The `RBAC_RETRY_CONTEXT` token prevents a retry loop. The interceptor handles a failed permissions
   read and a failed retry separately, and shows the applicable error.
2. **jwtInterceptor** attaches the `Authorization: Bearer` header to a same-origin request only. A
   relative URL resolves against the origin of the app. An absolute cross-origin URL never gets the
   token, and its 401 does not start the refresh path. The interceptor handles a 401 with a token
   refresh and a retry of the request. It uses `shareReplay(1)`, thus two refreshes cannot run
   together. `TOKEN_REFRESH_EXCLUDED_URLS` holds the session-guarded route whose 401 reports on the
   request and not on the session: `POST /auth/logout`, which answers 401 for a session that already
   ended. The route needs the `Authorization` header, thus it cannot move to `AUTH_EXCLUDED_URLS`,
   which also removes that header. A wrong two-factor enrolment code answers 422, not 401, so
   `POST /auth/mfa/enable` needs no entry. `AUTH_EXCLUDED_URLS` also holds `POST /auth/oauth/exchange`
   and `POST /auth/oauth/signup`: their credential is a handoff cookie, and a missing or spent cookie
   answers 401.

### Path Aliases

| Alias | Path |
|-------|------|
| `@core/*` | `src/app/core/*` |
| `@features/*` | `src/app/features/*` |
| `@shared/*` | `src/app/shared/*` |
| `@environments/*` | `src/environments/*` |
| `@app/shared/*` | `../shared/src/*` (the shared types and constants of all 3 workspaces) |

## Feature flags: use of the client primitives

On the server, a flag is an entity with optional rules. A rule has the type user, role, percentage or
attribute. A rule includes or excludes.

A client sees the **evaluated booleans** only. It never sees the raw rules. The rule set is
administrator-only configuration, and it can show the segmentation strategy.

The client core is in `src/app/features/feature-flags/`.

| Piece | Use it for |
|-------|------------|
| `FeatureFlagsStore` (`providedIn: 'root'`) | To read the evaluated flag map from any place. `flags()` gives a `Record<string, boolean>`. `loaded()` gives a `boolean`. `isEnabled(key)` gives a `Signal<boolean>`. Each call makes a new computed signal over `flags()`; the store keeps no cache of them, because a computed signal is cheap |
| `featureFlagGuard(key, redirectTo?)` | To gate a route: `canActivate: [featureFlagGuard('new-dashboard')]`. The guard runs `ensureAuthenticated()` first, and then `isEnabled(key)`. On a miss it goes to `redirectTo`. The default is `/forbidden` |
| `HasFeatureDirective`, that is `*nxsHasFeature` | To gate a template. The optional `nxsHasFeatureElse` input takes a fallback `<ng-template>`. The directive reacts to a store update through `effect()` |
| `FeatureEnabledPipe`, that is `\| featureEnabled` | To gate an attribute binding. The pipe sets `pure: false`, because the value comes from the store signal and not from the pipe argument. The cost is one property read for each check cycle |

### Typical patterns

To gate a route, put a flag on an admin page that loads on demand:

```ts
// app.routes.ts
{
  path: 'new-dashboard',
  loadComponent: () => import('./features/dashboard/new-dashboard.component')
    .then((c) => c.NewDashboardComponent),
  canActivate: [featureFlagGuard('new-dashboard')]
}
```

To gate a template, add a "coming soon" placeholder:

```html
<ng-template #placeholder>
  <p class="muted">{{ t('common.comingSoon') }}</p>
</ng-template>

<nxs-new-dashboard *nxsHasFeature="'new-dashboard'; else placeholder" />
```

To gate an attribute binding, disable an action while the flag is off:

```html
<button matButton="filled"
  [disabled]="!('beta-export' | featureEnabled)"
  (click)="exportToCSV()">
  {{ t('reports.exportButton') }}
</button>
```

### Lifecycle

At bootstrap, a restored session reloads the flags through `completeAuthentication()`, together with
`fetchPermissions()`. `FeatureFlagsStore.load()` runs for an anonymous
visitor. For an anonymous visitor the load does not block, thus a public flag can gate a
placeholder in the first paint. On logout the app calls `clear()` on the store.

The flags stay live. `NotificationsService.featureFlagsUpdated$` is a filter on the SSE stream. It
starts `featureFlagsStore.reload()` each time the server sends `{ type: 'feature_flags_updated' }`.
`AuthService` waits a random 0 to 5 s before the reload, because the server sends the event to all
connected clients at the same time. A new event in that wait replaces the waiting one, and a
session that ends in the wait reloads nothing. Thus the UI can show a flag change up to 5 s later.
The server checks of a flag are not delayed.
The computed signal of each key sends the new value to its consumers. Thus `*nxsHasFeature` and
`featureEnabled` show the new value with no page reload.

A role change is a special condition. `permissionsUpdated$` also calls `reload()`, because a
role-bound rule can change for that user when their roles change.

### Admin

`/admin/feature-flags` is the management UI. It uses `permissionGuard('search', 'FeatureFlag')`, and
the list shows the create, toggle, edit and delete controls only for `create`, `update` and `delete`
on `FeatureFlag`. It is the fourth admin section in the sidenav (`ADMIN_SECTIONS`). Its components are in
`features/admin/components/feature-flags/`.

**`FeatureFlagListComponent`** shows a `mat-table` on a desktop. On a handset it shows a `mat-card`
list with a `mat-fab` at the bottom. `LayoutService.isHandset()` selects the layout. Each row has a
toggle, an edit action and a delete action. The toggle sends `PATCH /admin/feature-flags/:id` with
the target value `{ enabled }` and the version of the row in `If-Match`. A repeated click therefore
does not revert the flag. On HTTP 412 (`errors.featureFlags.versionConflict`) the list shows the
error and loads the row again.

If a flag has no include-effect rules, a change of the toggle to **on** first asks for a
confirmation. Such a flag evaluates to `true` for each authenticated user, because the shared
evaluator defaults to on when there is no include rule. A change to off does not ask. A flag that
already targets a subset also does not ask.

**`FeatureFlagFormDialogComponent`** has a top form and an embedded rules editor. The top form holds
the key, the description, the environments, the enabled state and the public state. On edit the key
is read-only and the update body carries no `key`, because the server rejects a key change: the
percentage bucket hashes the key.

The environments chip grid gives options only and permits no free text. It gives exactly the
`APP_ENVIRONMENTS` names that the API accepts. Thus a user cannot type an invented name and get a 422
at save time.

The dialog opens at `DialogSize.Wide` on a desktop. On a handset it uses the
`.app-dialog-fullscreen-mobile` panel class from `_dialogs.scss`. That class gives an edge-to-edge
layout of `100vw` by `100dvh`, with a sticky title and sticky actions.

The dialog sends the rules in the rendered order, and the server keeps that order. The order does not
change the result, because the evaluator reads every exclude rule before the include rules. It only
selects the rule that the preview shows as the match.

The `public` field has helper text. The text says that the field controls **anonymous** visibility
only. A save of an enabled flag with no include rules asks for the same "enable for everyone"
confirmation as the toggle in the list.

**`FeatureFlagPreviewComponent`** is the expandable panel at the bottom of the dialog. It builds a
synthetic context, from structured fields or from raw JSON, and posts it to
`POST /admin/feature-flags/:id/preview`. The dialog also gives it a `draft` input, which holds the
rule drafts, the enabled switch and the environment chips that are on screen. The panel merges that
draft into the request in both modes, thus the server evaluates the unsaved editor state and not the
stored flag. The server validates a supplied rule set with the validator of the save path, so an
incomplete rule gets the same 422 that a save would give.

The environment field of the panel is a select. It gives the server default and the
`APP_ENVIRONMENTS` names only, because the server rejects any other `env` with a 422.

The panel shows the reason as a chip. The reason `excluded` and the reason `not-included` are
different. The first one says that an exclude rule matched, and the chip beside it gives that
rule. The second one says that include rules exist and that no rule matched the context.

**`FeatureFlagRuleRowComponent`** edits one rule. Each type has its own payload editor. A `user` rule
and a `role` rule use comma-separated IDs. A `percentage` rule uses a `mat-slider` with a numeric
input. An `attribute` rule uses a field, an op and a value, plus a conditional `customKey`. That box is an
autocomplete. The dialog reads the registered keys once through
`FeatureFlagsAdminService.getAttributeKeys()` and passes them to every row, thus a flag with three
rules makes one request. The dialog also blocks a save that names a key outside that set, because the
set is a runtime fact of the server and a wrong key is a 422 that lands after the flag itself was
written.

The state and the HTTP calls are in `features/admin/{store,services}`:

- **`FeatureFlagsAdminStore`** is a route-level `signalStore` with
  `withEntities<FeatureFlagResponse>`. It has the same structure as `RolesStore`. `load()` uses
  `rxMethod`. Each CRUD method returns an `Observable`, thus a caller can show its own notification.
  On a version conflict, `updateFlag()` loads the row again and then rethrows the error, so the next
  edit from the list switch or the edit dialog sends the current version.
- **`FeatureFlagsAdminService`** is the HTTP wrapper for `/api/v1/admin/feature-flags/*`. `update()`
  sets `If-Match: "<expectedVersion>"` (`versionEtag`, an RFC 9110 entity tag) for optimistic
  locking. If the version is stale, the server answers HTTP 412 with
  `errors.featureFlags.versionConflict`.

## Styling

- **Angular Material** and the Angular CDK supply the UI components.
- The **SCSS architecture** has the abstracts, the base styles, the theme, the app shell and the
  Material overrides (the tree below).
- **One theme** (`styles/theme/_theme.scss`) serves light and dark: `mat.theme` with
  `theme-type: color-scheme` emits each Material M3 system token (`--mat-sys-*`) once as a
  `light-dark()` value, and the semantic tokens of the app (`--app-*` for success, info, warning
  and the header colours) use `light-dark()` too. The `color-scheme` property of `:root` picks the
  scheme: `light dark` (the system scheme) until `ThemeService` sets `data-theme` on `<html>`, so a
  dark system shows no light flash before the app starts. Scrollbars, autofill and native controls
  follow it. A text colour on a `--mat-sys-primary` ground is `--mat-sys-on-primary`, never a
  fixed white.
- **Typography** comes from the M3 type scale of `mat.theme`: the body font, the heading sizes and
  the `$font-size-*` variables are `--mat-sys-*` tokens. `npm run check:styles` refuses a literal
  text size; a glyph box of an icon or an avatar may keep `func.rem()`.
- **Stylelint** rejects a literal duration in `transition` and `animation`
  (`declaration-property-unit-disallowed-list`). Use `$transition-fast`, `-medium` or `-slow`.
- **Stylelint** rejects a colour literal (`color-no-hex`, `color-named`) outside
  `src/styles/theme/`. Use a `--mat-sys-*` or `--app-*` token. The light ground of the
  two-factor QR code is the one exception, with a disable comment.
- **Stylelint** applies the recess property order. A `unit-disallowed-list` rule rejects a `px` unit.
  A breakpoint media feature is the exception.
- **Stylelint** rejects `!important` (`declaration-no-important`). Override Angular Material with a
  CSS variable, a `mat.<component>-overrides()` mixin, or matched specificity. The reduced-motion
  block in `styles/base/_reset.scss` is the exception.
- **Stylelint** rejects a literal border radius, font weight and app z-index
  (`declaration-property-value-disallowed-list`). Use `$border-radius-*` (the M3 shape scale),
  `$font-weight-*` and `$z-index-*`; a z-index of 1 or 2 inside one component stays local.
- **Stylelint** rejects a `--mat-dialog-*` token outside `styles/material/_dialogs.scss`
  (`property-disallowed-list`). A dialog that needs other tokens gets an opt-in panelClass there,
  for example `app-dialog-tall` or `app-dialog-flush-content`.
- **Stylelint** rejects a state or attribute selector on a bare `a` or `button` (`a:hover`,
  `button[disabled]`) in `src/styles/**` outside `:where()` (`nxs/element-state-in-where`,
  `scripts/stylelint-element-state-in-where.mjs`). Such a selector outranks the class that colours a
  Material button on an `<a>` or `<button>` host.

```
src/styles/
├── abstracts/        # Variables, functions, mixins
├── base/             # Reset, typography
├── theme/            # One Material theme for light and dark, the CSS variables, density
├── layout/           # The sidenav shell; .spacer, the flex filler of toolbars and card headers
└── material/         # Overrides of Material components and their app- variants:
                      # card overrides; the select overlay in _select.scss.
                      # _dialogs.scss holds the global dialog overrides.
                      # _buttons.scss holds .app-btn-danger, the destructive utility, with
                      # the colour of the progress indicator of a filled danger button.
                      # _chips.scss holds .app-chip-danger, the destructive utility.
```

A style of one component stays in its component SCSS, and a mixin with one user goes into that
user.

`npm run check:styles` (part of `npm run lint`) keeps this layer small. It refuses a global class
that no template uses, a global class without the `app-` prefix (a short list in the script keeps
its reason), a class built by `&__` or by interpolation (no search finds its uses), a relative
`@use` of a partial of `src/styles` (load it through `includePaths`: `@use 'abstracts/variables' as
vars`), a `min-width` or `max-width` media query, a literal text size, and a `@use` whose namespace
is never read.

Each size value uses `func.rem(N)`, which converts pixels to rem. Never write a `px` or `rem` literal.
Stylelint applies this rule with `unit-disallowed-list`. There are three narrow exceptions: the
`rem()` helper itself, the `$width-*` breakpoints, and the `env(safe-area-inset-bottom, 0px)`
fallback. A breakpoint stays in `px`, because a browser and Angular Material evaluate a media query
in `px`. Each `$width-*` is the first width of a CDK `Breakpoints` class (`$width-small: 600px`), and
a query uses the range form: `(width < vars.$width-small)` is the handset. So a SCSS query and a
`BreakpointObserver` query agree at a fractional width.

The global dialog styles are in `_dialogs.scss`. That file holds the title padding, the `::before`
reset and the correction for bug #26352. It also holds two panel classes that a dialog can select.
`.app-dialog-fullscreen-mobile` gives an edge-to-edge dialog on a handset. `.app-dialog-tall`
increases the `max-height` of the content from 65vh to 80vh.

The `DialogSize` enum and `dialogSizeConfig()` in `shared/utils/dialog.utils.ts` control the dialog
sizes.

**Spacing tokens.** `_variables.scss` supplies a primitive scale
(`$spacing-xxs/xs/sm/md/lg/xl/xxl`) and a semantic layer above it (`$space-component-gap`,
`$space-form-row-gap`, `$space-section-gap`). The mixins and the shared component styles use the
semantic tokens. Thus you can tune the scale in one place. The primitives stay available for a
non-semantic value.

**Runtime density.** `theme/_density.scss` makes the `[data-ui-density="1..5"]` classes in advance.
Each class contains `@include mat.theme((density: -N))`, which emits only the M3 density tokens
(`mat.all-component-densities` with a number gives the M2 sizes: a 32px button at level 1, not 36px;
`e2e/visual/density.spec.ts` checks the M3 heights). Thus you can change the compactness
of the layout at run time. `DisplayPreferencesService` sets the attribute on `<html>` from the
"Interface density" preference of the user. Without these classes, the Material density is a
build-time mixin only.

**M3 color API.** The project uses an M3 theme through `@include mat.theme(...)`. The M2 attribute
`color="primary|accent|warn"` does nothing. `lint:no-mat-color`
(`client/scripts/lint-no-mat-color.mjs`) bans it, thus CI fails if a person adds it again.

For a destructive action, apply `class="app-btn-danger"` to a `matButton` or a `matIconButton`. For a
`<mat-chip>`, apply `class="app-chip-danger"`. The two classes use tokens (`var(--mat-sys-error)` and
`var(--mat-sys-error-container)`). Thus they obey the light theme and the dark theme automatically.

**Plain Material components.** A status, a badge or a label on a card is a `<mat-chip>`: `highlighted`
for a positive state, `app-chip-danger` for a negative state, and the plain chip for a neutral state
(`statusChipTone()` in `features/billing/utils/billing-format.ts` gives the tone of a billing status).
Never write a pill from a `<span>`. A section that opens and closes is a `mat-expansion-panel`, which
sets `aria-expanded` itself. A component stylesheet does not set a size (`height`, `font-size`,
`line-height`, `padding`, `border-radius`) on a Material component or on a class that its template puts
on one (a `mat-*` element, or an element with `matButton`, `matIconButton`, `mat-menu-item` or
`matInput`), and does not set an `--mdc-*` property, which Material 22 does not read. A size that the
design needs goes through a `--mat-*` token. `check:material-overrides`
(`scripts/check-material-overrides.mjs`, part of `npm run lint`, with `--self-test`) enforces this; the
glyph box of a `mat-icon` is exempt. A pill drawn from a `<span>` is a review finding: no check can tell
it from a notice or an avatar by its styles.

**Accessibility (WCAG 2.1 AA).** `app.component.html` shows a skip link at the top. The link uses the
`common.skipToContent` translation and points to `id="main"` on `<main role="main">`. This satisfies
WCAG 2.4.1 *Bypass Blocks*. Each navigation link in the sidenav has an `aria-label` and an
`aria-current`. The sidenav toggle has an `aria-label` and an `aria-expanded`. Each decorative
`mat-icon` has `aria-hidden="true"`. Each `aria-label` of a toolbar control binds to a Transloco
string.

**Sentence case.** Each English label, title and button capitalises only its first word ("Edit role",
"Page not found"). `check:i18n-case` (`scripts/check-i18n-case.mjs`, part of `npm run lint`) checks
each `en.json` value that has no sentence punctuation. A proper noun or the name of a UI control
goes into its `ALLOWED_CAPITALISED` set.

**Key names and key checks.** A failure message key is `error<X>` (`errorLoadFailed`), a success
message key is `success<Result>` (`successCancelled`). The key goes in the section of the screen that
shows it; a message that a store shows goes in a `store` section (`billing.store.errorLoadFailed`).
A feature file has no `errors` group, because the root `errors.*` group holds the server error keys.
`check:i18n-keys` (`scripts/check-i18n-keys.mjs`, part of `npm run lint`) checks these names. It also
checks that each single-quoted key in a non-spec `.ts` or `.html` file, and each key in a static
template attribute (`label="auth.login.email"`), is in `en.json` and `ru.json` of its scope, and that
the two files of a scope hold the same keys. A dynamic key is a literal prefix that ends with `.` or
`_`. Every key of `en.json` must be read by the code: a literal names it or a literal prefix covers it.
The root `errors` group is exempt, because the server sends those keys. A group whose keys the code
builds from data goes into `DYNAMIC_GROUPS` with the file that builds them (`billing.catalog`).

## Testing

### Unit Tests (Vitest)

- Builder: `@angular/build:unit-test`
- Environment: jsdom
- Setup file: `src/test-setup.ts`, which holds the matchMedia polyfill
- Pattern: a `*.spec.ts` file stays beside its source file

**Runner configuration.** `vitest-base.config.mjs` holds the Vitest options that the builder does not
give. The `test` target refers to it through the `runnerConfig` option.

The file sets `testTimeout: 15000`. A TestBed spec pays the JIT compile cost of its component in its
first test. The slowest specs measure 2.9 s to 3.6 s on an idle machine. They measure 4.0 s to 6.2 s
when the workers compete for the CPU. Thus the Vitest default of 5000 ms failed each slow file that
lost the CPU race, and passed the same file on the next run. Vitest itself uses 15000 in browser
mode. `src/vitest-runner-config.spec.ts` asserts the increased value, thus the wiring cannot regress
silently.

**Test mocks.** A partial mock uses the type of the real object, or a scoped `// @ts-expect-error`. A
`no-restricted-syntax` ESLint rule bans an `as unknown as T` double cast. The selector is appended to
the array in `eslint.config.mjs`, because a flat configuration replaces the rule options and does not
merge them.

```bash
npm test
```

### E2E Tests (Playwright)

- Browser: Chromium
- **API testing.** The tests use the in-memory Express mock-server with isolation for each worker.
  They do not intercept the routes.

A worker-scoped fixture starts Express on a dynamic port through `listenOnUnblockedPort()`
(`mock-server/src/utils/listen.ts`). A test-scoped fixture resets the state.

The helper binds again when the OS gives a port on the WHATWG bad-port list. That list holds 6665 to
6669, 6679, 6697, 10080 and other values. The `fetch` function of Node refuses such a port with the
message `bad port`. Chromium refuses it with `ERR_UNSAFE_PORT`. Thus a worker with such a port failed each
request with an error that named no port.

`page.route(/\/api\//)` intercepts an API call and rewrites the URL to the mock-server port of the
worker.

**E2E web server.** Each `test:e2e*` script builds the client first (a `pre` hook runs `npm run build`).
Then Playwright serves the built output with `serve -s dist/client/browser`, locally and in CI. The
`page.route` above makes Playwright intercept every request of the page, not only the API calls. Under
`ng serve`, one full page load is several hundred unbundled module requests, and in a full parallel run
some of them stall for 4 s to 5 s, so a lazy route renders nothing. Measured on one machine: one full
run on `ng serve` had 20 such stalls in 10.4 min; two full runs on the build had 0 stalls in 4.8 and
4.1 min. Set `E2E_DEV_SERVER=1` to run against `ng serve` for a debugging session. Only that mode reuses
a server that is already on the port.

Seed data: 5 well-known users and 65 users from faker, thus 70 users in total. The credentials are
`admin@example.com / Password1` for the administrator and `user@example.com / Password1` for the
user.

Each seed id is a UUID. This agrees with the `ParseUUIDPipe` that the server puts on each id path
parameter. To address a seed row, use `mockId('user-1')` (`e2e/fixtures/ids.ts`) and not a literal
id. The mock answers a malformed id with a 400, and the server does the same.

The fixtures in `e2e/fixtures/` are modular. The lint refuses an export of a fixture that no
e2e file imports (`import-x/no-unused-modules`):

- `base.fixture.ts` holds the `_mockServer` (MockServerApi) fixture and the `_workerMockServer`
  fixture. It also re-exports each other module.
- `jwt.utils.ts` holds `createValidJwt`, which makes a JWT that does not expire.
- `mock-data.ts` holds the `MockUser` type, `defaultUser`, and the re-exported factories
  `createMockUser` and `createOAuthAccount`.
- `helpers.ts` holds `loginViaApi()`, `loginViaUiKeepSse()`, `expectAuthRedirect()`,
  `expectForbiddenRedirect()`, `openedDialog()` and `routeApiToMockServer()`.
  `loginViaApi()` signs in with `POST /auth/login` from the request context of the page, writes the
  persisted user (`auth_user`) and opens `/profile` once. It waits until the profile heading is
  visible. It does not fill the login form: one app bootstrap instead of two or three keeps a test
  inside its budget on a loaded machine. A test of the login form fills the form itself.
  `loginViaUiKeepSse()` fills the login form, stays on the landing page and waits for the
  `/auth/permissions` response.
  Use it when a test keeps a true SSE stream open. No test waits for `networkidle`: an open request
  can keep that wait from settling, and ESLint refuses it in `e2e/`. Wait for page content with a web
  assertion.
  `base.fixture` applies the `/api` redirect and the SSE stub to the fixture page. A Playwright route
  applies to one page, thus a test that opens a second tab must apply `routeApiToMockServer()` to
  that tab.
- `pending-requests.ts` records each `/api` request when the page sends it, and marks it when the
  route handler of `routeApiToMockServer()` runs. When a test fails, `base.fixture` attaches
  `pending-api-requests.json`: each `/api` request that got no response, with `routeHandlerRan`,
  `routeDelayMs`, `reachedMockServer` and `documentStartedAfterRequest`. `routeHandlerRan: false`
  means that the driver did not give the request to the route handler, or that a route of the test
  took it and did not answer. A request with `documentStartedAfterRequest: true` is a request of an
  older document that a navigation cancelled. Playwright sends no `requestfailed` event for it,
  thus it shows status `-1` in the trace and is not a stall.

**Wait for a dialog with `openedDialog(page)` before each keyboard operation.** Do not use
`expect(getByRole('dialog')).toBeVisible()`. A dialog becomes visible approximately 150 ms before it
is safe to type into it. `MatDialog` starts its focus trap at the end of the open animation, and then
focuses the first tabbable element. The Playwright `fill()` method is two round trips: an in-page
`select()` and `focus()`, and then a separate `Input.insertText` to the element that holds the focus.
If the trap starts between the two trips, the text goes to the first field. The intended field then
stays empty and shows a required error. Measurement on the Add Action dialog: 3 of 98 fills were
incorrect without the wait, and 0 of 98 were incorrect with it.

Test structure: the tests are in one directory for each module, that is `e2e/auth/`, `e2e/users/` and
`e2e/admin/`.

**Accessibility.** `e2e/a11y.spec.ts` runs `@axe-core/playwright` (WCAG 2.1 AA) against each major
route. `e2e/keyboard-nav.spec.ts` verifies the keyboard-only flows: login, sidenav, user edit and the
focus trap of a dialog. The a11y file sets its own `timeout: 60_000` through
`test.describe.configure`. An axe scan is CPU-bound and competes with the other three workers. The
same scan takes approximately 9 s with one worker, and 21 s to 30 s in a full parallel run. The users
list is the heaviest page, and it repeatedly came near to the default limit of 30 s.

A scan sees a loading spinner only when it runs before the data arrives, so the a11y suite cannot
guard spinners reliably. `check:spinner-labels` (`scripts/check-spinner-labels.mjs`, part of
`npm run lint`) fails when a `<mat-spinner>` or `<mat-progress-spinner>` opening tag has no
`aria-label`, `[attr.aria-label]` or `aria-hidden`. The spinner renders `role="progressbar"`, and
axe rule `aria-progressbar-name` requires a name for it. Use `[attr.aria-label]="t('common.loading')"`.

The same check holds the loading state of a button. A button shows a request in progress with the
Material progress indicator: `[showProgress]` on the button and a `<mat-spinner progressIndicator
aria-hidden="true">` child, with `[attr.aria-busy]` and an `[attr.aria-label]` that names the state.
The busy value appears in `[disabled]` only as `!value`, so the busy button keeps its focus. A second
press does nothing because the form refuses it: the form uses `submission: { action }` of signal
forms, the button submits it (`[formRoot]`, or `submit()` from a handler), and the button reads
`form().submitting()`. `submitRequest()` (`src/app/shared/utils/submit-request.utils.ts`) runs an
`Observable` request as that action. A button with no form keeps a check of its busy signal in the
handler. The check fails on a spinner placed by hand in a button, on a `[showProgress]` button with
no indicator or no `aria-busy`, and on a `[disabled]` that the busy value turns on.

**Live RBAC and authentication regression net.** The suite holds these specs:

- refresh-token reuse detection, and a lost rotation response that signs out only its own device (`refresh-token-reuse.spec.ts`)
- a role assignment signs the user out with the return URL (`role-change-sign-out.spec.ts`)
- an administrator on `/admin` goes to `/forbidden` (`admin/admin-panel-permission-loss.spec.ts`)
- a reactive 401 causes a refresh and a retry (`reactive-token-refresh.spec.ts`)
- logout and then the browser Back button (`logout-back-button.spec.ts`)
- a sign-out on one device leaves a second device signed in (`per-device-logout.spec.ts`)
- a device ended from the sessions card is signed out on its next load, and the card offers to end
  the other devices after two-factor is turned on (`active-sessions.spec.ts`)
- a logout in one tab ends the session in a second tab of the same context
  (`cross-tab-logout.spec.ts`). The observing tab stays on `/profile`. A list page continues to send
  cursor requests, and the jwt interceptor sends the first 401 to `/login` with or without the
  listener.
- OAuth safety for the last provider (`oauth-unlink-last-provider.spec.ts`). The unlink demands a
  step-up, so the account reaches that refusal on the load that follows a provider round trip
- the step-up on a provider link (`oauth-link-step-up.spec.ts`) and on a provider unlink
  (`oauth-unlink-step-up.spec.ts`): the password prompt, a refused password, the round trip an
  account with no password takes, and the operation the proof is bound to
- a wire-contract assertion that `auth_user.roles` is a `RoleResponse[]`
  (`post-login-admin-badge.spec.ts`)
- an OAuth sign-in completes the session, thus a guarded return URL activates and does not go to
  `/forbidden` (`oauth-callback-session.spec.ts`)
- a feature-flag toggle propagates through SSE (`admin/feature-flags.spec.ts`)
- a conditional `update:User` grant decides on the loaded record, not on the id in the URL
  (`users/users-edit.spec.ts`). An ownership grant admits the owner of the record on
  `/users/<own-id>/edit`, and the seeded `user` role, which cannot read another record, goes to
  `/forbidden`. A `fieldMatch` grant on `name` opens the form of the John Smith record and sends
  the Jane Doe record back to its detail page with the notice "You cannot edit this user"
- an administrator resets the two-factor enrolment of an enrolled user from the edit page, with
  the administrator's own password in the dialog, and that user then signs in with the password
  alone; a wrong password leaves the factor on (`users/users-mfa-reset.spec.ts`)

**Design-token regression net.** `e2e/visual/m3-colors.spec.ts` asserts that each destructive utility
resolves to `--mat-sys-error`. `e2e/visual/sidenav-width.spec.ts` asserts that the drawer, the rail
and the content offset resolve to the `--nav-width-*` custom properties. An undeclared token collapses
the layout silently.

**Coverage.** The suite has 399 Playwright tests. They cover auth, users, admin, billing, a11y,
keyboard and visual. There are also 1994 Vitest unit tests. They cover login, register and profile.
The profile tests include the self-service email change, which shares one submit with the name edit
and the password edit. An account created through a provider holds no password. When it carries an
authenticator, the profile form, the providers card and the sessions card ask for a code instead, and
nothing leaves the app; a new password and a new email in one submit are refused, because one code
opens one request. Without an authenticator the profile page shows a notice naming that provider in
place of the current-password field, and the email change, the first password, the two-factor
enrolment and a new provider link all leave for the provider and resume when the callback returns
with `?reauth=ok`.
The email change carries its pending address across the round trip; the first password carries only a
marker, because a credential must not sit in web storage, so the page asks for the password again on
return. The enrolment carries a marker too, and the card asks for its secret on the return load. A link
carries the name of the provider the user asked for, and the page starts the link trip on the return
load. Each path names its own step-up operation, so a trip taken for one authorizes nothing else.
Seventeen Playwright tests cover the four paths, with the proof seeded through
`POST /__control/reauth-proof`, because both provider halves of the mock stay 501 stubs. One of them
covers the refusal: a step-up that ends at the provider returns to `/profile?oauth_error=reauth_failed`,
and the page reports that nothing was changed.
An account that holds a password answers a prompt on the "Connect" control instead of leaving.
The session tests carry a control route of their own. `POST /__control/age-session` moves the start
of each live session of a user back, thus the next refresh of that session reads as past the absolute
cap. It stands in for a 30-day wait, the same way `POST /__control/expire-token` stands in for the
deadline of a mailed token.
The region tests open a region with `PUT /api/v1/admin/regions/:region` on each mock instance that
the client reads (`setPublic` of `e2e/fixtures/regions.fixture.ts`), because each instance keeps a
registry of its own.
The two-factor tests carry one more control route. A code is single use on the server and on the
mock, and the mock answers one fixed code, so a test that must present that code a second time
calls `POST /__control/totp-ledger` to clear the recorded step. It stands in for the wait a real
authenticator imposes, without a 30-second sleep in the run. The card also replaces the recovery
set on request: it asks for the same step-up the disable path asks for, then shows the new codes in
the panel the enrolment ends on. The mock answers that route with a second fixed set, so one test
can watch a code of the first set stop working and a code of the second set sign the account in. One
more test drives the per-account brake on the code step: it presents five wrong codes, reads the
locked message off the screen, which also proves the server key resolves to text and not to a raw dot
path, and then signs in with a recovery code, because that route stays open while the brake holds. The
step-up code carries its own brake on the server, under a separate namespace and a separate key,
`errors.auth.mfaStepUpLocked`. The card needs no branch for it: the panel reports the 423 through
`NotifyService.error`, which is the shared `parseHttpErrorMessage` funnel every server error takes,
and both language files carry the key. The step-up password carries a third brake, under the key
`errors.auth.stepUpLocked`, and it reaches the screen the same way: every screen that asks for
`currentPassword` already sends the whole `HttpErrorResponse` through that funnel, so the new 423
needs no client branch and only the two translations.
The unit tests also cover session restore, cross-tab logout, lockout, email
verification, and password reset with a password confirmation. They cover the users list, detail, edit
and search. This includes the email-change confirmation dialog of the administrator and the
soft-delete and restore flow. They also cover the administration of roles, resources and feature
flags, the effective-permissions preview, and the automatic redirect of the admin panel when the
session loses its permissions. The a11y audit and the keyboard navigation have tests. The error
translation tests verify the `errorKey` to Transloco sequence for login, for register and for the
snackbar of the global interceptor.

- Workers: 4. They run fully in parallel, and each worker has its own mock-server instance on a
  dynamic port.
- Web server: Playwright serves the built `dist/`, which starts in seconds. `webServer.timeout` is
  180 s for the `E2E_DEV_SERVER=1` mode: a first `ng serve` with an empty `.angular/cache` can take
  much more than the Playwright default of 60 s on a slow or loaded machine.

```bash
npm run test:e2e           # Build, then headless
npm run test:e2e:ui        # Build, then interactive UI
```

## Docker

The `Dockerfile` has 2 stages for a production build:

1. The **builder** stage installs the dependencies with `npm ci --ignore-scripts`. Then it builds
   Angular with `NODE_OPTIONS="--max-old-space-size=2048" npm run build -- --base-href $BASE_HREF`.
   The `BASE_HREF` ARG defaults to `/nexus/`. To change it, use
   `docker build --build-arg BASE_HREF=/`.
2. The **runner** stage copies the built assets to nginx:1.31-alpine with `client/nginx.conf`. That
   configuration enables gzip and supports HTML5 pushState through `try_files`. It sets
   `Cache-Control: public, max-age=31536000, immutable` for a content-hashed bundle, and
   `Cache-Control: no-cache` for `index.html`.

The access log uses the `nexus_redacted` format. It records the path without the query string, and it
does not record the `Referer`. The links in the verify-email, reset-password and confirm-email-change
mails carry a one-time token in `?token=`, and the server keeps only a hash of that token. The stock
nginx format would write the token in clear text to `docker logs`. `npm run check:nginx-log`
(`scripts/check-nginx-log-redaction.mjs`) fails when a `server` block does not use that format, or when a
`log_format` records `$request`, `$request_uri`, `$args`, `$query_string` or `$http_referer`. CI runs it
in the `Client` job, after its `--self-test`.

The `server` block sets the security headers one time: `Content-Security-Policy`, `X-Frame-Options`,
`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` and
`Strict-Transport-Security: max-age=31536000; includeSubDomains`, which is the same value that the API
sends. By default, a `location` that has its own `add_header` (for example `Cache-Control`) drops all
the inherited headers. `add_header_inherit merge` keeps them, and that directive needs nginx 1.29.3 or
later. `npm run check:nginx-headers` (`scripts/check-nginx-headers.mjs`) calculates the headers of each
`server` and `location` block with the nginx inheritance rules. It fails when a block does not have all
six headers with `always`, or when the HSTS `max-age` is less than one year. CI runs it in the `Client`
job, after its `--self-test`.

The server supplies the Angular app from the `/nexus/` base href. Each internal API URL must be an
absolute path that starts with `/`, for example `/api/v1/users`. Thus the URL resolves to the server
root and not to `/nexus/api/v1/users`.

To run the full stack, use `docker-compose.yml` in the root of the repository.

---

## Versioning

`scripts/version.mjs` makes the version string at build time, at start time and at test time. The
script does three steps:

1. It reads `version` from `client/package.json`.
2. It gets the short git hash with `git rev-parse --short HEAD`.
3. It writes `src/environments/version.ts`, which is in `.gitignore`:

```typescript
export const APP_VERSION = '0.1.0';
export const BUILD_HASH = 'abc1234';
```

`HeaderComponent` imports these values. It shows them as a `MatTooltip` on the application name in
the toolbar. The name comes from `environment.appName`.

To make a new release, run these commands in `client/`:

```bash
npm run release    # bumps client + server + mock-server package.json, writes repo CHANGELOG.md, tags commit
git push --follow-tags
```

Each commit must obey [Conventional Commits](https://www.conventionalcommits.org/). The `commit-msg`
husky hook applies this rule.

The same hook rejects a bare `@name` in a message. Such a name goes to `CHANGELOG.md` and to the
release page as a GitHub user mention, and gives credit to an unrelated account. Thus a code
identifier must have backticks, for example `` `@Authorize` ``. `scripts/at-mentions.mjs` escapes a
name that gets past the hook. It does this during the changelog generation, and again in
`npm run release:publish`.

## Tech Stack

| Technology | Version |
|------------|---------|
| Angular | 22.2.6 |
| Angular Material | 22.2.1 |
| TypeScript | 6.0.3 |
| @ngrx/signals | 22.0.1 |
| @jsverse/transloco | 8.4.0 |
| RxJS | 7.8.2 |
| Vitest | 5.0.3 |
| Playwright | 1.63.0 |
| ESLint | 10.15.0 |
| Prettier | 3.9.10 |
| Stylelint | 17.16.0 |
| commitlint | 21.2.4 |
| commit-and-tag-version | 13.2.1 |

**Supported browsers** (`.browserslistrc`): Chrome and Edge 136, Firefox 134, Safari and iOS Safari
18.4, and later versions. These are the first versions that implement ES2025 in full. The TypeScript
`lib` is ES2025, and Angular adds no polyfill for library APIs, so older browsers are not supported.
