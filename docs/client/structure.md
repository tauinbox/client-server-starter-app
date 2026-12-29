# Client structure

This page describes the source tree of the Angular client, its routes and its import path aliases.

## Component Structure

All components are standalone components. No component uses an NgModule. All components use `OnPush`
change detection, and the router loads the routes on demand. The client has no zone.js: change
detection is zoneless (the Angular default), so a change shows on screen only after a signal write,
a template event or `markForCheck`. The unit tests run zoneless too.

<!-- doc-inventory: tree root=client/src/app complete=client/src/app/features classes=client/src/app/shared -->
```
client/src/app/
├── core/                   # Header, sidenav, theme toggle, storage and
│                           # session-storage services, error interceptor, 404
│                           # page, NotificationsService (SSE).
│                           # LayoutService maps CDK Breakpoints to the
│                           # isHandset, isTablet and isWeb signals. A tablet
│                           # ends at 1280 px in each orientation.
│                           # RoleCatalogService reads GET /api/v1/roles. This
│                           # is the unpaginated role catalog for each picker
│                           # and filter. It stays out of features/admin, so
│                           # that users and admin do not depend on each other.
│                           # error-reporting/ sends the browser errors, with
│                           # the breadcrumbs of the user, to
│                           # POST /api/v1/error-tracking/client.
├── features/
│   ├── auth/               # Login, register, profile, OAuth callback,
│   │   │                   # verify-email, forgot-password, reset-password,
│   │   │                   # forbidden, linked-providers and preferences-card
│   │   │                   # (two more cards of the profile page: provider link
│   │   │                   # and unlink, and the language and density
│   │   │                   # settings), two-factor (the enrolment card on the
│   │   │                   # profile page, which also replaces the recovery
│   │   │                   # set; components/mfa-challenge holds the code step,
│   │   │                   # and the login card and the OAuth callback page
│   │   │                   # both render it, because a provider sign-in on an
│   │   │                   # enrolled account asks for a code too;
│   │   │                   # components/oauth-residence asks the country of
│   │   │                   # residence on the OAuth callback page before a
│   │   │                   # provider sign-up creates the account;
│   │   │                   # components/residence asks it once of an account
│   │   │                   # that has none (not staff), before any other
│   │   │                   # signed-in page; components/residence-card shows it
│   │   │                   # on the profile page and changes it with a step-up;
│   │   │                   # components/residence-country-field is the country
│   │   │                   # select that they and the register form share)
│   │   ├── casl/           # app-ability.ts holds AppAbility, Actions and
│   │   │                   # Subjects.
│   │   │                   # Subjects contains the generated KnownSubjects and
│   │   │                   # AnyObject.
│   │   │                   # PermissionCheck holds action, subject and an
│   │   │                   # optional instance.
│   │   ├── directives/     # RequirePermissionsDirective supplies
│   │   │                   # *appRequirePermissions="check; else fallbackTpl".
│   │   │                   # The optional else template shows a fallback view
│   │   │                   # when access is denied, for example a disabled
│   │   │                   # button with a tooltip.
│   │   ├── guards/         # authGuard, guestGuard and permissionGuard(action,
│   │   │                   # subject).
│   │   │                   # Every permission guard first calls
│   │   │                   # mfaEnrolmentRedirect(): an account that owes the
│   │   │                   # two-factor enrolment its role demands goes to
│   │   │                   # /profile, where the enrolment card is, because the
│   │   │                   # server refuses the same routes with 403
│   │   │                   # errors.auth.mfaEnrolmentRequired.
│   │   │                   # All guards use ensureAuthenticated(). If no user
│   │   │                   # was persisted, that function goes directly to
│   │   │                   # /login. It does not start a refresh, which can
│   │   │                   # only answer 401.
│   │   │                   # Each redirect returns a UrlTree. No guard uses
│   │   │                   # router.navigate() with a false result, because the
│   │   │                   # Angular CanActivate contract forbids it.
│   │   │                   # Thus a guard stays a pure function of the store.
│   │   ├── utils/          # ensureAuthenticated is the guard funnel.
│   │   │                   # safeReturnUrl keeps a post-login redirect on our
│   │   │                   # own origin.
│   │   │                   # isSameOriginUrl, loginUrlTree (the value a guard
│   │   │                   # returns), navigateToLogin (imperative, for the
│   │   │                   # logout paths in a service), and the token-refresh
│   │   │                   # predicates.
│   │   │                   # resumeOnce sends the change that a provider round
│   │   │                   # trip confirmed, one time.
│   │   ├── interceptors/   # jwtInterceptor; regionInterceptor (last: sends an
│   │   │                   # /api/ call to the API host of the region of the
│   │   │                   # request context, else of the session)
│   │   ├── services/       # AuthService owns the HTTP calls, the refresh
│   │   │                   # schedule and fetchPermissions(): Promise<void>.
│   │   │                   # OAuthIntentService holds the proof that this tab
│   │   │                   # started a provider round trip (return URL and
│   │   │                   # region), for one page load; the callback page
│   │   │                   # exchanges nothing without it.
│   │   └── store/          # AuthStore is an NgRx Signal Store. Its state holds
│   │                       # accessToken (in memory), user (in localStorage as
│   │                       # auth_user), ability: AppAbility | null and
│   │                       # mfaMandatory (the server policy, read from GET
│   │                       # /auth/permissions, never persisted). The computed
│   │                       # mustEnrolMfa() is mfaMandatory AND a profile with
│   │                       # no factor.
│   ├── feature-flags/      # Client core of the feature-flags subsystem
│   │   ├── services/       # FeatureFlagService calls
│   │   │                   # HttpClient.get('/api/v1/feature-flags').
│   │   │                   # It uses the silent-error context, thus a bootstrap
│   │   │                   # failure does not show a toast.
│   │   ├── store/          # FeatureFlagsStore is an NgRx Signal Store with {
│   │   │                   # providedIn: 'root' }.
│   │   │                   # State: { flags: Record<string, boolean>; loaded:
│   │   │                   # boolean }.
│   │   │                   # Methods: load(), reload(), clear(), and
│   │   │                   # isEnabled(key), which returns a new computed
│   │   │                   # signal on each call.
│   │   ├── guards/         # featureFlagGuard(key, redirectTo = '/forbidden')
│   │   │                   # first calls ensureAuthenticated(), thus an expired
│   │   │                   # token gets a refresh before the flag check. On a
│   │   │                   # miss it returns the redirectTo UrlTree.
│   │   ├── directives/     # HasFeatureDirective supplies
│   │   │                   # *nxsHasFeature="'flag-key'". It uses effect(). The
│   │   │                   # optional nxsHasFeatureElse input takes a
│   │   │                   # TemplateRef fallback, for example a "coming soon"
│   │   │                   # placeholder.
│   │   └── pipes/          # FeatureEnabledPipe supplies {{ 'flag-key' |
│   │                       # featureEnabled }} for an attribute binding. It
│   │                       # sets pure: false, because the value comes from the
│   │                       # store signal. The cost is one property read for
│   │                       # each check cycle.
│   ├── users/              # User list with inline filters, detail, edit, and
│   │   │                   # effective permissions (admin)
│   │   ├── services/       # UserService reads /api/v1/users. UserRoleService
│   │   │                   # assigns a role to one user, or removes it, through
│   │   │                   # /roles/assign/:userId[/:roleId].
│   │   ├── components/
│   │   │   ├── user-table/        # UserTableComponent is the shared table. It
│   │   │   │                      # has sorting and actions, and no paginator.
│   │   │   │                      # It shows on a desktop.
│   │   │   ├── user-card-list/    # UserCardListComponent is a mat-card grid
│   │   │   │                      # with an action menu for each user. It shows
│   │   │   │                      # on a handset or a tablet, through
│   │   │   │                      # LayoutService.
│   │   │   └── user-permissions/  # UserPermissionsComponent is a read-only
│   │   │                          # preview of the effective permissions. It
│   │   │                          # groups them by resource in a mat-accordion
│   │   │                          # and shows a deny indicator.
│   │   ├── store/          # UsersStore is an NgRx Signal Store at route level.
│   │   └── users.routes.ts # userRoutes: list, detail and edit with their
│   │                       # guards. /users and /admin/users use the same
│   │                       # array.
│   ├── admin/              # Admin panel: roles, resources and users
│   │   ├── admin.routes.ts # Child routes below /admin. The router loads them
│   │   │                   # on demand.
│   │   ├── components/
│   │   │   ├── admin-panel/
│   │   │   │     # AdminPanelComponent holds the outlet of the admin sections,
│   │   │   │     # which the sidenav opens (ADMIN_SECTIONS of
│   │   │   │     # features/auth/casl). If the session loses the admin
│   │   │   │     # permissions, an effect() sends the user to /forbidden.
│   │   │   │     # The effect calls the shared canAccessAdminPanel helper,
│   │   │   │     # which adminPanelGuard and the admin entry in
│   │   │   │     # SidenavStateService.navLinks also use. That helper is false
│   │   │   │     # while mustEnrolMfa() is true, so the entry point is hidden
│   │   │   │     # instead of failing.
│   │   │   │     # The effect runs only when isAuthenticated() is true, thus a
│   │   │   │     # logout does not flash the /forbidden page.
│   │   │   ├── roles/
│   │   │   │   ├── role-list/
│   │   │   │   │     # RoleListComponent is a data table with create, edit and
│   │   │   │   │     # delete actions.
│   │   │   │   ├── role-form-dialog/
│   │   │   │   │     # RoleFormDialogComponent creates and edits a role. It has
│   │   │   │   │     # a name field and a description field.
│   │   │   │   └── role-permissions-dialog/
│   │   │   │         # RolePermissionsDialogComponent is the permission matrix.
│   │   │   │         # It holds the CASL condition editors and an Allow and
│   │   │   │         # Deny toggle (effect) for each permission.
│   │   │   ├── resources/
│   │   │   │   ├── resource-list/
│   │   │   │   │     # ResourceListComponent is the Resources table.
│   │   │   │   └── resource-form-dialog/
│   │   │   │         # ResourceFormDialogComponent edits the displayName, the
│   │   │   │         # description and the offered actions of a resource.
│   │   │   │         # It offers only resource.actionNames, labelled through
│   │   │   │         # the rbacActions.<name> translations.
│   │   │   ├── feature-flags/
│   │   │   │   ├── feature-flag-list/
│   │   │   │   │     # FeatureFlagListComponent shows a mat-table on a desktop
│   │   │   │   │     # and a card list on a handset or a tablet, through
│   │   │   │   │     # LayoutService. Each row has a toggle, an
│   │   │   │   │     # edit action and a delete action. A handset also shows a
│   │   │   │   │     # mat-fab.
│   │   │   │   ├── feature-flag-form-dialog/
│   │   │   │   │     # FeatureFlagFormDialogComponent has a top form and an
│   │   │   │   │     # embedded rules editor. The top form holds key,
│   │   │   │   │     # description, an environments chip grid (options only),
│   │   │   │   │     # enabled and public. The dialog uses the Wide size on a
│   │   │   │   │     # desktop and the .app-dialog-fullscreen-mobile panel
│   │   │   │   │     # class on a handset. The flag and its rules save in one
│   │   │   │   │     # POST or PATCH; the rules go in the body only when the
│   │   │   │   │     # rule set changed. The dialog reads
│   │   │   │   │     # RoleCatalogService.getAll() once and gives the roles to
│   │   │   │   │     # each rule row and to the preview.
│   │   │   │   └── feature-flag-rule-row/
│   │   │   │         # FeatureFlagRuleRowComponent edits one rule. Each rule
│   │   │   │         # type has its own payload editor. A user rule uses a chip
│   │   │   │         # field with an autocomplete fed by
│   │   │   │         # UserService.searchCursor with a 250 ms debounce.
│   │   │   │         # A role rule uses a chip field fed by the roleOptions
│   │   │   │         # input. A percentage rule uses a discrete slider with a
│   │   │   │         # 5% step and a static value label. An attribute rule has
│   │   │   │         # field, op, value and customKey. The customKey box is an
│   │   │   │         # autocomplete over the keys that GET
│   │   │   │         # /admin/feature-flags/attribute-keys reports.
│   │   │   │         # It shows chips for op=in and a mat-datepicker for
│   │   │   │         # op=before and op=after. The value box keeps the
│   │   │   │         # primitive type of the stored value: true, false and an
│   │   │   │         # exact number stay scalars, because the evaluator
│   │   │   │         # compares with ===.
│   │   │   │         # The dialog passes the reason the server would reject the
│   │   │   │         # row, and the row shows it in .rule-error.
│   │   │   │         # The [data-effect] attribute shows the include or exclude
│   │   │   │         # effect with a colored left border. An exclude rule also
│   │   │   │         # gets a tinted background. A handset adds the .vertical
│   │   │   │         # class.
│   │   │   ├── audit-log/
│   │   │   │   └── audit-log-list.component.ts
│   │   │   │         # AuditLogListComponent lists the audit log of the pool,
│   │   │   │         # newest first: a search, an action select, a mat-table on
│   │   │   │         # a desktop (a row opens its details, actor ID and request
│   │   │   │         # ID) and a card list on a handset or a tablet.
│   │   │   ├── error-tracking/
│   │   │   │         # ErrorIssueListComponent lists the error issues of the
│   │   │   │         # pool: a search, the status, level and source selects
│   │   │   │         # and a regressions checkbox, a mat-table on a desktop
│   │   │   │         # and a card list on a handset or a tablet. The route
│   │   │   │         # opens on the unresolved errors (listUrlDefaultsGuard).
│   │   │   │         # A text field finds the issues of a request id.
│   │   │   │         # ErrorIssuePageComponent opens one issue: its facts,
│   │   │   │         # the resolve, ignore and reopen actions, a copy as
│   │   │   │         # Markdown, and the event that ?event= selects (the
│   │   │   │         # newest by default) in four tab routes: stack (the
│   │   │   │         # application frames open, the library frames folded),
│   │   │   │         # actions (the breadcrumbs, each request linked to the
│   │   │   │         # audit log), context and all events. Two buttons open
│   │   │   │         # the previous and the next event. Beside the event,
│   │   │   │         # ErrorIssueSummaryComponent shows the distribution by
│   │   │   │         # release, browser and user, and the status history.
│   │   │   └── billing/
│   │   │       └── billing-admin-list.component.ts
│   │   │             # BillingAdminListComponent shows read-only Subscriptions
│   │   │             # and Invoices tables. It uses a mat-table on a desktop
│   │   │             # and a card list on a handset or a tablet.
│   │   │             # Each list has its own
│   │   │             # store, its own cursor pagination and its own
│   │   │             # infinite-scroll sentinel. A plan with a scheduled
│   │   │             # cancel shows its last day as "Ends <date>".
│   │   │             # Each row has a cancel action
│   │   │             # (a menu with period-end and immediate, plus a
│   │   │             # confirmation; period-end only for a paid row with no
│   │   │             # scheduled cancel) and a refund action (a confirmation;
│   │   │             # only for a paid invoice with an amount above zero). A
│   │   │             # status is a mat-chip; its tone comes from
│   │   │             # statusChipTone() of billing-format.
│   │   ├── services/       # RoleService reads /api/v1/roles for role
│   │   │                   # administration only. To read the catalog, use the
│   │   │                   # core RoleCatalogService.
│   │   │                   # RbacAdminService reads /api/v1/rbac/*.
│   │   │                   # FeatureFlagsAdminService reads
│   │   │                   # /api/v1/admin/feature-flags/* and sends an
│   │   │                   # If-Match version on a PATCH.
│   │   │                   # BillingAdminService reads /api/v1/admin/billing/*:
│   │   │                   # subscriptions, invoices, cancel and refund.
│   │   │                   # AuditLogAdminService reads
│   │   │                   # /api/v1/admin/audit-logs.
│   │   │                   # ErrorTrackingAdminService reads and updates
│   │   │                   # /api/v1/admin/error-tracking/issues.
│   │   └── store/          # RolesStore (route level).
│   │                       # ResourcesStore (route level: resources, actions,
│   │                       # loading).
│   │                       # FeatureFlagsAdminStore (route level: signalStore
│   │                       # with withEntities<FeatureFlagResponse>).
│   │                       # BillingSubscriptionsStore and BillingInvoicesStore
│   │                       # (route level, one store for each list: withList,
│   │                       # plus cancel and refund).
│   │                       # AuditLogStore (route level of /admin/audit-log:
│   │                       # withList, urlKey 'audit').
│   │                       # ErrorIssuesStore (the issue list: withList,
│   │                       # urlKey 'errors'). ErrorIssueStore (one issue,
│   │                       # its shown event with the ids of its neighbors, its
│   │                       # status and its summary) and
│   │                       # ErrorEventsStore (its events: withList, urlKey
│   │                       # 'events') at the route level of
│   │                       # /admin/error-tracking/:id.
│   ├── legal/              # Legal documents for each jurisdiction (`ru` for
│   │   │                   # YooKassa and 152-FZ, `intl` for Paddle and GDPR):
│   │   │                   # terms, privacy, refund and contacts. The texts are
│   │   │                   # JSON assets in
│   │   │                   # assets/legal/<jurisdiction>/<kind>.<locale>.json,
│   │   │                   # shaped { title, updatedAt, sections: [{ heading,
│   │   │                   # paragraphs }] }.
│   │   │                   # The page renders them with text bindings only, no
│   │   │                   # innerHTML.
│   │   │                   # LEGAL_DOCUMENTS (shared constants) holds the
│   │   │                   # version and the status of each document. A draft
│   │   │                   # is on show only outside a production build
│   │   │                   # (LEGAL_DRAFTS_VISIBLE), so a production user sees
│   │   │                   # no page and no link until a version is published.
│   │   │                   # legal-documents.spec.ts keeps each file in step
│   │   │                   # with its version.
│   │   ├── components/     # LegalDocumentComponent
│   │   │                   # (/legal/:jurisdiction/:kind) and
│   │   │                   # LegalLinksComponent (the links in the app footer,
│   │   │                   # on the registration card and on the pricing page).
│   │   ├── guards/         # legalDocumentGuard (canMatch): a known document
│   │   │                   # that is on show, else the route falls through to
│   │   │                   # the not-found page.
│   │   └── services/       # LegalJurisdictionService: a signed-in user follows
│   │                       # the billing region (GET /billing/region, and each
│   │                       # region that BillingStore loads or sets); an
│   │                       # anonymous visitor follows the UI language.
│   │                       # LegalDocumentsService loads one document asset.
│   ├── notifications/      # The stored notices of the signed-in user. They do
│   │   │                   # not depend on the billing flag.
│   │   ├── components/     # NotificationsPageComponent (/notifications): the
│   │   │                   # notices, newest first, with "Mark as read" on an
│   │   │                   # unread notice. It reloads on notification_created
│   │   │                   # and reconnected$.
│   │   ├── services/       # UserNotificationsService reads
│   │   │                   # /api/v1/notifications. UnreadNoticesService holds
│   │   │                   # the count of the header bell, which shows for each
│   │   │                   # signed-in user.
│   │   └── store/          # UserNotificationsStore (withList, URL key
│   │                       # `notices`), provided by the page.
│   └── billing/            # Self-service billing: pricing, checkout return and
│       │                   # settings. The routes and the navigation entry are
│       │                   # gated on the public `billing` flag, thus they stay
│       │                   # hidden until a provider is configured.
│       ├── billing.routes.ts # Child routes below /billing, loaded on demand.
│       │                     # The parent route uses billingAvailableGuard,
│       │                     # which checks the flag and does not require
│       │                     # authentication.
│       │                     # The settings, success and cancel routes also use
│       │                     # authGuard.
│       │                     # The parent route provides BillingStore.
│       ├── components/
│       │   ├── pricing-page/      # PricingPageComponent shows the plan cards,
│       │   │                      # with Pro as the featured card. The header
│       │   │                      # holds the region control and, for an
│       │   │                      # authenticated user, the "Manage billing"
│       │   │                      # link to /billing/settings. The Choose
│       │   │                      # button starts the checkout. An anonymous
│       │   │                      # visitor goes to /login.
│       │   │                      # While the region reports a termsVersion, a
│       │   │                      # terms checkbox holds Choose, Buy and Pay
│       │   │                      # until it is checked, and each checkout and
│       │   │                      # purchase sends that version.
│       │   │                      # A subscriber sees "Change plan", which
│       │   │                      # opens /billing/settings and starts no
│       │   │                      # checkout.
│       │   │                      # An authenticated user with a non-empty
│       │   │                      # catalog also sees the one-time purchases
│       │   │                      # section, which holds the product cards and
│       │   │                      # the donation cards. The Buy and Pay buttons
│       │   │                      # put the session reference in
│       │   │                      # sessionStorage. Then the browser goes to
│       │   │                      # the provider. If the provider gives no URL
│       │   │                      # (Paddle), the app goes to
│       │   │                      # /billing/success?_ptxn=<transaction id>.
│       │   │                      # When the region's provider is not
│       │   │                      # available, a notice shows and the cards are
│       │   │                      # disabled.
│       │   ├── region-control/    # RegionControlComponent is the Auto, Russia
│       │   │                      # and International toggle of the pricing and
│       │   │                      # settings headers. It shows for an
│       │   │                      # authenticated user when GET /billing/region
│       │   │                      # lists two available providers, or one
│       │   │                      # available provider that the stored region
│       │   │                      # does not resolve to. A refused change
│       │   │                      # returns the toggle to the stored region.
│       │   ├── plan-card/         # PlanCardComponent is a presentational tier
│       │   │                      # card. A featured card has an outline
│       │   │                      # in the accent color and a "Most popular"
│       │   │                      # chip. The component emits choose.
│       │   ├── product-card/      # ProductCardComponent is the ticket card for
│       │   │                      # a one-time sku or for credits. It has a
│       │   │                      # tonal icon and shows the unlocked
│       │   │                      # entitlement and its duration. A dashed rule
│       │   │                      # divides the price from the Buy button. The
│       │   │                      # component emits buy.
│       │   ├── donation-card/     # DonationCardComponent is the form for a
│       │   │                      # product with a custom amount. It has quick
│       │   │                      # presets at 3 times and 5 times the catalog
│       │   │                      # minimum. Signal Forms validates the custom
│       │   │                      # amount against the catalog bounds. An
│       │   │                      # optional note goes to the receipt. The pay
│       │   │                      # button shows the live amount. The component
│       │   │                      # emits donate.
│       │   ├── billing-settings/  # BillingSettingsComponent shows the region
│       │   │                      # control in the header, and the current plan
│       │   │                      # and a status chip. It opens the change-plan
│       │   │                      # dialog, which stays hidden for the past_due
│       │   │                      # status and for a pending cancellation. The
│       │   │                      # cancel action opens a confirmation dialog.
│       │   │                      # For a metered plan that dialog says that
│       │   │                      # the closing period is charged. The page
│       │   │                      # also shows the credits wallet card, the
│       │   │                      # payment method with its update action (a
│       │   │                      # redirect to the provider; a Paddle change
│       │   │                      # comes back with _ptxn and opens the
│       │   │                      # Paddle.js overlay here), the usage meter
│       │   │                      # for a usage-mode subscription, and the
│       │   │                      # invoices. The invoices use cursor
│       │   │                      # pagination with infinite scroll. They show
│       │   │                      # as a table on a desktop and as cards on a
│       │   │                      # handset.
│       │   ├── credits-card/      # CreditsCardComponent is the wallet card for
│       │   │                      # prepaid credits.
│       │   │                      # It has a tonal toll icon and a display-size
│       │   │                      # unit figure. It shares the ticket
│       │   │                      # vocabulary of product-card and puts a
│       │   │                      # dashed punch line before the action. The
│       │   │                      # zero state shows "0 credits - top up" and a
│       │   │                      # Top up button to the pricing page. The
│       │   │                      # button is filled with an active plan and
│       │   │                      # outlined without one, because then the main
│       │   │                      # action of the page is "Explore plans".
│       │   │                      # The overdrawn state uses the error palette
│       │   │                      # and shows a usage-paused hint. The positive
│       │   │                      # state shows an outlined Buy credits button.
│       │   ├── change-plan-dialog/
│       │   │     # ChangePlanDialogComponent shows the subscription plans that
│       │   │     # the user can switch to, priced for the provider of the
│       │   │     # subscription. It does not offer Free or pay as you go. A
│       │   │     # live proration mini-ledger comes from /change/preview. For
│       │   │     # YooKassa the ledger splits the credit and the charge. For
│       │   │     # Paddle it shows the net value only. A negative net shows
│       │   │     # "Refund due". A trial shows a note. The dialog closes with
│       │   │     # the selected plan key, and the settings page applies it.
│       │   ├── usage-meter/       # UsageMeterComponent is the usage card for
│       │   │                      # the current period.
│       │   │                      # It shows the unit readout and a quota
│       │   │                      # gauge. The included quantity uses the
│       │   │                      # primary tone and the overage uses the error
│       │   │                      # tone. If the plan includes no units, the
│       │   │                      # gauge stays hidden.
│       │   │                      # A money mini-ledger ends with the accrued
│       │   │                      # amount.
│       │   └── checkout-return/   # CheckoutReturnComponent shows
│       │                          # /billing/success and /billing/cancel. The
│       │                          # route data supplies the mode.
│       │                          # On success it polls the subscription until
│       │                          # the status is active. If sessionStorage
│       │                          # holds a pending one-time purchase, it polls
│       │                          # the invoices for the paid one_time invoice
│       │                          # with that provider payment reference. Then
│       │                          # it shows a thank-you card.
│       │                          # The cancel mode shows a neutral state and
│       │                          # removes any pending purchase. With a _ptxn
│       │                          # query parameter the success mode first
│       │                          # opens the Paddle.js overlay of that
│       │                          # transaction: completed polls, closed goes
│       │                          # to /billing/cancel, and no client token
│       │                          # shows "Payment form unavailable".
│       ├── directives/     # HasEntitlementDirective supplies
│       │                   # *nxsHasEntitlement="'reports'". It has the same
│       │                   # surface as HasFeatureDirective, but on the
│       │                   # entitlement axis. The optional
│       │                   # nxsHasEntitlementElse TemplateRef can show an
│       │                   # upgrade prompt. The directive starts the lazy load
│       │                   # of the store. It denies access while the store is
│       │                   # not loaded. It is advisory only, because the
│       │                   # server EntitlementGuard is the boundary.
│       ├── services/       # BillingService reads /api/v1/billing/*: plans,
│       │                   # products, subscription, invoices, payment-method
│       │                   # (GET, POST, DELETE), usage, credits, entitlements,
│       │                   # checkout, purchase, subscription/change with
│       │                   # /preview, subscription/cancel, region and
│       │                   # paddle-config.
│       │                   # PaddleCheckoutService loads the Paddle.js CDN
│       │                   # script on the first use (through
│       │                   # shared/utils/external-script.utils.ts, which the
│       │                   # CAPTCHA service also uses) and opens the overlay
│       │                   # of a txn_ id.
│       │                   # CheckoutRedirectService is the only owner of the
│       │                   # navigation to a hosted checkout. It follows a
│       │                   # session URL only when the URL is https or
│       │                   # same-origin. It blocks javascript:, data: and
│       │                   # cross-origin http, and shows a translated error.
│       ├── store/          # EntitlementsStore is a root signalStore. It
│       │                   # mirrors GET /billing/entitlements: { planKey,
│       │                   # capabilities, limits, loaded }.
│       │                   # load() is lazy and starts on the first consumer,
│       │                   # not at bootstrap, because the read needs
│       │                   # authentication and most sessions never use it.
│       │                   # reload() runs on the entitlements SSE push.
│       │                   # clear() runs on login and on both logout branches.
│       │                   # has(capability) and limit(key) are computed
│       │                   # signals for each key. limit() takes the shared
│       │                   # EntitlementLimitKey union and not a free-form
│       │                   # string.
│       │                   # The first consumer of limit() is the billing
│       │                   # settings page. It shows the concurrent-device
│       │                   # allowance of the plan as limit('sessions') ??
│       │                   # MAX_CONCURRENT_SESSIONS. It reads this mirror and
│       │                   # not PlanResponse.limits, which cannot express the
│       │                   # Free fallback.
│       │                   # BillingStore is a route-level signalStore. It
│       │                   # holds plans, products, subscription,
│       │                   # paymentMethod, usage, credits and region, plus the
│       │                   # invoice collection through withCursorList. Its
│       │                   # methods are loadPricing, loadSettings, checkout,
│       │                   # purchase, refreshInvoices, loadMoreInvoices,
│       │                   # changePlan, startPaymentMethodUpdate, cancel and
│       │                   # setRegion. Each region that it holds goes to
│       │                   # LegalJurisdictionService, so the legal links
│       │                   # follow it.
│       ├── guards/         # billingAvailableGuard waits for the flag load. It
│       │                   # permits access when the `billing` flag is true. If
│       │                   # not, it goes to the home page.
│       │                   # It does not require authentication, thus the
│       │                   # pricing page is public.
│       ├── pipes/          # CatalogTextPipe is the template form of
│       │                   # catalogText (see utils/).
│       └── utils/          # catalog-text translates the name or the
│                           # description of a plan or a product by the key
│                           # billing.catalog.<plans|products>.<key>.<field>.
│                           # Without a translation it returns the database
│                           # text.
│                           # billing-format holds formatMoney (minor units to
│                           # an Intl currency), formatUnits (locale-grouped
│                           # credit units that keep the sign),
│                           # resolveDisplayProvider (a heuristic on the region
│                           # or the language), planPriceFor, productPriceFor,
│                           # parseAmountToMinor, lowestUnitPrice (the cheapest
│                           # credit-pack unit) and formatUnitPrice (a unit
│                           # price below one minor unit).
│                           # pending-purchase transfers data through
│                           # sessionStorage between the start of a purchase and
│                           # the checkout return.
└── shared/
    ├── components/
    │   ├── confirm-dialog/
    │   │     # ConfirmDialogComponent for a desktop and
    │   │     # ConfirmBottomSheetComponent for a handset
    │   ├── create-button/
    │   │     # CreateButtonComponent is the create action of a list page. It is
    │   │     # a filled button, and an extended FAB on a handset.
    │   ├── reset-filters-button/
    │   │     # ResetFiltersButtonComponent clears all filters of a list page.
    │   │     # It is in the card header and shows while a filter is active.
    │   ├── list-empty/
    │   │     # ListEmptyComponent is the empty state of every list page.
    │   │     # With active filters it shows the "nothing matches" text.
    │   │     # After a failed load it shows the failure and a retry.
    │   ├── list-skeleton/
    │   │     # ListSkeletonComponent shows shimmer rows on the first load of
    │   │     # every cursor list, one cell per column.
    │   ├── keyboard-shortcuts-help/
    │   │     # KeyboardShortcutsHelpComponent is a Material dialog. It lists
    │   │     # the active shortcuts in category groups.
    │   ├── password-strength/
    │   │     # PasswordStrengthComponent is a meter with 4 bars and an
    │   │     # aria-live label. Length carries the score and character variety
    │   │     # only shortens the way to the top, because the composition rules
    │   │     # are gone. It advises on length while the value scores low. The
    │   │     # register, profile and reset-password pages use it.
    │   ├── password-toggle/
    │   │     # PasswordToggleComponent is the reusable toggle for password
    │   │     # visibility.
    │   └── captcha-widget/
    │         # CaptchaWidgetComponent is the soft-trigger widget for Cloudflare
    │         # Turnstile. It renders only when the register, forgot-password or
    │         # resend-verification endpoint returns CAPTCHA_REQUIRED. It uses
    │         # the CaptchaService configuration and the lazy script loader.
    ├── forms/              # NxsFormFieldComponent (<nxs-form-field>) is the
    │                       # Signal Forms wrapper.
    │                       # NxsChipsAutocompleteComponent
    │                       # (<nxs-chips-autocomplete>) is a mat-chip-grid with
    │                       # a mat-autocomplete. It has a free-text mode and a
    │                       # mode with static or asynchronous option lists.
    │                       # A form binds it to a field with [formField].
    │                       # DEFAULT_ERROR_KEYS is the error registry.
    │                       # HeldRefusal keeps a server refusal on its field
    │                       # until one of the named values changes.
    │                       # NxsListFiltersComponent (<nxs-list-filters>) is
    │                       # the search and filter bar of every list page. It
    │                       # renders a search field and one select or checkbox
    │                       # per ListFilterControl, and emits the next filters:
    │                       # the search after LIST_SEARCH_DEBOUNCE_MS (350 ms),
    │                       # a control at once. A text control follows the
    │                       # search.
    │                       # This directory has no barrel. Import each module
    │                       # directly. Refer to "Import hygiene and barrels" in
    │                       # CONTRIBUTING.md.
    ├── models/             # user.types
    ├── directives/         # InfiniteScrollDirective (nxsInfiniteScroll) is the
    │                       # sentinel that each list page puts after its rows.
    │                       # It emits loadMore while hasMore is true and busy
    │                       # is false. It arms itself again after each page,
    │                       # thus a short first page still fills the viewport.
    │                       # TemplateBranch is the abstract base of the three
    │                       # gating directives: nxsRequirePermissions,
    │                       # nxsHasFeature and nxsHasEntitlement. It owns the
    │                       # then and else view-container bookkeeping. Thus
    │                       # each directive supplies only its predicate and its
    │                       # else template.
    │                       # TemplateRowOfDirective
    │                       # ([nxsTemplateRowOf]="rows()") gives let-row on an
    │                       # ng-template the item type of the list. Use it on a
    │                       # row template that ngTemplateOutlet shows, thus the
    │                       # template is type-checked.
    │                       # FieldErrorDirective ([nxsFieldError]) puts the
    │                       # error state on a matInput with no form control.
    ├── pipes/              # LocalizedDatePipe supplies {{ value |
    │                       # localizedDate: 'mediumDate' : 'UTC' }}. Use it for
    │                       # all dates, not Angular's DatePipe. It formats with
    │                       # Intl in the active LanguageService language, thus
    │                       # a language switch changes the dates at runtime. It
    │                       # is impure for this reason.
    │                       # RelativeTimePipe supplies {{ value | relativeTime
    │                       # }}, for example "3 min ago". It is impure for the
    │                       # same reason.
    ├── services/           # AdaptiveDialogService opens a confirm dialog as a
    │                       # bottom sheet on a handset and as a dialog on a
    │                       # desktop. RunningWritesService makes a page that
    │                       # the user opens again wait for an action that runs.
    ├── store/              # withList({ spec, urlKey, fallbackKey, fetcher })
    │                       # is the feature that each list store composes:
    │                       # withEntities, withCursorList, withListFilters and
    │                       # load()/loadMore(). withCursorList owns the cursor
    │                       # bookkeeping, the in-flight guards, the append of
    │                       # the next page and the stale-response guard.
    │                       # withListFilters holds filters and
    │                       # hasActiveFilters; load() sends filters() through
    │                       # listQueryParams (shared/utils/pagination.utils).
    │                       # bindListToUrl(store) keeps the filters and the
    │                       # sort of a list in the URL (<urlKey>.<param>,
    │                       # list-url-state.ts); the page calls it.
    │                       # withLoadOnce({ empty, fetcher, toState }) is the
    │                       # load(), reload(), clear() and loaded of
    │                       # FeatureFlagsStore and EntitlementsStore.
    │                       # withWorking() is the working signal of the billing
    │                       # stores. It counts the actions, thus the end of
    │                       # one action does not clear the flag of another.
    └── utils/              # css.utils.
                            # dialog.utils holds the DialogSize enum and
                            # dialogSizeConfig().
                            # http-error.utils holds parseHttpErrorMessage, the
                            # single funnel for server error text.
                            # deep-equal.utils does a structural compare of
                            # JSON-shaped values and ignores the key order.
                            # pagination.utils holds CursorPageRequest, the
                            # cursorParams() HttpParams builder and
                            # CURSOR_PAGE_SIZE.
                            # role-display.utils holds roleIcon, isAdminRole,
                            # sortRolesForDisplay and overflowRoleNames.
                            # data-region.utils holds DATA_REGION_LABEL_KEYS,
                            # the translation key of each region name.
```

