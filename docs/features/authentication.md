# Authentication

- Registration and login with an email address and a password.
- **Account lockout.** 5 sequential failed logins lock the account for 15 minutes. The rules of the
  lock are in [Server authentication](../server/authentication.md), "Account lockout".
- **Email verification.** A new registration requires email verification before the first login, and
  a login before that answers HTTP 403. A resend-verification endpoint is available. The rules for an
  OAuth user and for an administrator email change are in
  [Server authentication](../server/authentication.md), "Email verification".
- **Two-factor authentication.** TOTP, optional for every account and forced on none. The
  enrolment, the sign-in challenge, the recovery codes and the reset are in
  [Server authentication](../server/authentication.md), "Two-factor authentication".
- **Self-service email change.** A user can change their own email address from `/profile`. The
  flow is in [Server authentication](../server/authentication.md), "Self-service email change".
- **Password reset.** The forgot-password flow sends a reset link, and the token expires in 30
  minutes. The rules are in [Server authentication](../server/authentication.md), "Password reset".
- **Notification of a credential change.** The owner of the account gets a message after a
  self-service password change, an administrator password change, a completed password reset, and a
  link or an unlink of a sign-in provider. The message and its delivery are in
  [Server authentication](../server/authentication.md), "A credential change tells the owner".
- **A CAPTCHA soft trigger on register, forgot-password and resend-verification.** The trigger is in
  [Server authentication](../server/authentication.md), "CAPTCHA soft trigger", and the deploy steps
  are in [Enabling CAPTCHA in production](../operations/captcha.md).
- **OAuth2 login with Google, Facebook and VK.** The server never links a provider to an existing
  local account automatically, because that prevents an account takeover. The user must log in with
  their password and then link the provider from their profile. The sign-up, the callback failures
  and the second factor are in [Server authentication](../server/authentication.md), "OAuth
  accounts".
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
- **Real-time notifications through SSE.** `GET /api/v1/notifications/stream` is JWT-protected. The
  events and the client connection are in [API Documentation](../api.md), "Notifications".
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
  environment. The evaluation, the administrator API and the client surface are in
  [API Documentation](../api.md), "Feature Flags".
