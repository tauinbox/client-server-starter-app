# Authentication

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
  [`server/README.md`, "Enabling CAPTCHA in production"](https://github.com/tauinbox/client-server-starter-app/blob/master/server/README.md#enabling-captcha-in-production).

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
