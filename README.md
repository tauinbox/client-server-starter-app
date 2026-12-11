# Fullstack Starter App

> [!IMPORTANT]
> **[Documentation site](https://tauinbox.github.io/client-server-starter-app/)** ·
> **[System design](https://tauinbox.github.io/client-server-starter-app/architecture/)**
>
> The documentation site is built from `docs/`. Its system design section has the interactive
> architecture views: the landscape, the containers, the server modules with their entities, and
> each data region with its pool. CI publishes the site on each change of `docs/` or of the model
> in `master`.

A full-stack TypeScript SaaS platform that is deployed to production. It has an **Angular 22**
client and a **NestJS 12** server, and it uses PostgreSQL through TypeORM and Redis. It has
authentication with OAuth and two-factor sign-in, role- and attribute-based access control,
subscription billing (YooKassa, Paddle) with credits and webhooks, feature flags, an audit log,
real-time notifications over SSE, and data residency by region: each region keeps the personal data
of its users in its own database (today Russia and an international region). In code, a region is a
member of the `DataRegion` union and an entry of `REGIONS`
(`shared/src/constants/data-region.constants.ts`); step 1 of "Start a new region" in
[Data-region cells](#data-region-cells) lists the other places that a new region needs, and the
steps after it open the region. Each change passes the CI jobs of `.github/workflows/ci.yml` before
it goes into `master`.

## Tech Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Frontend | Angular | 22.2.6 |
| UI Library | Angular Material + CDK | 22.2.1 |
| Backend | NestJS | 12.1.2 |
| Database | PostgreSQL (TypeORM) | 1.1.4 |
| Language | TypeScript | 6.0.3 |
| Auth | JWT + HttpOnly-cookie refresh tokens + OAuth (Passport) | - |
| Client Tests | Vitest (unit), Playwright (e2e) | 5.0.3 / 1.63.0 |
| Server Tests | Jest (unit + e2e) | 30.5.2 |

## Features

### Authentication

- Registration and login with an email address and a password.
- **Account lockout.** 5 sequential failed logins lock the account for 15 minutes. The answer is HTTP
  423 with a countdown, and it carries the standard `Retry-After` header. The server tests the lock
  after it verifies the password, thus a wrong password always answers the generic 401 and only the
  owner of the password sees the countdown. The counter starts again when the window ends. A
  completed password reset clears the lock. An administrator can also unlock the account from the
  user-edit page.
- **Email verification.** A new registration requires email verification before the first login, and
  a login before that answers HTTP 403. A resend-verification endpoint is available.
- **Two-factor authentication.** TOTP, optional for every account and forced on none. The profile
  page shows a QR code and a manual key, and the factor stays off until a code from the
  authenticator proves the setup worked. Enrolment answers with ten single-use recovery codes,
  stored as hashes and readable exactly once. The card can replace that set at any time, which is
  what an account that spent all ten needs; the replacement retires every earlier code. A code from the authenticator is single use
  as well: the account records the time step of the code it spent, and any code at or below
  that step is refused, so an observed code cannot be replayed inside its window. After that a correct password no longer signs the
  account in: it returns a 300 second `mfa_pending` token, which the bearer strategy refuses, and
  only a code or a recovery code turns it into a session. Wrong codes are counted against the
  account, not against the caller: five of them shut the code step for 15 minutes, which is the same
  budget the password gets, while the recovery code stays accepted so the owner always keeps a way
  back in. An owner who lost the recovery codes as well is reset by an administrator, who proves
  their identity outside the system and then confirms with their own factor on the user edit page
  (`POST /users/:id/mfa/reset`). The reset ends every session of the account. The shared secret is encrypted at rest
  with `MFA_ENCRYPTION_KEY`; while that key is empty, enrolment answers HTTP 501 and every other
  path is unchanged. An account created through a provider holds no password, so the card takes it
  through a round trip at that provider and picks the enrolment up on the return, and it turns the
  factor off with a code from the authenticator instead of a password. `MFA_REQUIRED_FOR_ADMINS=true`
  makes the factor mandatory for an account that holds a super role: it still signs in and still
  reaches its profile, but every route behind an authorization check answers 403 until the enrolment
  is complete.

  An OAuth user becomes verified only when the provider asserts `email_verified=true` for that same
  address. Google does this; Facebook and VK never do. The rule applies at the creation of the
  account and at each later login. If the provider does not assert it, the server sends a
  verification email. The flag then stays false until the user opens the link, and until then the
  provider sign-in is refused as the password sign-in is: the callback redirects to
  `/login?oauth_error=email_not_verified`, and `POST /auth/oauth/signup` creates the account but
  answers 403 `errors.auth.emailNotVerified` with no session.

  An administrator email change through `PATCH /api/v1/users/:id` sets `isEmailVerified` to false. It
  makes a new hashed verification token and sends a new verification email. The server enforces the
  uniqueness of the address. A conflict answers HTTP 409 with
  `errorKey: errors.users.emailExists`. A real move also writes a
  `USER_EMAIL_CHANGE_COMPLETE` audit row with
  `details: { oldEmail, newEmail, source: 'admin' }`, because the `USER_UPDATE` row of the same
  request records field names only. The server does not mail the previous address on this path. The
  path recovers an account whose address an attacker holds, thus a notice would warn that attacker,
  and the audit row is the only record of the move.
- **Self-service email change.** A user can change their own email address from `/profile`. The flow
  has two steps and confirms at the new address.

  `POST /api/v1/auth/profile/email/initiate` needs authentication and the `update:Profile` grant,
  as `PATCH /api/v1/auth/profile` does. It has a throttle of 3 calls each
  hour. It requires a step-up: the current password, a code from the authenticator, or a provider
  proof for an account that has OAuth only and no authenticator. It stores a
  hashed token on the user row for 1 hour. Then it sends a confirmation link to the new address. It
  also sends an alert with no link to the old address, and it masks the new address there.

  `POST /api/v1/auth/profile/email/confirm` applies the change inside a transaction. It checks the
  uniqueness again for the race window. It revokes each refresh token, and it notifies the old
  address. It refuses an account that is not active, with the same body as an unknown token. A
  deactivation also cancels a change that is in progress.

  A partial unique index on `LOWER(pending_email)` keeps the set of `{email}` and `{pendingEmail}`
  globally unique. The dual-email checks in `register`, `users.update`, `users.create` and the
  OAuth sign-up do the same.

  On the client, one Save action carries the whole form. If the user confirms an address change, the
  client sends the initiate request and the `PATCH /api/v1/auth/profile` request in sequence. The
  initiate request goes first, because a password update makes a new hash of the credential that the
  initiate request verifies.

  `mock-server/` mirrors the new endpoints. It uses the same response shapes and the same
  enumeration-safe behavior.
- **Password reset.** The forgot-password flow sends a reset link, and the token expires in 30
  minutes. The reset invalidates each active session, clears an active lockout, and marks the address
  verified. The system mails the token only to that address, thus the redemption of the token proves
  control of the mailbox. Thus an account that OAuth created recovers in one step, and the server does
  not answer 403.
- **Notification of a credential change.** The owner of the account gets a message after a
  self-service password change, an administrator password change, a completed password reset, and a
  link or an unlink of a sign-in provider. The message names what changed, the UTC time and the IP
  address, and it tells the reader what to do if the change was not theirs. It has no action link,
  because the mailbox can be under the control of the attacker. Delivery is best effort: a mail
  failure is logged and the operation stays successful.
- **A CAPTCHA soft trigger on register, forgot-password and resend-verification.** These are the
  three unauthenticated routes that mail an address that the caller names. The server activates the Cloudflare
  Turnstile challenge only when `X-RateLimit-Remaining` is 1 or less for the IP of the caller. Thus a
  legitimate user usually does not see it.

  The CAPTCHA is **disabled by default** (`CAPTCHA_PROVIDER` is empty). Each cell selects one vendor
  with that variable; Cloudflare Turnstile is the only one now. To activate it in production you need a free Cloudflare
  account. The included test keys give no protection against abuse in production. Use them for local
  development and for CI only. The deploy steps are in
  [`server/README.md`, "Enabling CAPTCHA in production"](server/README.md#enabling-captcha-in-production).

  The client reads the public site key from `GET /api/v1/auth/captcha-config`. It loads the Turnstile
  script only when the script is necessary.

  The server bounds each `siteverify` call at 2.5 s, and it fails closed. Thus a Cloudflare endpoint
  that does not answer refuses the caller quickly, and it does not hold a request handler open.
- **OAuth2 login with Google, Facebook and VK.** The server never links a provider to an existing
  local account automatically, because that prevents an account takeover. The user must log in with
  their password and then link the provider from their profile.

  For an email address with no account, the server makes an OAuth-only user.

  A failed callback returns the browser to `/login?oauth_error=auth_failed`. It does not leave the
  browser on an API error page. An expired state cookie and a failed code exchange are two such
  failures.

  The server separates a declined consent screen from a true failure. A declined screen gives
  `oauth_error=oauth_cancelled` and its own message.

  A canceled **link** attempt and a failed link attempt return to `/profile`, which is where the
  attempt started. They do not leave an authenticated user on the login page.

  A canceled or failed **step-up** attempt does the same, and gives `oauth_error=reauth_failed` so
  the profile page can say that nothing was changed.

  The callback page finishes only a round trip that this browser tab started with a click on a
  provider button. A provider that already has consent returns with no screen, so without this rule
  any page could send a browser through the provider and sign its owner in with no action from them.

  A provider proves one credential. An account that carries a second factor is therefore not signed
  in by the round trip: the callback page asks for a code, exactly as the login card does after a
  correct password, and no session exists until the code is accepted. The application never reads
  `amr` or `acr` from a provider, so it cannot know whether a second factor was presented there.
- **The configuration gates the provider buttons automatically.** Each provider is a public feature
  flag: `oauth-google`, `oauth-facebook` or `oauth-vk`. Each flag has an attribute rule on a signal
  that the server registers from the environment. The signal is `oauth<Provider>Configured`, and it is
  true when `*_CLIENT_ID` has a value.

  A button appears only when the provider is configured **and** its flag is enabled. The flag is the
  manual override. The login page hides the full OAuth block when no provider qualifies. The
  "connected accounts" card in the profile hides a provider that is neither configured nor already
  linked. An administrator changes the flags at `/admin/feature-flags`.
- A JWT access token lives 1 h and stays in memory only. An opaque refresh token lives 7 days. The
  browser keeps it as an HttpOnly cookie with `SameSite=Strict`, thus JavaScript can never read it.
- One session lives 30 days at most. A refresh keeps the session and writes a new 7-day expiry, thus
  the refresh window alone never ends a device that refreshes on schedule. `SESSION_ABSOLUTE_MAX_MS`
  is that upper bound, and the person signs in again when a session reaches it.
- The app restores the session after a page reload. `provideAppInitializer` runs `restoreSession`,
  which does a cookie refresh and then the post-login routine before the route guards run.
- The client refreshes the token automatically 60 seconds before the expiry. It discards a response
  that arrives after the teardown of the session, and it does not restore the session.

  The refresh window lives in `shared/`. The server sets the floor of `JWT_EXPIRATION` at two times
  that window. Thus the server rejects a token lifetime that the client cannot schedule against, and
  it does this at boot instead of turning each open tab into a refresh loop.
- The JWT interceptor handles a 401 and retries the request.
- **A reactive permission refresh on a 403.** `errorInterceptor` finds a 403 in the middle of a
  session. It reads `/api/v1/auth/permissions` again silently, updates `AuthStore.ability`, and
  retries the request. `RequirePermissionsDirective` reacts through an Angular `effect()` and needs no
  page reload.
- **Real-time notifications through SSE.** `GET /api/v1/notifications/stream` is JWT-protected. It
  pushes three event types:
  - `session_invalidated` forces a logout and keeps the current page as the return URL. It is the
    last frame of a stream whose session has ended: each heartbeat (30 s) checks the session, and
    the server then ends the stream. This is the one source of the event, so an administrator
    password change, a user delete and a role change reach the client the same way.
  - `permissions_updated` starts a silent permissions read. The server sends it when the permission
    set or the row of a role changes. It goes to each connected holder of that role. A change of
    a resource (its labels, the actions that it offers, or the restore of an orphaned resource)
    sends it to every connected user. Each push comes from the settings change log, so a change
    that a seeder or a direct SQL write makes is pushed too, within 5 s. The client first waits a
    random 0 to 5 s, thus the holders do not all read their permissions at the same moment.
  - `user_crud_events` keeps the administrator user list current after a create, update, delete
    or restore, with no reload of the loaded pages. An update or a restore of a loaded row reads
    that user with `GET /users/:id` and replaces the row. A delete removes a loaded row, and a
    create shows the banner "The user list has changed." with a Refresh action. An event for a
    row that is not loaded changes nothing. This includes a self-registration, a provider sign-up, a role assign or remove, an
    own name change and a confirmed email change. The server sends it only to a connected client
    whose current abilities permit `users:search` on the changed user. Thus an ordinary user
    never sees these events, and a grant with a condition sees only the users that its list shows.
  - `user_list_stale` shows the same banner after a role create, change or delete, which can change
    the role chip of every holder or the role filter. It names no user and goes to each client that may search users.
    A reopened stream shows the same banner, because an event sent while the stream was down is
    lost.

  The client uses `HttpClient` with `observe: 'events'`, thus the existing JWT interceptor attaches
  the Bearer token. `NotificationsService` connects at login and disconnects at logout, and it
  reconnects with exponential backoff and jitter. After a reconnect it reloads the feature flags, the
  permissions and the entitlements, because the server keeps no event history. It also recycles the
  connection each 4 h to 8 h, with jitter.
  Angular keeps the transport buffers for the life of a request, thus the recycle stops unbounded
  growth on a tab that stays open.
- **Role-Based Access Control (RBAC).** The resources and the actions are dynamic, and
  `@RegisterResource` discovers them automatically. The `isSuper` flag on a role replaces a hardcoded
  administrator bypass.

  On the server, `@Authorize(['action', 'Subject'])` takes a typed tuple. On the client there are
  `permissionGuard(action, subject)`, `AuthStore.hasPermissions({ action, subject, instance? })` and
  the `*appRequirePermissions="{ action, subject, instance? }"` directive. The `/api/v1/rbac/`
  endpoints manage the resources and the actions.

  `PermissionsGuard` attaches the `AppAbility` object to the request. A downstream instance-level
  check reads it with `@CurrentAbility()`. A script generates the valid CASL subject names from the
  `@RegisterResource` decorators into `shared/src/generated/casl-subjects.ts`.
- `GET /api/v1/auth/permissions` returns the packed CASL rules. The client hydrates them into
  `AppAbility` at bootstrap, before the route activation.
- The profile page manages the OAuth accounts. A user can link a provider and unlink a provider.
  Each direction is a credential change, so each one asks for a fresh factor first: the current
  password, a code from the authenticator, or a provider round trip for an account that holds
  neither.
- Cron jobs on the server clean up the tokens.
- **Audit logging.** The server records a security-sensitive operation in the `audit_logs` table.
  Examples are a login, a registration, a password change, user and role management, and an OAuth
  event. A nightly cleanup removes an entry that is older than `AUDIT_LOG_RETENTION_DAYS` days. The
  default is 90.
- **Feature flags.** This subsystem hides functionality that is in development. It also rolls
  functionality out progressively to a specific user, a role, a percentage, an attribute or an
  environment.

  `GET /api/v1/feature-flags` evaluates the flag set for the caller. An authenticated caller gets each
  flag that resolves true, plus each `public` flag. The server omits a disabled non-public flag. An
  anonymous caller gets the `public: true` flags only.

  The administrator CRUD is at `/api/v1/admin/feature-flags`. It uses optimistic locking through the
  `ETag` and `If-Match` headers (RFC 9110): a stale version answers 412.

  An attribute rule can reference a `custom` key. The set of valid keys is not a constant: a module
  registers its keys in `onModuleInit`, thus the set is a property of the deployment.
  `GET /api/v1/admin/feature-flags/attribute-keys` reports it, and the rule editor offers it as an
  autocomplete. The editor also blocks a save that names an unregistered key, thus the administrator
  does not learn the valid set from a 422 after the flag itself was written.

  An anonymous user goes into a bucket by the `nxs_anon_id` cookie. `GET /feature-flags` sets it
  only when a live public flag has a percentage rule, because nothing else reads it. Thus a 10 %
  rollout of a public flag converges on the same 10 % of anonymous browsers across reloads, and a
  visitor gets no long-lived identifier while no such flag exists. A percentage rule with
  `bucketBy: 'device'` hashes the same cookie for a signed-in user, so a guest keeps the bucket
  across sign-in on that browser. The default, `user`, hashes the user id.

  `FeatureFlagChangedListener` invalidates the cache on each change. It also coalesces the SSE
  broadcast of `{ type: 'feature_flags_updated' }`, thus a burst of changes causes one client
  refetch. Each client waits a random 0 to 5 s before it refetches, thus the refetches of all
  connected clients do not start at the same time. The flag-list reload behind those refetches is
  single-flight.

  The server does not cache an evaluated result. Each check evaluates the cached flag list against the
  user as the database holds it now, thus a change of email or roles applies on the next check.

  The `environments` of a flag are restricted to the names that the server can run as, and the server
  normalizes them on a write. The `value` of an `attribute` rule must have a shape that its operator
  can compare. Without these two rules, the system stores a rule that looks active but can never
  match.

  `AttributeRegistryService` is the extensibility seam. Another module calls
  `registerAttribute('tenantId', resolver)` from `onModuleInit`. Thus it gives a tenant, an
  organization, a region or a subscription-tier attribute to the evaluator. The registered set
  reaches the administrator through `GET /api/v1/admin/feature-flags/attribute-keys`, thus a newly
  registered key shows in the rule editor with no client change.

  `@RequireFeature('key')` with `FeatureFlagGuard` is a convenience decorator that hides a route
  completely. It returns HTTP 404 against enumeration. RBAC stays the true authorization gate.

  The Angular client mirrors the surface. `FeatureFlagsStore` uses NgRx Signals. It loads at bootstrap
  on the authenticated path and on the rehydration path. It also does a non-blocking load for an
  anonymous visitor, thus a public flag can gate a preview on the landing page. The other pieces are
  `featureFlagGuard(key, redirectTo?)` for a route gate, the `*nxsHasFeature="'key'"` structural
  directive with an optional `nxsHasFeatureElse` template, and the `{{ 'key' | featureEnabled }}` pipe
  for an attribute binding.

  An SSE event starts `reload()`, thus an administrator toggle reaches a connected client with no
  refresh. `permissionsUpdated$` also starts `reload()`, thus a role-bound flag stays correct after a
  role change.

### Admin Panel

- **Role management.** The sections of `/admin` (users, roles, resources, feature flags,
  subscriptions) are pages under "Admin panel" in the sidenav. The role list has create, edit and
  delete dialogs.
  `RolePermissionsDialogComponent` assigns the permissions to a role with optional CASL conditions:
  ownership, fieldMatch, userAttr and custom.
- **Resource management.** The resources section is at `/admin/resources` and needs
  `read:Permission`. The Resources table edits the display name, the description and the offered
  actions of each resource (`allowedActionNames`). An admin can offer fewer actions than the code
  checks, but never an action that the code does not check: the server answers 422
  `errors.resources.actionNotDeclared`.
- **Actions come from the code.** Each `@RegisterResource` declares the actions that its `@Authorize`
  decorators check (`actions`) and the actions whose checks read the record (`conditionalActions`).
  The startup sync writes both lists to the resource row and creates a missing action row. No admin
  creates, renames or deletes an action. The permission matrix shows each action through the client
  translation `rbacActions.<name>`. `npm run check:permissions` fails when a declared list, a check in
  the server, the client or the mock server, or a translation drifts apart.
- **Billing console.** The "Subscriptions" section of the admin menu is at `/admin/billing`. It needs `search:Billing`, and the
  public `billing` flag hides it. A cancel needs `update:Billing` and a refund needs
  `refund:Billing`, so a role can cancel subscriptions without the right to return money. It shows read-only tables of the subscriptions and the invoices of
  each customer, as a table on a desktop and as cards on a handset.

  It has the two M1 mutations. The first cancels a subscription, at the end of the period or
  immediately, through a confirmation dialog. If the subscription is no longer open, the server
  answers with a conflict and does not cancel it a second time. A period-end cancel is offered only
  for a paid row with no scheduled cancel; the server refuses a repeat with a conflict. The second
  refunds a paid invoice. It is offered only for a paid invoice with an amount above zero; the server
  refuses a paid invoice with nothing left as not refundable.

  Each list is cursor-paginated behind an infinite scroll, and each has its own store. Thus the page
  never reads a whole table. The console has full EN and RU translations.
- **CASL condition editors.** The permissions dialog supports the four condition types. `ownership`
  is a checkbox. `fieldMatch` and `userAttr` are JSON editors. `custom` is a visual condition builder
  with a field, operator and value form, nested `$or` and `$and` groups, a JSON preview, and a toggle
  to raw JSON.

  The `ownership`, `fieldMatch` and `userAttr` editors validate the shape of the condition inline. They
  use the shared finders of `permission-condition-shape.ts`, which are the rules that the server DTO
  applies. Thus a malformed condition blocks the save with a translated error and needs no 422 round
  trip. An example of a malformed condition is a `fieldMatch` value that is not a non-empty array.
- **Operator-safe `custom` conditions.** The `custom` branch runs `validateMongoQueryKeys()` on the
  parsed JSON from the user before any merge. That is the same allow-list that
  `PermissionConditionDto` applies on a write.

  Three inputs veto the whole permission: a `__proto__`, `constructor` or `prototype` key; a
  `$`-operator outside `ALLOWED_MONGO_OPERATORS`, such as `$where`, `$regex`, `$exists` or a typo; and
  a `$in` or `$nin` whose value is not an array of JSON scalars.

  The runtime layer uses the allow-list of the write layer. Thus a stored row cannot mean one thing to
  CASL and a different thing to the SQL list-filter translator. That translator cannot reproduce those
  operators. It also cannot bind anything except a scalar into `IN (:...p)`. For that reason the
  element rule of `fieldMatch` now also applies to raw `custom` JSON.
- **Condition translation.** `resolveConditions()` in
  `shared/src/utils/resolve-conditions.ts` translates each branch of `PermissionCondition`
  to a MongoQuery. The branches are ownership, fieldMatch, userAttr and custom. The function merges
  them in that fixed order, and a later branch wins. The `ownership.userField` key is protected: a
  collision on it vetoes the permission. To add a new condition type, add a branch to
  `resolveConditions()` and extend `PermissionCondition` in `shared/src/types/role.types.ts`.
- **Fail-closed condition resolution.** A condition that the system cannot honor as it is authored
  vetoes the whole permission. It never degrades into a wider grant.

  These inputs veto the permission: a malformed branch shape, an unknown `userAttr` attribute, invalid
  or non-object `custom` JSON, a `custom` operator outside `ALLOWED_MONGO_OPERATORS`, and a
  restriction branch that resolves to an empty query. A malformed branch shape is a `fieldMatch` value
  that is not an array or that is an empty array, a `userAttr` attribute that is not a string, an
  `ownership.userField` that is empty or not a string, a prototype-pollution key, or a `$`-prefixed
  key or attribute name.

  A condition that is not an object vetoes the permission too. The permission-write routes refuse
  one with a 422, but a row written before that check can hold an array. A deny in any entry of such
  an array makes the whole row a deny.

  The system never registers a partial resolution. A drop of the malformed part alone widens the
  intended restriction silently.

  A vetoed `deny` registers as an unconditional `cannot()`. Thus a broken deny rule never disappears
  silently. Only a condition object with no branch (a bare `effect`) registers unconditionally.
- **A delegated grant cannot widen the condition of the caller.** An administrator can hold a
  permission under a condition, for example `update:User` restricted to themselves. That administrator
  can give the permission to a role under an equal condition or a stricter condition. They cannot give
  it under a broader condition.

  The server compares the two as resolved queries. It rejects anything that is not provably narrower
  with a 403 and `errors.roles.conditionBroaderThanCaller`. Thus a delegated administrator cannot make
  a role with a wider condition and give that role to themselves. A super role is not affected.
- **The server rejects an identity-bound condition on a `create` grant.** `ownership` and `userAttr`
  both resolve to the id of the acting user. A record that does not exist yet can never carry that id.
  Thus one of these conditions on a `create` permission denies each create instead of restricting it.

  `RoleService` rejects such a grant with a 422 and `errors.roles.conditionNotApplicable`. It does this
  on the two permission-write routes, `PUT /roles/:id/permissions` and `POST /roles/:id/permissions`,
  for each caller and for a super role. The mock server mirrors the rule.

  `fieldMatch` and `custom` stay usable on `create`. The instance-level check on `POST /users` and
  `POST /roles` evaluates them against the submitted payload.
- **A condition names only the fields of its subject.** `CONDITION_FIELDS` in
  `shared/src/constants/permission.constants.ts` lists the record fields that a condition on each
  subject can use. No condition can read a column that no response sends, such as the password hash.
  A deny on a misspelt field cannot silently deny nothing. A write with another field gets a 422 with
  `errors.roles.conditionFieldUnknown`, for a super role too. A stored row with such a field fails
  closed: the allow grants nothing, and the deny denies everything. The permissions dialog shows the
  allowed fields, and the mock server mirrors the rule.
- **A condition only where a check reads the record.** CASL answers a route check on a subject type
  from the rule alone, so a conditional allow passes it as a full grant and a conditional deny stops
  nothing. A grant can carry a restriction (`ownership`, `fieldMatch`, `userAttr`, `custom`) only on an
  action that its resource lists in `conditionalActions`; elsewhere the write answers 422
  `errors.roles.conditionNotSupported`. An allow on an action that the resource does not offer answers
  422 `errors.roles.actionNotGrantable`. A stored row that breaks either rule fails closed: an allow
  grants nothing and a deny denies the whole action. `npm run check:grant-scope` lists such rows.
- **Condition shape validation at the input.** `PermissionConditionDto` enforces the inner shape of
  `ownership`, `fieldMatch` and `userAttr`. It uses the shared finders in
  `shared/src/utils/permission-condition-shape.ts`, which the client editors and the mock server also
  use.

  Thus the server rejects a partly malformed condition with a 422 at authoring time. It does not
  register a wider rule silently. An example is `{"status": ["active"], "dept": "sales"}`, where the
  author forgot the array brackets.

  A key that starts with `$` is rejected in the same way in the three branches. Such a key lands in
  the field position of the resolved MongoQuery, and the engine reads it as an operator. An allow
  grant then gives nothing, and a deny rule then stops denying.

### CASL Permission Conditions

The project uses [CASL](https://casl.js.org) (`@casl/ability` v7) with `MongoAbility`. That variant
evaluates a condition with the **MongoDB query syntax**, which has operators such as `$in`, `$lt` and
`$or`. This is a pure in-memory evaluation engine, through `@ucast/mongo2js` inside CASL v7. **No
MongoDB database is involved.**

#### How conditions work

Each permission on a role can have an optional `conditions` object. The database keeps it as JSONB in
`role_permissions.conditions`.

When the server builds the CASL ability of a user, it translates each condition into a MongoDB-style
query. CASL then evaluates that query against an entity instance at run time.

```
Without conditions:     can('update', 'User')                         -> allows updating ANY user
With conditions:        can('update', 'User', { id: currentUserId })  -> allows updating ONLY own record
```

The client reads the packed CASL rules from `GET /api/v1/auth/permissions`. It unpacks them into
`AppAbility` and evaluates the same conditions locally. Thus a UI element, such as an Edit button or a
Delete button, appears exactly when the server permits the operation.

#### Condition types

The type definition is in `shared/src/types/role.types.ts`:

```typescript
type PermissionCondition = {
  effect?: 'allow' | 'deny';                // default 'allow'
  ownership?: { userField: string };
  fieldMatch?: Record<string, unknown[]>;
  userAttr?: Record<string, unknown>;
  custom?: string;  // JSON-stringified MongoDB query
};
```

You can combine the four condition types on one permission. The system merges them into one query
with an implicit AND. The separate `effect` flag says whether the rule becomes a CASL `can()` (allow)
or a CASL `cannot()` (deny). Refer to "Deny rules" below.

---

**Type 1: `ownership`.** It restricts access to the records that the current user owns.

It sets `query[userField] = userId`, where `userId` is the id of the authenticated user.

| Admin UI | JSON stored |  Generated CASL rule |
|----------|-------------|---------------------|
| Checkbox with a field-name input (default: `"id"`) | `{ "ownership": { "userField": "id" } }` | `can('update', 'User', { id: '<userId>' })` |

Examples:

| Scenario | userField | Effect |
|----------|-----------|--------|
| A user edits their own profile | `"id"` | `User.id` must be equal to the id of the current user |
| An author edits their own posts | `"authorId"` | `Post.authorId` must be equal |
| A manager sees their own team | `"managerId"` | `Team.managerId` must be equal |

---

**Type 2: `fieldMatch`.** It restricts access by the values of a field. It is an allowlist.

The system translates each field to a `$in` operator: `query[field] = { $in: values }`.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea | `{ "fieldMatch": { "status": ["active", "pending"] } }` | `can('read', 'Order', { status: { $in: ['active', 'pending'] } })` |

Examples:

| Scenario | Configuration | Effect |
|----------|--------------|--------|
| Support sees the active users only | `{ "isActive": [true] }` | Can read a user only when `isActive === true` |
| An editor manages draft and review posts | `{ "status": ["draft", "review"] }` | Cannot touch a published post |
| A regional manager | `{ "region": ["EU", "NA"] }` | Access is limited to the EU and NA records |

---

**Type 3: `userAttr`.** It maps a field of a record to an attribute of the user.

It resolves the attribute name from a user context object: `query[field] = userContext[attrName]`.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea | `{ "userAttr": { "createdBy": "id" } }` | `can('update', 'User', { createdBy: '<userId>' })` |

The user context currently has one attribute: `{ id: userId }`. To add more, for example
`departmentId` or `tenantId`, extend the `userContext` object in `resolveConditions()`
(`shared/src/utils/resolve-conditions.ts`).

The difference from `ownership`: `ownership` always maps to `userId`. `userAttr` maps to any attribute
of the user. When the user context has more attributes, this becomes the most flexible built-in type.

---

**Type 4: `custom`.** It is a raw MongoDB query for a complex condition.

The value is a **JSON string**, that is a MongoDB query in string form. The system parses it and
merges it into the condition query key by key.

| Admin UI | JSON stored | Generated CASL rule |
|----------|-------------|---------------------|
| JSON textarea with validation | `{ "custom": "{\"price\":{\"$lt\":100}}" }` | `can('update', 'Product', { price: { $lt: 100 } })` |

**Supported MongoDB operators.** These are the only operators that a `custom` condition accepts. The
set is intentionally small. It holds only the operators that the SQL list-filter on the server can
reproduce exactly. Refer to the note below. Thus a condition behaves the same against one record and
as a filter on a list.

| Operator | Meaning | Example |
|----------|---------|---------|
| `$eq` | Equals | `{ "status": { "$eq": "active" } }` or `{ "status": "active" }` |
| `$ne` | Not equals | `{ "status": { "$ne": "archived" } }` |
| `$lt` | Less than | `{ "price": { "$lt": 100 } }` |
| `$lte` | Less than or equal | `{ "price": { "$lte": 100 } }` |
| `$gt` | Greater than | `{ "quantity": { "$gt": 0 } }` |
| `$gte` | Greater than or equal | `{ "rating": { "$gte": 4 } }` |
| `$in` | In array | `{ "status": { "$in": ["active", "pending"] } }` |
| `$nin` | Not in array | `{ "role": { "$nin": ["admin", "super"] } }` |

**Logical operators.** They combine two or more conditions:

| Operator | Meaning | Example |
|----------|---------|---------|
| `$and` | All must match | `{ "$and": [{ "price": { "$lt": 100 } }, { "status": "active" }] }` |
| `$or` | Any must match | `{ "$or": [{ "status": "draft" }, { "status": "review" }] }` |
| `$nor` | None must match | `{ "$nor": [{ "status": "archived" }, { "status": "deleted" }] }` |
| `$not` | Negation | `{ "price": { "$not": { "$gt": 1000 } } }` |

Security: the parser skips a prototype-pollution key silently. Those keys are `__proto__`,
`constructor` and `prototype`.

> **SQL translation on the server (`apply-ability.util.ts`).** The translator makes an SQL `WHERE`
> fragment from the CASL conditions for the user listing. It supports exactly the operators above,
> that is `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$and`, `$or`, `$nor` and `$not`.
> It supports them against the user fields `id`, `email`, `name` and `isActive`.
>
> The input validation rejects each other operator at the start. Thus the accepted set and the
> translatable set are identical, and a drift-guard test enforces this.
>
> An operand must be a scalar on the two sides. The translator checks a comparison value and each
> element of a `$in` or `$nin` array, because only a scalar can go into `IN (:...p)`.
>
> As defense in depth for data that already exists, the translator **drops** a rule that uses an
> operator or a field that it does not support, and a rule with a list that holds a non-scalar
> element. This is fail-closed, and the server logs a warning. Run
> `npm run check:role-conditions` in `server/` against a staging dump. It shows each existing row that
> this rule affects.
>
> The translator also translates a `deny` rule. It builds the allow group and the deny group
> separately and combines them as `allow AND NOT deny`. Thus a deny narrows the listing exactly as it
> narrows a check on one record. An unconditional deny reduces the listing to no rows.
>
> The fail-closed rule is asymmetric. A drop of an untranslatable allow only narrows the result. A
> drop of a deny widens it. Thus an untranslatable deny reduces the whole query to no rows, and the
> translator does not skip it.

#### Combining more than one condition type

The system merges the types on one permission into one query with an AND:

```json
{
  "ownership": { "userField": "id" },
  "fieldMatch": { "isActive": [true] },
  "custom": "{\"email\":{\"$in\":[\"a@company.com\",\"b@company.com\"]}}"
}
```

This gives:
```
can('update', 'User', {
  id: '<userId>',                              // from ownership
  isActive: { $in: [true] },                   // from fieldMatch
  email: { $in: ['a@company.com', ...] }       // from custom
})
```

The meaning: the user can update only their own record, only while that record is active, and only
when the email address is in the company domain.

**Conflict resolution.** If the same field key is in more than one condition type, a later type
overwrites an earlier type. The processing order is ownership, then fieldMatch, then userAttr, then
custom.

There is one exception. The `ownership.userField` key is protected. A `fieldMatch`, `userAttr` or
`custom` entry on that key replaces the owner-scoping predicate with a broader predicate. Thus the
system vetoes the whole permission and fails closed.

#### Practical examples

| # | Scenario | Resource | Action | Condition | Result |
|---|----------|----------|--------|-----------|--------|
| 1 | A user edits their own profile | User | update | `{ "ownership": { "userField": "id" } }` | The Edit button appears on their own record only. The name changes there; the email and the password change on the profile. This is the default seed configuration |
| 2 | A moderator deletes inactive users | User | delete | `{ "fieldMatch": { "isActive": [false] } }` | The Delete button appears on an inactive record only |
| 3 | An editor updates inexpensive products | Product | update | `{ "custom": "{\"price\":{\"$lt\":100}}" }` | The edit is permitted only while `price < 100` |
| 4 | Support sees active EU and NA users | User | read | `{ "fieldMatch": { "isActive": [true] }, "custom": "{\"$or\":[{\"region\":\"EU\"},{\"region\":\"NA\"}]}" }` | The list holds the active users in the EU or in NA |
| 5 | A manager manages the users that they made | User | update | `{ "userAttr": { "createdBy": "id" } }` | Only a record where `createdBy === managerId` |

#### Instance-level checks

**On the server,** a controller injects `@CurrentAbility()` and gives it to the service. The service
loads the entity and calls `ability.can(action, entity)`. It returns a 403 on a denial.

On `UsersService`, `RoleService`, `ResourceService` and `FeatureFlagService` the ability parameter
is **necessary**, and its type is `AbilityOrSystem`. Thus a new caller cannot omit it and skip the
filter or the instance check, and no controller calls `assertCan` itself. A caller that truly acts
with no requesting principal gives the explicit `SYSTEM_ABILITY` sentinel. The self-service routes
(`GET` and `PATCH /auth/profile`, the MFA and session routes) are such callers, because their
target is the authenticated user.

A write runs its instance check twice: before its transaction, to answer early, and again inside
it on the row read `FOR UPDATE`. Thus a concurrent change that moves the record out of the rights
of the caller cannot slip in between the check and the write. `npm run check:race` refuses a check
that runs only before the transaction.

**On the client** there are three mechanisms.

1. The **`*appRequirePermissions` directive** works in a template. It evaluates for each row. It
   supports an optional `else` template, which shows a fallback when access is denied. An example is a
   disabled button with a tooltip instead of no button at all:
   ```html
   <button
     *appRequirePermissions="
       { action: 'update', subject: 'User', instance: user };
       else denied
     "
     (click)="edit(user)"
   >Edit</button>
   <ng-template #denied>
     <span [matTooltip]="'You do not have permission to edit this user'">
       <button disabled>Edit</button>
     </span>
   </ng-template>
   ```

2. **`permissionGuard`** works on a route. It checks the type only, because the route has an id and
   not the record. The page loads the record and checks it; a 403 on the load goes to `/forbidden`:
   ```typescript
   canActivate: [permissionGuard('update', 'User')]
   ```

3. A **computed property or a row method** works in a component. A check of an action in
   `conditionalActions` passes the whole record, because a condition can name any field of it:
   ```typescript
   canManageUser = computed(() => {
     const u = this.user();
     if (!u) return false;
     return this.authStore.hasPermissions({
       action: 'update', subject: 'User', instance: u
     });
   });
   ```

#### Super roles

A role with `isSuper: true` gets `can('manage', 'all')`. That is a CASL wildcard, and it bypasses each
condition check. Each button is visible, each route is available, and each API call is permitted,
with one exception: no caller can assign or remove a super role through the API.

In the other direction, an account that holds a super role is out of reach of every actor that is not
super. `PATCH /users/:id`, `DELETE /users/:id`, `POST /users/:id/restore`, `POST /users/:id/mfa/reset`,
`POST /users/:id/sessions/revoke` and the two role-assignment routes answer 403 with `errors.users.superTargetForbidden` for such an actor. Without that rule, a
delegated role with `update:User` could set the password of the super account and sign in as it, or
keep it signed out, because each role change ends every session of the target.

This is the only path to a wildcard rule. `npm run check:permissions` rejects `manage` and `all` in
an `@Authorize` check and in a client or mock-server check, the startup sync never creates an action
with either name, and `ResourceService` rejects `all` as a resource subject. The server rejects them
again when it builds the rules. A stored permission that carries one of the two keywords is skipped when it is an allow, and
the server logs this at `error` level. Such a permission is kept when it is a deny, because an
inverted wildcard can only restrict. The rule packer of the mock server applies the same guard.

#### Deny rules (`effect: 'deny'`)

Any permission on a role can set `effect: 'deny'` in its `conditions`. The factory then registers a
CASL `cannot()` rule instead of a `can()` rule.

The factory puts the allow rules first and the deny rules last. CASL uses the last matching rule.
Thus a deny always overrides an earlier allow for the same pair of resource and action.

A deny rule can carry the same MongoQuery conditions as an allow rule, that is ownership, fieldMatch,
userAttr and custom. Thus you can express these patterns:

- A blanket deny after an allow. Role A has `update:User` as an allow with no conditions. Role B has
  `update:User` with `{ effect: 'deny' }`. The net result: the user cannot update any user.
- A conditional deny. Role A has `update:User` with `{ ownership: { userField: 'createdBy' } }`, which
  is an allow for their own records. Role B has `update:User` with
  `{ effect: 'deny', fieldMatch: { status: ['locked'] } }`. The net result: the user can update their
  own records, except when `status === 'locked'`.

The administrator UI shows the flag as the "Deny" toggle. The toggle is at the top of the condition
block of each permission in `RolePermissionsDialogComponent`.

#### More than one role, and condition precedence

When a user has more than one role, the system removes a permission entry only when an earlier entry
has the same effect, resource, action and conditions. Thus every rule with different conditions stays a
separate entry: an allow and a deny for the same pair of resource and action, and also two allows or
two denies from two different roles.

Allow entries add up: the user gets the union of their scopes. The system does **not** intersect the
conditions across two roles.

Example: Role A grants `update:User` with `{ ownership: { userField: "id" } }`. Role B grants
`update:User` with no conditions. The user then gets **unrestricted** `update:User`, because Role B
already allows every record.

Deny entries also add up: each deny removes its own records from the grant. To apply more than one
restriction at the same time, use one of two methods. Use `$and` in one `custom` condition on one
role. Or put each additional restriction on a separate role with `effect: 'deny'`. Two such roles on
the same permission both apply.

### User Management (Admin)

- **One Manage Users page.** The shared filter bar is on the same page as the user list. It has one
  unified search field and the selects Role, Status, Email (verified), Two-factor, Lock and Sign-in
  (has a password or provider only), plus Include deleted. Each filter applies at once (the search
  after 350 ms of idle time), with no Search button. Empty filters load all users. Filled
  filters start a search through `GET /users/search/cursor`. The `q` value matches with an OR across
  the id, the email and the name. The `role` filter narrows the list to the users
  that have a role with that exact name.
- **Infinite scroll** with column sorting. The page loads 20 users at a time through the cursor
  endpoints. The shared `nxsInfiniteScroll` sentinel requests the next page while the user scrolls. It
  continues until the page fills the viewport or the server gives no more cursors.
- A user detail page, a user edit page, and a **soft delete**. A soft delete keeps the record and sets
  a `deleted_at` timestamp. It revokes each active session. The count decreases in place and needs no
  reload.
- **Restore** a soft-deleted user with `POST /users/:id/restore`. The restore clears `deleted_at`
  only. An account that a person deactivated before the delete comes back deactivated. Reactivation
  stays a `PATCH /users/:id { "isActive": true }` operation. Thus `users:delete` alone cannot enable a
  disabled account through a delete and restore sequence. A restore of a user that is not deleted
  answers 409 `errors.users.notDeleted` and writes no audit row.
- An **"Include deleted users"** checkbox is in the filter form of the list. It sends
  `includeDeleted=true` on the list and on the search. A deleted row shows a "Deleted" status chip and
  offers restore as its only action, because the detail endpoint and the edit endpoint exclude a
  soft-deleted row. A delete while the filter is on changes the row in place and does not remove it.
- Role assignment is in the user edit form. It is a multi-select field, and it is visible to a user
  with the `assign:Role` permission. On a save it compares the initial roles with the selected roles.
  Then it sends `POST /roles/assign/:userId` and `DELETE /roles/assign/:userId/:roleId` calls.
- **Effective permissions preview.** The read-only page is at `/admin/users/:id/permissions`, and the
  user detail page links to it. It shows the assigned roles and the allow, deny and conditional
  summary chips. It also shows a `mat-accordion` list of the resolved permissions, grouped by
  resource. Each rule has an action chip and an effect chip, and its CASL condition JSON expands. A
  user with a super role sees one "full access" note.
- **Cursor pagination is the standard for each list.** Each list endpoint takes `cursor`, `limit`
  (with a cap of 100), `sortBy` and `sortOrder`. `sortBy` has a whitelist for each entity in
  `shared/src/constants/sort-columns.constants.ts`. Each endpoint answers
  `{ data, meta: { nextCursor, hasMore, limit } }`.

  One definition for each list (`shared/src/constants/list-query.constants.ts`) holds its search,
  filters and sort whitelist. The server builds the query DTO from it (`ListCursorQueryDto`) and
  `applyList` runs the filters and `applyKeysetPagination`, which works on a tuple of
  `(sortColumn, id)`. On the client, each list has one store composed with `withList`, which works
  with the `nxsInfiniteScroll` sentinel. The filters and the sort of a list are in the URL, with
  the prefix of the list (`users.q`, `flags.sortBy`); the cursor is not.

  A sortable column must be NOT NULL. It must also hold no precision that the cursor cannot carry.
  Thus a timestamp sort key is a `timestamptz(3)` column, because the cursor encodes the value with
  millisecond precision.

  This standard covers the users, the three billing lists, and the catalogs of the roles, the
  resources, the actions and the feature flags. **Offset pagination does not exist in this
  repository.** No list endpoint reports a `total`, because a keyset query cannot produce one without
  a second COUNT over the whole table.

  **A picker is the intentional exception.** A select, an autocomplete or a checkbox list that offers
  a whole catalog reads the unpaginated sibling endpoint: `GET /roles`, `GET /admin/feature-flags`
  or `GET /admin/feature-flags/attribute-keys`. If you feed a picker from
  a page of the cursor list, the picker drops each item after the first page silently.
- **Sticky header.** The toolbar stays at the top while the user scrolls through a long list.

### Billing (self-service)

- **Pricing page** (`/billing/plans`; `/billing` redirects to it). The plan tiers are cards, and the recommended tier is lifted with a
  raised elevation, a primary accent and a "Most popular" chip. The currency follows the resolved
  provider. The page is public, and "Choose" sends an anonymous visitor to the login page.
- **Checkout.** "Choose" starts a hosted-checkout session on the resolved provider and redirects the
  browser. The return route `/billing/success` polls the subscription until it is active. The return
  route `/billing/cancel` shows the other outcome. The provider webhook is the source of truth.

  Paddle sends the browser to `/billing/success?_ptxn=<transaction id>`. That page loads Paddle.js
  from `cdn.paddle.com` and opens the Paddle checkout of the transaction in an overlay. When the
  payment completes, the page polls as above. When the buyer closes the overlay, the page goes to
  `/billing/cancel`. Without `PADDLE_CLIENT_TOKEN` the page says that the payment form is not
  available. The Paddle payment-method change opens in the same way on `/billing/settings`.
- **Billing settings** (`/billing/settings`). An authenticated user opens it from "My
  subscription" in the sidenav, or from the "Manage billing" link in the header of the pricing page. The page shows the current plan with a semantic status
  chip, the change-plan dialog, and the cancel action. The cancel action opens a confirmation dialog.
  On a metered plan that dialog says that the system charges the usage of the period at the close of
  the period.

  The page also shows a prepaid-credits wallet card, the saved payment method with an update action,
  and the invoice history. The invoice history is cursor-paginated. It is a table on a desktop and
  stacked cards on a handset, and the two layouts have an infinite scroll.
- **Free, subscription or pay as you go.** The pricing page shows the Free card and a "Paid plans"
  block with a "Subscription | Pay as you go" toggle: the subscription shows the fixed tiers, pay as
  you go shows the pay-as-you-go card. Pay as you go is prepaid: a credit balance above 0, with no
  subscription, opens every capability, each use takes credits, and the capabilities stop at 0. The
  card shows "from <price> / unit", the lowest unit price of the credit packs, and its "Top up
  credits" action scrolls to the credit packs. The toggle opens on the mode of the entitled
  subscription, or on pay as you go while it is on. Free and pay as you go are not purchasable as
  plans: checkout and plan change refuse them with 422 `errors.billing.freePlanNotPurchasable` and
  `errors.billing.payAsYouGoIsPrepaid`, and the Free card of a subscriber ("Switch to the free
  plan") opens the cancel confirmation of the settings page. `GET /api/v1/billing/usage` returns the
  credit units that metered uses took in the current calendar month.
- **Usage meter.** The billing settings page shows a usage card with the units that metered uses
  took from the credits this month, when the caller has credits or spent some this month. The
  credits card states the pay-as-you-go status: on, off, or waiting while a plan is active.
- **Plan change with proration.** The change-plan dialog in the billing settings selects a target
  subscription plan; Free and pay as you go are not targets. Then it shows a live proration mini-ledger from
  `/change/preview`. For YooKassa the ledger shows a credit line, a charge line and a bold "Due now"
  line. For Paddle it shows the net amount, because the provider settles the two parts. A negative net
  amount reads "Refund due".

  The Confirm button calls `POST /api/v1/billing/subscription/change`, which switches the plan
  immediately. Paddle computes the proration itself, through `subscriptions.update` with immediate
  proration. The server settles YooKassa with the refund-and-recharge policy: it charges the whole-day
  remainder of the new plan first, and then it refunds the unused remainder of the old plan. That
  makes two fiscal documents, and the invoice history shows the two as receipt rows.
- **Payment-method update.** The "Update" button on the payment-method card in the settings calls
  `POST /api/v1/billing/payment-method`. Then it redirects to the card replacement page of the
  provider.

  Paddle returns its zero-amount payment-method-change checkout. YooKassa binds the card again with a
  zero-amount payment, and its success webhook changes the default saved method. The old card is
  demoted and not deleted, and the next renewal charges the new token.
- **Remove card.** While a card is on file, "Remove card" on the payment-method card asks for a
  confirmation and calls `DELETE /api/v1/billing/payment-method`. The server deletes the saved cards
  and ends the subscription at the close of its period, so no automatic payment follows.

  A `past_due` subscription can use this route, because a correction of the card is how dunning
  recovers.
- **A stable billing day.** A self-managed subscription keeps the day of the month on which a person
  opened it. Each boundary comes from the recorded billing anchor and not from the previous boundary.
  Thus a short month clamps one time, and the original day returns as soon as the next month is long
  enough. For example, January 31 gives February 28, then March 31, then April 30. A trial anchors
  again to its conversion date. A provider-managed subscription takes each boundary from the provider.
- **Billing region.** The pricing page and the billing settings page show an Auto, Russia and
  International control to an authenticated user. The control sets the provider of the next
  checkout. It stays hidden when only one provider is available, unless the stored region resolves
  to a provider that is not available. The server refuses a region whose provider is not
  available, with a 409 that tells the user why. When the provider of the stored region is not
  available, the pricing page shows a notice and disables the plan, product and donation cards.
- **One-time purchases.** A section below the plan grid renders the `GET /api/v1/billing/products`
  catalog for an authenticated user.

  A fixed-price product is a horizontal ticket card. It has a tonal icon, the unlocked entitlement in
  the meta line, and a dashed rule between the price and the "Buy" button.

  A custom-amount product is a donation card. It has quick preset amounts that come from the catalog
  minimum. It has a bounded custom amount with validation on the client. It has an optional receipt
  note. Its pay button always shows the live amount.

  The client parks the purchase session reference in `sessionStorage` before the redirect to the
  provider. `/billing/success` finds the reference and polls the invoice list for the paid `one_time`
  invoice, keyed by the payment reference of the provider. It does not poll the subscription. It ends
  with a thank-you card that shows the product and the amount.
- **Prepaid credit packs.** The one-time catalog holds `credits` products. The seeder ships packs of
  500, 1000 and 5000 units. They render as the same ticket cards.

  A paid pack adds units to the prepaid credit balance of the customer, which
  `GET /api/v1/billing/credits` reports. Each metered use takes its units from that balance at the
  moment of use, and a use that the balance does not cover is refused.

  A refund of a credit-pack invoice up to its full amount takes the units back. The refund can be one
  leg or several partial legs, because the refunds accumulate. If the customer already spent the
  units, the balance becomes negative. The system then blocks a new usage record with a 409 until the
  customer adds credits.
- **Credits wallet.** The billing settings page shows the balance as a wallet card. The card shares
  the ticket vocabulary of the catalog, that is a tonal toll icon and a dashed punch line. It has a
  confident zero state that reads "0 credits - top up". It has an overdrawn state in the error
  palette, which says that usage is paused. It has a top-up action that goes to the credit packs on
  the pricing page.
- **Entitlements are a first-class access axis.** `GET /api/v1/billing/entitlements` reports what the
  billing state of a caller truly gives: the plan in force, the capabilities and the numeric limits.

  The client mirrors it in an `EntitlementsStore` behind a `*nxsHasEntitlement` structural directive.
  The directive takes an optional else-template for an upgrade prompt. The mirror is advisory, and the
  entitlement guard on the server stays the boundary.

  The plan catalog is intentionally not a substitute. The catalog expresses neither a one-time
  purchase grant, nor the expiry of such a grant, nor the Free fallback, nor the full entitlements
  that the customer keeps through the `past_due` grace window.

  Each billing change pushes an `entitlements_updated` SSE event to that one user. Thus the mirror
  refreshes and does not wait for the cache TTL.
- **Plan-driven concurrent sessions.** The system enforces the numeric half of an entitlement, and it
  is not decorative. The number of refresh tokens that a user can hold at one time comes from the plan
  (`limits.sessions`, seeded as Pro 10 and Business 25). If the plan sets none, the value falls back
  to the built-in `MAX_CONCURRENT_SESSIONS` of 5.

  The system resolves the value on **both** sign-in paths, that is the password path and the OAuth
  path. Thus the path that the user takes cannot trim a paid allowance silently.

  The semantics are eviction and not rejection. A login always succeeds, and the system drops the
  oldest device. For that reason the UI reads "Devices at once: N".

  The resolution **fails open** to the constant. Thus a billing outage can never become a login
  outage.

  A downgrade revokes nothing at the time of the plan change. The trim occurs at the next sign-in of
  that user. Thus a catalog edit cannot log out a whole tier at one time.

  The key space of the limits is a closed union (`EntitlementLimitKey`). Thus an invented key or an
  incorrect key is a compile error and not a value that nothing reads.
- **Availability gating.** The public `billing` feature flag hides the billing navigation entry and
  the billing routes. The server keeps the flag off until a person configures at least one payment
  provider.
- The billing feature has full EN and RU translations, through a `billing` Transloco scope that loads
  on demand.

### UI and UX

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
  shared `ErrorKeys` constant.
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

### Legal documents

- A public page `/legal/:jurisdiction/:kind` shows the terms, the privacy policy, the refund policy
  and the contacts of the seller. There is one set for each jurisdiction: `ru` (YooKassa, 152-FZ)
  and `intl` (Paddle, GDPR), each in English and Russian. The texts are JSON files in
  `client/src/assets/legal/`, and the page renders them as text.
- The app footer, the registration card and the pricing page link the documents. A signed-in user
  follows the billing region, and an anonymous visitor follows the UI language.
- `LEGAL_DOCUMENTS` (`shared/src/constants`) holds the version and the status of each document. A
  production build shows only a `published` version, so the current drafts show only in a
  development build.

### Versioning

- The three workspaces share one version. Refer to `package.json`.
- `client/scripts/version.mjs` makes `src/environments/version.ts` automatically before each build,
  start and test.
- `npm run release`, from `client/`, increases the version in each `package.json` file. It makes
  `CHANGELOG.md` and a git tag.
- commitlint and the husky `commit-msg` hook enforce Conventional Commits.
- A bare `@name` in a commit subject becomes a GitHub user mention in `CHANGELOG.md` and on the
  release page. It gives credit to an unrelated account. Write a code identifier in backticks, for
  example `` `@Authorize` ``. commitlint rejects the bare form.
  `client/scripts/at-mentions.mjs` escapes a name that gets past the hook. It does this at the
  changelog generation (`postchangelog`) and again before the release body is published.

## Project Structure

<!-- doc-inventory: tree root=. complete=server/src/modules,client/src/app/features,.github/workflows -->
```
fullstack-starter-app/
├── .github/workflows/      # CI/CD pipeline (GitHub Actions)
│   ├── ci.yml              # Lint, test, build on push/PR to master
│   ├── deploy*.yml         # Deploy of each regional pool after a green CI on master
│   ├── rollback.yml        # Manual rollback to an earlier version
│   ├── rebuild.yml         # Weekly rebuild and push of the images
│   ├── rotate-keys.yml     # Manual JWT key rotation
│   ├── security-watch.yml  # Daily dependency advisory scan on master
│   ├── monitoring-watch.yml # Check of Grafana and Prometheus on the host (cron every 15 min)
│   ├── edge-patch-cleanup.yml # Quarterly check and cleanup of the CVE patches
│   └── pages.yml           # Deploy of the documentation site, with the LikeC4 site under /architecture/
├── docs/                   # Pages of the documentation site (VitePress, npm run docs:build in server/)
├── shared/                 # Shared types and constants (no build step)
│   ├── tsconfig.json       # Minimal config for IDE support
│   └── src/
│       ├── types/          # UserResponse, AdminUserResponse, AuthResponse, CursorPaginatedResponse<T>,
│       │                   # RoleResponse (public) / RoleAdminResponse (with isSystem/isSuper),
│       │                   # PermissionResponse, UserPermissionsResponse, etc.
│       ├── constants/      # MIN/MAX_PASSWORD_LENGTH, cursor page size, SYSTEM_ROLES,
│       │                   # MAX_CONCURRENT_SESSIONS, MAX_EMAIL_LENGTH, MAX_NAME_LENGTH,
│       │                   # ENTITLED/OPEN/CHANGEABLE_SUBSCRIPTION_STATUSES (one definition each), etc.
│       ├── utils/          # feature-flag-evaluator (needs node:crypto, server + mock only),
│       │                   # feature-flag-attribute-value + feature-flag-timestamp (also imported by
│       │                   # the client, thus free of node built-ins), mongo-query-safety,
│       │                   # time (Temporal barrel), money (BigInt value object)
│       └── test-fixtures/  # email-address-corpus - the address verdicts the server and the mock
│                           # must agree on (test data, imported by no production module)
├── client/                 # Angular 22 SPA
│   ├── src/app/
│   │   ├── core/           # Header, theme, storage, error interceptor, 404
│   │   ├── features/
│   │   │   ├── auth/       # Login, register, profile, verify-email, forgot/reset-password, guards, JWT interceptor
│   │   │   ├── users/      # User list (with inline filters), detail, edit
│   │   │   ├── admin/      # Admin panel shell, role/resource management dialogs, RolesStore, ResourcesStore
│   │   │   ├── billing/    # Pricing, checkout, plan change, credits, usage, billing settings
│   │   │   ├── feature-flags/ # Feature flag administration
│   │   │   └── legal/      # Legal documents
│   │   └── shared/         # Shared components, directives, forms, pipes, services, stores
│   ├── src/styles/         # SCSS architecture (themes, utilities, components)
│   └── e2e/                # Playwright E2E tests (uses mock-server)
├── server/                 # NestJS 12 API
│   ├── src/modules/
│   │   ├── core/           # Config, caching, database, scheduling, health, metrics, regions
│   │   ├── auth/           # JWT + refresh token auth, lockout, verification, reset, MFA, OAuth, CAPTCHA;
│   │   │                   # RBAC: Role/Permission/RolePermission entities, RolesController, PermissionsGuard (CASL)
│   │   ├── audit/          # Audit log, access-refusal records, retention cleanup
│   │   ├── billing/        # Plans, subscriptions, invoices, credits, renewals, Paddle/YooKassa webhooks
│   │   ├── entitlements/   # Plan entitlements: EntitlementService, EntitlementGuard, @RequireEntitlement
│   │   ├── feature-flags/  # Feature flags and their evaluation
│   │   ├── mail/           # Email delivery (nodemailer, console/SMTP transports)
│   │   ├── users/          # User CRUD
│   │   └── notifications/  # SSE push: NotificationsService, NotificationsListener, NotificationsController;
│   │                       # stored notices: UserNotificationsService, UserNotification entity
│   ├── src/common/
│   │   ├── dtos/           # CursorPaginationQueryDto, CursorPaginatedResponseDto<T>, EntityCursorQueryDto
│   │   └── utils/          # escapeLikePattern, hashToken, withTransaction, extractAuditContext, cursor encode/decode, applyKeysetPagination
│   ├── src/migrations/     # TypeORM migrations
│   └── src/seeders/        # Database seeders
└── mock-server/            # In-memory Express server for dev/testing
    └── src/
        ├── index.ts        # Server entry point
        ├── app.ts          # Express app factory (createApp)
        ├── instance.ts     # One mock server of one region: store, SSE connections, region
        ├── state.ts        # In-memory state management
        ├── seed.ts         # Faker-based seed data (70 users)
        ├── factories.ts    # createMockUser, createOAuthAccount
        ├── jwt.utils.ts    # JWT generation/validation
        ├── middleware/     # Route handlers (auth, users, roles, MFA, sessions, OAuth, billing,
        │                   # feature flags, notifications, regions) + guards
        ├── routes/         # Config, health and mock billing checkout pages
        ├── sse-hub.ts      # SSE connection registry and push helpers
        ├── helpers/        # Auth helper utilities + requireUuid param guard
        ├── utils/          # mockId (slug -> stable UUID), cursor, period, listen, validation (class-validator mirrors)
        └── control.routes.ts  # Test control API (reset, seed, invalidate-access-tokens, change-user-roles)
```

Each seed entity has a UUID id. `mockId()` (`utils/mock-id.ts`) makes the id from a readable slug,
because the server guards each id path parameter with `ParseUUIDPipe`. `requireUuid()` mirrors that
guard on the mock routes. Thus a malformed id is a 400 in the two servers, before any lookup.

A spec and an E2E fixture address a seed row through `mockId('user-1')`, `mockId('role-editor')` and
similar calls. They do not use a literal id.

A request body obeys the same rule. The global `ApiValidationPipe` of the server runs before the handler.
Thus a body that fails its DTO is a 422, and the existence of the addressed row does not change this.
A query or a path parameter that fails stays a 400. Each error key has one status, from
`ERROR_STATUS` (`shared/src/constants/error-status.ts`); the mock sends a keyed error with
`sendError(res, key, message)`, which reads the same table.

For that reason a mock handler runs its DTO-shape checks first. Those checks cover the type, the
length, the enum and the range. A check that needs the row stays below the 404. Such a check covers
the uniqueness, a state transition or a comparison with a remaining total.

A header is not a body. Thus the handler parses `If-Match` after the DTO-shape checks and above the
404. This gives a 428 for a valid body with no header, a 400 for a malformed header, and a 422 for
a bad body.

One helper can hold checks of the two classes. The rule-payload validator of a feature flag is an
example. Its `source` field tells which server layer rejects the same input. A `dto` failure is a 422
above the 404. A `service` failure is a 422 below the 404, because the server runs that validator
in the flag service, after the lookup.

The pipe also runs with `whitelist` and `forbidNonWhitelisted`. Thus a property that no DTO declares
is a 422 by itself.

`utils/validation.ts` mirrors the individual class-validator constraints. The mirrors are
`unknownPropertyErrors`, `stringErrors`, `trimmedStringErrors`, `stringArrayErrors`, `emailErrors`,
`objectErrors`, `booleanErrors`, `intErrors`, `uuidErrors`, `iso8601Errors` and `oneOfErrors`. Take `stringErrors` for a field with no
`@Transform(trim)`, because a trim here accepts a value that the server rejects on length. Set the
`notEmpty` rule for a field with `@IsNotEmpty()`. That constraint counts only `''`, null and
undefined as empty. Thus a number fails `@IsString()` alone, and a whitespace-only value fails only
after a `@Transform(trim)` makes it empty. They use
the message text and the order of the true validator. A value that fails more than one constraint
gives more than one message, thus a handler must collect them and must not answer with the first
failure. `emailErrors` mirrors `@Transform(normalizeEmail) @IsEmail() @MaxLength(MAX_EMAIL_LENGTH)`, so an
absent, null or non-string address gives two messages, and a malformed string gives one. The
format itself comes from `validator.isEmail` with the default options, the function `@IsEmail()`
calls, because a regular expression here accepted thirteen shapes that the server answers with 422. That order puts the
unknown properties first, and then each property as the DTO declares it. Thus a handler composes its
DTO from them and answers with the envelope of the server.

`@IsUUID()` on a body field and `ParseUUIDPipe` on a route parameter apply the same pattern
(`UUID_PATTERN` in `shared/src/constants/uuid.constants.ts`). It constrains the version nibble and the
variant nibble.

The three workspaces import from the `@app/shared/*` path alias. Each workspace maps it to
`../shared/src/*` in its `tsconfig.json`.

## Prerequisites

- **Node.js 24**, which `.nvmrc` pins
- **PostgreSQL**, local or remote
- **npm**

## Getting Started

### 1. Clone the repository and install the dependencies

```bash
git clone <repository-url> fullstack-starter-app
cd fullstack-starter-app

cd client && npm install        # also activates git hooks (husky)
cd ../server && npm install
cd ../mock-server && npm install
```

### 2. Configure the server

```bash
cd server
cp .env.example .env
```

Then edit `.env`. Put your database credentials and your settings there. The table of every
variable, with its default and its meaning, is in
[`server/README.md`, "Environment Configuration"](server/README.md#environment-configuration).
The variables of a production deployment are in
[Docker environment variables](#docker-environment-variables) and
[Production credentials and secrets](#production-credentials-and-secrets).

### 3. Set up the database

```bash
cd server
npm run build
npm run migrations:run
npm run seed:run            # Optional: seed initial admin and RBAC data
```

`seed:run` is idempotent. Each seeder inserts only the rows that are missing. Thus a second run
against a database that already has the data does nothing. It does not give a unique-constraint
error.

### 4. Start the development servers

**Option 1: the full stack, that is the NestJS server with PostgreSQL.**

```bash
# Terminal 1 - Backend (port 3000)
cd server
npm run start:dev

# Terminal 2 - Frontend (port 4200, proxies /api to backend)
cd client
npm start
```

**Option 2: the mock server. It needs no database, and it is good for frontend development.**

```bash
# Terminal 1 - Mock backend (port 3000, in-memory data, watch mode)
cd mock-server
npm run start:dev

# Terminal 2 - Frontend (port 4200, proxies /api to mock server)
cd client
npm start
```

Then open http://localhost:4200 in your browser.

**Mock server credentials:**
- Administrator: `admin@example.com` / `Password1`
- User: `user@example.com` / `Password1`

## Docker Deployment

The project has a Dockerfile for each image and a Compose file for a production deployment.

### Build and run

```bash
# Build all images
docker-compose build

# Start all services (PostgreSQL, server, client)
docker-compose up -d
```

### Host Docker daemon

Give the deployment host this `/etc/docker/daemon.json` before the first `up`:

```json
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "registry-mirrors": ["https://mirror.gcr.io"]
}
```

- **Log rotation.** Only the server sends its logs to the log collector; every other container
  writes `json-file` logs with the options of the daemon. With no `log-opts`, these files grow with
  no limit and fill the disk. The daemon applies a change of `log-driver` or `log-opts` only to a
  container that it creates after a daemon restart (`sudo systemctl restart docker`). On a host that
  already runs the cell, recreate the containers after the restart
  (`scripts/cell.sh compose <region> up -d --force-recreate`).
- **Pull mirror.** The redis, db, prometheus, grafana, loki and log-collector images come from Docker
  Hub, and an anonymous Docker Hub pull can fail with `429 Too Many Requests`. If the mirror does not
  hold an image, the daemon pulls it from Docker Hub. To add only the mirror on a running host, keep
  the other keys and apply it with `sudo kill -HUP $(pidof dockerd)`: this key reloads without a
  daemon restart, thus the containers continue to run. `docker info` shows the mirror under
  `Registry Mirrors`.

Validate the file with `sudo dockerd --validate --config-file /etc/docker/daemon.json` before each
restart or reload.

Services:

- **redis** is redis:7.4-alpine. It supplies the distributed rate limiting and the shared permission
  cache.
- **db** is postgres:18-alpine with a persistent named volume.
- **server** is the NestJS API on port 3000. Its entrypoint runs the migrations, does the optional
  administrator seed, and then starts the server. It exposes `GET /metrics` for Prometheus. It joins
  the `default` network and the external `proxy` network (`nexus-intl-proxy` for the intl cell), thus
  a Caddy instance on the host reaches it as `nexus-intl-server:3000`. Only Caddy, the server and the
  client are on the proxy network, and the server trusts `X-Forwarded-For` only from it (refer to
  "The proxy network of a cell" below).
- **client** is the Angular SPA. nginx serves it on port 8080. The host binding is
  `127.0.0.1:4200:8080`, thus only the localhost reaches it, and Caddy uses `client:8080` internally.
  The build uses `--base-href /nexus/`, and `docker build --build-arg BASE_HREF=/` changes it. The
  service joins the `default` network and the external `proxy` network. The compose file declares
  `proxy`, and no person attaches it manually. Thus the proxy stays reachable after a recreate of a
  container. Its access log records paths only, without the query string or the `Referer`, because the
  mailed verification, reset and email-change links carry a one-time token in the query.
- **prometheus** is prom/prometheus:v3.12.0. It is on the internal network only and exposes no port.
  It scrapes `/metrics` each 15 s and keeps the data 30 days. Its configuration is
  `monitoring/prometheus.yml`.
- **grafana** is grafana/grafana:13.0.1 on `127.0.0.1:3001` of the host only (`GRAFANA_HOST_PORT`).
  No reverse proxy routes to it: a tool on the origin of the application could read the session of
  the application. Open it through an SSH tunnel, see [Grafana access](#grafana-access). The stack
  provisions the Prometheus datasource
  and the **App Metrics** dashboard.

  That dashboard shows the HTTP traffic, the p95 latency of each route, the authentication events, the
  SSE connections and the Node.js runtime. It has an RBAC and Reliability section, with the permission
  denials, the process memory against the container limit, the token-reuse alarm, the uptime, and the queue and handle health. It has
  a Mail Queue section, with the BullMQ depth by state and the counts of the failed and completed
  jobs. It has a Database section, with the depth of the connection pool by state. It has a Cache
  section, with the hit ratio of each Redis-backed RBAC cache and feature-flag cache.

  Refer to [`server/README.md`, "Observability"](server/README.md#observability). That section has the
  full metric list, the Prometheus alert recipes for `rbac_permission_denied_total`, and an RBAC
  drill-down dashboard ([`monitoring/grafana/dashboards/rbac.json`](monitoring/grafana/dashboards/rbac.json)).

  Grafana-managed alerting comes from the files in `monitoring/grafana/provisioning/alerting/`. Refer
  to [Alerting](#alerting) below.

### Data-region cells

One copy of `docker-compose.yml` runs one data-region cell: its own database, Redis, volumes,
networks, env files, secrets and Grafana. The design is in `docs/design/architecture.md`, section 12.

**Names.** The variable `CELL` selects the cell. The intl cell runs with `CELL` unset and keeps the
names that it had before cells existed. Another cell sets `CELL=<region>`, and each name then carries
the region:

| | intl (`CELL` unset) | another cell (`CELL=ru`) |
|---|---|---|
| Compose project | `nexus` | `nexus-ru` |
| Env files | `.env`, `server/.env` | `cells/ru/.env`, `cells/ru/server/.env` |
| Database volume (external) | `nexus_postgres_data_18` | `nexus-ru_postgres_data_18` |
| Other volumes | `nexus_mail_spool`, ... | `nexus-ru_mail_spool`, ... |
| Proxy network (external) | `nexus-intl-proxy` | `nexus-ru-proxy` |
| Proxy aliases | `nexus-intl-server`, `-client` | `nexus-ru-server`, `-client` |
| Client loopback port | 4200 | `CLIENT_HOST_PORT` |
| Grafana loopback port | 3001 | `GRAFANA_HOST_PORT` |
| Log collector loopback port | 24224 | `LOG_FORWARD_PORT` (required; `scripts/cell.sh` refuses 24224) |
| `DATA_REGION` of the server | `intl` | `ru` |

Never rename the volume of a running cell: a new name starts an empty database. The database volume
is external for that reason, so a wrong name makes `up` fail.

**Run a cell only through `scripts/cell.sh`.** Compose lets the shell and the env file override the
project name, so an env file with a wrong or missing `CELL` composes another cell, and `up` then
recreates the containers of that cell. The script refuses such a file before Docker reads it:

```bash
scripts/cell.sh compose ru up -d --wait     # any docker compose command
scripts/cell.sh backup ru                    # online backup
scripts/cell.sh backup ru --stop-writers     # stops the server first (a move)
scripts/cell.sh scheduled-backup ru          # the daily job (a deploy installs it)
scripts/cell.sh restore ru <backup dir>      # only on a host without the cell
```

The deploy workflows serve the pools of `.github/deploy-pools.json`, today intl with two server
nodes. On a host that has
`cells/<region>`, each SSH script first evaluates `scripts/cell.sh env <region>`. Then its plain
`docker compose` uses the cell, and `scripts/sync-prod-env.sh` writes the two env files of the cell.
`npm run check:regions` (from `server/`) refuses an SSH script that composes without it.

**The proxy routes only by the aliases.** Compose also registers the bare service name (`server`) on
the proxy network. Each cell has its own proxy network, and a proxy that joins two of them and
resolves `server` gets one of the two cells, and which one is not defined. Thus a Caddyfile that
serves two cells must use `nexus-intl-server:3000` and `nexus-ru-server:3000`, never `server:3000`.

**The routes of a cell are in the repository.** `deploy/caddy/cell.caddy` holds the `/api/*` and
`/nexus/*` routes of one cell. It finds every server node of the cell by the DNS name
`nexus-<region>-server` (refreshed every 2 s), sends the requests round robin, and sends a request
again to another node when a node refuses the connection. The deploy checks the folder out at the
deployed commit, and reloads Caddy when it changed. The host Caddy mounts the folder, not the file,
because a file mount keeps the old file after `git checkout` replaces it:

```yaml
# /home/deploy/docker-compose.yml, service caddy
volumes:
  - /home/deploy/nexus/deploy/caddy:/etc/caddy/nexus:ro
```

```caddyfile
# /home/deploy/Caddyfile, in the site block, in place of the nexus routes
import /etc/caddy/nexus/cell.caddy intl
```

**The proxy network of a cell.** The network `nexus-<region>-proxy` holds the host Caddy, the server
nodes and the client of the cell, and nothing else: no container of another project (n8n, a
watchtower) joins it. The compose default of `TRUSTED_PROXIES` is loopback and the subnets of that
network, which `scripts/pool.sh` reads from the network into `PROXY_SUBNET` before it starts a node.
Thus only the proxy can set the client address of a request (the rate limits, the audit and the
session rows read it). A list that missed the proxy would give every client the address of the proxy
and one rate limit, so three checks guard it: `pool.sh` stops when the network does not exist or has
no subnet; it writes `PROXY_SUBNET` into the env file of compose (the root `.env` of the intl cell),
so a `docker compose` command run by hand composes the same list; and `pool.sh health` fails the
deploy when a running node does not trust each subnet. A pool whose balancer is not on this network
(another host) sets `TRUSTED_PROXIES` by hand, and `health` then skips the check. The host Caddy joins
the network of each cell that it serves:

```yaml
# /home/deploy/docker-compose.yml
services:
  caddy:
    networks:
      - shared           # the other sites of the host, if any
      - nexus-intl
networks:
  nexus-intl:
    external: true
    name: nexus-intl-proxy
```

To move a running cell to its own network: `docker network create nexus-<region>-proxy`, add it to
the Caddy service and run `docker compose up -d caddy` in `/home/deploy` (Caddy restarts for a few
seconds), then deploy. The roll moves the nodes one at a time; Caddy finds them by the alias on the
new network.

**Start and replace the server nodes with `scripts/pool.sh` only.** Compose has no rolling update:
`docker compose up -d` recreates every changed node at the same time, and the pool serves no
request until a new node is healthy. `pool.sh up` starts the other services, then rolls the nodes:
it adds one node of the current image and configuration, waits until it is healthy and Caddy has
read it, then stops one old node. Before each add it compares the memory caps of every running
container of the host, other projects included, plus one node with `MemTotal`. When they do not fit
and 2 or more nodes run, it stops the old node first, so the pool serves on one node less for that
step; with 1 node it fails. A container with no `mem_limit` counts at its current use, with a
warning, because its memory has no bound: give each container of a pool host a cap.
`pool.sh host-mem` prints the sum that a roll counts. `pool.sh roll` does the roll only, and `pool.sh health` is the
deploy gate: exactly `SERVER_NODES` healthy nodes, and every other container healthy.
`node scripts/check-server-roll.mjs` (CI, `Repo – Checks`) refuses a `docker compose up` in a
workflow or a script, and a restart of the server nodes. The CI job `Pool – two nodes` starts two
nodes behind Caddy with these routes, runs the two-node cases through Caddy, and replaces both nodes
under load: an answer other than 200 fails the job.

`pool.sh health` also waits until the monitoring sees each node: Prometheus has a target with `up=1`
at an address of the node, and the log store has a line of the node since it started. If it does
not see a node after 90 s, it prints the node and the missing part, restarts the monitoring once,
and then exits 3 ("app deployed, monitoring unhealthy"). `pool.sh seen` runs the same check once.

**Add a server node to a pool.** The balancer, the retry and the roll are proven by the CI job
`Pool – two nodes`. These steps check what that job cannot reach: the host and its database.

1. Before the merge: `(serverNodes + 1) * DB_POOL_MAX + 5` is at most `max_connections` of the
   database server (`SHOW max_connections` in the `db` container). The boot steps refuse a larger
   pool (see `SERVER_NODES` in `server/README.md`). Above that, a connection pooler is needed first.
2. Before the merge: `scripts/pool.sh host-mem` plus the `mem_limit` of one node is at most
   `MemTotal` of the host. If not, each roll stops a node before it starts the new one, and the
   pool serves on one node less during that step.
3. Set `serverNodes` of the pool in `.github/deploy-pools.json` and merge. The deploy prints
   `roll server: done, <N> nodes` and `pool healthy`, which includes the monitoring check above.
4. On the host: `scripts/pool.sh seen` prints `the monitoring sees each of the <N> server nodes`,
   and the alert "Server node lost" does not fire.
5. From outside the host: a GET of `/metrics` on each public host of the pool gets no metrics.

**Start a new region.** Do the steps in this order, and put the output of each check into the pull
request that adds the region to the deploy list. The region is closed to new accounts until the last
step. The IDs are the invariants of `docs/design/architecture.md`, section 12.8.1.

*Before the host.*

1. The region is a member of `DataRegion` and has an entry of `REGIONS`
   (`shared/src/constants/data-region.constants.ts`) with an `apiSubdomain`. Each
   `Record<DataRegion, ...>` has an entry for it (`npm run typecheck` of each workspace fails
   without one): the label key of the sign-in region toggle in `sign-in-region.component.ts` needs
   its text in the `signInRegion` block of `client/src/app/features/auth/i18n/en.json` and
   `ru.json`. The `connect-src` of the CSP in `client/nginx.conf` allows the API host of the region.
   `npm run check:regions` (from `server/`) passes.
2. The SPA is on a static host that only CI deploys and that no pool controls (MR-32). This host does
   not exist yet, and no second region opens before it does. When a CDN serves the SPA, the API of the
   home region has a host of its own first (MR-02).
3. The host, its disks and its backups are in the country of the region (MR-01). Write down the
   provider, the data center and the address.
4. The settings primary is on a Postgres server that holds no regional database, with
   `max_slot_wal_keep_size` below its free disk (MR-04). The home pool has
   `SETTINGS_REPLICATION_PASSWORD`, and its boot steps publish the settings.

*Secrets (MR-14).*

5. Make the GitHub environment of the region, and let only the `master` branch use it. Move the
   repository secrets as [Deploy list of the pools](#deploy-list-of-the-pools) says.
6. Generate each secret for this pool. Never copy one from another pool: the JWT key pair,
   `MFA_ENCRYPTION_KEY`, the three database passwords, `ADMIN_PASSWORD`, the Grafana password, the SSH
   key, the SMTP account, the payment account and the alert webhook. The first deploy with this pool
   in the list refuses a value that another pool holds (`scripts/check-pool-secrets.mjs`); put the
   line `the pools ... share no secret value` of its `Refuse a secret value of two pools` job into the
   pull request. The check sees GitHub secrets only. Generate the hand-maintained secrets of
   `cells/<region>/server/.env` (`JWT_SECRET`, `SETTINGS_DB_PASSWORD`) new as well, and compare them
   by hand. The password in `SETTINGS_PRIMARY_URL` is the one exception: it is the password of the
   replication role of the home pool (MR-04), which the replica must give.
7. Register an OAuth app for this pool with the callback
   `https://<API host>/api/v1/auth/oauth/<provider>/callback`. Use only the integrations that the entry
   of `REGIONS` lists, or the server refuses the boot (MR-12).

*Host.*

8. Do steps 1 and 2 of the "Checklist to provision a VPS from nothing" below, with the network and the
   volume of the cell: `docker network create nexus-<region>-proxy` and
   `docker volume create nexus-<region>_postgres_data_18`.
9. Copy `cells/.env.example` to `cells/<region>/.env` and `server/.env.example` to
   `cells/<region>/server/.env` (`chmod 600`). Set the variables of the variable inventory in the
   environment of the region; the deploy writes them. Fill in the keys of `cells/<region>/.env`
   with the values of the environment secrets. Make no root `.env` and no `server/.env`: a deploy of
   the home pool that reaches this host by mistake then refuses it.
10. The variable `CLIENT_URL` of the region is the SPA origin. In `cells/<region>/server/.env`:
    `CORS_ORIGINS` is empty (the server refuses it), `SETTINGS_PRIMARY_URL` has `sslmode=verify-full`,
    and `SETTINGS_DB_*` names an empty database. The secret `SMTP_FROM` is an address of the sender
    domain of this cell.
    `docker-compose.yml` points the server at the `mail` relay of the cell and sets `SMTP_REGION`
    to the region of the cell. Give the host of the cell the DNS records of that domain (SPF with
    the IP of the host, an A record and a matching PTR, DKIM, DMARC).
11. Route only `/api/` of the API host to `nexus-<region>-server:3000`, and answer every other path
    with 404 (MR-33). The server also answers `/metrics` with no sign-in, so a proxy that routes every
    path opens it. TLS ends on this host (MR-02). Grafana stays on loopback.

*First start.*

12. Add the region with its `serverNodes` to `.github/deploy-pools.json` and merge. The deploy does the home pool, then this
    pool. Until the deploy runs it, run `node dist/server/src/run-expand-settings.js` of the new build
    on this pool by hand before each release with a settings migration (see `server/README.md`).
13. `scripts/cell.sh compose <region> ps` shows each service healthy, and
    `scripts/cell.sh compose <region> exec server wget -qO- http://127.0.0.1:3000/api/health/ready`
    reports every check `up`.
14. From a network outside the host: `node scripts/check-region-host.mjs <region> <SPA origin>` prints
    `OK`. It checks the DNS, the TLS, the region, `Cache-Control: no-store`, CORS, the `Origin` guard
    and that no path outside `/api/` answers (MR-02, MR-16, MR-33).
15. `whois` of each address that step 14 prints names the country of the region (MR-02).
16. The alert "Settings out of date" does not fire, and a role change on the home pool shows in this
    pool (MR-20).

*Data (MR-01).* For each kind, write down where it is stored. Each place is in the country.

17. The database volume; the backups (`BACKUP_ROOT` and each copy of it); Redis; the container logs
    and each log store; the mail queue (it is in Redis) and the mail provider; the Prometheus volume;
    the receiver of `ALERT_WEBHOOK_URL`. No error report or trace leaves the host.
18. Run `scripts/cell.sh backup <region>`, and restore it on another host in the country.

*Opening.*

19. Rotate the keys once with `rotate-keys.yml` and the input `region`. A sign-in works after it.
20. The legal texts and notices of the country are complete (owner).
21. A super administrator opens the region with `PUT /api/v1/admin/regions/<region>`. Register one
    account of a country of the region, sign in, and delete it.

**Backup.** `scripts/cell.sh backup <region>` writes `$BACKUP_ROOT/<project>-<UTC time>/` (default
`BACKUP_ROOT`: `$HOME/nexus-backups`): `db.dump` (`pg_dump -Fc`), `counts.txt` (the exact row count
of each table), `manifest` and `SHA256SUMS`. The row counts and the dump read one exported
snapshot (`pg_export_snapshot()`, `pg_dump --snapshot`), so a backup taken while the server
writes passes the count check of the restore. A failed backup stays under a
`.partial` name. The backup does not keep Redis (no volume), Prometheus (the metrics history starts
again) or Grafana (the repository provisions the dashboards and the alerts). The backup holds personal
data: keep it on a host in the jurisdiction of the cell.

**Scheduled backup.** Each deploy runs `scripts/cell.sh backup-schedule <region>`, which writes one
line into the crontab of the deploy user: `scripts/cell.sh scheduled-backup <region>` at 03:17 host
time each day, with its log in `$HOME/nexus-backups/scheduled/<region>.log`. The job writes the
backup into `$BACKUP_ROOT/scheduled/`, keeps the newest `BACKUP_KEEP` (default 7) backups of the cell
there and removes the `.partial` directories of failed runs; a manual backup outside that directory
stays. When a run fails, the job posts one firing alert to `ALERT_WEBHOOK_URL` (the payload shape of
a Grafana webhook), so the receiver must be reachable from the host, not only from Grafana. A backup
on the host does not survive a lost host: a store outside the host, in the jurisdiction of the cell,
pulls each new directory and checks its `SHA256SUMS`. The host holds no key to that store. Alert when
the newest pulled backup is older than 26 hours, because a job that does not run posts nothing.

**Restore.** `scripts/cell.sh restore <region> <backup dir>` checks the checksums and the region of
the backup, and refuses when the database volume or a container of the cell exists. It creates the
containers, starts the db only, restores the dump and compares the row counts. A backup from before
2026-12-03 also holds `uploads.tar.gz`; the restore checks its checksum and ignores it.
Then it ends every session of the dump: it deletes each `refresh_tokens` row, clears the pending
password-reset and email-change links, and writes `JWT_MIN_IAT=<restore time>` into the server env
file of the cell. A session that was revoked after the backup is a deleted row, so the dump would
bring it back. Thus every user signs in again after a move or a recovery. The restore cannot undo
the other changes after the backup: each password, second factor and email change made after it is
reverted, and spent recovery codes are valid again. The script prints the backup time; after a
recovery, tell the users who changed a credential after it to change it again.
It never starts the application. If it fails, remove what it made
(`scripts/cell.sh compose <region> down -v` and `docker volume rm nexus-<region>_postgres_data_18`)
and run it again. On Windows Git Bash, export `MSYS_NO_PATHCONV=1` first.

After a restore of the settings primary, each pool with a replica of the settings needs one more step:
see "After a restore of the settings primary" in `server/README.md`.

**Move a cell to another host.**

1. On the new host: Docker with the `daemon.json` of "Host Docker daemon" (log rotation and the
   mirror), a checkout of the repository, the two env files of the cell (copy them directly, never
   through the backup) and the images.
   The mail of the cell needs three host settings, so set them before the move:
   - Port 25 out: the `mail` relay delivers to each MX over port 25 of the host, and many providers
     block it by default. Ask the provider to open it, then check from the new host:
     `nc -vz -w 5 <an MX of a mail provider> 25` connects.
   - PTR: set the reverse DNS of the new address to the sender domain of the cell. Choose a provider
     that lets you set the PTR.
   - SPF: add the new address to the SPF record of the sender domain (`ip4:<old> ip4:<new>`), so that
     the mail of both hosts passes during the switch. Remove the old address after the old host stops.
2. For the intl cell, disable the Deploy workflow first, so that no merge runs `up` during the move.
3. On the old host: `scripts/cell.sh backup <region> --stop-writers`. From here on the cell takes no
   write.
4. Copy the backup directory to the new host (`scp -r`), and run
   `scripts/cell.sh restore <region> <backup dir>` there. Stop on a count difference.
5. `scripts/cell.sh compose <region> up -d --wait`. Check `/api/health/ready`, the region at
   `/api/v1/config/region`, a sign-in and a search before any traffic reaches the host.
6. Point the DNS of the cell domain to the new host. For the intl cell, point the `VPS_HOST`,
   `VPS_HOST_KEY` and SSH secrets to the new host, and enable the Deploy workflow again.
7. Keep the old host and its volumes until the new host passes a week of service. To roll back before
   the DNS change, start the server on the old host again (`scripts/cell.sh compose <region> start server`).

**Legal limit.** While the host is outside Russia, a `ru` cell runs for tests only, with no real
Russian user (152-FZ Art. 18 p. 5).

### Alerting

`/health/ready` intentionally stays `ok` when a non-fatal dependency degrades. An example is a
failed SMTP verify. Thus neither the container healthcheck nor the deploy gate sees the condition.

The `dependency_up` gauge is the signal that does see it. Each readiness indicator writes its result
onto the gauge: `1` is healthy, and `0` is degraded or down. There is one series for each dependency.

The first two Grafana-managed rules below watch the gauge. All rules come from files, thus the UI
shows them as read-only with `provenance: file`:

| Rule | Expression | `for` | No-data behaviour |
|---|---|---|---|
| Dependency degraded | `min by (dependency) (min_over_time(dependency_up[15m])) < 1` | 10m | `KeepLast`. One alert for each dependency when any node sees it down. A missing series is a scrape gap, and the rule below owns a dead server |
| Server unreachable | `max(up{job="nestjs-server"}) < 1` | 5m | `Alerting`. Each node is a target; no target at all means no node runs |
| Server node lost | `max(server_nodes_expected) - count(up{job="nestjs-server"} == 1) > 0` | 5m | `OK`. Fewer nodes answer than `SERVER_NODES`; with no node, `Server unreachable` fires |
| Redis memory near its cap | `max(redis_memory_used_ratio) > 0.8` | 5m | `OK`. The series exists only when Redis has a `maxmemory` |
| Settings out of date | `max(settings_heartbeat_age_seconds) > 60` | 2m | `KeepLast`. A copy of the settings replica and a restart have no series |
| Billing catalog changed | `min(billing_catalog_change_age_seconds) < 900` | 0m | `KeepLast`. The series is absent until the first change |
| Billing catalog watch stopped | `max(billing_catalog_watch_age_seconds) > 60` | 2m | `KeepLast`. A restart has no series |
| Audit rows lost | `sum by (action) (increase(audit_write_failures_total[15m])) > 0` | 0m | `OK`. The series exist from startup, so no data means a dead server |
| Heap near its ceiling | `max(nodejs_heap_size_used_bytes / nodejs_heap_size_limit_bytes) > 0.85` | 10m | `OK`. The series exist from startup. At the ceiling V8 stops the process |
| Container memory near its limit | `max(cgroup_memory_bytes{kind="working_set"} / ignoring(kind) cgroup_memory_bytes{kind="limit"}) > 0.85` | 2m | `OK`. The series are absent outside a container. At the limit the kernel kills the container |
| Event loop blocked | `max(clamp_min(nodejs_eventloop_lag_p99_seconds - 0.01, 0)) > 0.1` | 5m | `OK`. The query subtracts the 10 ms timer interval of the delay histogram |
| Server errors | `sum(increase(http_server_errors_total[15m])) > 0` | 0m | `OK`. The counter has no label and starts at 0, so the first 5xx answer fires it; health probes are not counted |
| Billing webhook in dead letter | `max(billing_webhook_dead_letter_events) > 0` | 0m | `KeepLast`. The gauge counts the rows at each scrape; no series means the database cannot be read |
| Server restarting in a loop | `max(changes(process_start_time_seconds{job="nestjs-server"}[15m])) > 3` | 0m | `OK`. A deploy starts the process 1 or 2 times |
| DB pool exhausted | `sum by (pool) (db_pool_connections{state="waiting"}) > 0` | 5m | `OK`. The series exist when a pool is initialized |

The pools set no `connectionTimeoutMillis`, so a request that finds every connection of a pool in use
waits in the queue of the pool with no limit and no error. The last rule fires for each `pool`
(`regional`, `settings`) whose queue is not empty for 5 minutes. Look in `pg_stat_activity` for a
long query or a transaction that stays `idle in transaction`; when the load is real, raise
`DB_POOL_MAX` within `max_connections` of Postgres. The boot steps refuse to start a node when
`(SERVER_NODES + 1) * DB_POOL_MAX + 5` is above the connections that a database server allows to a
role that is not a superuser; the `+ 1` is the extra node of a rolling deploy, and the 5 are the
boot steps of one node and an administrator session.

Each rule has tests. `monitoring/alert-rules.test.yml` holds, for each rule, a case where it fires and
a case where it stays quiet. `npm run check:alert-rules` (from `server/`, CI job `Repo – Checks`)
turns each rule into a Prometheus rule and runs the cases with promtool, in the `prom/prometheus`
image of `docker-compose.yml`. It fails on a rule with no firing case or no quiet case, on a failed
case, and on a rule whose cases still pass when its comparison is reversed. A new rule gets its two
cases in the same change. The check does not cover `noDataState`, which is a Grafana setting.

**The watch of the monitoring.** Every rule runs in Grafana, so a Grafana that hangs, a Prometheus
that stops or a lost host sends no alert, and Docker does not restart a container that hangs. The
deploy checks the monitoring only at a deploy (`pool.sh health`). Between deploys,
`.github/workflows/monitoring-watch.yml` (cron every 15 min) logs in to the host and runs
`scripts/monitoring-check.sh` for each cell of the host. The check fails when Grafana does not answer
`/api/health`, when Prometheus does not answer `/-/healthy`, or when an alert rule has no evaluation
in the last 5 min (Grafana answers `/api/health` with a hung evaluator), and when Grafana lists
fewer rules than the provisioning. It retries for 3 min, so a deploy that restarts Grafana does not
fail it. A red run is the notice: GitHub mails it, with no dependency on Grafana or on the webhook.
The watch has no way to send a message when all is well.

The login uses its own key, which can run the check only. Set it up once for each watched host:

```bash
ssh-keygen -t ed25519 -N '' -C monitoring-watch -f monitoring-watch
# On the host, as deploy, append one line to ~/.ssh/authorized_keys:
#   restrict,command="bash /home/deploy/nexus/scripts/monitoring-check.sh" <content of monitoring-watch.pub>
gh secret set MONITORING_SSH_KEY < monitoring-watch
rm monitoring-watch monitoring-watch.pub
```

The job reads `VPS_HOST`, `VPS_USER` and `VPS_HOST_KEY` as the deploy does, so it watches the host
of the repository secrets. A pool on another host is not watched until the workflow gets a job for
it. GitHub runs a schedule late at high load and can drop a run; the daily `security-watch.yml`
starts 8 to 10 hours after its cron time on this repository (measured 2026-11-18 to 2026-12-06).
The scheduled runs of the watch came 9.5 to 12.2 hours apart (measured 2026-12-07 to 2026-12-09).
GitHub also disables a schedule with no signal (60 days with no activity in a public repository).
So the job "Monitoring watcher schedule" of `deploy.yml` fails the deploy run when the workflow is
not active or its last scheduled run is older than 26 hours; the deploy jobs do not wait for it.
Enable the workflow again in the Actions tab.

Each pool compares the plans and products of its settings with the last ones that it saw, every
10 seconds, and records each change in `audit_logs` of its own database
(`BILLING_CATALOG_CHANGE`, with the values before and after). The alert is expected after a seed that
adds a plan or a product, after SQL that sets price ids, and after a restore of the settings. With
none of them, treat the settings database as breached.

The home pool writes a heartbeat into the settings every 10 seconds, and each pool reports its age.
An old heartbeat in the home pool means that its nodes do not write it. In another pool it means that
the replica of the settings does not follow the primary, so a revoked grant can still be live there.
After a restore of the primary, or when the primary dropped the slot of the replica, refer to
"After a restore of the settings primary" in [server/README.md](server/README.md).

A full Redis still answers PING, so `dependency_up` stays `1`. Production Redis runs with
`--maxmemory 72mb --maxmemory-policy noeviction`, and at the cap it refuses every write: step-up,
MFA and OAuth sign-ins refuse, the rate limits count in each instance only and no mail is queued. The readiness probe reads
`INFO memory` and exports `redis_memory_used_ratio` for the third rule.

The window of 10 minutes is intentional. `SmtpHealthIndicator` keeps its verify result for 5 minutes.
Thus a sample can be one TTL old, and a shorter window alerts on a dependency that already recovered.
The worst-case detection latency is therefore approximately 15 minutes. Before this rule existed, a
dead SMTP server stayed unknown for five and a half weeks.

**The rule reads the minimum of the window, and not the sample, because one healthy sample is not a
recovery.** A mail provider that rejects almost all logins can accept one, and the 5-minute verify
cache then holds that success as a 5-minute plateau of `1`. On the raw gauge the plateau cleared the
condition, Grafana delivered `RESOLVED`, and the next failed check delivered `FIRING` again 11 minutes
later. A `min_over_time` window of 15 minutes ignores one plateau, because the window is longer than
the cache. The cost is the recovery message: a dependency that is healthy again must supply 15 minutes
of healthy samples before the alert clears.

**`KeepLast` for missing data, and not `OK`, because a scrape gap is not a recovery either.** A restart
removes the series until the first readiness probe, and Prometheus marks the series stale after a
failed scrape. With `OK` each gap delivered a `RESOLVED` message, and the alert fired again 10 minutes
later. `Server unreachable` still owns a dead server, and it keeps `for: 5m`.

The delivery goes to one webhook contact point, `ops-webhook`. It reads `$ALERT_WEBHOOK_URL`.

The root notification policy also comes from a file, and it is not optional. Without it, Grafana
continues to route to its built-in email contact point. Grafana would then try to deliver the message
"mail is down" by mail.

**To set up the receiver:** make a webhook endpoint that accepts a `POST` with a JSON body. An n8n
*Webhook* node with the method `POST` and "Respond immediately" is sufficient. Then store its URL as
the `ALERT_WEBHOOK_URL` secret of the pool. Use its public address (for n8n behind the host Caddy:
`https://<domain>/n8n/webhook/<id>`): Grafana is on no network of another project, so a container
name such as `http://n8n:5678` resolves nowhere, and `scripts/sync-prod-env.sh` stops the deploy
for a host with no dot.

The deploy stops while that secret is empty. Grafana refuses to start with an empty
webhook URL, and it would stop the monitoring stack.

**A pool with no receiver:** set the variable `ALERT_DELIVERY` of the environment of the pool to
`none` (unset or `webhook` is the default above). The deploy then removes `ALERT_WEBHOOK_URL` from
the root `.env` of the pool, and Grafana keeps the placeholder receiver of `docker-compose.yml`,
a closed port of its own loopback address. Grafana starts, evaluates the rules and shows them in its
UI, but no alert leaves the host, and each deploy prints a warning. Any other value stops the deploy.
`scripts/check-grafana-boot.sh` (CI, `Repo – Checks`) starts Grafana of `docker-compose.yml` with
the provisioning of the repository in each mode and checks its health and its receiver.

The payload has the Alertmanager shape. It holds `status`,
`alerts[].labels.{alertname,dependency,severity}` and
`alerts[].annotations.{summary,description}`. Do the routing on `severity` (`warning` or `critical`)
or on `dependency` in the receiver, and not in Grafana.

### Resource limits

Each service declares a conservative `mem_limit` as defense in depth. Thus one container with a leak
or a runaway process cannot take the memory of the others.

Each cap comes from the memory profile of its own service. Each cap is above the measured peak working
set of the container, and the startup spike and the migration spike are included. The caps are not
the steady-state value. Thus they hold on each host that runs the stack.

| Service | `mem_limit` | `mem_reservation` |
|---|---|---|
| server | 384m | 128m |
| db | 256m | 96m |
| grafana | 384m | 192m |
| prometheus | 192m | - |
| loki | 160m | - |
| redis | 96m | - |
| log-collector | 32m | - |
| mail | 64m | - |
| client | 64m | - |

A limit is a ceiling and not a reservation. Thus the sum of the limits can be more than the available
RAM. The container swap stays at the default, because the compose file sets no `memswap_limit`. Thus a
container can spill to swap before the kernel stops a process with an OOM kill.

### Container hardening

Each service runs with `security_opt: no-new-privileges:true` and `cap_drop: ALL`.

The official entrypoints of two images start as root and drop the privileges with `gosu`. Those two
images keep only the minimal capabilities for that drop. `redis` keeps `SETUID` and `SETGID`. `db`
keeps `CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID` and `SETUID`, for initdb, for chown and for the
privilege drop.

`server`, `client`, `prometheus`, `grafana` and `loki` already run as a non-root user on a high port.
`log-collector` runs as `65534` (`nobody`). They need no capability.

`loki` and `log-collector` have no shell and no HTTP client in their images, so they have no
`healthcheck`; `scripts/pool.sh health` requires them to run, and counts them as monitoring. Its log
query (a line of each server node, sent from the `grafana` container) shows that both answer.

Each service also declares a `healthcheck`. Thus `restart: unless-stopped` recovers a container that
runs but does not answer, and not only a container that stopped. `prometheus` uses `/-/healthy` and
`grafana` uses `/api/health`. They join the existing checks on db, redis, server and client.

### Docker environment variables

Set these variables in `server/.env`, beside the standard server variables. They make an initial
administrator account at the first startup:

```
ADMIN_EMAIL=admin@yourdomain.com
ADMIN_PASSWORD=YourSecurePass1
ADMIN_NAME=Admin
```

The administrator seeder is idempotent. It skips the creation when the user already exists. It does
nothing when `ADMIN_EMAIL` is empty.

Set `GRAFANA_ADMIN_PASSWORD` as a shell environment variable before you run `docker-compose up`. It
controls the Grafana administrator password. The default is `admin`, and it is for local use only.

In production that default never applies. The `deploy-pool.yml` workflow stops before
it touches a container when the `GRAFANA_ADMIN_PASSWORD` secret is empty. Thus a cleared secret fails
the deploy loudly, and it does not ship `admin`/`admin` silently.

#### Grafana access

Grafana listens on `127.0.0.1:3001` of the host (`GRAFANA_HOST_PORT` changes the port). On a local
machine, open http://localhost:3001. On a server, open an SSH tunnel first:

```bash
ssh -L 3001:127.0.0.1:3001 <user>@<host>
```

Then open http://localhost:3001 on your machine. Do not add a reverse-proxy route to Grafana.

#### Logs of the pool

The Docker daemon sends the stdout of each server node to `log-collector` (Fluent Bit) through the
`fluentd` log driver of the `server` service, on `127.0.0.1:${LOG_FORWARD_PORT:-24224}` of the host.
Each cell on one host needs its own `LOG_FORWARD_PORT`. The collector writes the lines into `loki`,
the log store of the pool, which keeps them for 14 days (the period of the privacy policy: the lines
hold the client IP address and user agent). `docker logs` still shows each node, from the local copy
of the daemon. The driver connects in the background, so a collector that is down does not stop a
node from starting or stopping; the lines of that time stay in `docker logs` only.

The collector has no Docker socket and no host path, so it cannot read the env of a container or
the logs of another project on the host. `loki`, `log-collector` and `grafana` share the compose
network `logs`, and `loki` is on no other network, so the server and the client cannot read, forge
or flood the lines. Loki refuses its deletion API (`deletion_mode: disabled`): a line stays until
the 14 days end. Each stored line is the JSON line of the server, with the
labels `pool` and `service` and the node (container name) as structured metadata.

To find one request in Grafana (Explore, data source Loki):

```
{service="server"} |= "<X-Request-Id>"
```

The `node` field of the result names the node that served it. `| json` gives the fields of the line,
for example `{service="server"} | json | level >= 40` for the warnings and errors of every node.

### Deploy pipeline

`.github/workflows/deploy.yml` starts manually (`workflow_dispatch`) or on a push to `master`. It
builds the Docker images locally and scans them with Trivy for CRITICAL findings. It pushes
to GHCR only after the two scans pass. Then it deploys to each pool with health checks and an automatic
rollback. Last, after a healthy deploy, it orphans the resources whose controller the build removed.

The deploy starts the stack with `scripts/pool.sh up`, which rolls the server nodes one at a time
(see "Start and replace the server nodes" above). Its `docker compose up -d` of the other services
has a bound of `timeout 300`. Compose waits without a limit
for a `depends_on` target that stays in `health: starting`, and such a wait consumed the whole SSH
budget of two deploys on 2026-09-16. The health check, the rollback and the write of `.deployed-sha`
all come after that command, thus an unbounded wait left production with a release that no file on
the host recorded. The bound gives the decision back to the deploy script.

Grafana reads `monitoring/grafana/provisioning/` at startup only, and that directory is a bind mount.
Thus `docker compose up -d` does not apply a changed alert rule, datasource or contact point. The
deploy compares the directory against the commit of the last successful deploy, and it restarts the
Grafana container only when a file in it changed. It does the same for `monitoring/prometheus.yml`
(Prometheus), `monitoring/loki/` (Loki) and `monitoring/fluent-bit/` (the log collector).

`.github/workflows/rebuild.yml` is a weekly rebuild on Sunday at 03:00 UTC. It collects the OS
security patches. It rebuilds the images with `no-cache`, scans them and deploys them. It also
snapshots the current images as `:pre-rebuild` for a safe rollback.

On a HIGH or CRITICAL finding, the rebuild workflow calls `scripts/auto-patch-cves.sh`. That script
upgrades the vulnerable Alpine packages, with the stable repositories first and edge as the fallback.
It does this through a `CVE_PATCHES` block in the Dockerfile. Then it scans again and opens a patch
PR.

If the script cannot resolve a CVE, it opens a tracking issue with the label
`auto-patch-blocked`. The issue holds the `apk` resolver conflict. One example of such a condition is
a fix that conflicts with a pinned sibling package. The deploy stays blocked until a person acts.

`.github/workflows/edge-patch-cleanup.yml` is a quarterly check. It makes a PR that removes the
`CVE_PATCHES` blocks from the Dockerfiles when the base image already has the fixes.

The two paths above open their pull request with `GITHUB_TOKEN`. GitHub does not start a workflow run
for an event that this token raises. Thus those PRs arrive with no CI behind them.

For that reason the body of each PR starts with a necessary first action: close the pull request and
open it again. That is an event from a person, and it starts the full suite. Do not merge one of those
PRs until the checks are green, because the two change the Dockerfiles that build the production
images.

`.github/actions/preseed-ssh-client` is a local composite action. It installs the `drone-ssh` client
that `appleboy/ssh-action` uses, before that action runs.

`appleboy/ssh-action` downloads its worker binary from a GitHub release at each invocation. It stops
the job when that URL is not available. That is how a deploy failed after six sequential 503 answers.

The composite action restores the binary from the Actions cache, compares it with a pinned sha256, and
installs it where the action looks for it. Thus the action skips its own download.

Two properties follow. In the steady state a deploy contacts no third-party release URL. Also, a
digest pins the executable that runs with the SSH key of the VPS, and the workflow does not trust the
file on arrival.

The pinned version and the checksum are in that one file. Change the two together, and take the value
from the `checksums.txt` file of the release.

Each workflow that opens an SSH session to a VPS uses the composite action. Those workflows are
`deploy-pool.yml`, `deploy.yml`, `rollback.yml` and `rotate-keys.yml`.

The same action also computes the SHA256 fingerprint of the `VPS_HOST_KEY` secret and gives it as an
output. Each of the four workflows passes that output to the `fingerprint` input of the SSH action.

That fingerprint is what makes the client verify *which* host it authenticates to. With no fingerprint
the client accepts the key of whichever host answers. A runner starts each run with an empty
`known_hosts` file. Thus the first-use trust gap opens again at each deploy, with the deploy key and
the secrets of the pool on the other side of it.

The derivation lives in the composite action, thus it is in one place and not in four. An empty secret
fails the step, and it does not restore the unverified behavior silently.

The `resolve` job of `rollback.yml` does not check out the repository. Thus it writes
`~/.ssh/known_hosts` from the same secret itself, and it connects with `StrictHostKeyChecking=yes`.

`.github/dependabot.yml` keeps the `@sha256` base-image digests in `server/Dockerfile` and
`client/Dockerfile` current. It uses the docker ecosystem each week, and it ignores a major bump of
`node` and of `nginx`. Thus a build is reproducible and still gets reviewed upstream base updates.

The two deploy paths refresh the checkout on the host with `git_authed_retry pull --ff-only`. Then
they check out `docker-compose.yml` at the commit of the images that they deploy. Thus a merge that
lands during a deploy cannot pair a newer compose file with older images. `rollback.yml` does the same
for its own target SHA. The next run restores the file before it pulls.

That fetch is authenticated. The host clone talks to GitHub over HTTPS and the repository is public,
so the fetch used to go out anonymous. On 2026-08-31, for about 15 minutes, GitHub answered the
anonymous `POST /git-upload-pack` from this host with 401 and `WWW-Authenticate: Basic`, and git
answers a 401 by asking a credential helper and repeating the request. The clone had no helper, so git
tried to prompt, and a deploy has no terminal. The deploy then died on
`fatal: could not read Username for 'https://github.com'` before it touched a container. Anonymous
samples taken after the window all answered 200, so the fault was an episode rather than a new rule.
`git_authed` adds a helper that reads `GH_FETCH_TOKEN` from the environment at the moment git runs it,
so the token stays out of the process table. `git_authed_retry` adds 3 attempts for a transient
network failure. `GH_FETCH_TOKEN` carries the job's own `GITHUB_TOKEN`, and each deploy job declares
`permissions: contents: read`, so the forwarded token is read-only and expires with the job.

Each workflow that touches the VPS shares the `deploy-production` concurrency group, thus there is no
race condition. `rollback.yml` is the one member with `cancel-in-progress: true`. Thus an emergency
rollback stops whichever run holds the group, and it does not wait behind it. Without that setting, a
wedged deploy blocks the rollback that must undo it.

Each job that opens an SSH session also has a `timeout-minutes` value. A person observed that the
connect timeout and the command timeout of the SSH action do not always end a session against a host
that does not answer.

#### Deploy list of the pools

`.github/deploy-pools.json` lists the regions that have a pool, the home region first. An entry is
`{ "region": "intl", "serverNodes": 2 }`: the region, and the number of server nodes of its pool.
`scripts/deploy-list.mjs` is the one reader of the file: `deploy-pools.yml` takes the regions from
it, `deploy-pool.yml` takes `serverNodes` of its pool, and `Repo – Checks` runs its `check` and
`--self-test`. `scripts/sync-prod-env.sh` writes the count into the root `.env` of the pool as
`SERVER_NODES`, so a rollback, a key rotation and a manual `scripts/pool.sh` keep the count. Each
pool is a GitHub environment with the name of its region. `deploy.yml` and `rebuild.yml` call
`deploy-pool.yml` for the home pool, then for each other pool. When the home pool fails, the others
stay on the previous build. When another pool fails, it rolls back alone and the rest continue.
`rollback.yml` rolls every pool back to one build. `rotate-keys.yml` rotates the keys of one pool.
`npm run check:regions` (from `server/`) refuses a list that does not match the regions of the code.

A job reads a repository secret when its environment has no secret of that name. With one pool the
repository secrets therefore stay valid. Before a second pool goes into the list:

1. Make an environment for each region, and let only the `master` branch use it.
2. Set each secret of the inventory below in each environment, with its own value.
3. Delete those secrets from the repository. `CI_JWT_SECRET` stays a repository secret. The deploy
   refuses a list of several pools while another repository secret exists.
4. Set the repository secret `CI_SECRET_DIGEST_KEY` once:
   `openssl rand -hex 32 | gh secret set CI_SECRET_DIGEST_KEY`. No person needs its value.

With several pools, each deploy, rebuild, rollback and key rotation first runs
`scripts/check-pool-secrets.mjs`. A job in the environment of each pool writes an HMAC of each secret
value with that key, and a job with no environment refuses a value that two pools hold, also under
two names (`DB_PASSWORD` of one pool and `ADMIN_PASSWORD` of another). The output names the pools and
the secrets, never a value. The settings in `SHAREABLE_SETTING_NAMES` of the script
(`SMTP_DKIM_SELECTOR`, `SMTP_FROM`, `VPS_USER`, `MFA_REQUIRED_FOR_ADMINS`) are not compared. A new secret that
two pools may share on purpose goes into that list only when its value is not a credential.

#### Rollback over the move of the settings schema

The release of 2026-11-25 moves the settings tables from `public` into the `settings` schema
(`MoveSettingsToSchema1795700000000`). A build before it reads `"public"."roles"` and does not start
on the moved schema. The boot steps check the two role passwords before the first migration, so a
missing `DB_REGIONAL_PASSWORD` or `DB_SETTINGS_PASSWORD` stops the new build with the old schema in
place, and the automatic rollback works. If the new build fails after the move, the automatic
rollback starts an old build that cannot start. Then, on the host:

1. With the image of the new build, move the tables back. The image has no `npm`, so the step calls
   the TypeORM CLI directly:
   `docker compose run --rm --entrypoint "" server node node_modules/typeorm/cli.js migration:revert -d dist/server/src/settings-data-source.js`.
   Its `down()` moves the tables and the change log function back into `public`.
2. Move the migrations table of the settings set back, because the old build reads it in `public`:
   `docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "ALTER TABLE settings.settings_migrations SET SCHEMA public"'`.
3. Run `rollback.yml` to the previous SHA.

A local probe of 2026-11-25 ran steps 1 and 2 on a migrated database: every table, the
`settings_migrations` row of the settings baseline and the change log function were in `public`
after them, which is the layout of the previous build.

Do this only when the rollback must go to a build before 2026-11-25. A rollback between two later
builds needs no step.

### Production credentials and secrets

**Model.** Each production secret is a **GitHub secret** of the environment of its pool, and that is the
single source of truth. While the deploy list has one pool, the repository secrets serve it (see
[Deploy list of the pools](#deploy-list-of-the-pools)).

On each `deploy.yml` and `rebuild.yml` run, after the `git pull`, `scripts/sync-prod-env.sh` writes
the secrets into the VPS file `server/.env`. It also writes `DB_PASSWORD` into the root `.env` file.
In this section, a pool other than the home pool has `cells/<region>/server/.env` in place of
`server/.env` and `cells/<region>/.env` in place of the root `.env`.
Thus the env files on disk are a **derived artifact**. A rebuild of the VPS from nothing restores the
credentials, and it does not drop the email, authentication or DB access silently.

The script writes a secret **only when it is not empty**. An unset secret leaves the value on disk
unchanged. Thus it is safe to add a key before a person fills its secret.

The script also writes the configuration that is not a secret, so no key of the two env files is
written by hand:

- the variables of the environment of the pool (refer to the variable inventory below);
- the production configuration of every pool, as constants of the script: `REQUEST_LOG_LEVEL=warn`,
  `DB_LOGGING`, `DB_SLOW_QUERY_THRESHOLD`, `JWT_ALGORITHM=RS256`, `JWT_EXPIRATION` and
  `JWT_REFRESH_EXPIRATION`;
- `SERVER_IMAGE` and `CLIENT_IMAGE` in the root `.env`, from the owner of the images.

It removes the keys of `DEFAULT_KEYS` in the script (`APPLICATION_PORT`, `DB_PORT`, the DB pool
settings and others): the server default or `docker-compose.yml` gives their value. It does not
touch `JWT_MIN_IAT` (`rotate-keys.yml`), `PROXY_SUBNET` (`scripts/pool.sh`), `CORS_ORIGINS` and the
`SETTINGS_*` keys of a cell.

**How `scripts/sync-prod-env.sh` operates.** The deploy workflow exports the managed keys as
environment variables, from `${{ secrets.* }}`. Then it runs the script from the checkout root on the
VPS. For each managed key the script calls an `upsert KEY VALUE FILE` helper. That helper does four
things:

1. **It skips an empty value.** If the secret is unset or empty, the key on disk stays exactly as it
   is. For that reason it is safe to add a new managed key before its secret exists.
2. **It replaces the line or appends it.** It removes an existing `KEY=` line and writes a new
   `KEY=value` line. Thus there is never a duplicate line, and the value updates in place.
3. **It escapes each `$` as `$$`.** Docker Compose interpolates both `server/.env` (an `env_file`)
   and the root `.env`, so an unescaped `$` starts a variable reference and the container gets the
   value cut at that point. Compose reads `$$` back as one `$`. `--self-test` checks this rule, and
   the `Repo – Checks` CI job runs it.
4. **It writes atomically.** It builds a temporary file and moves it over the target. Thus a crash in
   the middle of a write cannot leave a half-written env file.

The script targets `server/.env` for each managed key. It also mirrors `DB_PASSWORD` into the root
`.env` file, which the `db` postgres service reads. Then it sets the mode of the two files to `600`.

The script keeps each other line of `server/.env` byte for byte, including `JWT_MIN_IAT` and each
comment. The header comment of the script is the authoritative reference for the key list.

**Secret inventory:**

| GitHub secret | Used by | Injected into | Notes |
|---|---|---|---|
| `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` | all VPS workflows | - (SSH auth) | How Actions reaches the VPS |
| `VPS_HOST_KEY` | all VPS workflows | - (SSH host verification) | The public key of the VPS host, as one line in the `ssh-keyscan` output format. Each SSH job verifies the far side against it before it authenticates. Thus a redirected connection cannot collect the deploy key and the secrets with it. **An empty value fails the job by design**, because the SSH client skips the verification silently when it has no key to compare against. **The value must be the ECDSA key of the host.** The host answers with the host key that the client asks for. The Go client inside `drone-ssh` prefers `ecdsa-sha2-nistp256`. Thus an `ssh-ed25519` value fails each job with `host key fingerprint mismatch`. Local OpenSSH prefers ed25519 and verifies against such a value without an error, thus the incorrect key looks correct. Take the key again if a person reinstalls the host: run `ssh-keyscan -t ecdsa <host>` and compare it with `/etc/ssh/ssh_host_ecdsa_key.pub`, read on the host itself. A reboot or a resize keeps the same key. |
| `GITHUB_TOKEN` | all | `GH_FETCH_TOKEN` on the VPS (deploy, rebuild, rollback) | Actions supplies it automatically. It logs the build jobs in to GHCR, and the deploy jobs of `deploy-pool.yml` and `rollback.yml` forward it to the host so the `git` fetch there is authenticated. Those jobs pin `permissions: contents: read`, so the forwarded copy is read-only and expires with the job. |
| `GRAFANA_ADMIN_PASSWORD` | deploy, rebuild | `docker-compose.yml` `${}` | Environment of the Grafana container. An empty `GRAFANA_ADMIN_PASSWORD` stops the deploy, thus production gets no silent `admin` default. |
| `ALERT_WEBHOOK_URL` | deploy, rebuild | root `.env`, then `docker-compose.yml` `${}` | The address to which Grafana POSTs a firing alert. An empty value stops the deploy, because Grafana exits at startup when a provisioned webhook has no URL. Not read when the variable `ALERT_DELIVERY` of the pool is `none`. Treat the URL as a capability: a person who can POST to it can inject false alerts. |
| `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` | deploy, rebuild, rotate-keys | `server/.env` | The RS256 keypair, as base64 PEM |
| `DB_PASSWORD` | deploy, rebuild | `server/.env` and root `.env` | It must be equal to the password of the postgres volume. Refer to the caution below |
| `DB_REGIONAL_PASSWORD`, `DB_SETTINGS_PASSWORD` | deploy, rebuild | `server/.env` | The passwords of the login roles of the server (`app_regional`, `app_settings`). The boot steps set them in Postgres on each start, so a change of the secret takes effect on the next deploy. An empty value stops the boot |
| `GOOGLE_CLIENT_SECRET`, `FACEBOOK_CLIENT_SECRET`, `VK_CLIENT_SECRET` | deploy, rebuild | `server/.env` | The OAuth client secrets |
| `ADMIN_PASSWORD` | deploy, rebuild | `server/.env` | The password of the initial administrator |
| `MFA_ENCRYPTION_KEY` | deploy, rebuild | `server/.env` | The AES-256-GCM key of the two-factor secret column. It is not stored with the data it protects. While the secret is empty, two-factor enrolment answers HTTP 501 and nothing else changes |
| `MFA_REQUIRED_FOR_ADMINS` | deploy, rebuild | `server/.env` | Not a credential, but carried the same way because this is the only channel that survives a from-scratch rebuild of the host. Set it to `true` to make two-factor authentication mandatory for every account with a super role. It has no effect while `MFA_ENCRYPTION_KEY` is empty |
| `SMTP_FROM`, `SMTP_DKIM_SELECTOR`, `SMTP_DKIM_PRIVATE_KEY` | deploy, rebuild | `server/.env`; `MAIL_DOMAIN` in `.env` | Outgoing email through the `mail` relay of `docker-compose.yml`, which sets the other `SMTP_*` values. The sender address, and the DKIM key with which the server signs. The script writes the domain of `SMTP_FROM` as `MAIL_DOMAIN`, the one sender domain that the relay accepts, and removes an older `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` from `server/.env` |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | deploy, rebuild | `server/.env` | The Cloudflare Turnstile CAPTCHA on `/register`, `/forgot-password` and `/resend-verification`. The site key is public, but the workflow injects it in the same way for safety during a rebuild. `docker-compose.yml` selects `CAPTCHA_PROVIDER=turnstile`, thus the boot is refused while one of the two is empty. Refer to [Enabling CAPTCHA in production](server/README.md#enabling-captcha-in-production) |
| `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `YOOKASSA_SHOP_ID`, `YOOKASSA_SECRET_KEY` | deploy, rebuild | `server/.env` | The credentials of the billing providers. Billing stays hidden until the full pair of a provider has a value. YooKassa also needs `REDIS_URL`. Keep them empty until a person connects a provider |
| `PADDLE_CLIENT_TOKEN` | deploy, rebuild | `server/.env` | The public client-side token of Paddle.js. It is not a credential, but the workflow injects it in the same way, as it does for `TURNSTILE_SITE_KEY`. Without it no Paddle payment can complete |
| `CI_JWT_SECRET` | ci.yml | - (CI tests only) | Production does not use it. The `Server E2E` job runs on HS256, thus the value must hold a minimum of 32 characters |
| `CI_SECRET_DIGEST_KEY` | deploy-pools.yml | - (the secret check of the pools) | A repository secret, not a secret of a pool. The HMAC key of `scripts/check-pool-secrets.mjs`, which refuses a secret value of two pools. Needed only when the deploy list has several pools; the check refuses a value shorter than 32 characters. Refer to [Deploy list of the pools](#deploy-list-of-the-pools) |

> **Caution about `DB_PASSWORD`.** Postgres writes the password into its data volume at the first
> initialization. A change of the `DB_PASSWORD` secret does **not** change the key of an existing
> volume, and the application then cannot connect. Keep the secret equal to the live password. To
> rotate it truly, change it inside postgres too.

**Variable inventory.** The configuration of a pool that is not a secret is a variable of the
GitHub environment of the pool (`gh variable set <NAME> --env <region> --body <value>`).
`deploy-pool.yml` forwards it, and `scripts/sync-prod-env.sh` writes it.

| GitHub variable | Injected into | Notes |
|---|---|---|
| `CLIENT_URL` | `server/.env` | The origin and path of the SPA, for the links in the mail and the OAuth redirects. **An empty value stops the deploy** before any write |
| `DB_NAME`, `DB_USER` | `server/.env` and root `.env` | The database and the administrator login of the pool, for the server and the `db` service. They must be equal to the values of the postgres volume. **An empty value stops the deploy** before any write |
| `ADMIN_EMAIL` | `server/.env` | The email of the initial administrator. An empty value removes the key, and the boot then creates no administrator |
| `GOOGLE_CLIENT_ID`, `FACEBOOK_CLIENT_ID`, `VK_CLIENT_ID` | `server/.env` | The OAuth client IDs of the pool (public values). An empty value removes the key |
| `ALERT_DELIVERY` | - (read by the script) | `webhook` (or unset) or `none`. Refer to "A pool with no receiver" |

`CORS_ORIGINS` stays unset in production: Caddy serves the client and the API from one origin.

**Checklist to provision a VPS from nothing:**

1. Install Docker and Compose, and write `/etc/docker/daemon.json` of "Host Docker daemon" (log
   rotation and the mirror) before the first container starts. Make the `deploy` user and the
   directory `/home/deploy/nexus`. Clone the repository there. Get port 25 out opened at the
   provider, the PTR of the address set to the sender domain, and the SPF of the sender domain set
   to the address (see "Move a cell to another host", step 1).
2. Create the proxy network of the cell, `docker network create nexus-intl-proxy`, and join the host
   Caddy to it (refer to "The proxy network of a cell"). Make sure that Caddy imports
   `deploy/caddy/cell.caddy`.
3. Fill each GitHub secret and each GitHub variable in the two inventories above.
4. Make an empty `server/.env` and an empty root `.env` (`chmod 600`). The deploy writes every key.
5. Start `deploy.yml` with `workflow_dispatch`. The sync script fills the two env files. The
   stack starts, and `/api/health/ready` reports `database/settingsDatabase/redis/smtp: up`.

---

## API Documentation

The Swagger documentation is at http://localhost:3000/swagger. It is available while the server runs
in the `local` or `development` environment. To enable it in another environment, set
`SWAGGER_ENABLED=true`.

The base URL of the API is `/api/v1`.

### Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/auth/register` | None | Register a new user |
| POST | `/auth/login` | None | Log in. Sets the `refresh_token` HttpOnly cookie and returns an access token |
| POST | `/auth/refresh-token` | None | Refresh the access token. Reads the `refresh_token` cookie and rotates it |
| POST | `/auth/logout` | Bearer | Log out this device. It ends the session the `refresh_token` cookie belongs to, leaves the other devices signed in, and cancels a started OAuth link. It answers `Clear-Site-Data` |
| GET | `/auth/sessions` | Bearer | List the signed-in devices of the caller: session id, `current`, the User-Agent sent at sign-in, the IP address of the latest sign-in or refresh with its country code and city (null without a GeoIP database), start time and last refresh |
| DELETE | `/auth/sessions/:sessionId` | Bearer + step-up | End one other device. An unknown id and an id of another account both answer 404; the own session answers 403 |
| DELETE | `/auth/sessions` | Bearer + step-up | End every device of the account except the caller |
| GET | `/auth/profile` | Bearer | Get the profile of the current user |
| PATCH | `/auth/profile` | Bearer | Update your own profile: the name and the password. A password change needs a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one (a code does not replace it), a `code` for a user with OAuth only that carries an authenticator, and a `reauth_proof` cookie minted for `password_set` for a user with OAuth only and no authenticator. The change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio, thus a reset link or a confirmation link mailed before it is dead. With `removeLinkedProviders: true` (the page sends it checked), a password that replaces an existing one also removes every linked sign-in provider; the password-changed mail names the providers that still sign in |
| POST | `/auth/profile/residence` | Bearer | Declare the country of residence of an account that has none (`residenceCountry: null` in the user). No grant is needed, so every account can answer. The region is checked first, as at registration (409 `residenceOtherRegion` or `residenceRegionNotServed`, nothing written); then the column is written only while it is empty: an account that has a country, or the second of two concurrent declarations, gets 409 `residenceAlreadyDeclared`. A first declaration grants nothing, so it needs no step-up. The client asks such an account on `/residence` before any other signed-in page; an account that can open the admin panel (staff) is not asked |
| PATCH | `/auth/profile/residence` | Bearer | Change the declared country. Needs `update:Profile` and a step-up with the operation `residence_change` (the current password, a code from the authenticator, or a provider proof). The region is checked before the step-up, so a refused country spends no factor. The write is keyed on the country the step-up read: a concurrent change gets 409 `residenceConflict`. The same country changes nothing. A change writes a `USER_UPDATE` audit row and mails a notice with both countries to the owner. The profile page offers it on the "Country of residence" card |
| POST | `/auth/profile/email/initiate` | Bearer | Start a self-service email change. Needs `update:Profile`, as `PATCH /auth/profile` does. Throttled to 3 calls each hour. Requires a step-up: the current password, a code from the authenticator, or a provider proof |
| POST | `/auth/profile/email/confirm` | None | Confirm an email change with the token from the new address. Applies the change in a transaction and revokes each session |
| GET | `/auth/oauth/:provider` | None | Start an OAuth login. The providers are google, facebook and vk |
| GET | `/auth/oauth/:provider/callback` | None | Callback of the OAuth provider |
| POST | `/auth/verify-email` | None | Verify an email address with a token |
| POST | `/auth/resend-verification` | None | Send the verification email again. A deactivated account gets no token and no mail. A CAPTCHA token is necessary near the rate limit |
| POST | `/auth/forgot-password` | None | Request a password reset email. A CAPTCHA token is necessary near the rate limit |
| GET | `/auth/captcha-config` | None | Public CAPTCHA configuration: the site key and the enabled flag |
| GET | `/config/region` | None | The data region of this deployment and the regions that take new accounts (`publicRegions`) |
| POST | `/auth/reset-password` | None | Reset the password with a token. Ends every session and removes every linked sign-in provider, with one `OAUTH_UNLINK` audit row each (`source: 'password_reset'`) |
| POST | `/auth/oauth/reauth-init` | Bearer | Start a step-up re-authentication for an account that holds no password. The body names the operation the proof is for. Sets a short-lived cookie tied to the authorization flow that starts next. The callback mints a `reauth_proof` cookie for that operation, and only when the provider identity already belongs to the caller |
| POST | `/auth/oauth/link-init` | Bearer + step-up | Start an OAuth account link. The body carries the current password, or the account proves itself with a `reauth_proof` minted for the operation `oauth_link`. A linked provider signs the account in and outlives every session, thus a stolen session must not plant one. Sets a cookie with a short life, thus the OAuth flow that starts next attaches the provider to the current user. The flow that starts next claims it, and no other flow can use it. A logout cancels it |
| POST | `/auth/oauth/exchange` | None | Exchange the OAuth-data cookie from the callback for the auth response: an access token and a refresh cookie. The session is issued here, not at the callback, after the session of the presented refresh cookie ends. An account that was deactivated or deleted since the callback gets the 401 of a bad cookie, and so does a cookie issued before the last session revocation of the account (a password change or reset, an email change, an administrator action, a role change). An account that carries a second factor gets the same challenge the login route gives, and no refresh cookie. The payload is spendable once, thus a replay inside its 60 seconds is refused |
| POST | `/auth/oauth/signup` | None | Create the account of a provider identity that no account holds, after the user declares the country of residence; the credential is the `oauth_signup` cookie from the callback. A country of another region is refused as at registration and keeps the cookie. Then signs the new account in |
| GET | `/auth/oauth/accounts` | Bearer | List the linked OAuth accounts |
| DELETE | `/auth/oauth/accounts/:provider` | Bearer | Unlink an OAuth provider |
| GET | `/auth/permissions` | Bearer | Get the resolved permissions of the current user |
| GET | `/users/cursor` | `users:search` | List the users with cursor (keyset) pagination. `includeDeleted=true` adds the soft-deleted rows |
| GET | `/users/search/cursor` | `users:search` | Search the users with cursor pagination. The filters are `q` (a substring across the id, email and name), `email`, `name`, `role` (an exact role name), `ids` (a comma-separated list of at most 100 user ids), `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword` and `isLocked` (`lockedUntil` later than now). `includeDeleted=true` adds the soft-deleted rows. A string filter has a cap of 255 characters. A boolean filter accepts `true` or `false` only, and each other value is a 400 |
| GET | `/users/:id` | `users:read` | Get a user by ID |
| GET | `/users/:id/permissions` | `users:read` | Get the effective permissions: the roles, the resolved permissions and the packed CASL rules |
| POST | `/users` | `users:create` | Create a user |
| PATCH | `/users/:id` | `users:update` | Update a user: the email, the name, the password, `isActive` to deactivate or reactivate, and `unlockAccount`. A password change, an email change or a deactivation revokes the sessions of the target. A password change or an email change also removes every linked sign-in provider of the target, with one `OAUTH_UNLINK` audit row each (`source: 'admin'`). An email change also audits both addresses under `USER_EMAIL_CHANGE_COMPLETE` with `source: 'admin'`. A password change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio on the target, and an email change or a deactivation clears the same five fields. A password change or a change to a different email of another account needs a step-up of the CALLER in the same body: `currentPassword`, or `code` from the authenticator of the caller, and an email change mails the old address with the new one masked. On the caller's own record both are refused with 403 `errors.users.credentialSelf`: the profile changes them |
| DELETE | `/users/:id` | `users:delete` | Soft-delete a user. Sets `deleted_at` and revokes the sessions |
| POST | `/users/:id/restore` | `users:delete` | Restore a soft-deleted user. Clears `deleted_at` and does not change `isActive` |
| POST | `/users/:id/mfa/reset` | `users:update` | Reset the two-factor enrolment of another user who lost the authenticator and the recovery codes. Needs a step-up of the CALLER (`currentPassword` or `code`). Refused for the caller's own account and for an account with no factor. Ends every session of the target, audits `MFA_RESET_BY_ADMIN` and mails the owner |
| POST | `/users/:id/sessions/revoke` | `users:update` | End every session of another user on every device. No step-up and no body. Refused for the caller's own account, who uses `DELETE /auth/sessions`. Audits `SESSION_REVOKE` with `details: { scope: 'all', source: 'admin' }` |
| POST | `/roles` | `roles:create` | Create a role |
| GET | `/roles` | `roles:read` | List the roles with their permissions |
| GET | `/roles/:id` | `roles:read` | Get a role by ID |
| PATCH | `/roles/:id` | `roles:update` | Update a role |
| DELETE | `/roles/:id` | `roles:delete` | Delete a role |
| GET | `/roles/permissions` | `roles:read` | List each available permission |
| GET | `/roles/:id/permissions` | `roles:read` | Get the permissions of one role |
| PUT | `/roles/:id/permissions` | `roles:update` | Replace the full permission set of a role |
| POST | `/roles/:id/permissions` | `roles:update` | Assign permissions to a role |
| DELETE | `/roles/:id/permissions/:permId` | `roles:update` | Remove a permission from a role. Answers 404 when the role does not hold the permission |
| POST | `/roles/assign/:userId` | `roles:assign` | Assign a role to a user. Answers 404 when the user is unknown or soft-deleted |
| DELETE | `/roles/assign/:userId/:roleId` | `roles:assign` | Remove a role from a user. Answers 404 when the user is unknown or soft-deleted, or does not hold the role |
| GET | `/notifications/stream` | Bearer | The SSE stream. It pushes `session_invalidated`, `permissions_updated`, `user_crud_events`, `user_list_stale` and `notification_created`. `user_crud_events` goes only to a client whose `users:search` covers the changed user; `user_list_stale` goes to each client that may search users. One user can hold at most 10 open streams; the next one gets 429 |
| GET | `/notifications` | Bearer | The caller's stored billing notices, newest first, cursor paginated |
| GET | `/notifications/unread-count` | Bearer | `{ unread }`, the number of the caller's unread notices |
| POST | `/notifications/:id/read` | Bearer | Mark one notice of the caller as read (204). A notice of another user answers 404 `errors.notifications.notFound` |
| GET | `/rbac/resources` | `permissions:read` | List each resource, ordered by name. The user permissions page reads the display names from it |
| PATCH | `/rbac/resources/:id` | `permissions:update` | Update the display data and the offered actions of a resource. Answers 422 for an action that the code does not check |
| POST | `/rbac/resources/:id/restore` | `permissions:update` | Restore an orphaned resource. Answers 409 when no controller registers it |
| GET | `/admin/audit-logs` | `audit:search` | List the audit log of the region of the pool, newest first, cursor paginated. Filters: `q` (actor email, target ID, IP or request ID), `action` (one `AuditAction`). No role has the grant by default, so only a super role sees it |
| PUT | `/admin/regions/:region` | `regions:update` | Open or close a region for new accounts (`{ public }`). No role has the grant by default, so only a super administrator can call it. The home region answers 403 `errors.regions.cannotCloseHome`; a pool of another region answers 409 `errors.regions.settingsReadOnly`, as every settings write there; a repeat of the current status writes nothing |
| GET | `/feature-flags` | None (optional) | Evaluate the flag set for the caller. An authenticated caller gets the flags that resolve true plus the `public` flags. An anonymous caller gets the `public: true` flags only |
| GET | `/admin/feature-flags/cursor` | `feature-flags:search` | List the feature flags, cursor paginated. Filters: `q` (key or description), `enabled`, `public`, `environment` (a flag with no environments applies in every one) |
| GET | `/admin/feature-flags/:id` | `feature-flags:read` | Get a feature flag by ID |
| GET | `/admin/feature-flags/attribute-keys` | `feature-flags:search` | List the `custom` attribute keys that a rule payload can reference. A reference load, not a list |
| POST | `/admin/feature-flags` | `feature-flags:create` | Create a feature flag, optionally with its targeting rules in the same write |
| PATCH | `/admin/feature-flags/:id` | `feature-flags:update` | Update a feature flag. The key is immutable after create. An optional `rules` array replaces the targeting rules in the same write. Uses optimistic locking through `If-Match: "<version>"`; a stale version answers 412 |
| DELETE | `/admin/feature-flags/:id` | `feature-flags:delete` | Delete a feature flag |
| POST | `/admin/feature-flags/:id/preview` | `feature-flags:read` | Show how a flag evaluates for given attributes, and save nothing. The body can carry an unsaved `rules`, `enabled` and `environments` set, which the server evaluates in place of the stored flag |

## Available Commands

The command table of each workspace is in its README: [`server/README.md`, "Commands"](server/README.md#commands)
and [`client/README.md`, "Commands"](client/README.md#commands). The mock-server has no README, so its
commands are below.

### Mock Server (`cd mock-server`)

```bash
npm start                  # Start mock server (port 3000)
npm run start:dev          # Start with watch mode (node --watch + ts-node)
npm run typecheck          # tsc --noEmit (no build script - this is the type gate)
npm run lint               # Lint check
npm run format:check       # Prettier check
npm run check:imports      # Repo-wide cycle + barrel check (same script in all workspaces)
```

The mock reads `MFA_REQUIRED_FOR_ADMINS` on every request, in the same way that the server reads its
own configuration, so one flag turns the two-factor requirement on for both. The mock keeps no
encrypted secret, thus it has no equivalent of `MFA_ENCRYPTION_KEY` and the flag is its whole
condition.

The mock has no payment provider, so it serves its own hosted checkout page at
`/api/__mock-checkout/<sessionRef>`. A plan checkout, a one-time purchase and a payment-method
update go there. "Pay" settles the payment and returns to the client, thus these flows complete
by hand on `npm start` in `client/` with the mock.

The mock also serves a billing lab page at `/api/__mock-billing`, through the same dev proxy. It
puts a user in a billing state (Free; Pro or Business active; pay as you go with a balance of 0
or 500; a Pro trial; Pro past due; Pro with a cancel at the period end) on YooKassa or
Paddle. It also uses units from the credits, adds credits, runs the renewal clock (a charge that succeeds, or one
that fails into dunning), sets the trial days of a paid plan, turns a provider on or off and resets
the state. Sign in to the app in another tab, change the state on the page, then reload `/billing/plans`.

## Architecture

The design of each part is in its own document, so this file does not repeat it:

- The client (components, routes, state, interceptors, guards): [`client/README.md`, "Architecture"](client/README.md#architecture).
- The server (modules, request pipeline, authentication, RBAC): [`server/README.md`, "Module Structure"](server/README.md#module-structure).
- The database tables: [`server/README.md`, "Database"](server/README.md#database). The billing tables are in the same section.

## Code Quality

| Tool | Scope | Config |
|------|-------|--------|
| ESLint | Client (angular-eslint, unused-imports, import cycles) | `eslint.config.mjs` |
| ESLint | Server (@typescript-eslint, import cycles) | `eslint.config.ts` |
| ESLint | Mock server (@typescript-eslint, import cycles) | `eslint.config.ts` |
| - | ESLint does not run Prettier in any workspace. Each configuration includes `eslint-config-prettier`, which turns off the rules that conflict with Prettier, and `format:check` runs Prettier as a separate gate | - |
| - | The three configurations use ESLint 10 with `eslint-plugin-import-x`. They need `settings['import-x/parsers']` to map `.ts` to `@typescript-eslint/parser`, and `settings['import-x/resolver-next']` with the TypeScript and Node resolvers. Without the parser map, `import-x/no-cycle` passes on everything silently | - |
| ESLint | Shared rules for the workspaces. They include a `no-restricted-syntax` ban on an `as unknown as T` double cast, `prefer-destructuring` for declarations and `object-shorthand`. They also include two `@stylistic` blank-line rules: a blank line before `return`, after a `const`/`let` group and around `if`, loop, `try` and `switch` blocks, and between multi-line class members. Prettier keeps blank lines but never adds one. The server turns the two rules off for `src/migrations/`, which Prettier also skips. The client configuration adds two selectors: one bans the `'admin'` role literal, and one bans the rendering of a server `errorKey` outside `parseHttpErrorMessage`. The named export `errorKeyLiteralSyntax` bans an error key written as a string (`'errors.<group>.<key>'`); use `ErrorKeys.*`. The server and the mock-server apply it to all their code, the client to spec files and `e2e/` only | `eslint.base.config.mjs`, `client/eslint.config.mjs` |
| Prettier | All workspaces (single quotes, no trailing commas) | `.prettierrc` |
| Stylelint | Client SCSS (recess property order, no `px` unit outside a breakpoint, no `!important`, no `--mat-dialog-*` token outside `_dialogs.scss`, no colour literal outside `src/styles/theme/`, no literal duration in `transition` or `animation`, no literal border radius, font weight or app z-index). `npm run check:styles` adds the checks of the global styles: no unused or unprefixed global class, no relative `@use` of `src/styles`, no `min-width`/`max-width` query, no literal text size, no `@use` whose namespace is never read | `.stylelintrc.json`, `client/scripts/check-styles.mjs` |
| Husky + lint-staged | Pre-commit hook (auto-fix the staged files) | `.lintstagedrc.mjs` |
| Commitlint | Conventional Commits enforcement | `client/commitlint.config.mjs` |
| commit-and-tag-version | Automated versioning and CHANGELOG | `client/.versionrc.json` |
| check-imports | Repo-wide cycles and barrel rules (all four source roots) | `scripts/check-imports.mjs` |
| dependency-cruiser | `npm run graph` from `server/`. Draws the import graph of the workspaces and modules into `architecture/dependency-graph.md`; `--html` writes interactive pages into the gitignored `architecture/html/` (needs Graphviz). CI runs `graph:check` | `server/scripts/dependency-graph.mjs` |
| Docker graph | The same `npm run graph` also draws the Docker layout into `architecture/docker-graph.md`: the production connections, start order, volumes, services and cell names, the image build stages, the delivery workflow, and the development and CI containers. It reads the compose files, the Dockerfiles, the configs that name another container, the workflows and the egress lists of `shared/` | `server/scripts/docker-graph.mjs` |
| System model | The same `npm run graph` also writes `architecture/system-model.json`: the regions and their deployed pools, the balancer and the failover parts, the services, the data sources and the settings replication, the entities and their links, the queues, the route files, the server modules and the client features. Each fact is read from a file of the repository | `server/scripts/system-model.mjs` |
| System overview | The same `npm run graph` also writes `architecture/README.md` from the system model: the topology of each region, the capability map and one entity view for each server module. A view over its readability budget (nodes, edges, label size) fails the run | `server/scripts/system-overview.mjs` |
| LikeC4 | The same `npm run graph` also writes the LikeC4 model `architecture/likec4/system.c4` from the system model. `npm run graph:site` builds an interactive site into the gitignored `architecture/site/`: the landscape, the containers, the server modules and their entities, all regions and each region with its pool. CI runs `graph:validate`, which fails on an error or a warning of `likec4 validate`. `pages.yml` deploys the site to <https://tauinbox.github.io/client-server-starter-app/architecture/>, a section of the documentation site, on each push to master that changes `docs/`, the model, a script of `server/package.json` or the version of `likec4` or `vitepress` | `server/scripts/system-likec4.mjs` |
| check-doc-inventory | `npm run check:doc-inventory` from `server/`. Each doc block under a `<!-- doc-inventory: ... -->` marker equals its source: every entry of a tree exists and each `complete` directory lists every child, the environment table holds the variables of `server/.env.example` and the config schema, and a list names every child directory. A required marker that a person deletes fails too. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-inventory.mjs` |
| check-doc-preservation | `npm run check:doc-preservation -- --base origin/master` from `server/`. Each sentence of five words or more in the public docs of the merge base (the tracked Markdown files except `CHANGELOG.md` and the generated docs) is in a public doc of the working tree; case, punctuation and line breaks do not count, so a move to another doc or a reflowed paragraph passes. A rewritten sentence needs an entry in `scripts/doc-preservation-ledger.json` that gives the new text and the doc that holds it; an entry whose new text is not in that doc fails. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-preservation.mjs` |
| check-doc-links | `npm run check:doc-links` from `server/`. No tracked file names a path into the folder `doc/` (a relative link included), which git does not track; the design docs are in `docs/design/`. A page of `docs/design/` names no backlog ID, no private tooling path and no lookup tool. CI runs it with `--self-test` in `Repo - Checks` | `scripts/check-doc-links.mjs` |
| check-workspace-versions | `npm run check:versions` from any workspace. A package that two or more workspaces declare has the same range and the same locked version. A workspace that uses a package declares it, because the check does not see a transitive copy | `scripts/check-workspace-versions.mjs` |
| check-unused-deps | `npm run check:unused-deps` from any workspace. Each entry of `dependencies` in each workspace has a use: a tracked file imports it, a JSON config or an npm script names it, or another locked package lists it as a required peer. An optional peer is not a use. A package that must stay with no such use goes into `KEPT` with its reason | `scripts/check-unused-deps.mjs` |
| check-lint-staged | `node scripts/check-lint-staged.mjs`. Each tracked file that a `lint`, `lint:styles`, `lint:shared`, `lint:scripts` or `format:check` script reads has an entry in `.lintstagedrc.mjs` that runs the same tool, so the pre-commit hook finds what CI finds. `--eslint <workspace>` checks that ESLint gives each of these files the same rules from the repository root (the hook) as from the directory of its gate: a config block with a relative `files` or `ignores` pattern needs `basePath`. CI runs the default mode and `--self-test` in `Repo - Checks`, and `--eslint` in the job of each workspace | `scripts/check-lint-staged.mjs` |

### Import hygiene and barrels

`npm run check:imports` is available from each of the three workspaces. It walks the whole repository,
thus one run covers everything. It enforces four rules:

1. **A dependency cycle is an error.** A TypeORM entity file is exempt. A bidirectional relation needs
   the related class as a value inside an arrow function that runs later. Thus `import type` is not
   available, and the cycle belongs to the ORM. A cycle in which each edge is an `import type` is also
   exempt, because the compiler erases those edges.
2. **A file must not import through a barrel in its own directory.** Import the sibling module
   directly. This one pattern is what changes a barrel from a facade into a cycle.
3. **A new barrel is an error.** Four barrels are grandfathered in `ALLOWED_BARRELS`:
   `shared/src/types` and `shared/src/constants`, which are the cross-workspace public API of a
   package that the three workspaces consume, plus `server/src/common/dtos` and
   `server/src/modules/core/filters`.
4. **A directory that has a barrel is entered through it.** Use no deep path from outside. Write
   `from '@app/shared/types'`, and never `from '@app/shared/types/role.types'`.

   Rule 2 and rule 4 are one principle from two sides. A barrel is the outside face of a directory,
   and never its inside face.

   **A file inside `shared/src/` is exempt and must keep its deep paths.** A path through the barrels
   closes a cycle: `types/index.ts` re-exports `feature-flag.types`, which imports
   `../constants/feature-flag.constants`. At the same time, `constants/index.ts` re-exports
   `billing-flags.constants`, which imports `../types/billing.types`. `PACKAGE_API_ROOTS` in the script
   holds that exemption.

**To import from `shared/`, always use the barrel.** Write `from '@app/shared/constants'`, and never
`from '@app/shared/constants/auth.constants'`.

The two styles were both in use. The barrel won for two reasons. It makes `constants` consistent with
`types`. Also, the counter-argument was empty: the client bundle measures 846.90 kB raw with the deep
imports and 846.83 kB with the barrel, thus tree-shaking loses nothing.

A symbol that you can reach only by a deep path is a barrel that needs the export. It is not a deep
import to write.

This was a convention only, until rule 4 was added. By that time, 25 sites had moved away from it.
`shared/src/utils/` and `shared/src/enums/` have no barrel, and a full path still imports from them.
Rule 4 says nothing about a directory with no barrel.

The check is written in Node with no dependency, and it is not an ESLint rule. ESLint ignores a file
outside the directory it runs in, so the import rule of a workspace never sees `shared/`, and that
is exactly where the two largest barrels are. `npm run lint:shared` lints `shared/src` from the
repository root, but only with the base rules of `eslint.base.config.mjs`, which have no import rule.

The script carries a `--self-test` option. That option builds synthetic fixtures and fails if a
detector stops working. CI runs the self-test before the check itself.

`import-x/no-cycle` also runs in the three workspaces. Thus a cycle appears in the editor while a person
writes it, and not later in CI. That rule is the fast feedback loop. `check-imports.mjs` is the
enforcement, and it is the only one of the two that sees `shared/`. `server/` and `mock-server/`
exempt `**/*.entity.ts` for the TypeORM reason above, thus they agree with the script.

> **Do you change one of the two cycle rules?** Prove that it still detects a cycle. Write a
> throwaway two-file cycle in the `src/` directory of that workspace. Confirm that ESLint reports it.
> Then delete the two files. A green lint run is not evidence. The failure mode of this rule is
> silence, and for that reason the rule was inactive in the client for a long time.

### Git Hooks

A pre-commit hook, through [husky](https://typicode.github.io/husky/), runs **lint-staged** at each
commit. It applies auto-fix linting to the staged files only:

| Glob | Linter |
|------|--------|
| `client/{src,e2e}/**/*.ts` | ESLint (angular-eslint), then Prettier |
| `client/src/**/*.html` | ESLint (angular-eslint templates), then Prettier |
| `client/src/**/*.scss` | Stylelint, then Prettier |
| `server/{src,test}/**/*.ts`, `server/scripts/**/*.{ts,mjs}` | ESLint (@typescript-eslint), then Prettier |
| `scripts/*.mjs` | ESLint (the server config, as `npm run lint:scripts`), then Prettier |
| `mock-server/src/**/*.ts` | ESLint (@typescript-eslint), then Prettier |
| `client/{*.{ts,mjs},scripts/*.mjs}` | Prettier |
| `server/*.ts` | Prettier |
| `mock-server/*.ts` | Prettier |
| `shared/src/**/*.ts` | ESLint (`server/eslint.shared.config.ts`), then Prettier |
| `{.lintstagedrc.mjs,eslint.base.config.mjs,eslint.base.config.d.mts}` | Prettier |

`scripts/check-lint-staged.mjs` (CI) fails when a file that a lint or format gate reads matches no
glob of this table with the same tool, when an entry runs a linter fix after Prettier (the fix
would stay unformatted), or when ESLint gives it other rules from the repository root
(where the hook runs) than from its workspace. A config block with a relative `files` or `ignores`
pattern therefore has `basePath`.

A commit-msg hook (`client/.husky/commit-msg`) also runs **commitlint**. It enforces the
[Conventional Commits](https://www.conventionalcommits.org/) format. It also rejects a bare `@name`
mention in the subject or in the body. Refer to [Versioning](#versioning).

husky, lint-staged and commitlint are in the `client/` sub-package. An `npm install` inside `client/`
activates the git hooks through the `prepare` script.

## Testing

| Type | Tool | Scope | Status |
|------|------|-------|--------|
| Server unit tests | Jest | A `*.spec.ts` file beside its source file | 3615 tests pass |
| Server E2E tests | Jest | A separate configuration in `test/` | 1170 tests. The database settings and the mail settings come from the environment first, and from `.env` for the rest. The mail suite skips until `SMTP_HOST` points at a sink, the Redis suites skip without `REDIS_URL`, and the full-Redis suite skips without `REDIS_FULL_URL`. With Postgres and a mail sink and no Redis (the main CI run), 1091 pass and 79 skip. CI then runs the Redis suites and the mail suite with Redis: 65 pass and none skip. The CI job `Server – Region topology` runs `region-topology.e2e-spec.ts` alone: 40 pass. The CI job `Pool – two nodes` runs `two-node.e2e-spec.ts` through Caddy against two compose nodes, with the log collector and Loki of the pool: 4 pass. The same job then stops the Postgres primary under load and promotes a streaming replica, and each request after the failover must answer 200 (`deploy/ci/postgres-failover.sh`). The nodes reach Redis through a sentinel; the job stops Redis under load, the sentinel promotes a replica, and the nodes must answer 200, run their rate limit scripts and subscribe to the bus on it (`deploy/ci/redis-failover.sh`). `production-boot.e2e-spec.ts` (main run), `two-node.e2e-spec.ts` (Redis run) and `region-topology.e2e-spec.ts` start processes of the built server, so `npm run build` comes first. `region-topology.e2e-spec.ts` creates its own databases and starts one pool of two nodes for each region. It skips without `E2E_SETTINGS_PORT`, the second Postgres of the settings primary, and without `SMTP_HOST` |
| Client unit tests | Vitest | A `*.spec.ts` file beside its source file. The runner options are in `client/vitest-base.config.mjs` | 2023 tests pass |
| Client E2E tests | Playwright | The `e2e/` directory. It uses the mock-server with 4 parallel workers | 401 tests |
| Mock server | Express | The `mock-server/` directory. It gives a full API simulation with RBAC support. The parity specs in `src/__tests__/` assert that its answers agree with the server | 1560 tests pass |

## CI/CD

GitHub Actions runs on each push to `master` and on each pull request into `master`. It has 6 jobs:

| Job | Depends on | Steps | Artifacts |
|-----|-----------|-------|-----------|
| **Repo - Checks** | - | audit (high), lint, lint:shared, lint:scripts, typecheck:shared, format:check, typecheck, check:routes, check:route-policy, check:scenarios, check:enums, check:controllers, check:permissions, check:i18n, check:error-status, check:race, check:regex-modifiers, check:session-sql, check:status-comments, check:jsdoc-placement, check:deploy-mounts, check:duplicate-functions, check:imports, graph:check, graph:validate, check:versions, check:unused-deps | - |
| **Server - Tests & Build** | repo-checks | test:cov, build, migrations:run, E2E | Coverage report |
| **Mock Server** | - | audit (high), lint, format:check, typecheck, test | - |
| **Client** | - | audit (high), lint, format:check, typecheck, test:cov, build | Coverage report |
| **Client E2E** | mock-server | typecheck:e2e (after the mock-server install), ng build, then serve the static output, then Playwright Chromium; then each spec that the change adds or edits runs 10 times with no retry (`test:e2e:changed`) | HTML report, test results |
| **Docker Images** | - | Build the server image and the client image as the Deploy workflow does, with no push | - |

The `Docker Images` job exists because the Dockerfiles copy only some directories. A build input
outside them is present in the other jobs and absent in the image, so only an image build finds it.

In the `Repo - Checks` job, `check:i18n` validates that each `ErrorKeys` value exists in each client
i18n JSON file. `check:imports` runs repo-wide, after its own `--self-test`. `graph:check` fails when
`architecture/dependency-graph.md` differs from the import graph of the tree, or
`architecture/docker-graph.md` differs from the Docker files, or `architecture/system-model.json`
differs from the facts of the tree or holds a service, an id or key property or a queue name with
no class, or `architecture/README.md` or `architecture/likec4/system.c4` differs from the system
model, or the overview has a view over its readability budget: run
`npm run graph` from `server/` and
commit the files. Both commands also fail when an entity of the settings data source and an entity
of the regional data source import each other as a value (`import type` is allowed).

Concurrency groups cancel a stale run when the pushes are rapid. The tests need no database and no
`.env` file, because each test runs against a mock.

Each job sets an explicit `timeout-minutes` value. The two check jobs use 10. `Client` uses 15.
`Server - Tests & Build`, `Client E2E` and `Docker Images` use 20.

Without such a value a job takes the default of six hours. A hung step then uses six hours of runner
time before it fails. Each bound is several times the normal duration of its job, thus only a hang
reaches it.

Two steps in `Client E2E` carry their own smaller bounds. A job-level bound turns a stalled step into
a red check after 20 minutes with no test signal. The two steps are the Playwright browser install (5
minutes) and `playwright install-deps` (4 minutes). The second step also uses `continue-on-error`. It
adds font packages only, and their absence changes no assertion. Its duration depends on the Ubuntu
mirror and not on this repository.

The `audit (high)` step in the three jobs runs `npm run audit:ci`. That script runs
`npm audit --json --omit=dev` in `scripts/audit-ci.mjs` and fails on a high or critical advisory.
An advisory with no fixed release can pass only through an entry of `security/accepted-risks.json`:
one advisory, its exact set of affected packages, a guard test and at most 30 days. A new or changed
entry needs the `accepted-risk` label on its pull request, which only a maintainer can set. The Trivy
scans read `.trivyignore.yaml`, which is generated from the same file, and a daily workflow
(`security-watch.yml`) opens an issue when a gate fails on `master`. When `npm audit` gives no usable
output, the watch reports "could not read `npm audit`" for the dev tree. `docs/design/architecture.md` describes
the rules.

The wrapper exists because `npm audit` sends a POST to the advisory endpoint of the registry, and the
fetch layer below it never retries a POST. Thus one 5xx answer from the registry makes the job red
with no source change.

The wrapper retries a maximum of 3 times, 15 s apart. It retries **only** when the output holds
`audit endpoint returned an error`. A true high-severity finding still fails on the first attempt.

Each attempt carries `--fetch-timeout=30000`. The default is 300 s, and `npm audit` asks two
endpoints, thus one degraded endpoint held a single attempt for 7 minutes on 2026-09-04 and the
ladder outlived the 10 minute budget of the job. A healthy call answers in about a second. The gate
stays fail closed: an endpoint the wrapper cannot reach after 3 attempts makes the build red, and
never a silent pass.

Every `npm ci` in the workflow carries `--no-audit`. The audit that npm runs at the end of an
install only prints its findings: in the same run it reported 3 high and the step exited 0. The
repository holds no `.npmrc`, thus no `audit-level` is set anywhere that could make it fail. It was
a second request to the registry for a verdict that gates nothing.

## Security

- bcrypt hashes each password, with a cost factor of 12. bcrypt reads at most 72 bytes of its
  input, thus the server first pre-hashes the password with HMAC-SHA-256 under a fixed key and
  gives bcrypt the 44-character base64 result (`server/src/common/utils/password-hash.ts`). Every
  character of a password up to 128 counts, in any script. The column `password_hash_version` records
  the format (2, pre-hashed), and a hash of any other version never matches. The rows of the old
  format (1, bcrypt over the raw value) lost their password in a migration and use "forgot password".
- **Account lockout** starts after 5 failed logins. The cooldown is 15 minutes. An open lock answers
  the 423 countdown before the password is checked, so a locked account takes no more guesses. Each
  attempt takes its slot before the check, so a concurrent burst gets at most 5 checks. A password
  reset clears the lock, and the end of the window also clears it.
- **Email verification** is necessary before the first login.
- **Two-factor authentication** is available to every account. A password on an enrolled account
  buys only an `mfa_pending` token, which `JwtStrategy` refuses as a bearer credential, so one
  factor alone reaches nothing. The two challenge routes carry the login throttle, including the
  long window that counts failures only, and each refused code is audited. That throttle is keyed by
  client address, so `POST /auth/mfa/verify` also counts refused codes against the account itself:
  five inside 15 minutes answer HTTP 423 `errors.auth.mfaChallengeLocked`, and a correct code is
  refused for the rest of that window as well. `POST /auth/mfa/recovery` stays outside the brake, so
  a caller who holds only the password can never deny the owner every way in. The two routes that
  spend a **step-up** code, `POST /auth/mfa/disable` and `POST /auth/mfa/recovery-codes`, carry the
  same counter under a separate namespace and answer `errors.auth.mfaStepUpLocked`, so a stolen
  session cannot guess its way to turning the factor off, and cannot bar the owner out of the
  sign-in code step either. A recovery code is spent
  by deleting its hash, so it works once, and the whole set is replaced on request behind a
  step-up of its own, so a spent set does not force the account to turn the factor off. A TOTP
  code is single use too: an acceptance
  records the RFC 6238 step under a row lock, and a code at or below that step is refused on
  the enrolment, the challenge and the step-up alike. The TOTP secret is encrypted (AES-256-GCM), not hashed,
  because verification needs the original value; the key lives in `MFA_ENCRYPTION_KEY` and never in
  the database. With `MFA_REQUIRED_FOR_ADMINS=true` the factor is mandatory for an account holding a
  super role: `MfaRequiredGuard` travels with `@Authorize`, so such an account signs in and reaches
  its profile but gets 403 `errors.auth.mfaEnrolmentRequired` from every authorized route until it
  enrols.
- A **password reset token** is single-use and expires in 30 minutes. The reset revokes each session.
  An email change, a deactivation and a soft delete clear the token, thus a link mailed to a
  previous address does not take the account, and a re-activation or a restore does not revive it.
- An **administrator password change** immediately revokes each session of the target user.
- **Each password change voids the mailed proofs of ownership.** The self-service change and the
  administrator change both clear `passwordResetToken`, `passwordResetExpiresAt` and the
  `pendingEmail` trio in the same write. Thus a reset link kept from before the change, and a
  confirmation link for an email change in progress, are both dead after the change. The reset path
  has cleared the same five columns since it was written. A request that read the account before
  such a change and writes after it loses: a reset link or a verification token is not mailed to an
  address that an administrator moved, and an email change or a self-service password change whose
  step-up ran before a reset answers 401 `errors.auth.tokenRevoked` and writes nothing.
- An **administrator email change** does the same. The endpoint exists to recover an account whose
  address an attacker controls. Thus the previous holder must not continue to authenticate with the
  tokens from before the change. A resubmitted address that does not change revokes nothing.
- A **deactivation** (`isActive` set to false) also revokes each session of the target. The refresh
  flow refuses a session that started before `tokenRevokedAt`, thus a later re-activation does not
  make a stolen refresh cookie valid again. The user signs in again after a re-activation.
- A **self-service password change** (`PATCH /auth/profile`) and a **self-service email change**
  (`POST /auth/profile/email/initiate`) both require a fresh proof of identity, with the factor the
  account actually holds. An account with a password supplies `currentPassword`. Thus a stolen token
  cannot become a permanent account takeover. An account that carries an authenticator may send a
  `code` instead, on these two routes and on every other step-up route, except a password change on
  an account that holds a password, which keeps asking for the current one. An account with OAuth only
  and no authenticator holds neither, so it
  completes a round trip at its provider through `POST /auth/oauth/reauth-init`, and the callback
  mints a `reauth_proof` cookie the change consumes. The **two-factor enrolment**
  (`POST /auth/mfa/setup`) takes the same trip, under its own operation. Turning the factor off does
  not, and neither does replacing the recovery codes: an enrolled account presents a code from its
  authenticator, which the step-up accepts before it looks for a password. Each of those two actions
  still names its own operation, because a trip taken for one change must not authorize the other. Before the password path was gated, a stolen
  access token alone could bind a password that survived the logout and the token rotation.
  The proof lasts 300 seconds, is HttpOnly, and dies with an account-wide session revocation. It is
  single use: it carries a token id that the server records as spent on the first presentation that
  passes every other check, so one round trip authorizes one change. It also carries the operation it
  was minted for, and each sensitive action accepts only its own, so a proof taken to change an
  address cannot bind a password and is not spent by the attempt. The callback mints nothing unless the
  provider identity that just authenticated already belongs to the caller, so a second account at the
  same provider proves nothing.

  The **password factor of every step-up carries a per-account brake** as well. Five refused
  passwords inside 15 minutes answer HTTP 423 `errors.auth.stepUpLocked`, and a correct password is
  refused for the rest of that window. The route throttles are keyed by client address, so without
  it a caller that holds a stolen access token bought four guesses per address per route, on each of
  the nine routes that take a step-up, and the account never locked. The counter has a namespace of
  its own, so a spent budget never shuts `POST /auth/login`: a fresh sign-in and the password reset
  are the owner's way back. A request that offers no password spends nothing.
- The **refresh token cookie is HttpOnly**, with `SameSite=Strict`, the path `/` and an expiry of
  7 days. JavaScript can neither read nor steal the token, thus XSS cannot take it.

  Outside `local` every cookie the server sets is `__Host-` prefixed, `Secure`, on `Path=/` and has
  no `Domain`, so a sibling host of the same registrable domain can neither set nor shadow it. The
  server reads the prefixed name only, so a bare `refresh_token` planted by such a host answers 401.

  One session still ends at `SESSION_ABSOLUTE_MAX_MS`, which is 30 days by default. The session
  start is a column of its own, and the rotation carries it over unchanged, thus a refresh cannot
  move that bound. Past it the refresh answers 401 and the server deletes every row of the session.

  An open tab ends its session after 30 minutes without user input (`SESSION_IDLE_TIMEOUT_MS`,
  ASVS 5.0 V7.3.1). Input in one tab keeps all tabs of the browser alive. The client revokes the
  session on the server and shows the reason on the login page. This control is on the client, and a
  closed browser is not in its scope: it stays bound by the 7-day refresh cookie only.

  The server rotates the token at each use. The rotation revokes the presented row conditionally.
  Thus two requests that race with the same token make exactly one live successor. The loser gets a
  plain 401 and not a session purge, because a benign double refresh from two tabs must not log the
  user out everywhere.

  **Reuse detection** follows the OAuth 2.0 BCP and RFC 6819. If a person presents a revoked refresh
  token before its natural expiry, the server purges the full session of the user. It writes a
  `TOKEN_REUSE_DETECTED` audit row and increases the
  `auth_events_total{event="token_reuse_detected"}` metric. One exception applies: when a rotation
  response does not reach the browser (a closed tab, a sleeping laptop, a network drop), the next
  page load presents the old token, possibly hours later. If its successor is unused, the server
  ends that one session only and writes a `TOKEN_REFRESH_FAILURE` row with
  `reason: 'lost_response_replay'`. The other devices of the user stay signed in.
- A JWT access token lives 1 h and stays in an Angular signal. The app never writes it to
  `localStorage`.

  The app keeps the user data in `localStorage` under the `auth_user` key, and only to detect a
  previous session after a page reload. A type guard validates the value on a read. Web Storage is
  writable by the user and survives a deploy, thus the app discards a value with an incorrect shape
  instead of trusting it.

  The removal of that key is also the cross-tab logout signal. The other tabs of the session tear down
  on the `storage` event. Without it they stay usable until their in-memory access token expires.
- The `@Exclude()` decorator hides the password in an API response.
- **RBAC.** The resources and the actions are dynamic, and `@RegisterResource` discovers them
  automatically. `PermissionsGuard` and `@Authorize(['action', 'Subject'])` do the typed CASL
  permission checks.

  The server enforces instance-level ownership on a user mutation (`update`, `delete` and `restore`),
  on a role assignment (which prevents an escalation to a super role), and on a mutation of the
  permission set of a role.

  The app hydrates the CASL ability at bootstrap, before the route activation. It caches the
  permissions for each user for 5 minutes. The `isSuper` flag on a role bypasses each check. The
  `*appRequirePermissions="{ action, subject }"` directive controls the visibility in a template.
- **Audit logging** records the security-sensitive actions of `AuditAction` in the `audit_logs` table. Each row holds
  the actor, the target, the IP address and the request id. The actions include a login, a
  registration, a password change, a password reset, the CRUD of a user, a role and a permission, an
  OAuth link and unlink, a logout, a failed token refresh, a feature-flag change, and each
  administrator billing mutation. The billing mutations are a subscription cancel, an invoice refund,
  a webhook-event replay and a usage ingest.
- **`X-Request-Id` shape validation.** An incoming `x-request-id` header must match
  `^[A-Za-z0-9_-]{1,64}$`. The server replaces a value that does not match with a new UUID before the
  value reaches an audit row, a log line or a Prometheus label. The middleware writes the accepted
  value to `req.requestId`, and each reader takes it from there, never from the header. Thus a person
  cannot inject data into a log or make a label with high cardinality.
- `class-validator` runs on the server DTOs with `whitelist: true` and `forbidNonWhitelisted: true`.
  The pipe removes an unknown property and rejects a request with an undeclared field. Thus a
  mass-assignment attack fails. On the client, the Angular `Validators` do the same work.
- **An explicit `null` is not "absent".** `@IsOptional()` skips each other validator for `null` and
  for `undefined`. Thus an optional field accepts `null` and passes it on with no validation.

  For that reason an optional field keeps `@IsOptional()` only when its consumer treats a `null`
  exactly as an omitted property. Three examples are a `value ?? fallback` expression, a truthiness
  check, and a column that is truly nullable.

  Each other optional field uses `@ValidateIf(propertyIsDefined)`
  (`server/src/common/validators/property-is-defined.ts`). A DTO that `PartialType` builds passes the
  equivalent option `{ skipNullProperties: false }`.

  A person observed two failure shapes. First, `PATCH /auth/profile` with `{"password": null}` set the
  column to NULL and answered 200. The account could then not log in. The other identity fields
  changed a validation error into a NOT NULL violation, which the server reported as a 500.

  Second, on the money path, `POST /billing/purchase` with `{"amountMinor": null}` got past the guard
  for an omitted amount, which compared with `=== undefined`. The value then compared as `0` against
  the product bounds. Thus a custom-amount product with a lower bound of zero sent `null` to the
  payment provider as the charge and as the receipt line.

  `POST /billing/subscription/cancel` had the same shape one layer lower. A `null` `mode` passed
  through the default parameter of the handler, which fills in only for an omitted property.

  The option of `PartialType` does not cover a property that the parent class already marks with
  `@IsOptional()`. Convert such a property in the parent class.
- The server escapes the pattern of a LIKE query. Thus a wildcard cannot do an SQL injection.
- CORS is configurable, and it is permissive only in the `local` environment.
- Angular escapes a template value. Thus XSS fails.
