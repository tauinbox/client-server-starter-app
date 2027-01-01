# Security policy

## Reporting a vulnerability

Do not put the details of a vulnerability in a public issue, a pull request or a discussion. Open
an issue that asks the maintainer for a private contact, and give no technical details in it. The
maintainer then gives a private channel for the report.

A good report gives the affected version or commit, the steps to reproduce the problem, and the
effect that an attacker gets.

## Security measures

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
  `auth_events_total{event="token_reuse_detected"}` metric. A replay of a session that is already
  over (past its absolute lifetime, or from before a key rotation) ends that one session only.
  One exception applies: when a rotation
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