## Routes

| Path | Component | Guard |
|------|-----------|-------|
| `/login` | LoginComponent | guestGuard |
| `/register` | RegisterComponent | guestGuard |
| `/profile` | ProfileComponent | authGuard |
| `/users` | UserListComponent | permissionGuard('search', 'User') |
| `/users/:id` | UserDetailComponent | permissionGuard('read', 'User') |
| `/users/:id/edit` | UserEditComponent | permissionGuard('update', 'User') |
| `/admin` | AdminPanelComponent | adminPanelGuard (search/User OR read/Role OR read/Permission OR search/FeatureFlag OR search/Billing OR search/AuditLog OR search/ErrorTracking) |
| `/admin/users` | UserListComponent | permissionGuard('search', 'User') |
| `/admin/users/:id` | UserDetailComponent | permissionGuard('read', 'User') |
| `/admin/users/:id/edit` | UserEditComponent | permissionGuard('update', 'User') |
| `/admin/users/:id/permissions` | UserPermissionsComponent | permissionGuard('read', 'User') |
| `/admin/roles` | RoleListComponent | permissionGuard('read', 'Role') |
| `/admin/resources` | ResourceListComponent | permissionGuard('read', 'Permission') |
| `/admin/feature-flags` | FeatureFlagListComponent | permissionGuard('search', 'FeatureFlag') |
| `/admin/billing` | BillingAdminListComponent | permissionGuard('search', 'Billing') |
| `/admin/audit-log` | AuditLogListComponent | permissionGuard('search', 'AuditLog') |
| `/admin/error-tracking` | ErrorIssueListComponent | permissionGuard('search', 'ErrorTracking') + listUrlDefaultsGuard |
| `/admin/error-tracking/:id/(stack\|actions\|context\|events)` | ErrorIssuePageComponent with one tab child | permissionGuard('search', 'ErrorTracking') |
| `/notifications` | NotificationsPageComponent (opened by the bell of the header) | authGuard |
| `/billing` | redirect to `/billing/plans` | billingAvailableGuard |
| `/billing/plans` | PricingPageComponent | billingAvailableGuard (public: anonymous pricing) |
| `/billing/settings` | BillingSettingsComponent | billingAvailableGuard + authGuard |
| `/billing/success` | CheckoutReturnComponent | billingAvailableGuard + authGuard |
| `/billing/cancel` | CheckoutReturnComponent | billingAvailableGuard + authGuard |
| `/verify-email` | MailedTokenComponent (`data.action: verifyEmail`) | - |
| `/confirm-email-change` | MailedTokenComponent (`data.action: confirmEmailChange`) | - |
| `/forgot-password` | ForgotPasswordComponent | guestGuard |
| `/reset-password` | ResetPasswordComponent | guestGuard |
| `/oauth/callback` | OAuthCallbackComponent | - |
| `/residence` | ResidenceComponent | residenceGuard (signed in; an account with a country goes on to its `returnUrl`). `ensureAuthenticated`, which every guard of a signed-in page calls, sends an account with `residenceCountry: null` here first. Staff is not sent here: `AuthStore.mustDeclareResidence` is false when the ability grants one of `ADMIN_PANEL_CHECKS` (`client/src/app/features/auth/casl/admin-panel-checks.ts`), the list that `canAccessAdminPanel` reads too |
| `/legal/:jurisdiction/:kind` | LegalDocumentComponent | legalDocumentGuard (canMatch; public; a draft only outside a production build) |
| `/forbidden` | ForbiddenComponent | - |
| `/**` | PageNotFoundComponent | - |

Every row that names `permissionGuard` or `adminPanelGuard` also carries
the two-factor gate: while `MFA_REQUIRED_FOR_ADMINS` is on and the account holds a super role with
no enrolment, the guard answers with a redirect to `/profile` instead of the route.

## Path Aliases

| Alias | Path |
|-------|------|
| `@core/*` | `client/src/app/core/*` |
| `@features/*` | `client/src/app/features/*` |
| `@shared/*` | `client/src/app/shared/*` |
| `@environments/*` | `client/src/environments/*` |
| `@app/shared/*` | `shared/src/*` (the shared types and constants of all 3 workspaces) |
