# Project Specification

This document gives the requirements of the application, its API, its database schema and its
environment configuration.

<a id="section-1"></a>

## 1. Overview

**Fullstack Starter App** is a full-stack TypeScript SaaS platform that is deployed to production. It combines an Angular 22 client with a NestJS 12 server, PostgreSQL and Redis. It has authentication with OAuth and two-factor sign-in, role- and attribute-based access control, subscription billing, feature flags, an audit log, real-time notifications and data residency by region (today Russia and an international region; in code, a region is a member of the `DataRegion` union and an entry of `REGIONS` in `shared/src/constants/data-region.constants.ts`; step 1 of "Start a new region" in `docs/operations/data-regions.md` lists the other places that a new region needs, and the steps after it open the region).

**Repository:** Single monorepo with `client/`, `server/`, and `mock-server/` directories. There is no root `package.json`. Each workspace manages its own dependencies.

<a id="section-2"></a>

## 2. Functional Requirements

<a id="section-2-1"></a>

### 2.1 Authentication

| Requirement | Details |
|-------------|---------|
| Registration | Email, full name (one field, trimmed, not empty), password (8 to 128 characters in any script, no composition rule). Returns success message; user must verify email before logging in. The server refuses a password that is one of the 10 000 most common passwords of 8 or more characters, or that contains the product name, the local part of the email or a word of the name (each word of 4 or more characters, case-insensitive), with `422 errors.auth.passwordTooCommon`. That check is local and needs no network. After it, the server refuses a password that appears in a public breach corpus, which it asks through a k-anonymous range lookup that fails open. The local check is what keeps the most common passwords refused while the range API is down. The client applies the length rule from the shared `MIN_PASSWORD_LENGTH` and `MAX_PASSWORD_LENGTH`, thus a too-short password gets a translated field message before the request goes out. The same client rule covers the reset-password form, the profile form and the administrator user editor. **Every password field caps at `MAX_PASSWORD_LENGTH`, which is 128 characters, whatever their byte count.** bcrypt reads at most 72 bytes of its input, thus the server pre-hashes the password before bcrypt ([§8](#section-8) "Password storage"), and a 64-character Cyrillic password (128 bytes) counts in full. The breach verdict is server-only, because the client must not send a password hash to a third party. The server stays the enforcement, and the client layer is a usability layer |
| Email verification | The server mails a verification token at the registration, and the token expires in 24 h. It blocks a login until the address is verified, and the answer is HTTP 403. The provider sign-in has the same gate: a linked account with an unverified address is redirected to `/login?oauth_error=email_not_verified`, and `POST /auth/oauth/signup` for a profile whose provider does not assert the address (Facebook, VK) creates the account, sends the mail and answers 403 `errors.auth.emailNotVerified` with no session. A resend endpoint is available. The verification link refuses a deactivated account like an unknown token. Each write that marks an address verified is keyed on the proof that it consumed: the verification link on its token, the self-service email-change confirmation on its `pendingEmailToken`, and the OAuth login on the address it compared. Thus an administrator email change that lands between the read and the write makes the write miss: the link answers HTTP 422, and the address that the administrator set stays unverified until its own link is opened. A completed password reset also marks the address verified. The server mails a reset token only to the address that is already on the row. Thus the redemption of that token is the same proof of control of the mailbox as the verification link. The same transaction also clears a `pendingEmail` value that is in progress. A move of the address clears the reset token: the self-service confirmation and the administrator email change both set `passwordResetToken` and `passwordResetExpiresAt` to null. Thus a link mailed to the previous address cannot take the account or verify the new address, and the reset can never verify a different address. An OAuth login marks the address verified only when the provider asserts `email_verified` for that exact address on that login. If not, the verification email from the signup stays the only path. VK asserts nothing, thus an account that VK made stays unverified until a person opens the link. An administrator email change through `PATCH /api/v1/users/:id` sets `isEmailVerified` to false. It issues a new hashed verification token and sends a new verification email. The server checks the uniqueness first. A conflict answers HTTP 409 with `errorKey: errors.users.emailExists`, and it does not leak a Postgres 23505 violation. That pre-check is not atomic with the write. Thus the unique index rejects a request that loses the race to a concurrent claim. The server translates that violation to the same 409 body, and not to the generic `errors.db.uniqueViolation`. The same translation covers the registration, the administrator user creation and the self-service email-change confirmation. The change-initiate endpoint is enumeration-safe, thus it answers a lost race with its neutral success message. The self-service confirmation refuses an account that is not active, and the refusal is indistinguishable from an unknown token. A deactivation also clears a `pendingEmail` value that is in progress, thus a mailed link cannot wait for a re-activation. The administrator path writes two audit rows: the usual `USER_UPDATE` row, which records field names only, and a `USER_EMAIL_CHANGE_COMPLETE` row with `details: { oldEmail, newEmail, source: 'admin' }`. The self-service confirmation writes the same action with no `source`, and with the actor equal to the target. When it verifies an account that was unverified, it also writes `EMAIL_VERIFIED` with `details: { source: 'email_change' }`, as a password reset of an unverified account writes it with `source: 'reset'`. The server does not mail the previous address on the administrator path. That path exists to recover an account whose address an attacker holds, thus a notice to the previous address would warn the attacker. The audit row is therefore the only record of the move |
| Login | Email + password, returns JWT access token + refresh token. Checks account lockout and email verification status |
| Token purpose separation | The service signs six token types: access, OAuth link, OAuth data, OAuth re-authentication, the step-up proof and the two-factor pending token. Each one carries an explicit `purpose` claim, and each consumer accepts only its own purpose. The step-up proof carries two more claims: `operation`, which its consumer accepts only its own value of, so one round trip cannot open every sensitive change; and `jti`, which the server records in a single-use ledger on the first presentation that passes every other check, so one round trip opens one change. All six share one signing key. Without the claim, a token from one flow authenticates on another flow. The issuer, the audience and the algorithm are pinned on the signing and on the verification. The access path also requires a `sub` claim that is not empty. Every token type honours `JWT_MIN_IAT`: `JwtStrategy` checks the access token, and `PurposeTokenService.verify` checks the other five, so a forced re-login also ends a pending second-factor sign-in, a step-up proof and an OAuth round trip that started before it |
| Two-factor authentication | TOTP, optional for every account and forced on none. `POST /api/v1/auth/mfa/setup` needs a step-up and answers with a base32 secret, an `otpauth://` URI and that URI as a QR image; the factor stays off until `POST /api/v1/auth/mfa/enable` receives a code the secret produces, because an enrolment that nobody proved leaves the owner with a factor no device satisfies. `enable` answers with ten single-use recovery codes, which are stored as SHA-256 hashes and readable exactly once. A code carries 120 bits (`MFA_RECOVERY_CODE_BYTES = 15`), 24 base32 characters in three groups of eight, which is above the 112-bit floor under which ASVS 5.0 V6.5.2 demands a salted password hash. `POST /api/v1/auth/mfa/recovery` accepts the three-group form only: an 80-bit code of two groups, which a set issued before 2026-09-24 held, gets a 422 validation error. Neither credential signs in an enrolled account on its own: a correct password, and equally a completed provider round trip, mints a 300 second `mfa_pending` token, which `JwtStrategy` refuses as a bearer credential, and only `POST /api/v1/auth/mfa/verify` or `POST /api/v1/auth/mfa/recovery` turns it into a session. The provider path is gated for the same reason the password path is: the application never reads `amr` or `acr` from a provider, so it cannot know whether a second factor was presented there. The session is never created and then abandoned on that branch - `OAuthService.loginWithOAuth` resolves the account and creates no session on either branch. The session is issued at `POST /api/v1/auth/oauth/exchange`, which answers an enrolled account with the pending token and no session, so no refresh row exists to delete. An account created through a provider that loses its authenticator has the recovery codes as its way back, exactly as a password holder does. An account that has lost the recovery codes as well is reset by an administrator through `POST /api/v1/users/:id/mfa/reset`, after the administrator proves the identity of the owner outside the system (see the Users API). A recovery code is spent by deleting its hash, so a second use matches nothing. The accepted clock skew is one time step each way (`TOTP_EPOCH_TOLERANCE_SECONDS`), which keeps three codes live at any instant, so **a TOTP code is single use as well**: every acceptance records the RFC 6238 step it matched at in `users.totp_last_used_step`, under a row lock, and a later code at or below that step is refused on every path that reads a code - the enrolment, the sign-in challenge and the step-up. An observed code therefore buys nothing for the rest of its window, which is what RFC 6238 section 5.2 requires. Both challenge routes carry the login throttle, including the long window that counts failures only, and every refused code is audited as `MFA_CHALLENGE_FAILURE`. That throttle is keyed by client address, so it bounds one caller and not one account: a caller who already holds the password buys a fresh budget of guesses with every address they add. `POST /api/v1/auth/mfa/verify` therefore also carries a **per-account** counter of refused codes, which is `MAX_FAILED_ATTEMPTS` failures in `LOCKOUT_DURATION_MS`, that is the same budget the password gets. The answer after that is HTTP 423 `errors.auth.mfaChallengeLocked` with `lockedUntil` and `retryAfter`, and it refuses a correct code for the rest of the window too. Such a refused attempt is not checked, but it is audited as `MFA_CHALLENGE_FAILURE` with its attempt number, as on the step-up code. Each attempt takes its slot in the counter before the code is checked, and the code is checked only when that slot is inside the budget, so a concurrent burst gets at most `MAX_FAILED_ATTEMPTS` checks; the step-up code and the step-up password counters below work the same way. The window opens on the first refused code and is never extended, so a caller that keeps trying cannot hold the account past the duration. A correct code closes it, and so does a spent recovery code. Three properties are deliberate. `POST /api/v1/auth/mfa/recovery` stays outside the brake, because a recovery code is 120 bits of base32 and brute force is not the threat there, and because it is the owner's way back in while the authenticator is shut - a brake that closes every door lets a caller who holds only the password deny the owner the account. The enrolment stage is not counted, because that caller is an authenticated owner who is setting up their own device. The counter is not bound to the `mfa_pending` token, because a fresh token costs one sign-in with the password the caller already holds. The state lives in the cache (`FailedAttemptCounter`, a raw Redis `INCR` behind a `SET NX PX` that carries the expiry, and one process map without Redis), so there is no column and no migration, and it **fails closed**: when Redis refuses or cannot take the write (a full Redis under `noeviction`, or an outage), the user is barred for the window with the same locked answer, because the per-IP throttle counts in each instance only in that state and an open counter would leave the code with a weaker limit. The four authenticated routes, `setup`, `enable`, `disable` and `recovery-codes`, carry the same pair, because a stolen access token must not buy a million guesses either. Those throttles are keyed by address as well, so every step-up route that accepts a **step-up** code shares a per-account counter of its own: `MfaService.isValidStepUpCode` refuses after `MAX_FAILED_ATTEMPTS` failures in `LOCKOUT_DURATION_MS` with HTTP 423 `errors.auth.mfaStepUpLocked`, a correct code included, and clears the window on an accepted one. It is a second `FailedAttemptCounter` under its own key prefix, never the challenge one: a shared window would let a caller who holds a stolen access token, and nothing else, bar the owner out of the sign-in code step by firing wrong codes at `disable`, which is the same fan-out the recovery route is kept open to prevent. A step-up that offers no code never touches it, because every step-up reaches that method, including the ones that send no code. Turning the factor off needs a step-up and mails the account address. A spent recovery set is refilled by `POST /api/v1/auth/mfa/recovery-codes`, behind its own `mfa_recovery_codes` step-up: it replaces every stored hash and answers with the new codes once, so an account that used all ten does not have to turn the factor off and on again. That route mails the account address too: unlike a disable, the replacement leaves the profile page looking unchanged while the codes the owner saved stop working. An account created through a provider holds no password and satisfies both step-ups without one: the profile card takes it through a provider round trip for the setup, under the `mfa_setup` operation, and sends a code from the enrolled authenticator to turn the factor off. **A code is a step-up factor on every step-up route**: an account that carries an authenticator may present one instead of a password or a provider proof for an email change, a first password, a provider link or unlink, a session revocation and the two step-ups above, so an account created through a provider needs no round trip for any of them once it enrols. The one exception is a password change on an account that already holds a password: ASVS 6.2.3 asks for the current password there, so the code does not replace it. `setup` is the one route that takes no code, because an account that enrols holds no factor yet. One code opens one request, so the profile form refuses a new password and a new email in one submit from such an account and asks for the password first. The shared secret is stored encrypted, not hashed, because verification needs the original value back: `SecretEncryptionService` applies AES-256-GCM with `MFA_ENCRYPTION_KEY`. Without that key every enrolment path answers HTTP 501 `errors.auth.mfaUnavailable`, so a deployment with no key cannot fall back to clear text |
| Two-factor requirement for a super role | `MFA_REQUIRED_FOR_ADMINS=true` makes the factor mandatory for every account that holds a role with `isSuper`, which is the same predicate that grants `manage all`. `MfaRequiredGuard` travels with `@Authorize`, so the requirement covers exactly the routes an authorization check protects and refuses them with HTTP 403 `errors.auth.mfaEnrolmentRequired`. Sign-in, the profile and the enrolment routes stay open, because an administrator refused at sign-in cannot enrol. `PATCH /api/v1/auth/profile` and `POST /api/v1/auth/profile/email/initiate` also carry `@Authorize(['update', 'Profile'])` and are exempted with `@SkipMfaEnrolmentGate()`, because the gate shuts the administration surface and never the account's own credentials. Setting a password is no longer a condition of enrolling: an account created through a provider satisfies the enrolment step-up with a provider round trip. The requirement is inert while `MFA_ENCRYPTION_KEY` is empty, since enrolment answers 501 in that state. `GET /api/v1/auth/permissions` reports the policy as `mfaMandatory`, and the client uses it to send such an account to the enrolment card instead of a denied page |
| Account lockout | 5 sequential failed logins lock the account for 15 minutes. The answer is HTTP 423 with a countdown, and it carries `lockedUntil`, `retryAfter` and the standard `Retry-After` header. An open lock answers the 423 before the server checks the password, for a correct and a wrong password alike. If the answer depended on the password, a locked account would tell a caller which guess was correct, and the lock would limit nothing. Each attempt takes its slot in the counter (an atomic `UPDATE ... RETURNING`) before the password check, and the server checks the password only when that slot is inside the budget. Thus a concurrent burst gets at most 5 checks, and an attempt above the budget answers 423 without a check. A correct password clears the counter, and it does so before the email-verification check, thus correct passwords never lock an unverified account. A retry during the lock adds no strike, and a burst that lands after the lock opened does not move `locked_until`, thus neither can extend the window. Three conditions clear the counter: a successful login, a completed password reset, and the end of the lock window. A password reset proves control of the mailbox, which outranks the failed-guess counter. Thus a lock never costs more than one window, and the next wrong password after it starts a new count. An administrator can unlock the account earlier. A long-window throttle for each IP permits 4 failed requests each 15 minutes. Thus one IP cannot cause a lockout by itself. The throttle refunds a successful login, thus a success never spends that budget. The lock covers the password path only. An OAuth login is intentionally not affected. The counter tracks password guesses. A lock on the provider path lets an attacker deny the owner each way in. The second factor is a gate on both ways in, so it is the one place a brake could shut every door at once. The counter on a refused code therefore stays off the recovery route, and it reuses neither `failed_login_attempts` nor `locked_until` (see the two-factor row) **Accepted risk (ASVS 5.0 V6.1.1, decided 2026-09-25):** a caller who knows an address and controls many IP addresses can lock the password path of that account again at the end of each window. The owner keeps three ways in that the lock does not close: the password reset (which also clears the lock), a linked provider and an administrator unlock. Each locked attempt writes `USER_LOGIN_FAILURE` with `reason: 'account_locked'`, so a sustained lock is visible in the audit log. A correct password on an unverified account answers 403 `errors.auth.emailNotVerified` and writes `USER_LOGIN_FAILURE` with `reason: 'email_not_verified'`. A progressive delay in place of the lock was rejected, because it replaces a mechanism that several reviews verified |
| Password reset | Forgot-password flow emails a reset link (30-minute token expiry). Reset-password validates token, updates password, revokes all sessions, clears any active lockout, and marks the address verified in the same transaction. Password confirmation required on form. A token issued before the account was deactivated is no longer redeemable, and the refusal is indistinguishable from an invalid token. An email change, a deactivation and a soft delete clear the token, thus a re-activation or a restore does not make it valid again. The password write is keyed on the token hash, thus a password change that lands while a reset is in progress wins, and the reset answers 422 `errors.auth.invalidResetToken` |
| OAuth login | Google, Facebook, VK via Passport strategies. A returning user is found by the provider identity, not by the email, thus a linked account signs in even when the provider sends no address. An address is required only to create an account, and an address that another account holds is refused, never auto-linked. A new account takes its name from the provider: the display name, else the given and the family name joined with a space, else the local part of the email. VK gives the name parts only, because `passport-vkontakte` builds its display name as `first_name + ' ' + last_name` and writes "undefined" for a missing part. Thus a provider that sends no family name still gives an account whose profile can be saved. Token delivery via signed httpOnly cookie + exchange endpoint. CSRF-protected via cookie-based state parameter. An account that carries a second factor gets the challenge in that cookie instead of a session, so the provider credential alone opens nothing |
| Token refresh | Automatic refresh 60 seconds before expiry; on 401 retry. A refresh whose response arrives after the session was torn down is discarded instead of restoring it |
| Absolute session lifetime | A rotation keeps the session id and writes a new expiry, thus `JWT_REFRESH_EXPIRATION` alone never ends a device that refreshes on schedule. Each session therefore carries the moment it started, in the `session_started_at` column of `refresh_tokens`, and a rotation carries that value over unchanged. A refresh of a session that is at or past `SESSION_ABSOLUTE_MAX_MS`, which is 30 days by default, answers HTTP 401 `errors.auth.sessionExpired`. The server deletes every row of that session at the same time, thus a later replay of the same cookie is an unknown token and not a reuse signal. The check is before the `JWT_MIN_IAT` branch, and the two are before the reuse detector. Thus a replay of a revoked token past one of these limits ends its own session only. Its audit row carries `replayed: true`, and the sessions that the user started later continue. The value `0` disables the cap. A non-zero value below `JWT_REFRESH_EXPIRATION * 1000` aborts the boot, because it would end a session sooner than the refresh window promises. The default rises to that window when the window is longer, thus a deployment whose refresh token outlives 30 days does not fail to boot on a value nobody set. OWASP ASVS 5.0 V7 asks for this timeout. The client needs no new branch: `POST /auth/refresh-token` is in `AUTH_EXCLUDED_URLS`, thus the interceptor does not loop, and the failed refresh runs `TokenService.forceLogout`, which lands the person on the login page |
| Concurrent sessions | The number of refresh tokens that a user can hold at one time is a **plan dimension** and not a fixed constant. `SessionLimitService` resolves `EntitlementService.limitFor(userId, 'sessions')`. It falls back to `MAX_CONCURRENT_SESSIONS`, which is 5, when the plan in force carries no such limit. The seeder writes Pro 10 and Business 25, and it leaves Free and usage unset. The rule applies in the same way on **both** sign-in paths, that is the password path and the OAuth path. The two delegate to one `SessionIssuerService.issueSession` method. Thus a paid allowance survives the path that the user takes. **The semantics are eviction and not rejection.** A login always succeeds. `RefreshTokenService.startSession` ends the extra oldest sessions by `created_at ASC` of their live row, and never the new session. It deletes each session whole with its revoked ancestors, so a lost refresh response on an evicted device ends only that device. Thus there is no 403 on this path, and the UI text reads "Devices at once: N". The resolution **fails open**. A limit that the system cannot resolve degrades to the constant, and the code does not throw. Thus a billing outage never becomes a login outage. A downgrade revokes nothing at the time of the plan change. The trim occurs at the next sign-in of that user |
| Logout | Ends the session of the device that asks, and no other. `POST /api/v1/auth/logout` deletes the session of the access token, so the other devices the plan pays for stay signed in. When the `refresh_token` cookie names another session of the same user, that session ends too; a session of another user never ends. The access token dies with the session: it carries a `sid` claim, and `JwtStrategy` refuses a token whose session holds no live refresh row. A request that carries no refresh cookie ends the session of the access token in the same way. The account-wide teardown belongs to the paths that need it: a password change, a password reset, an administrator action and the refresh-token reuse detector. The answer also carries `Clear-Site-Data: "cache", "cookies"` |
| Credential-change notification | Each change of a credential or a sign-in method mails the account address after the fact. The changes are a password, an email address, a linked or removed sign-in provider, and the country of residence. For two-factor authentication they are on, off, an administrator reset and new recovery codes. The owner also gets a stored notice behind the bell for each one. Each mail names what changed. The mail of an email change goes to the old address and tells the reader to contact support. Each other mail also gives the UTC time and the IP address of the request. It tells the reader to reset the password and to review the connected accounts. No mail carries an action link, because the mailbox can be the mailbox of the attacker. The send is fire-and-forget, thus a mail outage never fails the operation. The unlink notice is sent after the transaction commits, thus a rejected unlink sends nothing. OWASP ASVS 5.0 requirement 6.3.7 asks for this notification |
| Profile | View and edit own profile (name, password with confirmation field). Connected Accounts section (link/unlink OAuth via link-init cookie handshake) |
| Role-based access | Dynamic RBAC with `Role`, `Permission`, `Resource`, and `Action` entities. Resources are auto-discovered from controllers via `@RegisterResource` decorator and synced on boot. The permissions are the full cross-product of the resources and the actions. Roles with `isSuper` flag get CASL `manage all` (replaces hardcoded admin string bypass). `PermissionsGuard` + `@Authorize(['action', 'Subject'])` typed tuples on server; `permissionGuard(action, subject)` + `*nxsRequirePermissions="{ action, subject }"` directive on client. `PermissionsGuard` attaches the built `AppAbility` to the request; controllers extract it via `@CurrentAbility()` and pass it to the service, which loads the record and runs the instance-level `assertCan(ability, { action, subject })` check of `AccessRefusalService` itself (architecture [§2.5](./architecture.md#section-2-5)). Client `hasPermissions({ action, subject, instance })` uses CASL `subject()` to tag plain objects for row-level UI visibility checks. Valid subject names are auto-generated from `@RegisterResource` via `npm run generate:subjects` (from `server/`) into `shared/src/generated/casl-subjects.ts` |
| Permissions endpoint | `GET /api/v1/auth/permissions` returns the packed CASL rules of the current user. The client hydrates them into `AppAbility`, and it blocks the route activation until the load finishes. A 403 in the middle of a session means stale permissions. `errorInterceptor` then reads this endpoint again, updates `AuthStore.ability` through `setRules()` and the two-factor policy through `setMfaMandatory()`, and retries the original request one time. A 403 with no session (the unverified refusal of the login route) does not start this read. `RequirePermissionsDirective` reacts through `effect()` and needs no page reload |
| Active sessions | `GET /api/v1/auth/sessions` lists the signed-in devices of the caller: one entry per live session, with the session id, a `current` flag, the User-Agent the device sent at sign-in, the start time and the time of the last token refresh. `DELETE /api/v1/auth/sessions/:sessionId` ends one other device and `DELETE /api/v1/auth/sessions` ends every device except the caller. Both demand a step-up with the operation `session_revoke`, so a stolen access token alone cannot evict the owner. Both delete by user id and session id, so an id of another account answers the same 404 as an unknown id, and neither writes `tokenRevokedAt`, so the caller stays signed in. The ended device fails its next request, because `JwtStrategy` requires a live refresh row for the `sid` of the token. A row of a session that started before `tokenRevokedAt` is not live and is not listed. The profile page shows the list in a card and offers "Sign out all other devices" after a sign-in method changes: two-factor on or off, new recovery codes, a provider linked or removed. It is an offer, never an automatic sign-out. The list is bounded by the plan allowance that prunes sessions at sign-in, so it is not cursor paginated |
| Real-time notifications | `GET /api/v1/notifications/stream` is a JWT-protected SSE stream. The events are in the table of [GET `/stream`](#get-stream). `session_invalidated` forces a logout, with the current page as the return URL, when the session of the stream has ended: the heartbeat check sends it within one heartbeat interval (30 s) after any session end, for example an administrator password change, a user delete or a role change. `permissions_updated` starts a silent permissions read after a change of the permissions of a role that the user holds; the client first waits a random 0 to 5 s, because one change reaches every connected holder at the same time. `user_crud_events` updates or removes a loaded row of the user list in place after a create, update, delete or restore; a create shows a Refresh banner instead of a reload. On the client, `NotificationsService` opens the stream after a login and closes it at a logout. While the user stays authenticated, it reconnects after each end or error with an exponential backoff, from 3 s to a cap of 60 s, times a random factor from 0.5 to 1. The first frame of a stream resets the backoff, and a reopened stream reloads the flags, the permissions and the loaded entitlements, because the server keeps no event history. The server sends a heartbeat each 30 s, thus a proxy does not close the stream on an idle timeout. One user can hold at most 10 open streams (`MAX_SSE_STREAMS_PER_USER`, one for each tab); the server refuses the next one with 429 until a stream closes |

<a id="section-2-2"></a>

### 2.2 Admin Panel

| Requirement | Details |
|-------------|---------|
| Admin shell | `/admin` route with the sections "Users", "Roles", "Resources", "Feature flags", "Subscriptions", "Audit log" and "Error tracking". The sections are pages of the sidenav tree under "Admin panel", not tabs. `ADMIN_SECTIONS` (`client/src/app/features/auth/casl/admin-panel-checks.ts`) is the one list of the sections: each has its route segment, its label and its permission check, and the billing section also needs the `billing` flag. `adminPanelGuard` protects `/admin` on the client. It gives access when the user passes one of the checks (`ADMIN_PANEL_CHECKS`, built from the list). The default redirect of `/admin` and the sidenav entries use the same list. Server endpoints are protected one by one through `@Authorize` |
| Role management | Admins can list all roles, create/edit roles (name + description), delete non-system roles, and open a permissions dialog per role |
| Resource management | Users with `read:Permission` see the "Resources" section of the admin menu at `/admin/resources`. Resources table allows editing `displayName`, `description`, and `allowedActionNames` (requires `update:Permission`). `allowedActionNames` is a string array or null. It narrows `actionNames`, the actions that the code checks on the resource; null offers every declared action. An array that names an action outside `actionNames` answers 422 `errors.resources.actionNotDeclared`. A narrowing keeps the role rows of the removed actions, so offering such an action again wakes every dormant grant of it. Each holder of `update:Permission` can narrow; only a super caller can offer an action again, and any other caller gets 403 `errors.resources.cannotWiden`. The picker in the resource dialog offers `resource.actionNames` only, labelled through the client translations `rbacActions.<name>`. Actions come from the code: each `@RegisterResource` declares `actions` and `conditionalActions`, the startup sync writes them to the resource row and creates a missing action row, and no admin creates, renames or deletes an action. The sync writes `displayName` only when it creates the resource row, and `description` only while the stored one is empty, so an admin edit survives a restart. A changed `displayName` or `description` in `@RegisterResource` thus reaches only a resource row that does not exist yet. The user permissions page (`/admin/users/:id/permissions`) reads the display names from `GET /rbac/resources` when it opens, and only for a viewer with `read:Permission`; without it the groups show the resource names. An orphaned resource is a resource whose `@RegisterResource` controller a person removed. The startup sync marks it `isOrphaned=true`, and the RBAC evaluation excludes it. The resources table shows an "Orphaned" chip and a restore button. The restore button calls `POST /rbac/resources/:id/restore`, which needs `update:Permission`. A restore that wakes grants (an orphaned resource that offers at least one action) is super-only, for the same reason as offering an action again |
| Permission assignment | `RolePermissionsDialogComponent` loads all available system permissions and the current role's assignments. Permissions are filtered per resource to the offered actions (`allowedActionNames`, or `actionNames` when it is null), and each action shows its `rbacActions.<name>` label. The restriction editors (ownership, fieldMatch, userAttr, custom) show only for an action in `resource.conditionalActionNames`; elsewhere the dialog offers allow or deny and a button that removes a stored restriction. Checkboxes toggle permissions on/off; changed permissions are saved atomically via `PUT /roles/:id/permissions`. Users with `read/Role` but not `update/Role` see the dialog in readonly mode (all inputs disabled, Save button hidden). After saving, the current user's permissions are refreshed automatically without a page reload |
| CASL conditions | Each checked permission can have optional conditions of four types. `ownership` is a checkbox, and it locks the rule to `{ [field]: currentUserId }`. `fieldMatch` is a JSON `Record<string,string[]>` object, which the resolver merges as `$in` predicates. `userAttr` is a JSON `Record<string,string>` object, which maps a rule field to a user attribute. `custom` is raw MongoQuery JSON. Invalid JSON blocks the Save button. Each permission has an `effect` toggle. A conditional `update` is checked on the record before the write and on the record as the write leaves it, so a grant scoped by a writable field cannot move a record out of its own scope (users, roles, resources and feature flags). The default is `allow`, and `deny` registers a `cannot()` rule. Thus a role can express "allow except when...". The factory applies the deny rules after the allow rules. CASL uses the last matching rule, thus a deny overrides an earlier allow. **Server-side filter scope.** For the user listing, the SQL translator (`apply-ability.util.ts`) supports a strict subset of operators. Those are `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$and`, `$or`, `$nor` and `$not`. It supports the user-field whitelist `id`, `email`, `name` and `isActive`. The translator drops a rule that uses another operator or field. That is fail-closed at query time, and the server logs a warning. The CASL evaluation on the client is not affected. Run `npm run check:role-conditions` in `server/` to find the affected rows. **Fail-closed resolution.** A condition that the system cannot honor as it is authored vetoes the permission. It never becomes a wider rule. These inputs veto the permission. First, a malformed branch shape. That is a `fieldMatch` value that is not an array or that is empty. It is also a `userAttr` attribute that is not a string, or an invalid `ownership.userField`. It is also a `$`-prefixed key or attribute name in a structured branch. Such a key lands in the field position of the MongoQuery, and the engine reads it as an operator. The shared finders are in `shared/src/utils/permission-condition-shape.ts`. Second, an unknown `userAttr` attribute. Third, invalid or non-object `custom` JSON. Fourth, a `custom` `$in` or `$nin` whose value is not an array of JSON scalars. Only a scalar can go into the `IN (:...p)` clause of the translator, and `fieldMatch` applies the same rule. Fifth, `custom` JSON that nests deeper than 32 levels (`MAX_MONGO_QUERY_DEPTH`). The server rejects it fail-closed and does not overflow the recursive operator scan. Sixth, a restriction branch that resolves to an empty query. The system never registers a partial resolution. A vetoed `allow` grants nothing. A vetoed `deny` registers an unconditional `cannot()`. Only a condition with no branch, that is a bare `effect`, registers unconditionally. **Input validation.** `PermissionConditionDto` enforces the same shapes. A malformed branch answers 422, for example a `fieldMatch` value with no array brackets. The client editors show the same rules as inline errors and block the Save button. The mock server rejects and vetoes in the same way. **Grant scope.** A caller can grant only a permission that they hold. When they hold it under a condition, the granted condition must contain theirs. An equal condition passes. Extra predicates pass. A narrower value set on an existing predicate passes. The server rejects anything that it cannot prove narrower with a 403 and `errors.roles.conditionBroaderThanCaller`. That covers a changed value, a dropped predicate, and a shape that it cannot decide, such as a tighter range. A request that omits the conditions gets `errors.roles.cannotGrantPermission`. A condition that the resolver vetoes gets `errors.roles.conditionUnresolvable`. A caller under a deny on a pair cannot grant an allow on it (`errors.roles.cannotGrantPermission`). Only a caller who holds a pair with an unconditional allow and no deny can lift a deny on it: remove the row, omit it from a full replace, delete its role, or remove its role from a user. Otherwise the answer is 403 with `errors.roles.cannotLiftDeny`. Adding or assigning a deny needs no hold of the pair: a deny only narrows access. A super role bypasses the check. **Action applicability.** `ownership` and `userAttr` resolve to the id of the acting user. On a `create` permission they can never match, thus they deny each create instead of a restriction. The server rejects such a grant on a write with a 422 and `errors.roles.conditionNotApplicable`, for each caller and for a super role. `fieldMatch` and `custom` stay usable on `create`. The instance-level check on `POST /users` and `POST /roles` enforces them, and each one builds the subject from the submitted DTO. `POST /users` removes `password` from that subject. **Condition support.** A route check on a subject type ignores conditions, so a restriction is accepted only on an action in `conditionalActions` of its resource: every route of such an action also checks the record. Today that is every action of `User`, `create`/`update`/`delete` of `Role` and `update` of `Permission`. Elsewhere the write answers 422 `errors.roles.conditionNotSupported`, and an allow on an action that the resource does not offer answers 422 `errors.roles.actionNotGrantable`. A stored row that breaks either rule fails closed in `buildAbility`: an allow registers nothing and a deny becomes a blanket deny |

<a id="section-2-3"></a>

### 2.3 User Management (Admin-only)

| Requirement | Details |
|-------------|---------|
| List users | Paginated table with sorting (5/10/25/50 per page). Supports filtering for soft-deleted users via `includeDeleted=true` query param |
| View user | Read-only detail page with avatar placeholder, role/status chips, `deletedAt` timestamp if soft-deleted |
| Edit user | Update name, email, password, isActive; assign/remove roles via multi-select (requires `assign:Role` permission; visible only when the editor holds that permission; the page requests the role catalog only when the editor holds `read:Role`). Email changes prompt a confirmation dialog warning that the target user's verification will be reset and a fresh verification email will be sent. A change of the email or the password shows one more field for the editor's OWN factor: the current password, or the authenticator code for an account with no password. An editor with neither sees a notice and cannot save that change (see `PATCH /users/:id`, Step-up). When an admin updates a user's password or moves them to a different email address, all sessions for that user are immediately revoked. Setting `isActive=false` also revokes all sessions immediately. No API path assigns or removes a super role: both role-assignment routes refuse it with 403 for every caller, a super caller included. Every role assignment and removal waits for that revocation, so a failed revocation fails the request instead of reporting success. An account that holds a super role is out of reach of every actor that is not super: `PATCH /users/:id`, `DELETE /users/:id`, `POST /users/:id/restore`, `POST /roles/assign/:userId` and `DELETE /roles/assign/:userId/:roleId` answer 403 with `errors.users.superTargetForbidden` for such an actor, before the step-up. A role change has no effect on the permissions of a super account, but it ends every session of that account. The read routes stay open. The client hides the Edit, Delete and Restore controls of a super account for such an actor, and a direct visit to its edit page goes back to the detail page with a notice. The same happens for any record that a conditional `update:User` grant does not cover, with the notice "You cannot edit this user": the route checks the type, and the page checks the loaded record. A record that the editor cannot read (403 on the load) goes to `/forbidden`. On the editor's own record the page hides the Active checkbox and the Unlock action and sends no `isActive`, because the server refuses both fields there. For the same reason it shows the email as text instead of a field, hides the new-password field and links to the profile ("Change email or password on the profile"). For an enrolled user who is not the editor, the page shows a "Two-factor on" chip and a "Reset two-factor" action, which opens a dialog that asks for the editor's OWN factor and calls `POST /users/:id/mfa/reset`. For a user who is not the editor, a "Sign out everywhere" action asks for a confirmation and calls `POST /users/:id/sessions/revoke` |
| Delete user | Soft delete (sets `deletedAt` timestamp, revokes all sessions); with confirmation dialog. Only a super actor can delete an account that holds a super role |
| Restore user | Restore soft-deleted user (clears `deletedAt`, does not change `isActive`, logs `USER_RESTORE` audit event). A user that is not deleted gets 409 `errors.users.notDeleted`. Requires `users:delete` permission. Only a super actor can restore an account that holds a super role |
| Search/filter users | The Users page has the shared filter bar (`nxs-list-filters`). The bar has a search field (`q`) and the Include deleted checkbox. Its selects are Role (`role`), Status (`isActive`), Email (`isEmailVerified`), Two-factor (`mfaEnabled`), Lock (`isLocked`) and Sign-in (`hasPassword`). The Role select shows only to a user with `read:Role`, or when the page URL has a role filter. The Sign-in select shows the users with a password or with a provider only. Each filter applies at once (the search after 350 ms of idle time); there is no Search button. The Reset button in the card header clears all filters, and shows only while a filter is active. `q` is a unified case-insensitive substring matched (OR-combined) across id/email/name via `ILIKE`. The `role` filter matches a user that has a role with that exact name. The server applies it as a dedicated inner join, thus it does not trim the role chips that the UI shows. All filters are AND-combined. The `/users/search/cursor` API also accepts the per-field parameters `email` and `name`, for programmatic use. Each one does a partial match and ignores the case. The UI no longer shows them. Empty filters show all users. Supports `includeDeleted=true` query param. The filters and the column sort are kept in the page URL as `users.<param>` (`users.q`, `users.role`, `users.sortBy`, ...), so a reload, a copied link or Back opens the same list; the roles, resources and feature flags lists do the same with the prefixes `roles.`, `resources.` and `flags.` and sort by their name or key column |

<a id="section-2-4"></a>

### 2.4 Audit Logging

Sensitive operations are logged for compliance and security auditing:

| Operation | Details |
|-----------|---------|
| Login success | Logs user email, IP, request ID |
| Login failure | Logs email, reason, IP, request ID (even for non-existent users) |
| Registration | Logs email, IP, request ID |
| Password change | Logs user ID, email, IP, request ID |
| Password reset (via forgot-password) | Logs user ID, email, IP, request ID |
| Logout | Logs user ID, email, IP, request ID |
| OAuth link/unlink | Logs user ID, email, provider, IP, request ID |
| Token refresh failure | Logs reason, IP, request ID |
| User CRUD (admin) | Logs user ID, email, target user ID, IP, request ID |
| User delete (soft delete) | Logs user ID, email, target user ID, IP, request ID; revokes all sessions |
| User restore (soft-deleted user) | Logs user ID, email, target user ID, IP, request ID |
| Role CRUD and assignment | Logs user ID, email, role ID, affected user IDs, IP, request ID |
| Permission assignment | Logs user ID, email, role ID, permission ID, IP, request ID |
| Resource restore | Logs user ID, email, resource ID, IP, request ID |
| Permission check failure | Logs actor ID, required permissions, IP (fire-and-forget; emitted from `PermissionsGuard` on every access-denied decision) |
| Feature flag CRUD | Logs actor ID, email, flag ID, key, change type (FEATURE_FLAG_CREATE / UPDATE / DELETE; a create or update that carries `rules` adds `ruleCount`. TOGGLE and RULES_REPLACE remain for the historical rows of the removed `POST /:id/toggle` and `PUT /:id/rules`), IP, request ID |
| Admin billing mutations | The audit covers the four state-changing routes on `/api/v1/admin/billing`. `BILLING_SUBSCRIPTION_CANCEL` carries the cancel mode. `BILLING_INVOICE_REFUND` carries the requested amount. `BILLING_WEBHOOK_EVENT_REPLAY` carries the resulting event status. `BILLING_USAGE_RECORD` carries the customer, the meter and the quantity. The usage row has the id of the new record as its target id. A replay of an idempotency key changes nothing and writes no row. The `details` column never holds the idempotency key |
| Refusal of the saved card | `BILLING_PAYMENT_METHOD_REMOVE`, written by `DELETE /api/v1/billing/payment-method` in the transaction that deletes the local cards, with the actor ID, email, billing customer ID as target, `{ removedMethods, cancelScheduled }`, IP and request ID. A request that deletes no card and schedules no cancel writes no row (`docs/design/billing-design.md` [section 24](./billing-design.md#section-24)) |
| Terms consent at checkout and purchase | `BILLING_TERMS_ACCEPT`, written in the transaction of the new `billing_consents` row, with the actor ID, email, consent row ID as target, `{ jurisdiction, version }`, IP and request ID. A version that the user already accepted writes no row. Only while the terms of the jurisdiction are published (`docs/design/billing-design.md` [section 23](./billing-design.md#section-23)) |

The `audit_logs` table holds each audit entry. An entry has the action, which is an enum value, and the actor, that is the user ID and the email address. It also has the target entity, the detailed context, the IP address and the X-Request-Id value for request tracing.

The update rows of users, roles, resources, actions and feature flags carry `details.changedFields`. The list holds only the fields whose value is different from the stored value before the write. An edit form sends every field on each save, thus a list of the request keys would name fields that did not change. A resubmit with no change writes an empty list. The list never holds `password`. `unlockAccount` is in the list only when the account had failed attempts or a lock. The server and the mock compute the list with one shared function, `changedFields` (`shared/src/utils/changed-fields.ts`).

The write of an entry depends on the type of the action:

- An administrator change writes its entry in the transaction of the change (the paragraphs below). Thus the change never commits without its entry.
- A settings change (a role and its grants, a resource, a feature flag) commits its entry first, with `settings_outcome = 'pending'`, and then runs the change (`writeSettings` in `settings-change-log.service.ts`). Reason: after the regional split the entry is in the regional database and the change in the settings database, so one transaction cannot hold both. The entry is built from the record that the service read before the transaction; after the commit it is replaced by the entry built from the locked record and set to `applied`. A refusal inside the transaction deletes the entry, because it changed nothing. A fault sets it to `not_applied`. Each entry of the settings change log keeps the id of the entry of its write (`settings_change_log.audit_id`, set with `set_config('nexus.audit_id', ...)`). An entry that a stopped node left `pending` for 10 minutes is settled once a minute from the log (`SettingsWriteSettleService`): `applied` when a log entry carries its id, else `not_applied`. When the entry cannot be committed, the request answers HTTP 500 and nothing changes. A pool of a region other than home writes no settings: each settings change there answers 409 `errors.regions.settingsReadOnly` after the checks of the service (permission, instance, not found) and before the entry, so it leaves no entry.
- A self-service change (register, sign-in, sign-out, password change and reset, email change, provider link and unlink, own session revoke, MFA enable, disable, recovery-code regeneration and use) writes its entry fire-and-forget after the commit (`AuditService.logFireAndForget`). Thus an audit fault never fails the action of a user.
- A refusal (permission denial, login failure, MFA code failure and the other failure entries) also writes its entry fire-and-forget. Thus a refusal keeps its status code: a wrong MFA code answers 401, also during an audit fault.
- The terms consent of a checkout or a purchase writes its entry in the transaction of its `billing_consents` row, before the provider call. The entry is the proof of the consent, so the row never commits without it; a fault fails the request before any money moves.
- The four billing administrator routes write fire-and-forget through `@LogAudit`, because a transaction cannot roll back a change at the payment provider (see `docs/design/billing-design.md`).

Each entry that a fire-and-forget write loses increments `audit_write_failures_total{action}`. Every `AuditAction` value starts at 0, so the first loss is an increase. The Grafana alert **Audit rows lost** fires on any increase in 15 minutes.

A shutdown (a deploy, a `SIGTERM`) waits for the open fire-and-forget writes and the runs of the scheduled jobs, for at most 5 seconds in all, before it closes the database connections. The server refuses new connections at the start of the shutdown, and the same wait includes the requests that still run. These writes include the stored notices, the mails and the billing work that an event starts. A scheduled job that fires after the shutdown starts does not run. Each open notification stream (SSE) ends at the start of the shutdown, and the client reconnects, so the HTTP server closes inside the Docker stop grace. The counter cannot report a loss at shutdown, because it lives in the process that stops: a write that is still open after the 5 seconds is logged at error with the count of rows.

A feature flag create, update or delete is a settings change: it commits its entry first (the rule above). Each field of the entry is known before the transaction: the create gives the flag its id before the write, and the delete records the key of the flag that it read. Thus a change never commits without its entry. When the entry cannot be committed, the request answers HTTP 500 and nothing changes.

An administrator change to a user uses the same rule. `POST /users`, `PATCH /users/:id`, `DELETE /users/:id`, `POST /users/:id/restore` and `POST /users/:id/mfa/reset` write their entries in the transaction of the change. The controller gives the entries to `UsersService` as a function of the saved record (`UserAuditRows`). The events, the mails and the session revocation run after the commit. Thus, when an entry cannot be written, the request answers HTTP 500, the record does not change and no session ends. `POST /users/:id/sessions/revoke` cannot share a transaction with the revocation, which runs in the auth module. It writes the `SESSION_REVOKE` entry first and then ends the sessions. Thus the sessions never end without the entry.

An administrator change to a role or a resource is a settings change, and commits its entry first (the rule above): the role routes (`POST /roles`, `PATCH /roles/:id`, `DELETE /roles/:id`, `PUT`, `POST` and `DELETE` on `/roles/:id/permissions`) and the resource routes (`PATCH /rbac/resources/:id`, `POST /rbac/resources/:id/restore`). The create gives the role its id before the write. A role assignment (`POST /roles/assign/:userId` and `DELETE /roles/assign/:userId/:roleId`) changes a regional row, and writes its entry in the transaction of the change. The controller gives the entry to `RoleService` or `ResourceService`. The cache invalidations, the permission push and the session revocation of a role assignment run after the commit. Thus, when an entry cannot be written, the request answers HTTP 500 and nothing changes. A refused grant or deny lift still writes its `PERMISSION_GRANT_DENIED` entry fire-and-forget. Every authorization refusal writes one entry fire-and-forget, with the caller IP and the request id (`docs/design/architecture.md` [§2.5](./architecture.md#section-2-5), "Denial signals"). `@LogAudit` (a fire-and-forget entry after the response) is used only by the four billing administrator routes; see `docs/design/billing-design.md`.

**Reading the log.** The admin section "Audit log" (`/admin/audit-log`) lists the entries of the pool that serves the page, newest first, through `GET /api/v1/admin/audit-logs` ([section 3.8](#section-3-8)). The access is the RBAC pair `search:AuditLog` (resource `audit`). The seed grants it to no role: the entries hold email and IP addresses, so only the super role has it until an administrator grants it to a role. Each pool lists only the entries of its own region ([MR-05](./architecture.md#mr-05)); one list over every region is planned and not built. No route writes, changes or deletes an entry.

<a id="section-2-5"></a>

### 2.5 Feature Flags

This subsystem hides functionality that is in development from an ordinary user. It also rolls that functionality out progressively, to a specific user, a role, a percentage, an attribute or an environment.

The subsystem is independent of the CASL RBAC. A flag answers the question "is this code path active for this caller". It does not answer the question "is this caller authorized".

v1 is binary, that is on or off, with rules that a person can compose. It has no multi-variant A/B test, and it has no scheduled enable or disable.

| Requirement | Details |
|-------------|---------|
| Persistence | The subsystem has two tables. `feature_flags` holds id, key, description, enabled, `environments text[]`, public, an integer version, updated_by_user_id and the timestamps. `feature_flag_rules` holds id, a flag_id FK with a cascade, effect, a `jsonb` payload and the timestamps. The rule type is `payload.type`. There is a GIN index on `environments`, a btree index on `flag_id`, and a unique index on `key`. `feature-flags.seeder.ts` seeds two demo flags. `new-dashboard` is disabled and has no rules. `beta-export` is enabled and has one percentage include rule at 10 % |
| Evaluator | The evaluator is a pure function at `shared/src/utils/feature-flag-evaluator.ts`. The algorithm has three steps. First, the global kill switch and the environment check exit early. Second, a deny overrides an allow, because the evaluator reads the exclude rules first. Third, the evaluator applies an OR across the include rules. There are four rule types: `user`, `role`, `percentage` and `attribute`. Four vocabularies are `as const` arrays in `shared/src/constants/feature-flag.constants.ts`. They are the rule types, the rule effects, the attribute fields and operators, and the preview reasons. Each union comes from the array through `(typeof X)[number]`. Thus the server DTOs, the payload validator, the mock and the client rule editor read one list each, and nobody copies a list by hand. A percentage rollout is deterministic, through `sha-256(id:flagKey) % 100`. Thus a gradual rollout from 10 % to 50 % to 100 % never removes a caller who already saw the feature. An anonymous caller uses the `nxs_anon_id` cookie value for the bucket hash. A percentage rule has an optional `bucketBy` value, `user` or `device` (`FEATURE_FLAG_BUCKET_BY`). An absent value is `user`, thus the stored rules need no migration. For a signed-in caller, `user` hashes the `userId` and `device` hashes the cookie. Thus a `device` rule keeps the bucket that a guest had across sign-in on the same browser. The cookie is reset at sign-out, so the bucket is reset too. A `device` rule without a cookie never matches. The `% 100` operation skews the buckets 0 to 95 by approximately 2e-8. This document records that skew and does not correct it, because a correction re-buckets each existing user. The `environments` value of a flag is restricted to the names that the server can run as. Those names are `APP_ENVIRONMENTS` in `shared/src/constants/environment.constants.ts`, which is the list that the `ENVIRONMENT` Joi schema validates. The server trims, lowercases and deduplicates the names on a write. Without that step, a name that matches nothing disables the flag everywhere silently. For a signed-in caller the server reads the user record to get `email`, `emailDomain` and `createdAt`. A missing user (404, an orphaned token) evaluates with no such attributes. Any other lookup error fails the request with 500, because without the attributes an `exclude` attribute rule cannot match, and the flag would open for an excluded user |
| Admin endpoints | The routes are below `/api/v1/admin/feature-flags`. They are the list, the detail, the create, the update, the delete, `GET /attribute-keys` and `POST /:id/preview`. The list switch sends the update with `{ enabled }` and the version of the row, so a stale view ends in HTTP 412 and not in the wrong state. The update takes the expected version as an entity tag in the `If-Match` header (`"<version>"`). A mismatch answers HTTP 412 with `errorKey: errors.featureFlags.versionConflict`. After that 412 the client loads the row again (`FeatureFlagsAdminStore.updateFlag`, for the list switch and the edit dialog), so the next edit sends the current version. The client does not send the edit again by itself. The delete cascades to the rules. The create and the update take an optional `rules` array: it replaces the full rule set in the same transaction as the flag write, and each payload is validated by type before the transaction opens. The separate `PUT /:id/rules` route was removed on 2026-10-04, so a flag can no longer be saved without its rules. Each endpoint checks an ordinary action on `FeatureFlag`, so a role can be granted the flag administration in parts: `search` for the lists and the attribute keys, `read` for the detail and the preview, and `create`, `update` and `delete`. The routes do not read the flag for a condition, so `FeatureFlag` takes no restriction |
| Public endpoint | `GET /api/v1/feature-flags` is `@OptionalAuth()`. The global `JwtAuthGuard` runs the JWT strategy and never rejects: a missing, invalid, expired or revoked token makes the caller anonymous. An authenticated caller sees each flag that the evaluator resolves for their attributes and roles. The server omits a disabled non-public flag. It includes a flag only when the flag resolves `true` or carries `public: true`. An anonymous caller sees the flags with `public: true` only. The route returns `{ flags: Record<string, boolean>; evaluatedAt: string }` |
| Caching | `featureflags:all:v<n>` holds the full set of flags and rules, with a TTL of 300 s. `<n>` is a version counter that an invalidation increments, so a load that read the rows before a change, in any instance, writes a key that no reader reads again. The system does not cache an evaluated result: each check evaluates that list against the user as the database holds it now, so a change of email or roles applies on the next check. Measured: an evaluation takes 0.05 ms for 10 flags and 0.7 ms for 200, and one Redis command takes 0.49 ms on average, so a per-user cache (two or three commands) was slower than the work it saved. The per-user cache and its version counter were removed on 2026-10-04 |
| Anonymous bucketing | `GET /feature-flags` issues the `nxs_anon_id` cookie to an anonymous caller only when a public flag that is enabled in the current environment has a percentage rule, and the caller holds no valid value. No other route sets it. A value that is not a UUID is treated as absent. `SameSite=Lax`, `Secure` in each environment other than `local`, 1-year `maxAge`, `httpOnly: true`. The value of the cookie seeds the percentage-bucket hash of an anonymous user. Thus a 10 % rollout of a public flag converges on the same 10 % of anonymous browsers across reloads. A signed-in caller gets the cookie from the same route only when a live flag, public or not, has a percentage rule with `bucketBy: 'device'`. The `@RequireFeature` guard evaluates without the cookie, thus a `device` rule never opens a server-gated route |
| In-process gate | `@RequireFeature('key')` works with `FeatureFlagGuard`. It is a convenience decorator for a handler that must disappear completely when a flag is off. Returns HTTP 404 (not 403) on miss to avoid leaking the existence of an unfinished route. **Documented as convenience-only:** RBAC remains the actual authorization gate, so a forgotten `@Authorize` is never masked by a present `@RequireFeature`. **Starter API (decision, 2026-10-04):** `@RequireFeature` with `FeatureFlagGuard`, and on the client `featureFlagGuard`, `*nxsHasFeature` and the `featureEnabled` pipe, stay in the code although no production route or template uses them today. Their own tests and the docs are their only users. This is not unused code to remove |
| Real-time invalidation | `FeatureFlagChangedListener` reacts to each batch of the settings change log (`SettingsChangedEvent`) that changes a flag or a rule, whatever wrote it. It invalidates the cache. It also broadcasts `{ type: 'feature_flags_updated' }` over SSE, through a coalescing window of 500 ms. Thus a burst of changes gives one broadcast. The mock server mirrors this. The flag-list reload is single-flight. Thus concurrent refetches after the broadcast send one query to the database, and not one query for each client. Each client waits a random 0 to 5 s before it refetches, so the refetches (and the user read of each one) do not arrive at the same time; the client UI shows a flag change up to 5 s later, and the server checks of a flag are not delayed. A role change of a user sends no flag event: it ends the sessions of the user, and the next sign-in loads the flags. Role rules store role names: a rename of a role rewrites them, and a delete removes the name, in the same transaction as the role write (`RoleRulesListener`). The cross-module communication uses `EventEmitter2` and never `forwardRef` |
| Attribute extensibility | `AttributeRegistryService` is the extensibility seam. Built-in resolvers cover `email`, `emailDomain`, `createdAt`. Downstream modules call `registerAttribute('tier', resolver)` during `onModuleInit` to expose tenant / org / region / subscription-tier attributes to the evaluator. `validate-rule-payload.util.ts` rejects an `attribute` rule with `field: 'custom'` that names a `customKey` value that nobody registered. It drops a `customKey` sent with any other `field`, because only `custom` reads it. It rejects a `field` and `op` pair that can never match: `email` and `emailDomain` take `eq`, `in` and `endsWith`; `createdAt` takes `before` and `after`; a `custom` key takes all five (`FEATURE_FLAG_ATTRIBUTE_FIELD_OPS`). The evaluator compares `email` and `emailDomain` case-insensitively: it passes the user value and each rule value through `normalizeEmail` (`shared/src/utils/email.ts`), because a stored address is canonical and a rule value is stored as the administrator typed it. A `custom` key compares exactly. The admin rule row offers only the operators of the selected field. It also rejects a `value` that the evaluator cannot compare with the selected operator. The `eq` operator needs a scalar. The `in` operator needs an array of scalars that is not empty. The `endsWith` operator needs a string that is not empty. The `before` and `after` operators need an ISO date or an epoch value in milliseconds. The size caps are 200 characters and 100 items. Without those rules, the system stores an unusable rule, and the administrator UI shows it as active. The admin dialog runs the same `attributeValueError` before it sends anything, and it blocks the save while a row would be rejected. Thus the administrator sees the error on the row before the request. The save is one request, and the server writes the flag and its rules in one transaction, so a rejected save writes nothing. The dialog checks a `customKey` value too, against `GET /admin/feature-flags/attribute-keys`, because the registry is filled at boot from the environment and no shared constant can hold it. The key box offers that set as an autocomplete, and the dialog matches the typed key verbatim, as the server matches it. A pending or failed catalog request leaves the check off, thus the rejection still reaches the administrator as the message of the server |
| Audit | Every mutating endpoint is audited; entries land in `audit_logs` under the `FEATURE_FLAG_*` enum values (added by the migration `1773800000000-add-feature-flag-audit-actions.ts`). `FeatureFlagService` commits the entry of the create, the update and the delete before the write, and sets it `applied` after the commit ([§2.4](#section-2-4)). An entry that cannot be committed answers HTTP 500, and nothing changes. The create records `key` and `flagId`, the delete records the key of the removed flag, and the update compares the request with the flag read before the write (`changedFields`) |

<a id="section-2-6"></a>

### 2.6 UI/UX

| Requirement | Details |
|-------------|---------|
| Theming | Light/dark mode with system preference detection |
| Multilingual | The user can change the language at run time, between EN and RU, through `@jsverse/transloco`. The app keeps the language in `localStorage`. It falls back to `navigator.language`, and then to `'en'`. The translations of a feature load on demand, for each scope: `auth`, `users`, `admin`, `billing` and `notifications`. The client translates a server error key through the shared `ErrorKeys` constant. `npm run check:i18n` runs on the server, and CI applies it in the `Repo - Checks` job. It fails the build when a client language file has no entry for an `ErrorKeys` value |
| Material Design | Angular Material + Angular CDK |
| Responsive | Component media queries on the `$width-*` breakpoints (the first width of each CDK `Breakpoints` class), `BreakpointObserver` in `LayoutService` |
| Error handling | The error interceptor shows a snackbar notification. One resolver on the client (`client/src/app/shared/utils/http-error.utils.ts`) turns each error payload into text for the user. It tries five sources in order. First, the `errorKey` value, mapped to a Transloco translation. Second, a generic translated message for a validation payload. The resolver recognizes such a payload by the `errors` string array that `GlobalExceptionFilter` attaches. It also recognizes a raw `string[]` `message` value on a path that bypasses the filter. Third, the fallback key of the caller. Fourth, the raw string from the server. Fifth, the status code |
| Confirmation dialogs | A reusable dialog for a destructive action. It is adaptive: it opens as a bottom sheet on a handset viewport, and as a standard dialog on a desktop (`AdaptiveDialogService`) |
| 404 page | Wildcard route catch |
| 403 page | Forbidden access page |
| Side navigation | The left panel is collapsible. It is 64 px narrow or 220 px wide. The narrow panel shows icons with tooltips. The wide panel shows icons with labels. The toggle button is at the center of the right edge of the panel. The app keeps the preference in `localStorage` for each user, under `sidenav_wide_<userId>`. On a mobile screen, that is 599 px or less, the panel becomes an overlay. It uses `mode="over"` through `BreakpointObserver`. The hamburger button in the header then opens the drawer. The drawer is always 220 px wide and has no toggle button. The links come from `SidenavStateService.navLinks`: a tree of at most three levels (a rail link, a page, a tab of the page), typed by `NavRoot`, `NavBranch` and `NavLeaf` in `client/src/app/core/services/nav-tree.ts`, so a fourth level does not compile. Each node is a route with an optional `visible` signal; `visibleNavItems` drops a hidden node and a node whose children are all hidden. A tab of a page is a child route that the page shows in a `mat-tab-nav-bar`, so a menu URL opens the same page and tab from a bookmark. The narrow rail opens the pages of a link in a panel on hover or keyboard focus (CDK overlay, rendered inline as a popover, so the panel follows its link in the tab order), and the tabs of a page in a second panel; Escape closes one panel and gives the focus back. The wide rail and the handset drawer show the tree, and a page with tabs has a toggle that is open while one of its routes shows. `client/e2e/nav-tree-routes.spec.ts` opens each URL of the tree in a fresh load and fails on a node that opens another place or the not-found page, and fails on a label that the wide rail cuts in English or Russian. It also fails when the title of an admin page differs from its menu label. The billing link holds the plans page (`/billing/plans`; `/billing` redirects to it) and the subscription page (`/billing/settings`). A route that renders a page and has no node of the tree carries `navExempt(<kind>)` in its `data` (`detail`, `flow`, `entry`, `alias`, `fallback`); `client/src/app/core/services/nav-route-coverage.spec.ts` walks the route config, the lazy sets included, and fails on a page that is neither in the tree nor exempt. The notices page `/notifications` is an `entry`: the bell of the header opens it. After a login, the root route goes to the first available navigation link, or to `/profile` as the fallback, through `defaultRoute()` |
| Accessibility | Each button with an icon and no text has an `aria-label` attribute. Those are the actions of the user table, the back buttons and the password toggle. Each form error container has `role="alert"`, thus a screen reader announces it immediately. The app moves the focus after an important change of state, for example after a successful forgot-password request |
| Keyboard shortcuts | `?` and `Ctrl+/` open a help dialog of the shortcuts. `Cmd+S` on a Mac, and `Ctrl+S` on Windows and Linux, submit the active form. Each component registers its shortcuts through `KeyboardShortcutsService`. That service uses a stack, and the scope is the lifecycle of the component. A live `Signal<ShortcutDef[]>` value drives the help dialog. Each label is an i18n key that Transloco renders in EN and RU. A confirm dialog blocks the form-save shortcut while it is open |

<a id="section-3"></a>

## 3. API Specification

Base URL: `/api/v1`
Swagger docs: `/swagger` (enabled in `local` and `development` by default; can be enabled in any environment via `SWAGGER_ENABLED=true`)

### Error Response Format

All API errors return a standardized JSON response:

```json
{
  "statusCode": 422,
  "message": "Human-readable message",
  "errorKey": "errors.auth.passwordTooCommon",
  "error": "Unprocessable Content",
  "timestamp": "2026-02-17T12:00:00.000Z",
  "path": "/api/v1/users",
  "errors": ["field1 is required", "field2 must be an email"]
}
```

| Field | Type | Description |
|-------|------|-------------|
| `statusCode` | number | HTTP status code |
| `message` | string | Human-readable English message (always present; used as fallback) |
| `errorKey` | string? | Transloco dot-path key (e.g. `errors.auth.invalidCredentials`); present on all domain errors; the client error interceptor translates this when present |
| `error` | string | HTTP status text |
| `timestamp` | string | ISO 8601 timestamp |
| `path` | string | Request URL |
| `errors` | string[] | Validation detail array (only for ValidationPipe errors) |
| `lockedUntil` | string? | ISO 8601 end of the lock window (only on a 423: the sign-in lock, the step-up password brake and the two authenticator-code brakes) |
| `retryAfter` | number? | Delay in seconds until the lock window ends, 1 or more (only on a 423, as `lockedUntil`) |

An unknown route answers 404 with the message `Cannot <METHOD> <url>`. A
malformed JSON body answers 400 with the parser message, and a body over the
100 kB limit answers 413 `request entity too large`. Neither carries an
`errorKey`.

**Status of a key.** Each `errorKey` has one status on every route, from
`ERROR_STATUS` (`shared/src/constants/error-status.ts`); `docs/design/architecture.md`
[§2.2](./architecture.md#section-2-2) gives the meaning of each status. A body that fails its DTO answers 422;
a query or path parameter that fails answers 400. Each 401 carries
`WWW-Authenticate: Bearer`, with `error="invalid_token"` for a token that is
invalid, revoked or rotated out.

The envelope is closed. `GlobalExceptionFilter` copies only the fields in the
table above out of the exception body, thus a new key on an `HttpException`
stays invisible until the filter forwards it. When `retryAfter` is present the
filter also sets the standard `Retry-After` response header to the same value
in seconds. No route exposes a response header through CORS, thus that header
is for a proxy, a non-browser client and monitoring, and the body field is what
the login page reads.

Database errors are automatically mapped to user-friendly responses:

| PostgreSQL Code | HTTP Status | Message |
|-----------------|-------------|---------|
| 23505 (unique_violation) | 409 | A record with this value already exists |
| 23503 (foreign_key_violation) | 409 | Cannot complete operation due to related data |
| 23502 (not_null_violation) | 422 | A required field is missing |
| 22P02 (invalid_text_representation) | 400 | Invalid input format |
| 22021 (character_not_in_repertoire), a NUL character in a text value | 400 | Invalid input format |
| 22P05 (untranslatable_character), a NUL character in a `jsonb` value | 400 | Invalid input format |

<a id="section-3-1"></a>

### 3.1 Auth API (`/api/v1/auth`)

#### POST `/register`
- **Auth:** None
- **Throttle:** 5 req/hour
- **CAPTCHA:** The trigger is soft. The `captchaToken` value from the provider that `CAPTCHA_PROVIDER` selects (Cloudflare Turnstile) is necessary when `X-RateLimit-Remaining` is 1 or less. The CAPTCHA is disabled when `CAPTCHA_PROVIDER` is empty.
- **Request Body:**
  ```json
  {
    "email": "user@example.com",
    "name": "John Doe",
    "password": "Password123",
    "residenceCountry": "DE",
    "captchaToken": "..."
  }
  ```
- **`residenceCountry` (required):** the declared country of residence, one of `COUNTRY_CODES` (ISO 3166-1 alpha-2, `shared/src/constants/data-region.constants.ts`). It is stored in `users.residence_country`, which `UserResponseDto.residenceCountry` shows. `regionForCountry` maps it to a data region (`RU` to `ru`, each other country to `intl`). The service checks the region first, before the password and address checks, so the answer depends on the country only and reveals nothing about the address. A country of another region writes no audit row. The client sends the request to the API host of the region of the country while `publicRegions` of `GET /config/region` lists that region, else to the home pool ([section 12](./architecture.md#section-12) of `architecture.md`).
- **Response (201):** `{ message: "Registration successful. Please check your email to verify your account." }`
- **Error (409):** `errors.auth.residenceOtherRegion` when the region of the country is another region that the settings registry lists as public (`RegionRegistryService.assertServesCountry`). The client sends such a registration to the host of that region, so this answer comes only from a stale registry read; the page shows the text and no link.
- **Error (409):** `errors.auth.residenceRegionNotServed` when the region of the country is another region that is not public. Production is `intl` with only the home region public, so it refuses `RU` this way.
- **Error (422):** `{ errorKey: "errors.auth.captchaRequired" }` when CAPTCHA is required and token is missing/empty
- **Error (422):** `{ errorKey: "errors.auth.captchaInvalid" }` when Turnstile rejects the token. The server abandons a `siteverify` request that does not answer in 2.5 s, and refuses the caller with the same error

#### POST `/login`
- **Auth:** None (LocalAuthGuard validates credentials)
- **Throttle:** 3 req/min (burst) + 4 failed req/15min per IP (lockout-window protection; successful logins are refunded and do not count)
- **CAPTCHA:** None (decided 2026-10-23). The soft trigger asks for a token only on the last request before the per-IP limit, so on this route it adds nothing to the 3 req/min throttle, the long window and the account lock. A CAPTCHA here also needs a widget in the form and a 422 beside the 401 and 423 contract
- **Request Body:**
  ```json
  {
    "email": "user@example.com",
    "password": "Password123"
  }
  ```
- **Response (200):**
  ```json
  {
    "tokens": {
      "access_token": "eyJhbGc...",
      "expires_in": 3600
    },
    "user": {
      "id": "uuid", "email": "...", "name": "...", "isActive": true,
      "roles": ["user"], "createdAt": "...", "updatedAt": "..."
    }
  }
  ```
- **Cookies set:** `__Host-refresh_token` (bare `refresh_token` in `local`; HttpOnly, Secure, `sameSite: strict`, path `/`; 7d expiry)
- **Side effect:** the new cookie replaces the one the browser holds, so the server ends the session of the refresh cookie the request carried (`RefreshTokenService.startSession`), whatever account owns it. Without this, whoever copied the old cookie kept a session that refreshed for up to 30 days after the owner signed in again. The end, the insert of the new session and the session limit are one transaction, so a sign-in that fails keeps the old session. The end runs first, so the session limit never evicts another device to make room for a session that is about to end. A refused password ends nothing, because `LocalAuthGuard` refuses before the handler runs. The other devices of the account are not touched. The challenge answer ends nothing either: `POST /mfa/verify` and `POST /mfa/recovery` do it when they issue the session, and `POST /oauth/exchange` does it when it hands the provider sign-in its cookie
- **No cross-cell lookup:** an email that this cell does not hold gets the usual 401 `errors.auth.invalidCredentials`; no cell asks another one. The login page shows the region choice while more than one region is public, and the sign-in goes to the pool of the chosen region
- **Region choice:** while `publicRegions` of `GET /config/region` (read from the home API) lists more than one region, `/login` and `/forgot-password` show "Region of your account". The sign-in, the second factor, the resend of the verification mail, the OAuth start and the forgot-password request go to the API host of the chosen region. The preset is the region that this browser chose last (`sign_in_region` in `localStorage`, also written by a registration with the region of the new account), else the region of the country of the browser languages, else the home region; each counts only while it is public. The submit and provider buttons stay disabled while the registry loads. With one public region nothing shows and every flow goes to the home API

#### POST `/refresh-token`
- **Auth:** None (uses `refresh_token` cookie)
- **Request Body:** Empty (refresh token sent via HttpOnly cookie)
- **Response (200):**
  ```json
  {
    "tokens": {
      "access_token": "eyJhbGc...",
      "expires_in": 3600
    },
    "user": UserResponseDto
  }
  ```
- **Cookies set:** `__Host-refresh_token` (bare `refresh_token` in `local`; HttpOnly, Secure, `sameSite: strict`, path `/`; 7d expiry)
- **Error (401):** a token whose account no longer exists, a soft-deleted account included, answers `errors.auth.userNotFound`. It is never the 404 of the users API: the lookup is `UsersService.findById`, which returns `null`. A token of a deactivated account answers `errors.auth.userDeactivated`. On both refusals the server deletes every row of that session. Thus a later replay of the same cookie is an unknown token and not a reuse signal
- **Serialization:** the `User` entity is returned to `ClassSerializerInterceptor` unmodified, thus the response carries exactly `UserResponseDto`. It never carries an `@Exclude()` field such as `passwordResetToken` or `pendingEmail`

#### POST `/logout`
- **Auth:** Bearer JWT
- **Response (200):**
  ```json
  { "message": "Logged out successfully" }
  ```
- **Scope:** one device. `AuthService.logoutSession` deletes every row of the session of the access token, which is the current row plus the revoked ancestors that rotation left. When the `refresh_token` cookie names another session of the same user, that session ends too. A cookie owned by a different account ends nothing more. No other session of the account is touched and no `tokenRevokedAt` is written. The audit row records `details.scope`: `session`, or `none` when a concurrent request ended the session first
- **Access token:** dies with the session. Each access token carries a `sid` claim, and `JwtStrategy` refuses a token whose session holds no live refresh row, so the sign-out takes effect on the next request instead of at the end of the token lifetime
- **Headers:** `Clear-Site-Data: "cache", "cookies"`. OWASP session guidance asks a sign-out to tell the browser to drop what it holds for the origin. `storage` is deliberately absent, because `auth_user` in `localStorage` is also the cross-tab sign-out signal and the store owns its removal
- **Cookies cleared:** `__Host-refresh_token`, `__Host-oauth_link`, `__Host-oauth_reauth` and `__Host-reauth_proof` (bare names in `local`), all on path `/`. A cookie is identified by name plus domain plus path, and every cookie the server sets shares path `/`, thus a clear always matches the write. A self-service password change clears the same set, because it also revokes the sessions. Without this, an abandoned link attempt stays live past the session that started it. The flow binding on the callback is what stops such an intent from linking, thus this clear is the layer that removes it early

#### GET `/sessions`
- **Auth:** Bearer JWT
- **Response (200):** `ActiveSessionResponse[]`, newest activity first
  ```json
  [{
    "id": "uuid", "current": true, "userAgent": "Mozilla/5.0 ...",
    "ipAddress": "203.0.113.7", "countryCode": "DE", "city": "Berlin",
    "startedAt": "ISO-8601", "lastActiveAt": "ISO-8601"
  }]
  ```
- **Source:** the live row of each session in `refresh_tokens` (`revoked = false`, `expires_at > now`, and a session that started at or after `tokenRevokedAt` of the account; `LIVE_ROW` in `refresh-token.service.ts`). `startedAt` is `session_started_at`. `lastActiveAt` is `created_at` of the live row, which moves on each refresh, so it lags real activity by up to one access-token lifetime. `userAgent` is `user_agent`, null for a session that started before the column existed. `ipAddress` is `ip_address`: the address of the latest sign-in or refresh, null until a session that started before the column existed next refreshes. `countryCode` and `city` are resolved from it by `GeoIpService` from a local DB-IP Lite database when the row is written; both are null without `GEOIP_DB_PATH`, for a private address, or for an address the database does not know. The mock server has no database and always returns null for both
- **Pagination:** none. The list is bounded by the plan session allowance (`SessionLimitService`), which prunes the oldest sessions at sign-in

#### DELETE `/sessions/:sessionId`
- **Auth:** Bearer JWT, plus a step-up with the operation `session_revoke`
- **Body (optional):** `{ "currentPassword"?: string, "code"?: string }` (`StepUpFactorsDto`). An account with no password and no second factor presents the `reauth_proof` cookie instead
- **Response (200):** `{ "message": "Session has ended" }`
- **Order of checks:** `ParseUUIDPipe` (400), then the body (`StepUpFactorsDto`, 422 with no key), then the caller's own session (403 `errors.auth.sessionIsCurrent`: the sign-out route ends that one and clears the cookie), then the step-up, then the delete. The own-session check runs first so that a refused request does not spend a single-use provider proof. The step-up runs before the lookup, so a caller without a fresh factor learns nothing about which ids exist
- **Scope:** the delete names the user id and the session id. An unknown id and an id of another account both answer 404 `errors.auth.sessionNotFound`
- **Concurrency:** the delete is the existence check: one statement deletes the rows only while the session has a live row. Of two concurrent requests for one session, one answers 200 and writes the audit row, and the other answers 404
- **Effect:** every row of that session goes, the revoked ancestors included, and no `tokenRevokedAt` is written. The ended device fails its next authenticated request
- **Throttle:** `CHALLENGE_THROTTLE`, with `login-long-window` counted only for a request that carries `currentPassword` or `code`
- **Audit:** `SESSION_REVOKE` with `details: { scope: 'one', count: 1 }`. The User-Agent never enters the row

#### DELETE `/sessions`
- **Auth:** Bearer JWT, plus a step-up with the operation `session_revoke`
- **Body (optional):** as above
- **Response (200):** `{ "message": "Other sessions have ended", "count": number }`
- **Effect:** every row of the caller's account except the rows of the caller's own session. No `tokenRevokedAt` is written, because that stamp would also end the caller. `count` is the number of live sessions among the rows that this delete removed, so a session that a concurrent request ended first is not counted
- **Audit:** `SESSION_REVOKE` with `details: { scope: 'others', count }`

#### GET `/profile`
- **Auth:** Bearer JWT
- **Response (200):** `UserResponseDto`

#### GET `/permissions`
- **Auth:** Bearer JWT
- **Response (200):** `UserPermissionsResponse`
  ```json
  {
    "roles": ["admin"],
    "rules": [[1, "list", "User"], [1, "read", "User"], ...],
    "mfaMandatory": false
  }
  ```
  Rules are CASL packed rules (via `packRules()`). Client unpacks them with `unpackRules()` to build an `AppAbility` instance.

#### PATCH `/profile`
- **Auth:** Bearer JWT
- **Request Body:** `UpdateProfileDto` (optional: name, password, `removeLinkedProviders` (boolean, 422 when it is not), locale, and the step-up factors `currentPassword` and `code` of `StepUpFactorsDto`, which it extends)
- **Response (200):** `UserResponseDto`
- **Validation:** `currentPassword` and `code` are validated only when they are supplied. The service, not the DTO, decides which factor is needed: an account that holds a password supplies a matching one (`bcrypt.compare`), and a code does not replace it here (ASVS 6.2.3: `AuthService.stepUpFailure` ignores the code for `password_set` when the account holds a password); an account with no password that carries an authenticator supplies a code; and an account with neither omits both and proves itself with the cookie the next bullet describes. The DTO used to require the password whenever `password` was present, which made the OAuth-only branch unreachable over HTTP. Neither factor reaches `UsersService.update`
- **Step-up:** a password change is a sensitive action, so the route demands a fresh proof of identity with whatever factor the account holds, exactly as the e-mail change does. `AuthService.assertStepUpForUser` applies the rule with the operation `password_set`, and it reads the code first. A refused step-up writes a `STEP_UP_FAILURE` audit row, which names the operation and the factor and never the value tried, and it spends one of the `MAX_FAILED_ATTEMPTS - 1` refusals the route allows each 15 minutes. A request that carries no `password` field verifies no secret, so it keeps the application-wide ceiling and spends nothing. An account that holds no password must therefore present a `reauth_proof` cookie minted for that operation; before this gate existed, a stolen access token alone could bind a password that outlived the session, the logout and the token rotation. **The password factor of every step-up carries a per-account brake**, which is the same shape the step-up code carries: `AuthService.stepUpFailure` counts refused passwords against the account on a third `FailedAttemptCounter` keyed `step-up:password-failures:`, and answers HTTP 423 `errors.auth.stepUpLocked` with `lockedUntil` and `retryAfter` after `MAX_FAILED_ATTEMPTS` failures in `LOCKOUT_DURATION_MS`, a correct password included. The route throttles are keyed by client address, so without it a caller that holds a stolen access token bought four guesses per address per route, on each of the nine routes that take a step-up, and the account never locked. The attempt that spends the last of the budget still writes its `STEP_UP_FAILURE` row, and so does each attempt on the barred account, because `stepUpFailure` reports the brake to `assertStepUp` rather than throwing past it. The namespace is separate from `users.failed_login_attempts`, so a spent budget never shuts `POST /api/v1/auth/login`, which is the owner's way back; the key is not `errors.auth.accountLocked` for the same reason, since the sign-in card keys a countdown off that one. A step-up that offers no password never touches the counter, and neither does the `reauth_proof` branch, because every step-up reaches this method
- **Error (403):** `errorKey: errors.auth.invalidCurrentPassword`. `currentPassword` is missing or does not match, for an account that holds one
- **Error (403):** `errorKey: errors.auth.reauthRequired`. The account holds no password and the request carries no code and no valid proof, or a proof minted for another operation
- **Error (403):** `errorKey: errors.auth.mfaStepUpInvalidCode`. The request carries a wrong `code` for an enrolled account, and no other factor that was checked: no `currentPassword` for an account that holds one, or no valid proof for an account that holds none. The refusal names the factor that the caller offered. A wrong code together with a wrong password answers `invalidCurrentPassword`, because the password was checked. Every route that takes a step-up answers this. It is a 403 with its own key, not the 401 `mfaInvalidCode` of the sign-in challenge, because the caller is authenticated and the client takes a 401 on a session route as an expired session. The audit row carries `factor: code`
- **Error (423):** `errorKey: errors.auth.stepUpLocked`, with `lockedUntil` and `retryAfter`. The account spent the per-account password budget. Every route that takes a step-up answers this, and they spend one budget between them
- **Side effect:** If password is changed, all refresh tokens for the user are revoked, and the `reauth_proof` cookie is cleared. A rejected attempt clears nothing, so the remaining proof window survives it. The client ends its own session at once after a successful password change: it cancels the token refresh, clears the local session (this also signs out every other tab) and opens `/login?password_changed=1`. The login page shows a banner that tells the user why. When the same submit also started an email change, the value is `email-pending` and the banner also says that the confirmation link was sent. The client does not call `POST /auth/logout`, because the access token in memory is already revoked
- **Linked providers:** with `removeLinkedProviders: true` and a password that replaces an existing one, every linked sign-in provider is removed after the session revocation, with one `OAUTH_UNLINK` audit row each (`details: { provider, source: 'self' }`) and the provider-removed mail. A first password ignores the field, because the provider is how that account gets in. The password-changed mail names each provider that still signs in after the change. The profile page sends the field checked by default when the account holds a password and has a linked provider; the owner clears it to keep the providers
- **Concurrency:** a new password is written keyed on the hash that the step-up verified (`password IS NULL` for an account with no password). A password reset or another password change that commits between the step-up and the write makes the write miss: the request answers 401 `errors.auth.tokenRevoked`, because that change also ended the session that sent it, and the password of the reset stays

#### POST `/profile/residence`
- **Auth:** Bearer JWT. No `@Authorize`: every account declares its country once, so a role with no `update:Profile` grant can answer too (`accessExempt` in `contracts/routes/auth.json`)
- **Request Body:** `ResidenceDeclarationDto` - `residenceCountry`, an ISO 3166-1 alpha-2 code from `COUNTRY_CODES` (the rule of `RegisterDto.residenceCountry`); another value or another property answers 422
- **Order:** the region of the country first (409 `errors.auth.residenceOtherRegion` while the registry lists it as public, 409 `errors.auth.residenceRegionNotServed` while it does not; nothing is written and the account can choose again), then the write
- **Response (200):** `UserResponseDto` with the declared `residenceCountry`
- **First declaration only:** the UPDATE is keyed on `residence_country IS NULL`. An account that has a country gets 409 `errors.auth.residenceAlreadyDeclared`; of two concurrent declarations one wins and the other gets that 409. A first declaration grants nothing, so it needs no step-up; the owner corrects a wrong one with `PATCH /profile/residence`
- **Side effect:** one `USER_UPDATE` audit row in the transaction of the write, the account as actor and target, `details: { changedFields: ['residenceCountry'], source: 'self' }`; `UserUpdatedEvent` (the `user_crud_events` push). A refusal writes no row
- **Client:** `ensureAuthenticated` sends a session whose user has `residenceCountry: null` to `/residence?returnUrl=...` before any guarded page, unless the ability grants one of `ADMIN_PANEL_CHECKS` (staff works in every region and is not asked); `ResidenceComponent` shows the country select of the register form and a sign-out button, and goes on to a same-origin `returnUrl` after the declaration
- **Mock parity:** `mock-server/` answers the same validation, order, statuses, keys and audit row

#### PATCH `/profile/residence`
- **Auth:** Bearer JWT and `@Authorize(['update', 'Profile'])`, as every edit of the own profile. The two-factor enrolment gate applies: the country is not a credential
- **Request Body:** `ChangeResidenceDto` - `residenceCountry` (the rule of `RegisterDto.residenceCountry`) and the step-up factors of `StepUpFactorsDto` (`currentPassword`, `code`); an account with no password and no authenticator sends neither and presents the `reauth_proof` cookie of a provider round trip for the operation `residence_change`. Another property answers 422
- **Order:** the region of the country first (409 `residenceOtherRegion` / `residenceRegionNotServed`, no factor spent, nothing written); then the step-up (`AuthService.assertStepUpForUser`, operation `residence_change`: 403 `invalidCurrentPassword`, `reauthRequired` or `mfaStepUpInvalidCode`, 423 `stepUpLocked`, with the `STEP_UP_FAILURE` rows and the shared budget of every step-up); then the write
- **Response (200):** `UserResponseDto`. The same country as the stored one writes nothing, sends nothing and writes no audit row
- **Concurrency:** the UPDATE is keyed on the country that the step-up read (`IS NULL` for an account that has none). A change that commits in between makes the write miss: 409 `errors.auth.residenceConflict`, no row, no mail
- **Side effect:** one `USER_UPDATE` audit row in the transaction of the write (`{ changedFields: ['residenceCountry'], source: 'self' }`), `UserUpdatedEvent`, and a notice to the account address with the previous and the new country, the time and the IP address (`MailService.sendResidenceChangedNotification`, no link, best effort). The change also stores a `residence_changed` notice. The `reauth_proof` cookie is cleared after an accepted request
- **Throttle:** the `@StepUpRoute` budget (`default` and `login-long-window`)
- **Client:** `ResidenceCardComponent` on `/profile` shows the country and, with `update:Profile`, a change form with the country select and the field of the account factor; an account with neither goes through `ProfileComponent`'s provider round trip (`pending_reauth` holds `{ operation: 'residence_change', country }`) and the card sends the change once on return
- **Mock parity:** `mock-server/` answers the same guard, validation, order, statuses, keys and audit row; it logs the notice to the console

#### POST `/verify-email`
- **Auth:** None
- **Request Body:** `{ "token": "uuid-string" }`
- **Response (200):** `{ message: "Email verified successfully" }`
- **Error (422):** `errorKey: errors.auth.invalidVerificationToken`. The token is unknown, the account is deactivated, or an administrator email change replaced the token after the lookup. The answer is the same in the three cases, so it reveals no account state
- **Error (422):** `errorKey: errors.auth.verificationTokenExpired`. The token is older than 24 h
- **Audit:** Each completed verification writes an `EMAIL_VERIFIED` row with the account as the actor and the target, `details: { source: 'link' }`, and the IP and request ID. A refused token writes no row. A provider sign-in that verifies the address of a linked account writes the same row with `details: { source: 'oauth', provider }`. A password reset of an unverified account writes it with `details: { source: 'reset' }`, and a self-service email-change confirmation of an unverified account writes it with `details: { source: 'email_change' }` and the new address as the actor email. Thus the four sources are `link`, `oauth`, `reset` and `email_change`. Each row is written only when the write changed `isEmailVerified` from false to true; an account that was already verified gets no row. Thus each mailed-token flow audits its request and its completion

#### POST `/resend-verification`
- **Auth:** None
- **Throttle:** 3 req/min
- **CAPTCHA:** The trigger is soft. The `captchaToken` value from the provider that `CAPTCHA_PROVIDER` selects (Cloudflare Turnstile) is necessary when `X-RateLimit-Remaining` is 1 or less. The CAPTCHA is disabled when `CAPTCHA_PROVIDER` is empty. The route mails an address that the caller names, and it replaces the stored token on each accepted call, thus a driven resend fills a mailbox and also breaks the link that is already in it. This is the same gate that `register` and `forgot-password` carry. The guard operates before the request body validation, thus the answer for an address that exists and an address that does not stays the same
- **Request Body:** `{ "email": "user@example.com", "captchaToken"?: "..." }`
- **Response (200):** `{ message: "If an account with that email exists and is not yet verified, a verification email has been sent." }` (always success to prevent email enumeration)
- **Deactivated account:** No token is written and no mail is sent. The answer is the same enumeration-safe message. This matches the `isActive` gate on `forgot-password`, `reset-password`, `verify-email` and `profile/email/confirm`. The address that the token would verify still cannot sign in
- **Audit:** Each accepted resend (an active, unverified account) writes an `EMAIL_VERIFICATION_RESEND` row with the request address as the actor email, the account as the target, and the IP and request ID. An unknown, verified or deactivated address writes no row. This matches the `PASSWORD_RESET_REQUEST` row of `forgot-password`
- **Concurrency:** the token is written keyed on `{ id, email, is_email_verified = false, is_active = true }`, the state that the lookup read. When an administrator moves the address, or the account is verified or deactivated between the lookup and the write, no token is written, no mail is sent and no row is audited, and the answer is the same enumeration-safe message. The old mailbox therefore never holds a token that verifies the new address
- **Error (422):** The address is absent or malformed. `ResendVerificationDto.email` carries no `@IsOptional()`, thus the enumeration-safe answer covers a well-formed address only. An absent, null or non-string value fails `@MaxLength(MAX_EMAIL_LENGTH)` (255) as well as `@IsMailAddress()` and gives two messages in `errors`
- **Error (422):** `{ errorKey: "errors.auth.captchaRequired" }` when CAPTCHA is required and token is missing/empty
- **Error (422):** `{ errorKey: "errors.auth.captchaInvalid" }` when Turnstile rejects the token. The server abandons a `siteverify` request that does not answer in 2.5 s, and refuses the caller with the same error

#### POST `/forgot-password`
- **Auth:** None
- **Throttle:** 2 req/5min
- **CAPTCHA:** The trigger is soft. The `captchaToken` value from the provider that `CAPTCHA_PROVIDER` selects (Cloudflare Turnstile) is necessary when `X-RateLimit-Remaining` is 1 or less. The CAPTCHA is disabled when `CAPTCHA_PROVIDER` is empty.
- **Request Body:** `{ "email": "user@example.com", "captchaToken"?: "..." }`
- **Response (200):** `{ message: "If an account with that email exists, a password reset link has been sent." }` (always success to prevent email enumeration)
- **Concurrency:** the token is written keyed on `{ id, email, is_active = true }`, the address that the link is mailed to. When an administrator moves the address to take the account back, or deactivates it, between the lookup and the write, no token is written, no mail is sent and no `PASSWORD_RESET_REQUEST` row is audited; the answer is the same enumeration-safe message
- **Error (422):** The address is absent or malformed. `ForgotPasswordDto.email` carries no `@IsOptional()`, thus the enumeration-safe answer covers a well-formed address only. An absent, null or non-string value fails `@MaxLength(MAX_EMAIL_LENGTH)` (255) as well as `@IsMailAddress()` and gives two messages in `errors`
- **Error (422):** `{ errorKey: "errors.auth.captchaRequired" }` when CAPTCHA is required and token is missing
- **Error (422):** `{ errorKey: "errors.auth.captchaInvalid" }` when Turnstile rejects the token. The server abandons a `siteverify` request that does not answer in 2.5 s, and refuses the caller with the same error

#### GET `/captcha-config`
- **Auth:** None
- **Response (200):** `{ enabled: true, provider: "turnstile", siteKey: string }` when the cell selects a provider, else `{ enabled: false, provider: null, siteKey: null }` (`CaptchaConfigResponse`). This is the public configuration that `CaptchaService` reads on the client to decide whether to lazy-load the Turnstile script.

#### POST `/mfa/setup`
- **Auth:** Bearer
- **Step-up:** `currentPassword` in the body, or a `reauth_proof` cookie minted for `mfa_setup`, for an account that holds no password. A stolen session that could enrol its own authenticator would lock the owner out.
- **Request Body:** `{ "currentPassword"?: "CurrentPassword123" }`
- **Response (200):** `{ secret: string, otpauthUri: string, qrDataUrl: string }`
- **Error (409):** `{ errorKey: "errors.auth.mfaAlreadyEnabled" }`. The step-up runs first, so an enrolled account that sends a wrong password gets the 403 `errors.auth.invalidCurrentPassword` instead. The write is conditional on the factor being off, so a setup that a concurrent enable overtook also gets this 409 and the factor stays on
- **Error (501):** `{ errorKey: "errors.auth.mfaUnavailable" }` when `MFA_ENCRYPTION_KEY` is not set
- **Error (403):** `{ errorKey: "errors.auth.mfaEnrolmentRequired" }` on any route behind `@Authorize` when the account holds a super role, `MFA_REQUIRED_FOR_ADMINS` is on and the enrolment is not complete
- **Side effect:** stores the encrypted secret and leaves the factor off

#### POST `/mfa/enable`
- **Auth:** Bearer
- **Request Body:** `{ "code": "123456" }`
- **Response (200):** `{ recoveryCodes: string[] }` - ten single-use codes, readable only here
- **Error (409):** `{ errorKey: "errors.auth.mfaSetupRequired" }` when no enrolment was started
- **Error (422):** `{ errorKey: "errors.auth.mfaEnrolmentInvalidCode" }`, audited as `MFA_CHALLENGE_FAILURE`. The code proves the authenticator, not the caller, so it is content that fails a check and not a 401. The factor goes on in the transaction of the code check, only while the stored secret is the one the code was checked against; a setup that replaced the secret in between also gets this 422, and the factor stays off
- **Side effect:** sets `totp_enabled_at`, records the code as spent in `totp_last_used_step`, and mails the account address

#### POST `/mfa/disable`
- **Auth:** Bearer
- **Step-up:** `currentPassword`, or `code` from the enrolled authenticator, or a `reauth_proof` cookie minted for `mfa_disable`
- **Request Body:** `{ "currentPassword"?: "...", "code"?: "123456" }`
- **Response (200):** `{ message: "Two-factor authentication has been turned off" }`
- **Error (409):** `{ errorKey: "errors.auth.mfaNotEnabled" }`
- **Side effect:** clears the secret, the timestamp, the recovery codes and the replay floor, and mails the account address. The clear is conditional on the factor being on: a disable that a concurrent administrator reset overtook gets the 409 `errors.auth.mfaNotEnabled`, with no audit row and no mail

#### POST `/mfa/recovery-codes`
- **Auth:** Bearer
- **Step-up:** `currentPassword`, or `code` from the enrolled authenticator, or a `reauth_proof` cookie minted for `mfa_recovery_codes`
- **Request Body:** `{ "currentPassword"?: "...", "code"?: "123456" }`
- **Response (200):** `{ recoveryCodes: string[] }` - ten new single-use codes, readable only here
- **Error (409):** `{ errorKey: "errors.auth.mfaNotEnabled" }`
- **Side effect:** replaces every stored hash, so each code the enrolment issued stops working. The secret, the timestamp and the replay floor are untouched, the audit row is `MFA_RECOVERY_CODES_REGENERATED`, and the account address is mailed. The mail and the stored notice are all that tells the owner their saved codes died. The write is conditional on the factor being on: a request that a concurrent disable or reset overtook gets the 409 `errors.auth.mfaNotEnabled` and stores nothing

#### POST `/mfa/verify`
- **Auth:** None
- **Throttle:** 5 req/min, plus the long window that counts failures only
- **Request Body:** `{ "mfaToken": "...", "code": "123456" }`
- **Response (200):** `{ tokens: { access_token, expires_in }, user }` and the refresh cookie
- **Side effect:** ends the session of the refresh cookie the request carried, as `POST /login` does
- **Error (401):** `{ errorKey: "errors.auth.mfaInvalidCode" }` or `{ errorKey: "errors.auth.mfaInvalidPendingToken" }`

#### POST `/mfa/recovery`
- **Auth:** None
- **Throttle:** 5 req/min, plus the long window that counts failures only
- **Request Body:** `{ "mfaToken": "...", "recoveryCode": "ABCDEFGH-IJKLMNOP-QRSTUVWX" }` (the dashes are optional; a code of two groups, such as `ABCDEFGH-IJKLMNOP`, gets a 422 validation error)
- **Response (200):** the same shape as `/mfa/verify`
- **Error (401):** `{ errorKey: "errors.auth.mfaInvalidRecoveryCode" }`
- **Side effect:** deletes the hash of the code that was used, so it works once

#### POST `/reset-password`
- **Auth:** None
- **Request Body:** `{ "token": "uuid-string", "password": "NewPassword1" }`
- **Response (200):** `{ message: "Password has been reset successfully" }`
- **Error (422):** The token is invalid or expired, or the password does not obey the complexity rules
- **Side effect:** All refresh tokens for the user are revoked. Every linked sign-in provider is removed in the same transaction: each one writes an `OAUTH_UNLINK` audit row with `details: { provider, source: 'password_reset' }` and sends the provider-removed mail. A provider that an intruder linked while holding the password would otherwise keep signing in. An owner who signs in through a provider links it again after the reset. After a successful reset the client opens `/login?password_changed=1`, and the login page shows the same banner as after a password change on the profile
- **Audit:** a `PASSWORD_RESET_COMPLETE` row. When the reset verifies an unverified address, also an `EMAIL_VERIFIED` row with `details: { source: 'reset' }` (see `POST /verify-email`)
- **Concurrency:** the reset wins over each stale writer of a proof or a credential. An email-change initiation whose step-up ran before the reset answers 401 `errors.auth.tokenRevoked` and stores no pending change, and a `PATCH /auth/profile` password change whose step-up ran before it answers the same 401 and does not overwrite the new password

<a id="section-3-0"></a>

### 3.0 Config API (`/api/v1/config`)

#### GET `/region`
- **Auth:** None
- **Response (200):** `{ region: "intl" | "ru", publicRegions: DataRegion[] }` (`RegionConfigResponse`). `region` is `DATA_REGION` of this deployment. `publicRegions` lists the regions that take new accounts, in the order of `DATA_REGIONS`: the home region always, and each other region whose row in the settings table `region_registry` is public. Production answers `{ region: "intl", publicRegions: ["intl"] }`. One client build serves every cell and reads the region from this route. Design: `docs/design/architecture.md` [section 12](./architecture.md#section-12), decision [MR-D12](./architecture.md#mr-d12).

#### PUT `/api/v1/admin/regions/:region`
- **Auth:** Bearer, `update:Region`. The resource `regions` has no seeded grant, so only a super administrator can call it.
- **Request:** `{ public: boolean }`.
- **Response (200):** `{ region, public }` (`RegionStatusResponse`).
- A settings write (the settings change log and the audit row `REGION_STATUS_UPDATE` with `{ public }`, committed in the regional database before the write). A repeat of the current status writes nothing and no audit row.
- **Errors:** 404 `errors.regions.notFound` for a region that the code does not have; 403 `errors.regions.cannotCloseHome` for the home region, which always takes new accounts; 409 `errors.regions.settingsReadOnly` on a pool of another region than home; 422 for a body that is not `{ public: boolean }`.

<a id="section-3-1-1"></a>

### 3.1.1 OAuth API (`/api/v1/auth/oauth`)

#### GET `/:provider` (google | facebook | vk)
- **Auth:** None
- Redirects to OAuth provider login page

#### GET `/:provider/callback`
- **Auth:** None (OAuth provider callback)
- On success: signs `{ userId, provider }` (or the second-factor challenge) as a short-lived JWT, sets it as httpOnly `oauth_data` cookie, redirects to `CLIENT_URL/oauth/callback`. It creates no session and writes no `USER_LOGIN_SUCCESS` row: the redirect from the provider is cross-site and carries no `sameSite: strict` refresh cookie, so a session issued here would count against the plan limit before the session it replaces ends. A callback that is never exchanged therefore leaves no session behind
- On an account with `totp_enabled_at`, the payload is the `{ mfaRequired, mfaToken, expiresIn }` challenge instead of the auth response, and no session and no refresh row are created. The redirect target does not change
- On a provider identity that no account holds (a sign-up), the callback creates nothing. It signs the canonical provider profile `{ provider, providerId, email, name, emailVerified }` into the httpOnly `oauth_signup` cookie (purpose `oauth_signup`, a `jti`, 600 seconds, `sameSite: lax`, `__Host-oauth_signup` outside `local`) and `{ residenceRequired: true }` into `oauth_data`, and it writes no audit row. `POST /auth/oauth/signup` creates the account once the user declares the country of residence. It signs the account in only when the profile asserts the address; else it answers 403 `errors.auth.emailNotVerified` with no session, and the client restarts at `/login?oauth_error=email_not_verified`. The redirect target does not change
- On a linked account whose address is not verified after the provider upgrade (a provider that asserts nothing, or asserts another address), the service throws `OAuthAuthenticationFailedException(email_not_verified)` before a second-factor challenge, the failure row names the account, and the server redirects to `CLIENT_URL/login?oauth_error=email_not_verified`. The login page shows the message with no resend button
- On an error, the server redirects to `CLIENT_URL/login?oauth_error=auth_failed`. This covers a failure inside the Passport guard and a failure inside the handler. Two examples are a missing or expired state cookie, and a failed exchange of the authorization code. The guard raises `OAuthAuthenticationFailedException`, and `OAuthAuthenticationExceptionFilter` turns it into the redirect. Thus the browser never stays on the API origin with a JSON error body
- On a sign-up for an address that another account holds as `email` or as `pendingEmail`, the service throws `OAuthAuthenticationFailedException(email_already_registered)` and the server redirects to `CLIENT_URL/login?oauth_error=email_already_registered`. `POST /auth/oauth/signup` checks the address again inside its transaction, as `register` does, because the address can be taken after the callback; there the refusal, and a unique violation on the insert, answer 409 `errors.users.emailExists`. The server never links the provider to the existing account automatically. A `pendingEmail` is a reservation: without the check, the owner's email-change confirmation fails with 409
- On a profile that carries no email (Facebook or VK, when the person declines the email permission or has no address there), an account that is already linked to that provider identity signs in as usual. The address plays no part in that lookup. Only the creation of a new account needs it: the service throws `OAuthAuthenticationFailedException(no_email)` before any write, and the server redirects to `CLIENT_URL/login?oauth_error=no_email`. An address that the mailer refuses gets the same answer
- On a declined consent screen the provider answers `?error=access_denied`. Passport reports that as an ordinary failure. The guard reads the parameter and emits `oauth_error=oauth_cancelled` instead. Thus the client can say "cancelled" and not "authentication failed". The redirect never holds the parameter itself. The parameter only selects between two keys that the code holds
- On a failure during the **link** flow, this flow claimed the `oauth_link` intent: its bound state equals the `state` of the callback (`AuthCookies.claimedIntents`, which the callback and the audit use too). The redirect target is then `CLIENT_URL/profile?oauth_error=...`, which is where the flow started. The filter also clears the `oauth_link` cookie. Without this rule, a user who is already logged in and cancels a link attempt lands on the login page. An intent that another flow claimed, or that no flow claimed, leaves the failure a plain sign-in to `/login`, and the filter keeps that cookie, because its own flow may still finish
- On a failure during the **step-up** flow, this flow claimed the `oauth_reauth` intent. The guard reads it beside `oauth_link`, so the redirect target is `CLIENT_URL/profile?oauth_error=reauth_failed`, and the filter clears the `oauth_reauth` cookie. The step-up intent wins when a flow claimed both, which is the order the callback uses as well. Without this rule, an account created through a provider that cancels a step-up lands on `/login`, where the guest guard rewrites the URL to `/profile` and drops the query string, so the user gets no message at all
- An unconfigured provider still answers `404` (`<Provider> OAuth is not configured`) rather than redirecting
- The cookie-based `CookieStateStore` verifies the state parameter, which gives CSRF protection. Each provider has its own `oauth_state_<provider>` cookie. That cookie holds a maximum of 5 `<state>-<expiresAt>-<verifier>` entries. Thus two concurrent flows do not overwrite each other. Two providers, or two tabs of one provider, are two such flows. A state is single-use, and it expires 5 minutes after the server issued it. A callback that matches no state leaves the other entries as they are
- All three strategies use PKCE (RFC 7636, `S256`) beside `state`, as RFC 9700 recommends for a confidential client. The authorization request carries a `code_challenge`, and the token exchange sends the `code_verifier` that the matched state entry holds. `state` stops a forged callback in the browser of the victim. PKCE stops a stolen code in the browser of the attacker: that code is bound to the challenge of the flow of the victim, and the attacker has only their own verifier. The protection depends on the provider. Google declares `S256` in its discovery document. For Facebook and VK, no real sign-in has confirmed that they enforce the parameters. An entry with no verifier (written before PKCE) makes the exchange send none, because its flow sent no challenge
- **The link branch needs more than the presence of the `oauth_link` cookie.** `CookieStateStore.store` ties an unclaimed intent to the one-time state it mints, and rewrites the cookie as `b:<state>:<token>`. The callback links only when that bound state equals the state it presents, compared with the same timing-safe helper the store uses. An intent that a different flow claimed, and an intent that no flow claimed, are both a plain sign-in. An intent that an earlier flow already claimed is never rebound. A mismatched intent is left in place rather than cleared, because its own flow may still finish. Without this rule, an abandoned link attempt attaches the provider identity of the next person at that browser to the account that started it

#### POST `/exchange`
- **Auth:** None (uses httpOnly `oauth_data` cookie)
- **Description:** Exchanges the `oauth_data` cookie (set by the callback) for the auth response. Clears the cookie after reading. Cookie contains a JWT signed by the server (60s expiry).
- **Single use:** the callback signs a `jti` into the payload, and the exchange records that id before it answers. A second presentation of the same value gets the `errors.auth.invalidOauthData` 401. Clearing the cookie only spends the credential in the browser of the caller, so without this record a value captured before the exchange mints a second independent session for the rest of the 60 seconds. The record is a conditional write (`SET NX PX`) on the shared cache, so two simultaneous presentations cannot both win it. When the cache cannot record the id, the exchange refuses the sign-in and logs a warning. An exchange that passed then would open every spent cookie again. With no `REDIS_URL` the cache is per instance, so a deployment of several instances without Redis would record the id on one of them only; a production process refuses to start without `REDIS_URL` (`main.ts`, `assertProductionRedis`)
- **Response (200):** `{ tokens: { access_token, expires_in }, user: UserResponseDto }`, or `{ mfaRequired: true, mfaToken, expiresIn }` when the account carries a second factor, or `{ residenceRequired: true }` when no account holds the provider identity (no session; `POST /auth/oauth/signup` follows). The shared type is `OAuthExchangeResponse`: the `LoginResponse` union of `POST /auth/login` plus `OAuthResidenceRequiredResponse`
- **Cookies set:** `__Host-refresh_token` (bare `refresh_token` in `local`; HttpOnly, Secure, `sameSite: strict`, path `/`; 7d expiry). The challenge answer sets none, because no session exists behind it
- **Side effect:** issues the session through `SignInCompletionService.complete`, the last step `POST /auth/login` and `POST /auth/mfa/verify` share: it ends the session of the refresh cookie the request carried, then issues the new one, so at the plan limit no other device is evicted; it writes `USER_LOGIN_SUCCESS` with `{ method: 'oauth', provider }`. The account is loaded again first, and one that was deactivated or deleted since the callback gets the same 401 as a bad cookie. So does a cookie issued before the last session revocation of the account (a password change or reset, a confirmed email change, an administrator action on the account, a role change, a detected refresh-token reuse; a per-device sign-out writes no revocation): the exchange compares the cookie `iatMs` (the issue time in milliseconds) with `tokenRevokedAt` through `signedTokenAccount`, which applies `stampedBeforeRevocation` with no whole-second floor, the rule of every token of the account that has no session. Each of these refusals writes `USER_LOGIN_FAILURE` with the account of the signed cookie as the target and `reason` `account_not_found`, `account_deactivated` or `session_revoked`. A second use of the cookie gets the same 401 and writes the row with `reason` `oauth_data_replay`. It writes no row when the cookie holds `residenceRequired`, because no account exists. The challenge answer ends nothing and issues nothing, and it does not read the account: `POST /auth/mfa/verify` does
- **Error (401):** Missing or invalid/expired OAuth data (`errors.auth.missingOauthData`, `errors.auth.invalidOauthData`), with `WWW-Authenticate: Bearer`. The cookie is the credential of this route. The client lists the route in `AUTH_EXCLUDED_URLS`, so the 401 never drives a refresh
- **Serialization:** the cookie carries no `User`, only its id. The route returns the entity it loads, so `ClassSerializerInterceptor` strips every `@Exclude()` field as on the other auth routes
- **Client:** on a challenge, `OAuthCallbackComponent` renders `nxs-mfa-challenge`, the same code step the login card uses, and nothing is saved until a code is accepted. `verifyMfa` then runs the whole post-login routine itself, so the callback has only the destination left. A cancel there has no password form to fall back to and restarts the sign-in at `/login?oauth_error=oauth_cancelled`. On an auth response, `AuthService.exchangeOAuthData()` checks its shape, saves it and awaits `completeAuthentication()`, exactly as `login()` does, and only then emits. `OAuthCallbackComponent` navigates on that emission. An incomplete response saves nothing and redirects to `/login?oauth_error=auth_failed`. The routine starts the refresh timer, the feature flags, the entitlements mirror, the permissions and the SSE stream. A navigation before that routine races the permission read. `permissionGuard` then denies access and sends no request, thus the destination goes to `/forbidden`. A rejection from the routine redirects to `/login?oauth_error=auth_failed`. The component renders a spinner only, thus an unhandled rejection leaves the user on it with no end
- **Mock parity:** `mock-server/` implements this with the same response shapes, the challenge included, and the two 401 answers. The decision belongs to `POST /__control/oauth-data`, which stands in for the provider callback: for an account with `totpEnabledAt` it mints an `mfa_pending` token and no session. It holds the `oauth_data` payload (`{ userId, provider, issuedAtMs }`, `issuedAtMs` in milliseconds like the `iatMs` of the real cookie, so the exchange refuses a payload older than `tokenRevokedAt` as the server does; `provider` from the body, `google` by default) on the server, under an opaque cookie value, and mints no session: the exchange issues it through the same `completeSignIn` helper the mock login and second-factor routes use. It does not sign the payload into the cookie. The first exchange consumes the payload, thus the mock is single use in the same way the server is. `POST /__control/oauth-data` makes one for an E2E test, because the round trip to the provider stays a 501 stub

#### POST `/signup`
- **Auth:** None (uses the httpOnly `oauth_signup` cookie that the callback set for an identity that no account holds)
- **Request Body:** `ResidenceDeclarationDto` (shared with `POST /auth/profile/residence`) - `residenceCountry`, an ISO 3166-1 alpha-2 code from `COUNTRY_CODES` (the rule of `RegisterDto.residenceCountry`); another value or another property answers 422
- **Order:** the cookie (missing: 401 `errors.auth.missingOauthData`; forged, expired, of another purpose or with no `jti`: 401 `errors.auth.invalidOauthData`, and the cookie is cleared), then the region of the country (`RegionRegistryService.assertServesCountry`: 409 `errors.auth.residenceOtherRegion` or `errors.auth.residenceRegionNotServed`, no audit row, and the cookie is kept so the user can pick another country), then the server clears the cookie and claims its `jti` once (a second use: 401 `errors.auth.invalidOauthData`), then `OAuthService.createOAuthUser` creates the user with `residence_country`, the provider link and the `user` role in one transaction (an address taken since the callback, or a concurrent sign-up of the same address or identity: 409 `errors.users.emailExists` and `USER_LOGIN_FAILURE` with `reason: 'email_already_registered'`)
- **Response (201):** `{ tokens: { access_token, expires_in }, user: UserResponseDto }` and the refresh cookie, as `POST /exchange`
- **Side effect:** `USER_REGISTER` with `{ provider }`, the `register` metric, `UserCreatedEvent`, a verification mail when the provider does not assert the address; then `SignInCompletionService.complete` (ends the presented session, issues the new one, `USER_LOGIN_SUCCESS` with `{ method: 'oauth', provider }`)
- **Throttle:** 10 per minute, as `POST /exchange`
- **Client:** `OAuthCallbackComponent` renders `nxs-oauth-residence` when the exchange answers `residenceRequired`: the country select of the register form, preset from the region of the browser language. A refused country shows the refusal and keeps the form; `errors.users.emailExists`, `missingOauthData` and `invalidOauthData` restart the sign-in at `/login` (`email_already_registered`, `auth_failed`); Cancel restarts it with `oauth_cancelled`. The route is in `AUTH_EXCLUDED_URLS`
- **Mock parity:** `mock-server/` answers the same validation, order, statuses, keys and audit rows; `POST /__control/oauth-signup` stands in for the provider callback and mints the `oauth_data` value and the `oauth_signup` profile

#### POST `/reauth-init`
- **Auth:** Bearer JWT
- **Description:** Starts a step-up re-authentication for an account that holds no password. Sets an HttpOnly `oauth_reauth` cookie holding a signed JWT with the caller's userId, the purpose `oauth_reauth` and the operation the body declares. The provider callback consumes it, and mints a proof instead of a session
- **Request Body:** `ReauthInitDto` - `operation`, one of `email_change`, `password_set`, `mfa_setup`, `mfa_disable`, `mfa_recovery_codes`, `oauth_link`, `oauth_unlink`, `session_revoke`, `user_credential_change`, `residence_change` (`STEP_UP_OPERATION`). A proof minted for `user_credential_change` has no consumer, because its cookie never reaches `/api/v1/users`; the value exists to label the `STEP_UP_FAILURE` rows of that route. An unknown or absent value is a 422 from the `ValidationPipe`
- **Response (200):** `{ message: "Re-authentication initiated" }` (+ `oauth_reauth` HttpOnly cookie)
- **Lifetime:** 300 seconds. It is tied to one authorization flow exactly as the link intent is, and the callback refuses a token whose `iat` is earlier than `User.tokenRevokedAt`
- **What the callback proves:** the provider identity that just authenticated must already belong to the caller (`OAuthAccountService.findByProviderAndProviderId` resolves to the token's `sub`). A second account at the same provider therefore proves nothing. On success the callback sets `reauth_proof` and redirects to `/profile?reauth=ok`; on any failure it mints nothing and redirects to `/profile?oauth_error=reauth_failed`. A failure after the intent verifies writes a `STEP_UP_FAILURE` audit row for the intent's account: the operation, `factor: reauth_proof`, the provider name and the reason, a value of `SIGN_IN_REFUSAL_REASONS`: `identity_not_linked` when the identity does not belong to the account, `account_not_found`, `account_deactivated` or `session_revoked` when the account refuses, else `unexpected_error`. A refused link writes `identity_linked_elsewhere` (the identity belongs to another account) or `provider_already_linked` (the account holds another identity of this provider). An intent that does not verify writes the same row with no actor and `reason: intent_invalid`. A failure at the provider guard (a declined consent, a state mismatch, a failed code exchange) writes the same row for an intent that this flow claimed, with the account of the intent when it verifies and with no actor when it does not; a failure with no claimed intent writes a `USER_LOGIN_FAILURE` row with no actor. Its reason is the `oauth_error` code for a refusal and `unexpected_error` for a provider fault (`providerFault` of `server/src/modules/auth/utils/oauth-provider-fault.ts`: any Passport error but a failure that the browser causes, which `BROWSER_REFUSALS` lists for each provider: a `TokenError` with `invalid_grant` at every provider, and at Facebook also a `FacebookTokenError` with code 100 and the message "This authorization code has been used." or "This authorization code has expired."; an error redirect (`AuthorizationError`, `FacebookAuthorizationError`) is a fault only when its state matches a flow that this browser started, `CookieStateStore.issued`), which the filter also logs at error
- **The proof:** `reauth_proof`, an HttpOnly JWT with the purpose `reauth_proof` and the operation the intent carried, 300 seconds, path `/` (`__Host-reauth_proof` outside `local`). It is bounded by that expiry, by the last session revocation and by that operation, and every one of the nine routes that consume it clears it once the change is accepted - a rejected attempt keeps its remaining window. **It is single use**: the callback signs a `jti` into it, and `AuthService.isValidReauthProof` claims that id in a `SingleUseTokenLedger` under the prefix `reauth-proof:spent:`, so a second call for the same operation inside the window is refused with `errors.auth.reauthRequired`. The claim runs after every other check, thus a proof offered for the wrong operation is refused and stays unspent, and a proof that carries no `jti` cannot be recorded and is refused. A presentation is a use: a step-up that passes and is then refused further down the handler spends the proof. The ledger fails closed, as the `oauth_data` ledger does: when Redis refuses or cannot take the write, the proof is refused, so a full Redis cannot reopen a spent proof. The operation is what stops one round trip from authorizing a different change than the one the user asked for
- **Mock parity:** the mock answers this route, but both provider halves stay 501 stubs, so the proof a real callback would mint is seeded by `POST /__control/reauth-proof`

#### POST `/link-init`
- **Auth:** Bearer JWT + step-up (`oauth_link`)
- **Description:** Initiates the OAuth account linking flow. Sets an HttpOnly `oauth_link` cookie containing a signed JWT with the authenticated user's userId. The cookie is consumed by the OAuth callback handler to link the provider account to the current user instead of going through the login/registration flow.
- **Request Body:** `StepUpFactorsDto` - an optional `currentPassword` and an optional `code`. An account that holds a password supplies it or a code; an account that carries an authenticator supplies a code; an account with neither authorizes the link with a `reauth_proof` minted for the operation `oauth_link`
- **Why the step-up:** a linked provider signs the account in on its own and outlives every session; only an unlink or an account recovery (a password reset, or an administrator who sets a new password or address) removes it. Without this a stolen access token plants a credential that keeps working after the owner signs the intruder out
- **Error (403):** the password is wrong (`errors.auth.invalidCurrentPassword`), an account with no password presents no code and no valid proof (`errors.auth.reauthRequired`), or a wrong code is the only factor offered (`errors.auth.mfaStepUpInvalidCode`). Either way nothing is minted and a `STEP_UP_FAILURE` audit row is written
- **Throttle:** `CHALLENGE_THROTTLE`, the limit of the two-factor, provider-link, provider-unlink and session-revocation routes. Three other routes that verify a secret set their own limits: `POST /login`, `PATCH /profile` (the long window only) and `POST /profile/email/initiate` (3 per hour, with no long window). The long window counts a failure only when the body carries `currentPassword` or `code`
- **Response (200):** `{ message: "Link initiated" }` (+ `oauth_link` HttpOnly cookie set)
- **Lifetime:** 300 seconds. A logout and a password change clear the cookie. The callback also refuses a link token whose `iat` is earlier than `User.tokenRevokedAt`, or a token that carries no `iat`. That second leg holds when the cookie arrives from a tab or a device that kept it, and only for the paths that still stamp that column: a password change, a password reset, an administrator action and the reuse detector. An ordinary logout is per device and stamps nothing, so there the cookie clear plus the 300 second expiry are the whole bound
- **Scope:** one authorization flow. The next `GET /:provider` request ties the intent to the state it mints, and the callback consumes it for that flow only. The two legs above key off the session ending, thus this one is what covers an owner who walks away without a sign-out
- **One identity per provider:** the callback refuses a link when the account already holds a different identity of the same provider (409 `errors.auth.oauthProviderAlreadyLinked` from `OAuthService.linkOAuthToUser`, redirect `/profile?oauth_error=link_failed`). The unique `(user_id, provider)` constraint makes the refusal hold for two concurrent links too. A second link of the identity that is already linked stays a no-op: it redirects to `?oauth_linked=<provider>` as a new link does, but it writes no `OAUTH_LINK` audit row and sends no "a provider was linked" mail. Any refusal after the link intent verifies writes an `OAUTH_LINK_FAILURE` audit row for the intent's account, with the provider name and the reason; no provider id or profile field enters the row. A link intent that does not verify writes the row with no actor and `reason: intent_invalid`, and a failure at the provider guard writes it as for a step-up. Without this, the providers card shows two rows for one provider, and `DELETE /accounts/:provider` removes both

#### GET `/accounts`
- **Auth:** Bearer JWT
- **Response (200):** `{ provider: string, createdAt: string }[]`

#### DELETE `/accounts/:provider`
- **Auth:** Bearer JWT + step-up (`oauth_unlink`)
- **Description:** The check and the delete run in one transaction. That transaction holds a `FOR UPDATE` lock on the user row. The check asks "is this the last login method?". Thus two concurrent unlink requests cannot both pass the check and leave the account with no way to authenticate
- **Request Body:** `StepUpFactorsDto` - an optional `currentPassword` and an optional `code`, carried in the body of the `DELETE`. An account that holds a password supplies it or a code; an account that carries an authenticator supplies a code; an account with neither authorizes the unlink with a `reauth_proof` minted for the operation `oauth_unlink`
- **Why the step-up:** the row this deletes is a sign-in credential, exactly as the row `link-init` plants is. A stolen access token must not be able to strip the owner of a way in, and the notification mail alone leaves the removal in place and hands the repair to the owner. The body is validated first (422 with no key), then the provider name, so a typo costs no factor. The route carries the challenge throttle, and a request that carries neither `currentPassword` nor `code` verifies no secret and spends nothing
- **Response (200):** `{ message: "..." }`
- **Error (404):** `errors.auth.invalidOauthProvider` when `:provider` names no supported provider. It is checked before the step-up
- **Error (403):** The step-up refused the caller (`errors.auth.invalidCurrentPassword`, `errors.auth.reauthRequired` for an account that holds no password, or `errors.auth.mfaStepUpInvalidCode` when a wrong code is the only factor offered)
- **Error (409):** This is the account's only sign-in method (`errors.auth.unlinkLastProvider`). The last message asks the user to link another provider, or to set a password through the forgot-password link. It no longer points at the profile form, which cannot set a first password for an account that has none. The step-up runs first, so an account with no password reaches the last-provider refusal only after a valid code or a completed provider round trip
- **Error (404):** The provider is not linked to this account (`errors.auth.oauthProviderNotLinked`); no audit row is written

<a id="section-3-2"></a>

### 3.2 Roles API (`/api/v1/roles`)

#### POST `/`
- **Auth:** Bearer JWT + `roles:create` permission
- **Request Body:** `CreateRoleDto` (name, description?)
- **Response (201):** `RoleResponse`
- **Error (409):** `errors.roles.nameExists` when a role has the same name. The answer is the same when a concurrent request takes the name and the unique index on `roles.name` refuses the insert

#### GET `/`
- **Auth:** Bearer JWT + `roles:read` permission
- **Response (200):** `RoleWithPermissionsResponse[]`

#### GET `/:id`
- **Auth:** Bearer JWT + `roles:read` permission
- **Response (200):** `RoleWithPermissionsResponse`

#### GET `/:id/permissions`
- **Auth:** Bearer JWT + `roles:read` permission
- **Response (200):** `RolePermissionResponse[]`. It holds each permission assignment of the role, and each one includes the resolved `conditions` object

#### PUT `/:id/permissions`
- **Auth:** Bearer JWT + `roles:update` permission
- **Description:** Atomically replaces the full permission set for the role. Deletes all existing `role_permissions` rows then inserts the new set.
- **Request Body:**
  ```json
  {
    "items": [
      {
        "permissionId": "uuid",
        "conditions": { "ownership": { "field": "userId" } }
      },
      { "permissionId": "uuid" }
    ]
  }
  ```
- **Response (200):** `RolePermissionResponse[]`
- **Error (422):** a validation error `All items's elements must be unique` when two items name the same `permissionId`, also with different `conditions`. The `ValidationPipe` refuses the body before any write
- **Error (422):** `errors.roles.unknownPermission` when a `permissionId` value does not exist. The server validates this first for each caller, and a super role is included. It does this before it changes the existing set
- **Error (403):** `errors.roles.cannotModifySystem` when a caller without a super role changes the permissions of a system role. The same applies to `POST /:id/permissions` and `DELETE /:id/permissions/:permissionId`. A super caller can change them. The refusal writes a `PERMISSION_CHECK_FAILURE` audit row
- **Error (422):** `errors.roles.grantOutsideUserRole` when an allow for the universal `user` role is outside `USER_ROLE_PERMISSION_CEILING` (`shared/src/constants/permission.constants.ts`: `update:Profile`, and `update:User` with the condition `{ "ownership": { "userField": "id" } }`, compared exactly). A deny always passes. The same applies to `POST /:id/permissions`, and a super caller is refused too. The role reaches every account, so `PermissionService` also drops such a row when it builds the ability, and logs a warning once for each pair; a row written straight to the database thus opens nothing
- **Concurrency:** the write locks the role row first, so two replaces of one role run one after the other and both answer 200; the second set stays. The deny-lift check reads the stored rows under that lock, so a deny that another request added after the other checks still answers 403 `errors.roles.cannotLiftDeny`. The same lock is taken by `PATCH /:id`, `DELETE /:id`, `POST /:id/permissions`, `DELETE /:id/permissions/:permissionId`, `POST /assign` and `DELETE /assign/:userId/:roleId`, and each of them runs its instance check again on the locked row, so a concurrent change that moves the role out of the grant of the caller answers 403. A role that a concurrent delete removed before the lock answers 404 `errors.roles.notFound`

#### PATCH `/:id`
- **Auth:** Bearer JWT + `roles:update` permission
- **Request Body:** `UpdateRoleDto` (name?, description?)
- **Response (200):** `RoleResponse`
- **Error (409):** `errors.roles.nameExists` when another role has the new name, also when the unique index refuses a concurrent rename
- **Concurrency:** the write locks the role row, runs the instance check again on it, and changes only the sent columns. An edit that loses to a concurrent `DELETE /:id` answers 404 `errors.roles.notFound`, writes no `ROLE_UPDATE` row and emits no `RoleRenamedEvent`; the role is not inserted again. The audit row and `RoleRenamedEvent` take the old name from the locked row, so of two concurrent renames the second rewrites the flag rules from the name that the first one wrote

#### DELETE `/:id`
- **Auth:** Bearer JWT + `roles:delete` permission
- **Response (200):** void
- **Error (404):** `errors.roles.notFound` when the role does not exist. The write locks the role row first, so of two concurrent deletes one answers 200, and the other answers 404 with no audit entry, no `RoleDeletedEvent` and no log entry. The 200 comes after the apply of the settings change log: the holders read from the membership rows lost the role from their cached lists, and the rows are deleted. `RoleDeletedEvent` and the audit row carry the name of the locked row, so a rename that committed first is the name that the flag rules drop

#### GET `/permissions`
- **Auth:** Bearer JWT + `roles:read` permission
- **Response (200):** `PermissionResponse[]` (all available permissions in the system)

#### POST `/:id/permissions`
- **Auth:** Bearer JWT + `roles:update` permission
- **Request Body:** `AssignPermissionsDto` - `{ "permissionIds": ["uuid"], "conditions"?: { ... } }`. The `conditions` object applies to each permission in the list
- **Response (201):** empty body
- **Error (422):** a validation error `All permissionIds's elements must be unique` when the list names one id twice. The `ValidationPipe` refuses the body before any write
- **Error (422):** `errors.roles.unknownPermission` when a `permissionId` value does not exist. The server validates this first for each caller, and a super role is included
- **Error (409):** `errors.db.uniqueViolation` when any pair is already granted to the role; the write is all-or-nothing (no partial grants)

#### DELETE `/:id/permissions/:permissionId`
- **Auth:** Bearer JWT + `roles:update` permission
- **Response (200):** void
- **Error (404):** `errors.roles.permissionNotAssigned` when the role does not hold the permission. The delete is the existence check, so the server answers before any side effect. Thus there is no audit entry, no permission-cache invalidation and no SSE push to the holders of the role

#### POST `/assign/:userId`
- **Auth:** Bearer JWT + `roles:assign` permission
- **Request Body:** `{ "roleId": "uuid" }`
- **Response (201):** empty body
- **Error (404):** `errors.users.notFound` when the target user does not exist or is soft-deleted. A person cannot change the role membership of a soft-deleted account until a person restores it
- **Error (409):** `errors.db.uniqueViolation` when the user already holds the role. The server answers before any side effect. Thus there is no token revocation, no audit entry and no SSE push
- **Side effect:** All active JWT/refresh tokens for the target user are immediately revoked and permission cache invalidated

#### DELETE `/assign/:userId/:roleId`
- **Auth:** Bearer JWT + `roles:assign` permission
- **Response (200):** void
- **Error (404):** `errors.users.notFound` when the target user does not exist or is soft-deleted
- **Error (404):** `errors.roles.roleNotAssigned` when the user does not hold the role. The delete is the existence check, so the server answers before any side effect, also when two removals race. Thus there is no token revocation, no audit entry and no SSE push
- **Side effect:** The server immediately revokes each active JWT and refresh token of the target user. It also invalidates the permission cache. This applies to each role removal, and not to a super role only

<a id="section-3-3"></a>

### 3.3 RBAC API (`/api/v1/rbac`)

#### GET `/resources`
- **Auth:** Bearer JWT + `permissions:read` permission
- **Response (200):** `ResourceResponse[]`, ordered by `name`. The whole catalog, unpaginated: the user permissions page reads the display names from it

#### PATCH `/resources/:id`
- **Auth:** Bearer JWT + `permissions:update` permission
- **Request Body:** `{ displayName?: string, description?: string | null, allowedActionNames?: string[] | null }`
- **Response (200):** `ResourceResponse`
- **Validation:** `displayName` is trimmed and must not be empty (422 with no `errorKey`)
- **Error (422):** `errors.resources.actionNotDeclared` when `allowedActionNames` names an action outside `actionNames`
- **Error (403):** `errors.resources.cannotWiden` when a non-super caller sends `allowedActionNames` that offers an action the resource does not offer now. The refusal writes a `PERMISSION_GRANT_DENIED` audit row
- **Concurrency:** the write changes only the sent columns, keyed on the resource id, so a concurrent restore keeps `isOrphaned = false`. A resource that is gone answers 404 `errors.resources.notFound`. The startup sync writes only the declared columns (`subject`, `actionNames`, `conditionalActionNames`, `lastSyncedAt`), fills `description` only while it is empty, and marks no orphan. The last step of a deploy marks the orphans, keyed on `is_orphaned = false`. Thus an administrator edit during either is kept

#### POST `/resources/:id/restore`
- **Auth:** Bearer JWT + `permissions:update` permission
- **Behavior:** Clears `isOrphaned = false`. Requires the controller to be currently registered (`isRegistered=true`); returns 409 `errors.resources.cannotRestore` if the `@RegisterResource` controller is absent. Invalidates the RBAC subject-map cache so CaslAbilityFactory re-includes its permissions
- **Response (200):** `ResourceResponse`
- **Error (409):** `errors.resources.cannotRestore`: no controller registers the resource. Restore the controller code first
- **Error (409):** `errors.resources.notOrphaned` when the resource is not orphaned. The refusal comes before any effect: no write, no audit row, no cache drop. The write is keyed on `is_orphaned = true`, so of two concurrent restores one writes and audits and the other gets this 409
- **Error (403):** `errors.resources.cannotWiden` when a non-super caller restores an orphaned resource that offers at least one action. The refusal writes a `PERMISSION_GRANT_DENIED` audit row
- **Error (404):** Resource not found
- **Side effect:** Logs `RESOURCE_RESTORE` audit event

<a id="section-3-4"></a>

### 3.4 Users API (`/api/v1/users`)

#### POST `/`
- **Auth:** Bearer JWT + `users:create` permission
- **Request Body:** `CreateUserDto` (email, name, password)
- **Response (201):** `AdminUserResponseDto`

#### GET `/cursor`
- **Auth:** Bearer JWT + `users:search` permission
- **Query Params:** `cursor?` is the opaque cursor from the previous response. `limit?` has the default 20 and the maximum 100. `sortBy?` has the default `createdAt`, and its value is one of email, name, isActive or createdAt. `sortOrder?` has the default desc. `includeDeleted?` has the default false, and a true value shows the soft-deleted users
- **Response (200):** `CursorPaginatedResponseDto<AdminUserResponseDto>`
  ```json
  {
    "data": [AdminUserResponseDto, ...],
    "meta": {
      "nextCursor": "<opaque base64 cursor>",
      "hasMore": true,
      "limit": 20
    }
  }
  ```
- **No `total`:** keyset pagination cannot report a row count without a second COUNT over the whole table, which is the cost it exists to avoid. The client's empty state keys off the loaded length.

#### GET `/search/cursor`
- **Auth:** Bearer JWT + `users:search` permission
- **Query Params:** the `/cursor` parameters above, plus ten filters. `q?` is one substring across the id, email and name fields, combined with an OR. The others are `email?`, `name?`, `role?`, `ids?`, `isActive?`, `isEmailVerified?`, `mfaEnabled?` (`true`: two-factor is on), `hasPassword?` (`false`: the account signs in through a provider only) and `isLocked?` (`true`: `lockedUntil` is later than now; `false`: it is NULL or past). `role?` takes an exact role name, and it matches a user that has that role. `ids?` is a comma-separated list of at most 100 user ids (`MAX_PAGE_SIZE`), and it returns only these users. The feature-flag rule editor uses it to get the labels of a user rule with one request for each 100 ids
- **Filter validation:** every string filter is capped at 255 characters (`MAX_LIST_FILTER_LENGTH`) and a longer value is a 400. `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword`, `isLocked` and `includeDeleted` accept `true` or `false` only. Each other spelling is a 400, and the server does not ignore the filter silently. An empty value, for example `?isActive=`, means that the filter is not set. `ids` is different: each value must be a UUID (`each value in ids must be a UUID`) and a list of more than 100 is a 400 (`ids must contain no more than 100 elements`), so an empty `?ids=` is a 400 and never returns all users. A duplicated filter param (`?q=a&q=b`, parsed as an array) is a 400, not a 500. `GET /users/cursor` shares the same filter DTO and the same rules.
- **Response (200):** `CursorPaginatedResponseDto<AdminUserResponseDto>` (same format as GET /users/cursor)

#### GET `/:id`
- **Auth:** Bearer JWT + `users:read` permission
- **Response (200):** `AdminUserResponseDto`

#### GET `/:id/permissions`
- **Auth:** Bearer JWT + `users:read` permission
- **Response (200):** `UserEffectivePermissionsResponse`
  ```json
  {
    "roles": [RoleResponse, ...],
    "permissions": [
      {
        "permission": "User:read",
        "resource": "User",
        "action": "read",
        "conditions": { "effect": "deny", "ownership": { "userField": "id" } }
      }
    ],
    "rules": [
      [1, "read", "User"],
      [0, "delete", "User", { "status": "locked" }],
      ...
    ]
  }
  ```
  The route returns the effective authorization snapshot of the target user. It holds their assigned roles. It holds the deduplicated `ResolvedPermission[]` array, keyed by `effect:resource:action` plus the conditions. Two rows dedup only when their conditions are also equal, thus the array can hold one allow and several deny rows for the same permission. It also holds the packed CASL rules, from `packRules()`. Thus the UI can render the matrix directly, or build an `AppAbility` object on the client. A user with a super role gets an empty `permissions` array. The route still packs the rules for completeness.

#### PATCH `/:id`
- **Auth:** Bearer JWT + `users:update` permission
- **Request Body:** `UpdateUserDto` (all fields optional: email, name, password, isActive, unlockAccount, currentPassword, code; `isActive` and `unlockAccount` must be booleans. A value that is not a boolean answers 422)
- **Step-up:** a body that changes `password`, or that changes `email` to a different address, of another account needs a fresh proof of the CALLER. On the caller's own record both are refused (see below). The body carries `currentPassword` (the password of the caller) or `code` (a code from the authenticator of the caller), with the validators of `StepUpFactorsDto`. `UsersController` strips both before `UsersService.update`, so neither reaches the row or the `USER_UPDATE` audit row. The instance check on the target runs first, so a request to a record the caller may not update answers 403 and spends no code and no step-up budget. A missing or wrong password answers 403 `errors.auth.invalidCurrentPassword`, a wrong code that is the only factor offered answers 403 `errors.auth.mfaStepUpInvalidCode`, and the per-account step-up budget of `AuthService.assertStepUp` applies (423 `errors.auth.stepUpLocked` when it is spent). `UsersController` never reads the `reauth_proof` cookie, which is on path `/` and reaches the route. Thus a caller with neither a password nor an authenticator gets 403 `errors.auth.reauthRequired` and must set one of them on the profile first. A resubmitted identical address, and every other field, needs no factor. A refused attempt writes `STEP_UP_FAILURE` with `operation: user_credential_change`. The route carries the `login-long-window` throttler, counted only for a request that carries `currentPassword` or `code`
- **Credentials of the own record:** a body that carries `password`, or an `email` that differs from the stored one, for the caller's own id answers 403 `errors.users.credentialSelf`, whatever the role of the caller. The check runs after the lookup of the target and before the step-up, so a refused request spends no factor and changes no account. The own password changes on `PATCH /auth/profile`, and the own address through `POST /auth/profile/email/initiate`, which waits for a link from the new mailbox and alerts the old one. A resubmitted identical address stays accepted, because the user editor sends it on every save
- **Old-address mail:** when the address of another account moves, the old address gets the email-change-completed mail, with the new address masked
- **Moderation of the own record:** a body that carries `isActive` or `unlockAccount` for the caller's own id answers 403 `errors.users.moderationSelf`, whatever the value and whatever the role of the caller. The check runs before the lookup and the step-up, so a refused request spends no factor and changes no account. This refusal and the credential refusal write a `PERMISSION_CHECK_FAILURE` audit row with `details.ownRecord`. The seeded `user` role may update its own record, so without this rule a bare access token deactivated its owner or cleared a login lock. Another administrator deactivates or unlocks the account; a locked owner can also use the password reset. The field-level rules are in `docs/design/architecture.md` [§2.5](./architecture.md#section-2-5)
- **Response (200):** `AdminUserResponseDto`
- **Side effect:** `unlockAccount=true` resets `failedLoginAttempts` and clears `lockedUntil`. A change of `password` **or of `email`**, and a request that sets `isActive=false`, revoke each session of the target. The server deletes the refresh tokens and stamps `tokenRevokedAt`. The code awaits the revocation. Thus a failure gives an error and not a 200, and the endpoint does not report a success on a session that is still live. The email case is important, because this endpoint recovers an account whose address an attacker controls. The previous holder must lose their tokens with the address. A submission of the current address is not a change, and it revokes nothing. A change of the two together revokes one time. The deactivation case is important, because the refresh flow does not read `tokenRevokedAt`. If the refresh tokens stay, a later `isActive=true` makes them valid again, and a stolen refresh cookie gets a new access token. Setting `isActive=false` also clears `pendingEmail`, `pendingEmailToken` and `pendingEmailExpiresAt`, thus it cancels a self-service email change that is in progress. A later `isActive=true` does not restore it. Setting `isActive=false` and a change of `email` also clear `passwordResetToken` and `passwordResetExpiresAt`. Thus a reset link mailed before them is dead, and a later `isActive=true` does not make it valid again. A change of `password` clears the same three fields, and it also clears `passwordResetToken` and `passwordResetExpiresAt`. Thus a reset link mailed before the change, and a confirmation link for an email change in progress, are both dead after it. The reset path has cleared the same five columns since it was written, and the two paths now agree
- **Linked providers:** a change of `password` or of `email` removes every linked sign-in provider of the target, after the session revocation. Each one writes an `OAUTH_UNLINK` audit row with the administrator as actor and `details: { provider, source: 'admin' }`, and the target address gets the provider-removed mail. The code awaits the delete, so a failure gives an error and not a 200. A deactivation and every other field keep the providers. An address change of an account that holds no password leaves it with no sign-in method until its owner uses the password reset, which the new address receives
- **Concurrency:** the write changes only the columns that the request sets, keyed on `{ id, deleted_at IS NULL }`. A concurrent password reset keeps its new hash and the verified address, and an edit that loses to a concurrent `DELETE /:id` answers 404 `errors.users.notFound` with no `USER_UPDATE` row and leaves the user deleted

#### DELETE `/:id`
- **Auth:** Bearer JWT + `users:delete` permission
- **Behavior:** The delete is soft. It sets the `deletedAt` timestamp and revokes each refresh token for the user
- **Response (200):** void
- **Side effect:** User is logged out (all sessions revoked); logs `USER_DELETE` audit event. The same transaction clears the `pendingEmail` trio, `passwordResetToken` and `passwordResetExpiresAt`, thus a restore makes no mailed link valid again. The code awaits the revocation. Thus a failure gives an error response, and not a 200 with a live session. The best-effort side effects that accompany a delete (SSE notifications, feature-flag cache invalidation, billing subscription cleanup) stay fire-and-forget and never fail the request
- **Concurrency:** the soft delete is the existence check: it is keyed on `deleted_at IS NULL`. Of two concurrent deletes one answers 200 and writes the `USER_DELETE` row, and the other answers 404 `errors.users.notFound` with no audit row and no delete events

#### POST `/:id/restore`
- **Auth:** Bearer JWT + `users:delete` permission
- **Behavior:** Restores a soft-deleted user by clearing `deletedAt`. The restore does not change `isActive`. Thus an account that a person deactivated before the delete comes back deactivated. Reactivation is a separate `update` operation (`PATCH /users/:id { "isActive": true }`), so a principal holding only `delete` cannot re-enable an account by deleting and restoring it
- **Response (200):** the restored user
- **Error (409):** `errors.users.notDeleted` when the user is not deleted. The refusal comes before any effect: no write, no audit row, no `UserRestoredEvent`. The write is keyed on `deleted_at IS NOT NULL`, so of two concurrent restores one writes and audits and the other gets this 409
- **Side effect:** Logs `USER_RESTORE` audit event

#### POST `/:id/mfa/reset`
- **Auth:** Bearer JWT + `users:update` permission
- **Purpose:** the way back for an owner who lost the authenticator and every recovery code (ASVS 5.0 V6.4.4). The administrator proves the identity of the owner outside the system
- **Request Body:** `StepUpFactorsDto`: `{ "currentPassword"?: "...", "code"?: "123456" }`, the factor of the CALLER, as in the step-up of `PATCH /:id` (operation `user_credential_change`)
- **Response (200):** `AdminUserResponseDto` of the target, with `mfaEnabled: false`
- **Errors, in the order they are checked:** 403 `errors.users.mfaResetSelf` for the caller's own account (the owner turns the factor off with `POST /auth/mfa/disable`, which demands the owner's factor); 404 `errors.users.notFound`; 403 from the instance check, including `errors.users.superTargetForbidden` for a super target and a non-super caller; 409 `errors.auth.mfaNotEnabled`; then the step-up errors of `PATCH /:id`. The instance check and the enrolment check run before the step-up, so a refused request spends no code and no step-up budget, and a caller who may not write the target cannot learn whether it carries the factor. The refusal for the own account writes a `PERMISSION_CHECK_FAILURE` audit row with `details.ownRecord`
- **Throttle:** the `login-long-window` throttler, counted only for a request that carries `currentPassword` or `code`. A caller with no password proves itself with a `reauth_proof` and sends neither, so that request does not spend the budget
- **Side effect:** clears `totp_secret`, `totp_enabled_at`, `totp_recovery_codes` and `totp_last_used_step` with an update conditional on `totp_enabled_at IS NOT NULL`, so of two concurrent resets only one succeeds. It then revokes each session of the target (awaited, as in `PATCH /:id`), logs `MFA_RESET_BY_ADMIN` with the administrator as the actor, and mails the owner

#### POST `/:id/sessions/revoke`
- **Auth:** Bearer JWT + `users:update` permission
- **Purpose:** an administrator ends every session of one user, on every device, without other changes to the account (ASVS 5.0 V7.4.5)
- **Request Body:** none. There is no step-up: the same permission deactivates the account without one, and a deactivation also ends every session
- **Response (200):** `{ "message": "Every session of the user has ended" }`
- **Errors, in the order they are checked:** 403 `errors.users.sessionRevokeSelf` for the caller's own account (the owner uses `DELETE /auth/sessions`, which keeps the session of the calling device); 404 `errors.users.notFound`; 403 from the instance check, including `errors.users.superTargetForbidden` for a super target and a non-super caller. The refusal for the own account writes a `PERMISSION_CHECK_FAILURE` audit row with `details.ownRecord`
- **Side effect:** deletes every refresh token row of the target and stamps `tokenRevokedAt` (awaited, as in `PATCH /:id`), so the issued access tokens and refresh tokens stop working at once. Logs `SESSION_REVOKE` with the administrator as the actor, the user as the target and `details: { scope: 'all', source: 'admin' }`

<a id="section-3-5"></a>

### 3.5 Notifications API (`/api/v1/notifications`)

#### GET `/stream`
- **Auth:** Bearer JWT
- **Response:** `text/event-stream`, that is SSE, or Server-Sent Events
- **Headers set:** `X-Accel-Buffering: no` (set by NestJS SseStream internally, disables nginx proxy buffering)
- **Heartbeat:** Server sends an empty SSE `data:` frame when the stream opens, and then every 30 seconds to keep the connection alive through proxies. Each heartbeat also checks the session of the access token that opened the stream (`hasLiveSession`). When the session has ended (a sign-out, "end other sessions", a password change or reset, an admin action, a role change, or the expiry of the refresh row), the server sends `session_invalidated` as the last frame and ends the stream. If the check fails (for example, the database is not available), the stream stays open and the next heartbeat checks again
- **Behavior:** Opens a persistent SSE connection. The server pushes `NotificationEvent` objects as SSE `data:` frames. Connection is cleaned up automatically when the client disconnects.
- **Client-side recycle:** the Angular client reopens the stream every 4-8 hours (per-client jitter). Angular's HTTP backends retain the whole response body for the lifetime of a request, so an endless stream would accumulate it indefinitely on long-lived tabs. The server treats a recycle like any other reconnect; there is no replay, matching the existing behaviour for reconnect gaps.
- **Reconnect gaps:** an event sent while a client is not connected (a deploy, a network drop, a recycle) is lost. To cover the gap, the client reloads the feature flags, its permissions and, when it has loaded them, its entitlements when a reopened stream sends its first frame. It first waits a random 0 to 5 s, because a deploy reconnects every client at the same time. At sign-in the client opens the stream before these loads, so a change during the loads is not lost.
- **Event types pushed:**

| Event type | Trigger | Payload fields |
|---|---|---|
| `session_invalidated` | The last frame of a stream whose session has ended, sent by the heartbeat check. This is the one source. A user delete, an admin password change and a role assign or remove end the sessions, but they do not push this event | `{ type }` |
| `permissions_updated` | The permissions of a role that the user holds changed, or the role was deleted. Also sent to every connected user when a resource write changes the grantable actions (`PATCH /rbac/resources/:id`, or the restore of an orphaned resource that offers at least one action) | `{ type }` |
| `user_crud_events` | Any user created, updated, deleted, or restored: through the admin user routes, a self-registration, a provider sign-up (`created`), a role assign or remove, an own name change in `PATCH /auth/profile`, a confirmed email change (`updated`). Delivered only to connected clients whose abilities allow `search` on the record of that user (for an update: before or after the change), so a conditional grant gets only the users its list shows | `{ type, action: 'created'\|'updated'\|'deleted'\|'restored', userId }` |
| `user_list_stale` | A role rename or a role delete, after the commit. It changes the role chip of every holder, so it names no user. Delivered to connected clients whose abilities allow `search` on `User` (type-level check) | `{ type }` |
| `notification_created` | A stored notice was added for the user (a billing notice or a notice of an account security change, see `GET /`). The client reloads the notices and the unread count; the event holds no content | `{ type }` |

#### GET `/`
- **Auth:** Bearer JWT. Any signed-in user, for the own notices only.
- **Query:** the cursor list of `USER_NOTIFICATION_LIST_QUERY`: `limit`, `cursor`, `sortBy` (`createdAt`), `sortOrder`. No search and no filter.
- **Response (200):** `CursorPaginatedResponse<UserNotificationResponse>`, newest first. A notice is `{ id, kind, payload, createdAt, readAt }`; `kind` selects the shape of `payload` (`UserNotificationPayloads` in `shared/src/types/user-notification.types.ts`): `invoice_paid`, `payment_failed`, `subscription_cancel_scheduled`, `subscription_canceled`, `renewal_upcoming`, `refund_issued`, `credit_balance_depleted`. A change of a credential or a sign-in method has one of these kinds: `password_changed`, `email_changed`, `provider_linked`, `provider_unlinked`, `mfa_enabled`, `mfa_disabled`, `mfa_recovery_codes_replaced`, `residence_changed`. Where more than one party can make the change, its payload names the `source` (`self`, `reset` or `admin`). A payload holds no card data, no IP address and no email address.
- **Errors:** 400 for a query that the list definition refuses.

#### GET `/unread-count`
- **Auth:** Bearer JWT.
- **Response (200):** `{ "unread": 2 }`, the number of the caller's notices with no `readAt`.

#### POST `/:id/read`
- **Auth:** Bearer JWT.
- **Response (204):** the notice is read. A second read keeps the first `readAt`.
- **Errors:** 400 for an id that is not a UUID; 404 `errors.notifications.notFound` for a notice that the caller does not have, also when it belongs to another user.
- **Side effect:** none besides `readAt`; no audit row.

<a id="section-3-7"></a>

### 3.7 Feature Flags API

#### `GET /api/v1/feature-flags`
- **Auth:** Optional, because the route is `@OptionalAuth()`. A missing, invalid, expired or revoked token makes the caller anonymous; the route never answers 401. An authenticated caller has a Bearer token. Such a caller gets each flag that the evaluator resolves for their attributes and roles. The server omits a disabled non-public flag. It includes a flag only when the flag resolves `true` or carries `public: true`. Thus a person cannot enumerate the internal or unfinished feature keys. An anonymous caller sees the flags with `public: true` only.
- **Cookies:** `nxs_anon_id` issued by `GET /feature-flags` to an anonymous caller only when a live public flag has a percentage rule; seeds the percentage-bucket hash for anonymous users. A value that is not a UUID is ignored.
- **Response (200):**
  ```json
  {
    "flags": { "new-dashboard": false, "beta-export": true },
    "evaluatedAt": "2026-05-19T10:21:43.581Z"
  }
  ```

#### `GET /api/v1/admin/feature-flags/cursor`
- **Auth:** `@Authorize(['search', 'FeatureFlag'])`. A conditional grant filters the rows in SQL.
- **Query:** `cursor`, `limit`, `sortBy` (`createdAt` | `key`), `sortOrder`, and the filters of `FEATURE_FLAG_LIST_QUERY`: `q` (a case-insensitive substring of `key` or `description`, at most 255 characters), `enabled` and `public` (`true` | `false`), and `environment` (one of `APP_ENVIRONMENTS`; a flag matches when its `environments` is empty, that is it applies everywhere, or holds the value). The filters are ANDed after the ability filter, so they only narrow the rows. Any other param is a 400.
- **Response (200):** `CursorPaginatedResponse<FeatureFlagResponse>`. Each flag includes its rules.

#### `GET /api/v1/admin/feature-flags/attribute-keys`
- **Auth:** `@Authorize(['search', 'FeatureFlag'])`
- **Purpose:** Report the `custom` attribute keys that the `rules` field of `POST`/`PATCH` and `POST /:id/preview` accept. A module registrar fills the registry in `onModuleInit`, thus the set is a runtime fact and no shared constant can hold it. The rule editor offers the set as an autocomplete, and it blocks a save that names a key outside the set.
- **Response (200):**
  ```json
  {
    "customKeys": [
      "billingConfigured", "oauthGoogleConfigured", "paddleConfigured"
    ]
  }
  ```
- **Disclosure:** The route reports the keys only. It never reports a resolved value, because `AttributeRegistryService.resolveAll` evaluates the same registry against a user and the built-in resolvers carry the email address and the creation date. The built-in keys stay out of the response too: `email`, `emailDomain` and `createdAt` are first-class `field` options in the editor.
- **Pagination:** None. This is a reference load, like `GET /roles`, thus a picker gets the whole set in one response.

#### `GET /api/v1/admin/feature-flags/:id`
- **Auth:** `@Authorize(['read', 'FeatureFlag'])`
- **Response (200):** `FeatureFlagResponse` (includes `rules: FeatureFlagRuleResponse[]`)

#### `POST /api/v1/admin/feature-flags`
- **Auth:** `@Authorize(['create', 'FeatureFlag'])`; the service writes `FEATURE_FLAG_CREATE` with `details: { key, flagId }` in the transaction of the create
- **Request Body:**
  ```json
  {
    "key": "new-dashboard",
    "description": "New dashboard rollout",
    "enabled": false,
    "environments": ["production"],
    "public": false,
    "rules": [
      { "effect": "include",
        "payload": { "type": "percentage", "percent": 10 } },
      { "effect": "exclude",
        "payload": { "type": "role", "roleNames": ["banned"] } }
    ]
  }
  ```
- **Rule set (`rules`, optional, here and on `PATCH`):** the full rule set of the flag. When present, it replaces the stored rules in the same transaction as the flag write, so a rejected or failed rule write leaves the flag row, its version and its old rules unchanged. When omitted, the stored rules stay. The rules keep the order of the array. A rule is `{ effect, payload }`, and `payload.type` is the one source of the rule type: a rule that also sends a rule-level `type` gets HTTP 422 `rules.<n>.property type should not exist`. `payload.type` must be `user`, `role`, `percentage` or `attribute`. `percentage.percent` is an integer in the range 0 to 100, because the bucket is an integer from 0 to 99 and a fraction rounds the share up. `user.userIds` holds at most 100 (`FEATURE_FLAG_USER_IDS_MAX_ITEMS`) UUIDs, each with the pattern that `@IsUUID()` applies (`BODY_UUID_PATTERN`). Each id must be the id of a user row (a soft deleted user counts), because the server stores the members in `feature_flag_rule_users`; an unknown id answers HTTP 422 `errors.featureFlags.unknownRuleUser` and writes nothing. On `PATCH` the version check comes first. `role.roleNames` holds at most 32 (`FEATURE_FLAG_ROLE_NAMES_MAX_ITEMS`) names of 1 to 100 (`ROLE_NAME_MAX_LENGTH`) characters. One shared function, `parseFeatureFlagRulePayload` (`shared/src/utils/feature-flag-rule-payload.ts`), applies these rules on the server and in the mock. `attribute` rules with `field: 'custom'` must reference a `customKey` registered in `AttributeRegistryService` (HTTP 422 if not). Up to 64 (`FEATURE_FLAG_RULES_MAX_ITEMS`) rules per flag; the preview `rules` has the same cap. The array shape, the `effect` value and an object `payload` are DTO checks, thus they answer HTTP 422 before any lookup. The payload validator, which also checks `payload.type`, runs in the service after the lookup (the 404, or the 409 of a taken key) and before the version check, thus a rejected payload on a stale `If-Match` is a 422, not a 412. The audit details add `ruleCount` when `rules` is present.
- **Validation:** `key` matches `^[a-z0-9][a-z0-9-]*[a-z0-9]$` and has 2 to 100 characters (`FEATURE_FLAG_KEY_PATTERN`, `FEATURE_FLAG_KEY_MIN_LENGTH`, `FEATURE_FLAG_KEY_MAX_LENGTH` in `shared/src/constants/feature-flag.constants.ts`; the server DTO, the mock and the admin form use them). Each failed key rule is a separate entry in `errors`. `environments` is a list of `APP_ENVIRONMENTS` names (`local`, `development`, `staging`, `production`), lowercased and de-duplicated. `description` has a maximum of 500 characters (`FEATURE_FLAG_DESCRIPTION_MAX_LENGTH`; the server DTO, the mock and the admin form use it, and the `varchar(500)` column keeps its literal). A duplicate key answers HTTP 409 (`errorKey: errors.featureFlags.keyExists`).
- **Response (201):** `FeatureFlagResponse`

#### `PATCH /api/v1/admin/feature-flags/:id`
- **Auth:** `@Authorize(['update', 'FeatureFlag'])`; the service writes `FEATURE_FLAG_UPDATE` with `details.changedFields`, the fields whose stored value changed, in the transaction of the update
- **Headers:** `If-Match` is necessary, by the RFC 9110 §13.1.1 grammar: `*`, or a comma-separated list of entity tags (`"7"`, `W/"7"`). GET, POST and PATCH send the current tag as `ETag: "<version>"`, and the client sends it back with `versionEtag`. A missing value answers HTTP 428 with `errorKey: errors.featureFlags.ifMatchRequired`. A value outside the grammar, for example a bare `1`, `1abc` or `"1`, answers HTTP 400 `errors.featureFlags.ifMatchInvalid`. One shared function, `parseIfMatch` (`shared/src/utils/if-match.ts`), applies this rule on the server and in the mock; `ifMatchHolds` decides whether the condition holds for the stored version.
- **Request Body:** any subset of `description`, `enabled`, `environments`, `public` and `rules` (all fields optional; `rules` as described under `POST`, written with one version increase). The key is immutable after create: a body that carries `key` answers HTTP 422 with `property key should not exist`. The percentage bucket hashes `id:flagKey`, thus a rename would move users in and out of every rollout of the flag, and code that reads the old key would see the flag off.
- **Response (200):** `FeatureFlagResponse` with `version` incremented, and the new `ETag`. HTTP 412 (`errorKey: errors.featureFlags.versionConflict`) when no tag of `If-Match` names the current version; `*` holds for any existing flag. The write is keyed on the version that the service read, so a concurrent update also gets the 412.
- **Rejection order:** the `ValidationPipe` runs before the handler, thus a body that fails its DTO answers HTTP 422 whether or not the flag exists. `If-Match` is a header, thus the handler parses it after the body and above the 404. The mock-server holds the same order.

#### `DELETE /api/v1/admin/feature-flags/:id`
- **Auth:** `@Authorize(['delete', 'FeatureFlag'])`; the service writes the `FEATURE_FLAG_DELETE` entry, with `details: { key }`, in the transaction of the delete
- Cascade-deletes the flag's rules.
- **Response (204):** No content
- **Error (404):** `errors.featureFlags.notFound` when the flag does not exist. The delete is the existence check, so of two concurrent deletes one answers 204, and the other answers 404 with no audit entry

#### `POST /api/v1/admin/feature-flags/:id/preview`
- **Auth:** `@Authorize(['read', 'FeatureFlag'])`. Non-mutating, thus no audit log.
- Runs the evaluator against a synthetic context and returns the result with its reason.
- **Request Body:** the synthetic context (`userId`, `anonId`, `roles`, `attributes`, `env`), plus three optional draft fields that replace the stored flag state for this call only:
  ```json
  {
    "roles": ["beta"],
    "rules": [
      { "effect": "include",
        "payload": { "type": "role", "roleNames": ["beta"] } }
    ],
    "enabled": true,
    "environments": ["staging"]
  }
  ```
- **Validation:** `rules` uses the same DTO and the same payload validator as the `rules` field of a save, thus a rule set that the save path rejects gets the same 422 here. `enabled` must be a boolean. `environments` is normalized and restricted to `APP_ENVIRONMENTS`. A field that the request omits falls back to the stored value.
- **Context validation:** each context field is bounded and a bad value is a 422, never a coerced default. `userId` must be a UUID, `roles` an array of at most 32 (`FEATURE_FLAG_ROLE_NAMES_MAX_ITEMS`) strings of at most 100 (`ROLE_NAME_MAX_LENGTH`) characters, the same caps as a role rule, `attributes` an object of at most 32 keys (`FEATURE_FLAG_PREVIEW_ATTRIBUTES_MAX_KEYS`) of 1 to 64 characters each (`FEATURE_FLAG_PREVIEW_ATTRIBUTE_KEY_MAX_LENGTH`), `env` one of `APP_ENVIRONMENTS`, and `anonId` a value of the rollout cookie shape (`ANON_ID_PATTERN`). Each field carries `@IsOptional()`, thus an explicit `null` is accepted as an omitted field. An unknown property is a 422 through `forbidNonWhitelisted`. A key over the attribute limits is a 422, never dropped in silence: the server DTO and the mock both call `findPreviewAttributesError`.
- **Response (200):** `PreviewFlagResponseDto` (`result`, `reason`, `matchedRule`). The `reason` value is one of `disabled`, `env-mismatch`, `excluded`, `included-by-rule`, `no-rules-default-on` and `not-included`. `excluded` means that an exclude rule matched, thus `matchedRule` is not null. `not-included` means that include rules exist and no rule matched, thus `matchedRule` is null. The two values are different, because only the first one is an exclusion.

<a id="section-3-8"></a>

### 3.8 Audit Log API (`/api/v1/admin/audit-logs`)

#### `GET /api/v1/admin/audit-logs`
- **Auth:** `@Authorize(['search', 'AuditLog'])` (resource `audit`, no conditional action). No session answers 401; an account with no grant answers 403 `errors.general.insufficientPermissions`.
- **Query:** `cursor`, `limit`, `sortBy` (`createdAt`), `sortOrder` (default `desc`), and the filters of `AUDIT_LOG_LIST_QUERY`: `q` (a case-insensitive substring of `actorEmail`, `targetId`, `ipAddress` or `requestId`, at most 255 characters) and `action` (one value of `AuditAction`, the `oneOf` filter kind). Any other param, or an `action` outside the enum, is a 400.
- **Response (200):** `CursorPaginatedResponse<AuditLogResponse>`: `id`, `action`, `actorId`, `actorEmail`, `targetId`, `targetType`, `details`, `ipAddress`, `requestId`, `createdAt`. The internal `settingsOutcome` column is not sent (`@Exclude`).
- **Scope:** the entries of the region of the pool ([MR-05](./architecture.md#mr-05)).

<a id="section-3-8-1"></a>

### 3.8.1 Error Tracking API (`/api/v1/admin/error-tracking`)

- **Auth:** the resource `error-tracking` with the subject `ErrorTracking`, and no conditional action. The five reads need `search:ErrorTracking`, and the status change needs `update:ErrorTracking`. No role has them by default. No session answers 401, and an account with no grant answers 403 `errors.general.insufficientPermissions`.
- **Scope:** the issues of the region of the pool ([MR-05](./architecture.md#mr-05)). An issue id of another pool answers 404 `errors.errorTracking.issueNotFound`.

#### `GET /api/v1/admin/error-tracking/issues`
- **Query:** `cursor`, `limit`, `sortBy` (`createdAt`, `lastSeen` or `eventCount`), `sortOrder` (default `desc`), and the filters of `ERROR_ISSUE_LIST_QUERY`. `q` is a substring of `type`, `message` or `culprit`. `status`, `level` and `source` each take one value of their list, and another value is a 400. `regressed=true` keeps the issues that a new event reopened (`regressedAt` is set), `regressed=false` the others; another value is a 400. `requestId` keeps the issues that hold a stored event of that exact request id (at most 255 characters). A browser event matches when one of its actions names the request.
- **Response (200):** `CursorPaginatedResponse<ErrorIssueResponse>`: `id`, `fingerprint`, `source`, `level`, `type`, `message`, `culprit`, `status`, `eventCount` (a number), `createdAt` (the first event), `lastSeen`, `firstRelease`, `lastRelease`, `regressedAt`, `regressedRelease`. `firstRelease` is the release of the first event, or null when it is not known. `regressedRelease` is the release of the event that reopened the issue.

#### `GET /api/v1/admin/error-tracking/issues/:id`
- **Response (200):** `ErrorIssueResponse`. An unknown id answers 404 `errors.errorTracking.issueNotFound`, and an id that is not a UUID answers 400.

#### `GET /api/v1/admin/error-tracking/issues/:id/summary`
- **Response (200):** `ErrorIssueSummaryResponse`: `distribution` and `history`. An unknown issue answers 404 `errors.errorTracking.issueNotFound`, and an id that is not a UUID answers 400.
- **`distribution`:** the counts over the newest 200 stored events (`ERROR_ISSUE_DISTRIBUTION_EVENTS`). `eventCount` is the number of these events, and `userCount` is the number of distinct signed-in users. `releases` and `browsers` each hold at most 5 items `{ value, count }`, the most frequent first. A null `value` counts the events with no known value. A browser is a family name with no version.
- **`history`:** at most 20 status changes, newest first, from the `ERROR_ISSUE_STATUS_UPDATE` rows of the audit log. An item has `at`, `status`, `regression`, `actorEmail` and `release`. The actor of a regression is null.

#### `GET /api/v1/admin/error-tracking/issues/:id/events`
- **Query:** `cursor`, `limit`, `sortBy` (`createdAt`), `sortOrder` (default `desc`) and `ids`. `ids` is a comma-separated list of at most 100 event UUIDs, and another value is a 400. The issue page opens one event by its id.
- **Response (200):** `CursorPaginatedResponse<ErrorEventResponse>`: `id`, `issueId`, `createdAt`, `release`, `requestId`, `userId`, `payload` (the stack and the context of the source). An unknown issue answers 404 `errors.errorTracking.issueNotFound`.

#### `GET /api/v1/admin/error-tracking/issues/:id/events/:eventId/neighbors`
- **Response (200):** `ErrorEventNeighborsResponse`: `previousId` and `nextId`. `previousId` is the next older stored event of the issue, and `nextId` is the next newer one. Each is null at its end of the list. The order is `createdAt`, then `id`, as in the event list.
- **Refusals:** an unknown issue answers 404 `errors.errorTracking.issueNotFound`. An event that the issue does not hold answers 404 `errors.errorTracking.eventNotFound`. An id that is not a UUID answers 400.

#### `PATCH /api/v1/admin/error-tracking/issues/:id`
- **Request:** `{ status }`, one of `unresolved`, `resolved` and `ignored`. Another value answers 422.
- **Response (200):** `ErrorIssueResponse` with the new status.
- **Audit:** one `ERROR_ISSUE_STATUS_UPDATE` row with `details: { status, previousStatus, release, regression }`, in the transaction of the change. `release` is the last release of the issue at that time, and `regression` is false. A repeat of the current status writes no row. A new event that reopens a resolved issue writes the same row with no actor. Its `regression` is true, and its `release` is the release of that event.

#### `POST /api/v1/error-tracking/client`
- **Auth:** optional (`@OptionalAuth`). A caller with no session may report. The user of each event is the user of a valid access token. A refused token is an anonymous caller.
- **Request:** `ClientErrorReportRequest`: `reports`, 1 to 20 `ClientErrorReport` items. A report has `type` (at most 200 characters), `message` (at most 2000), `page` and `release` (at most 64). It also has `frames` (at most 50 `ErrorStackFrame` items with no `source`) and `breadcrumbs` (at most 30 `ErrorBreadcrumb` items). A file, a function, a page and a breadcrumb message have at most 500 characters. `occurredAt` is the ISO 8601 time of the error on the clock of the browser. `windowWidth` and `windowHeight` are integers from 0 to 100000. `language` has at most 35 characters, and `online` is a boolean. Each of these fields is required. A field that the types do not name, a `userId` included, answers 422. The limits are `CLIENT_ERROR_LIMITS` of `shared/src/constants/error-tracking.constants.ts`.
- **Limits:** a body over 32 KB answers 413. A throttle of 10 requests a minute for each IP answers 429.
- **Response (204):** no body. Each report becomes an event of a `client` issue of the pool that received it ([MR-05](./architecture.md#mr-05)). The paths are stored with no query, and the email addresses of the text are masked. The `userAgent` of the stored event is the `User-Agent` header of the request, at most 512 characters, or null. When the capture buffer is half full, one report in ten is kept, and `app_errors_dropped_total{reason="sampled"}` counts the others.
- **Audit:** none.

<a id="section-3-9"></a>

### 3.9 DTOs Reference

#### UserResponseDto
Returned by auth endpoints (`/auth/login`, `/auth/profile`, `/auth/register`, `/auth/refresh-token`):
```typescript
{
  id: string;          // UUID
  email: string;
  name: string;        // full name, as the user writes it
  isActive: boolean;
  roles: RoleResponse[];        // PUBLIC RoleResponse - no isSystem/isSuper
  isEmailVerified: boolean;
  hasPassword: boolean;        // false for an account that signs in
                               // through a provider only
  mfaEnabled: boolean;         // true when the account has a verified
                               // second factor
  residenceCountry: string | null; // ISO 3166-1 alpha-2; null until the
                                   // account declares it
  locale: string;              // preferred email language (e.g. 'en',
                               // 'ru'); default 'en'
  deletedAt: string | null;    // ISO 8601 timestamp if soft-deleted, null
                               // if active
  createdAt: string;           // ISO 8601
  updatedAt: string;           // ISO 8601
}
```

#### AdminUserResponseDto
Returned by admin user-management endpoints (`/users/*`). Extends `UserResponseDto`:
```typescript
{
  // all UserResponseDto fields, plus:
  roles: RoleAdminResponse[];   // overrides UserResponseDto.roles with
                                // admin form (isSystem/isSuper visible)
  lockedUntil: string | null;   // ISO 8601 timestamp - present only on
                                // admin endpoints
}
```
Note: `failedLoginAttempts` is an internal server field never included in any API
response. It is recorded in `audit_logs.details` for `USER_LOGIN_FAILURE` events
(both `invalid_credentials` and `account_locked_after_max_attempts` reasons).

#### RoleResponse / RoleAdminResponse / RoleWithPermissionsResponse
Two-tier wire shape gated by `class-transformer` group `'privileged'`:
- **Public** (`RoleResponse`) is the form of the auth endpoints. It drops `isSystem` and `isSuper`.
- **Admin** (`RoleAdminResponse extends RoleResponse`) is the form of `/users/*` and
  `/roles/*` controllers via `@SerializeOptions({ groups: ['privileged'] })`.

```typescript
// RoleResponse - public form
{
  id: string; name: string; description: string | null;
  createdAt: string; updatedAt: string;
}

// RoleAdminResponse - admin form (extends RoleResponse)
{
  id: string; name: string; description: string | null;
  isSystem: boolean; isSuper: boolean; createdAt: string; updatedAt: string;
}

// RoleWithPermissionsResponse - admin form, returned by /roles/* endpoints
{
  id: string; name: string; description: string | null;
  isSystem: boolean; isSuper: boolean; createdAt: string; updatedAt: string;
  permissions: RolePermissionResponse[];
}

// RolePermissionResponse
{
  id: string; permission: PermissionResponse;
  conditions: PermissionCondition | null;
}

// PermissionResponse
{
  id: string; resource: ResourceResponse; action: ActionResponse;
  description: string | null; createdAt: string;
}

// ResourceResponse
{
  id: string; name: string; subject: string; displayName: string;
  description: string | null; isOrphaned: boolean;
  isRegistered: boolean; actionNames: string[];
  conditionalActionNames: string[]; allowedActionNames: string[] | null;
  createdAt: string;
}

// ActionResponse
{ id: string; name: string; createdAt: string; }

// UserPermissionsResponse
// rules: CASL packed rules via packRules();
// mfaMandatory is true when the account holds a super role and
// MFA_REQUIRED_FOR_ADMINS is on
{ roles: string[]; rules: unknown[][]; mfaMandatory: boolean; }

// ResolvedPermission
{ permission: string; conditions: PermissionCondition | null; }
// PermissionCondition (optional fields; all may coexist, but a
// fieldMatch/userAttr/custom key equal to ownership.userField vetoes the
// permission at resolve time - fail closed; every field key must be in
// CONDITION_FIELDS of the subject, else 422
// errors.roles.conditionFieldUnknown)
// { effect?: 'allow' | 'deny'; ownership?: { userField: string };
//   fieldMatch?: Record<string,unknown[]>;
//   userAttr?: Record<string,unknown>; custom?: string }
```

#### NotificationEvent
Pushed as SSE `data:` frames on `GET /api/v1/notifications/stream`:
```typescript
type NotificationEvent =
  | { type: 'session_invalidated' }
  | { type: 'permissions_updated' }
  | {
      type: 'user_crud_events';
      action: 'created' | 'updated' | 'deleted' | 'restored';
      userId: string;
    }
  | { type: 'user_list_stale' }
  | { type: 'feature_flags_updated' }
  | { type: 'entitlements_updated' }
  | { type: 'notification_created' };
```

#### `CursorPaginatedResponseDto<T>`
```typescript
{
  data: T[];
  meta: {
    nextCursor: string | null;  // Opaque cursor for the next page, null
                                // when exhausted
    hasMore: boolean;           // nextCursor !== null
    limit: number;              // Items requested per page
  };
}
```

<a id="section-4"></a>

## 4. Database Schema

### Table: `users`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| email | VARCHAR | UNIQUE, NOT NULL |
| name | VARCHAR | NOT NULL (the full name; trimmed and not empty on every write path) |
| password | VARCHAR | NULLABLE (bcrypt hash; null for OAuth-only users) |
| password_hash_version | SMALLINT | NOT NULL, default 2 (2 = bcrypt over the HMAC-SHA-256 pre-hash; the old value 1 is gone; [§8](#section-8) "Password storage") |
| isActive | BOOLEAN | default true |
| failed_login_attempts | INTEGER | NOT NULL, default 0 |
| locked_until | TIMESTAMPTZ | NULLABLE |
| is_email_verified | BOOLEAN | NOT NULL, default false |
| email_verification_token | VARCHAR | NULLABLE (SHA-256 hash) |
| email_verification_expires_at | TIMESTAMPTZ | NULLABLE |
| password_reset_token | VARCHAR | NULLABLE (SHA-256 hash) |
| password_reset_expires_at | TIMESTAMPTZ | NULLABLE |
| totp_secret | VARCHAR | NULLABLE (AES-256-GCM ciphertext, never a hash) |
| totp_enabled_at | TIMESTAMPTZ | NULLABLE (null while an enrolment is unproven) |
| totp_recovery_codes | JSONB | NULLABLE (SHA-256 hashes of the unspent codes) |
| totp_last_used_step | BIGINT | NULLABLE (RFC 6238 step of the last code spent; a code at or below it is refused) |
| deleted_at | TIMESTAMPTZ | NULLABLE (soft delete timestamp; null if active) |
| created_at | TIMESTAMPTZ(3) | default now() (millisecond precision: it is a keyset sort key) |
| updated_at | TIMESTAMPTZ | default now() |

### Table: `oauth_accounts`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| provider | VARCHAR | NOT NULL ('google', 'facebook', 'vk') |
| provider_id | VARCHAR | NOT NULL (user ID at provider) |
| user_id | UUID | FK -> users(id) ON DELETE CASCADE, indexed |
| created_at | TIMESTAMPTZ | default now() |

Unique constraints: `(provider, provider_id)`, and `(user_id, provider)`. The second one holds one identity of each provider on an account, because the API, the client and the mock address a linked provider by its name only

### Table: `refresh_tokens`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| token | VARCHAR | UNIQUE, NOT NULL (80 hex chars); `@Exclude`-d from serialization |
| user_id | UUID | FK -> users(id) ON DELETE CASCADE |
| session_id | UUID | NOT NULL; the same on every row of one session (rotation keeps it) |
| session_started_at | TIMESTAMPTZ | NOT NULL; rotation copies it |
| user_agent | VARCHAR(512) | NULLABLE; the device at sign-in, rotation copies it |
| ip_address | VARCHAR(45) | NULLABLE; the address of the sign-in or rotation that issued the row |
| country_code | VARCHAR(2) | NULLABLE; ISO 3166-1 alpha-2, resolved from `ip_address` |
| city | VARCHAR(128) | NULLABLE; English name, resolved from `ip_address` |
| expires_at | TIMESTAMPTZ | NOT NULL |
| revoked | BOOLEAN | default false |
| created_at | TIMESTAMPTZ | default now() |

### Table: `roles`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| name | VARCHAR | UNIQUE, NOT NULL |
| description | VARCHAR | NULLABLE |
| is_system | BOOLEAN | NOT NULL, default false |
| is_super | BOOLEAN | NOT NULL, default false |
| created_at | TIMESTAMPTZ(3) | default now() (millisecond precision: it is a keyset sort key) |
| updated_at | TIMESTAMPTZ | default now() |

### Table: `resources`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| name | VARCHAR | UNIQUE, NOT NULL |
| subject | VARCHAR | UNIQUE, NOT NULL (the CASL subject class name; a duplicate makes the permission resolution ambiguous) |
| display_name | VARCHAR | NOT NULL |
| description | VARCHAR | NULLABLE |
| action_names | TEXT[] | NOT NULL, default '{}' (the `actions` of `@RegisterResource`; the startup sync rewrites it) |
| conditional_action_names | TEXT[] | NOT NULL, default '{}' (the `conditionalActions` of `@RegisterResource`; the startup sync rewrites it) |
| allowed_action_names | TEXT[] | NULLABLE (the admin narrowing of `action_names`; null offers every declared action) |
| created_at | TIMESTAMPTZ(3) | default now() (millisecond precision: it is a keyset sort key) |

### Table: `actions`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| name | VARCHAR | UNIQUE, NOT NULL (the startup sync creates a row for each declared action) |
| created_at | TIMESTAMPTZ(3) | default now() (millisecond precision: it is a keyset sort key) |

### Table: `permissions`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| resource_id | UUID | FK -> resources(id) ON DELETE CASCADE, NOT NULL |
| action_id | UUID | FK -> actions(id) ON DELETE CASCADE, NOT NULL |
| description | VARCHAR | NULLABLE |
| created_at | TIMESTAMPTZ | default now() |

Unique constraint: `(resource_id, action_id)`

### Table: `role_permissions`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| role_id | UUID | FK -> roles(id) ON DELETE CASCADE |
| permission_id | UUID | FK -> permissions(id) ON DELETE CASCADE |
| conditions | JSONB | NULLABLE |

### Table: `user_roles` (join table)
| Column | Type | Constraints |
|--------|------|-------------|
| user_id | UUID | FK -> users(id) ON DELETE CASCADE |
| role_id | UUID | FK -> roles(id) ON DELETE CASCADE |

Primary key: `(user_id, role_id)`

### Table: `feature`
| Column | Type | Constraints |
|--------|------|-------------|
| id | INTEGER | PK, GENERATED ALWAYS AS IDENTITY |
| name | TEXT | NOT NULL |
| created_at | TIMESTAMPTZ | default now() |
| updated_at | TIMESTAMPTZ | default now() |

### Table: `feature_flags`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| key | VARCHAR(100) | UNIQUE, NOT NULL |
| description | VARCHAR(500) | NULLABLE |
| enabled | BOOLEAN | NOT NULL, default false |
| environments | TEXT[] | NOT NULL, default '{}' (empty = all environments) |
| public | BOOLEAN | NOT NULL, default false (visible to anonymous callers) |
| version | INTEGER | NOT NULL, default 1 (optimistic-lock counter) |
| updated_by_user_id | UUID | NULLABLE |
| created_at | TIMESTAMPTZ(3) | default now() (millisecond precision: it is a keyset sort key) |
| updated_at | TIMESTAMPTZ | default now() |

**Indexes:** `IDX_feature_flags_environments` (GIN on `environments`)

### Table: `feature_flag_rules`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| flag_id | UUID | FK -> feature_flags(id) ON DELETE CASCADE, NOT NULL |
| effect | VARCHAR(16) | NOT NULL ('include', 'exclude') |
| payload | JSONB | NOT NULL (discriminated union on `payload.type`: 'user', 'role', 'percentage', 'attribute'; the rule type has no column of its own) |
| created_at | TIMESTAMPTZ | default now() |
| updated_at | TIMESTAMPTZ | default now() |

**Indexes:** `IDX_feature_flag_rules_flag_id` (btree on `flag_id`)

### Table: `audit_logs`
| Column | Type | Constraints |
|--------|------|-------------|
| id | UUID | PK, default uuid_generate_v4() |
| action | audit_logs_action_enum | NOT NULL |
| actor_id | UUID | NULLABLE (FK to users(id) ON DELETE SET NULL; null for unauthenticated actions like registration) |
| actor_email | VARCHAR | NULLABLE (snapshot of email at time of action, capped at 255 characters on write) |
| target_id | UUID | NULLABLE (ID of the primary entity affected by the action, e.g. user ID for password change, role ID for role update) |
| target_type | VARCHAR | NULLABLE (type of entity affected: 'User', 'Role', 'Permission', etc., capped at 255 characters on write) |
| details | JSONB | NULLABLE (contextual data: error message, affected field names, new values, etc.) |
| ip_address | VARCHAR | NULLABLE (capped at 255 characters on write) |
| request_id | VARCHAR | NULLABLE (X-Request-Id correlation ID, capped at 255 characters on write) |
| created_at | TIMESTAMPTZ(3) | default now(); millisecond precision, because the audit log list sorts and pages on it (a keyset cursor carries a JavaScript `Date`) |

Every string column above is `varchar` with no length, so `AuditService.log` truncates each value to
255 characters (`AUDIT_FIELD_MAX_LENGTH`) before the insert. Some of the values reach the row without
a DTO: `POST /auth/login` takes no body DTO by design (`LocalStrategy` applies the address cap first, and this truncation is the second layer), and `req.ip` is resolved from a proxy header. The truncation is `capAuditField` in `shared/src/utils/audit-field.ts`, and the mock `logAudit` calls the same function.

**Enum:** `audit_logs_action_enum`. `shared/src/enums/audit-action.enum.ts` is the source of truth. `npm run check:enums` fails the build when a migration does not cover a value in that file. Thus a new value always needs an `ALTER TYPE "audit_logs_action_enum" ADD VALUE IF NOT EXISTS` migration. The values, which `npm run check:doc-inventory` compares with that file:

<!-- doc-inventory: block source=audit-actions -->
```
USER_LOGIN_SUCCESS, USER_LOGIN_FAILURE, USER_REGISTER, USER_REGISTER_CONFLICT
USER_CREATE, USER_UPDATE, USER_DELETE, USER_RESTORE
USER_LOGOUT, PASSWORD_CHANGE, PASSWORD_RESET_REQUEST, PASSWORD_RESET_COMPLETE
USER_EMAIL_CHANGE_REQUEST, USER_EMAIL_CHANGE_COMPLETE, OAUTH_LINK, OAUTH_UNLINK
ROLE_CREATE, ROLE_UPDATE, ROLE_DELETE, ROLE_ASSIGN
ROLE_UNASSIGN, PERMISSION_ASSIGN, PERMISSION_UNASSIGN, PERMISSION_CHECK_FAILURE
PERMISSION_GRANT_DENIED, ACTION_CREATE, ACTION_UPDATE, ACTION_DELETE
RESOURCE_UPDATE, RESOURCE_SYNC, RESOURCE_RESTORE, TOKEN_REFRESH_FAILURE
TOKEN_REUSE_DETECTED, FEATURE_FLAG_CREATE, FEATURE_FLAG_UPDATE
FEATURE_FLAG_DELETE, FEATURE_FLAG_TOGGLE, FEATURE_FLAG_RULES_REPLACE
BILLING_SUBSCRIPTION_CANCEL, BILLING_INVOICE_REFUND
BILLING_WEBHOOK_EVENT_REPLAY, BILLING_USAGE_RECORD, MFA_ENABLE, MFA_DISABLE
MFA_CHALLENGE_FAILURE, MFA_RECOVERY_CODE_USED, MFA_RECOVERY_CODES_REGENERATED
MFA_RESET_BY_ADMIN, STEP_UP_FAILURE, SESSION_REVOKE, EMAIL_VERIFICATION_RESEND
OAUTH_LINK_FAILURE, EMAIL_VERIFIED, BILLING_TERMS_ACCEPT
BILLING_PAYMENT_METHOD_REMOVE, REGION_STATUS_UPDATE, BILLING_CATALOG_CHANGE
ERROR_ISSUE_STATUS_UPDATE
```

`BILLING_CATALOG_CHANGE` has no actor, IP or request id: no request makes the change. The pool writes it
for each difference between the plans and products of its settings and the last ones that it saw
(`CatalogWatchService`, every 10 s). The target is the record (`targetType` `Plan` or `Product`), and
`details` is `{ operation, before, after }` with `operation` `create`, `update` or `delete`. An update
holds only the changed columns.

A provider sign-in writes the same rows as the password path. `USER_REGISTER` carries
`details.provider`. `USER_LOGIN_SUCCESS` carries `{ method: 'oauth', provider }` and is written only when
`POST /auth/oauth/exchange` issues a session. For an account with a second factor, `POST /auth/mfa/verify` or `POST /auth/mfa/recovery` writes it with `{ factor: 'mfa', method: 'oauth', provider }`; the pending token carries the provider.
`USER_LOGIN_FAILURE` carries `{ method: 'oauth', provider, reason }` and no actor, because the address from
the provider profile is not verified. A refusal for an account that the server found by its linked identity or by a signed token it minted
names that account as the target (`targetId`, `targetType: 'User'`): the callback for a deactivated or soft-deleted
owner of the linked identity, the link and the step-up (`OAUTH_LINK_FAILURE`, `STEP_UP_FAILURE`) for the account of a
verified intent that is missing, deactivated or revoked, the exchange of an `oauth_data` cookie whose account is missing, deactivated or revoked
(`reason` `account_not_found`, `account_deactivated` or `session_revoked`), and a second-factor step with a
valid pending token whose account is refused (`{ factor: 'mfa', reason }`, plus `method` and `provider` after a
provider round trip; `reason` can also be `mfa_not_enabled`). A second use of an `oauth_data` cookie
writes the same row with `reason` `oauth_data_replay`. A token or cookie that does not verify names no
account and writes no row.

**Indexes:** `idx_audit_logs_actor_id` (for actor filtering), `idx_audit_logs_action` (for action filtering), `idx_audit_logs_created_at` (for time-range queries)

**Retention:** `AuditCleanupService` runs nightly at midnight and deletes entries older than `AUDIT_LOG_RETENTION_DAYS` days (default 90, configurable via env var).

<a id="section-5"></a>

## 5. Environment Configuration

### Server (`server/.env`)

The table of every server variable, with its default and its meaning, is in
`server/README.md`, "Environment Configuration". `npm run check:doc-inventory` keeps that table
equal to `server/.env.example` and the config schema, so this file does not repeat it.

### Production secrets (CI-injected)

On the CI-deployed VPS, sensitive `server/.env` values are **not hand-maintained**. They are stored as
GitHub secrets of the environment of the pool (repository secrets while the deploy list has one pool,
[MR-D18](./architecture.md#mr-d18) of `architecture.md` 12.8) and written into `server/.env` (and root `.env` for `DB_PASSWORD`) by
`scripts/sync-prod-env.sh` on every `deploy.yml` / `rebuild.yml` run (`cells/<region>/server/.env` and
`cells/<region>/.env` for a pool other than the home pool). The secrets are the single source
of truth, so a from-scratch VPS rebuild restores them. Managed keys: `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`,
`DB_PASSWORD`, `GOOGLE_CLIENT_SECRET`, `FACEBOOK_CLIENT_SECRET`, `VK_CLIENT_SECRET`, `ADMIN_PASSWORD`,
`SMTP_FROM`, `SMTP_DKIM_SELECTOR`, `SMTP_DKIM_PRIVATE_KEY`, `TURNSTILE_SITE_KEY/SECRET_KEY`, `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
`YOOKASSA_SHOP_ID` and `YOOKASSA_SECRET_KEY`. Two more go into the root `.env` file and not into `server/.env`, because
compose reads them: `ALERT_WEBHOOK_URL` (the `grafana` service) and `MAIL_DOMAIN` (the `mail` service; the script takes it
from the domain of `SMTP_FROM`). The script also removes `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER` and `SMTP_PASS` from
`server/.env`, because `docker-compose.yml` sets them. Each is written only when its secret is non-empty (unset = no-op,
existing value preserved). The config that is not a secret is written by the same script, so no key
is hand-maintained: the GitHub variables of the pool (`CLIENT_URL`, `DB_NAME`, `DB_USER` required;
`ADMIN_EMAIL` and the OAuth client IDs optional, an empty one removes its key), the production
constants of the script (`REQUEST_LOG_LEVEL`, `DB_LOGGING`, `DB_SLOW_QUERY_THRESHOLD`,
`JWT_ALGORITHM=RS256`, `JWT_EXPIRATION`, `JWT_REFRESH_EXPIRATION`) and the image names. The keys
whose value is a server default (`APPLICATION_PORT`, the DB pool settings and others) are removed.
`JWT_MIN_IAT`, `PROXY_SUBNET`, `CORS_ORIGINS` and the `SETTINGS_*` keys of a cell are never touched.

- **`DB_PASSWORD`** must be equal to the password that the postgres data volume was initialized with. A rotation of it
  requires changing it inside postgres too, not just the secret.
- **`ALERT_WEBHOOK_URL`** is where Grafana POSTs firing and resolved alerts. Unlike every other managed key,
  an empty value **aborts the deploy**: Grafana refuses to start when a provisioned contact point has no URL,
  so a missing secret would take the monitoring stack down rather than degrade quietly. A pool with no
  receiver sets the variable `ALERT_DELIVERY` of its environment to `none`: the script then removes the key from
  the root `.env`, Grafana keeps the placeholder receiver of `docker-compose.yml` and delivers no alert, and the
  script prints a warning on each deploy. Any value other than `webhook`, `none` or unset aborts the deploy.
- **Production email** leaves through the `mail` service of `docker-compose.yml` (Postfix,
  `boky/postfix:5.2.1-alpine`), which delivers straight to the MX of each recipient over port 25 of the host. The
  server signs each message with DKIM for the domain of `SMTP_FROM` (a subdomain of the production domain), and the
  relay accepts only that sender domain. See "Production credentials and secrets" in `docs/operations/deployment.md` for the full inventory and the
  from-scratch provisioning checklist.

### Client

| Variable | Default | Description |
|----------|---------|-------------|
| BACKEND_URL | `http://localhost:3000` | Backend URL for dev proxy |

<a id="section-6"></a>

## 6. Versioning

All three workspace packages (`client/`, `server/`, `mock-server/`) share a single version number. The canonical version is managed from `client/package.json`.

- **Build-time generation**: `APP_VERSION` and `BUILD_HASH` are auto-generated before builds/tests and displayed in the header toolbar
- **Build time**: the header also shows `BUILD_DATE`. A local build sets it to the current time. An image build sets it to the time of the commit, so two builds of one commit give the same files
- **Commit convention**: Conventional Commits enforced via commitlint + Husky hook. The same hook rejects a bare `@name` in the subject or in the body. Such a name goes into `CHANGELOG.md` and into the GitHub release body as a user mention, and it gives credit to an unrelated account. Thus a code identifier must have backticks
- **Release**: `npm run release` from `client/` bumps all three `package.json` files, generates `CHANGELOG.md`, and creates a git tag. Its `postchangelog` hook escapes any mention that reached the generated file; `npm run release:publish` escapes the release body again before posting it

See [Architecture section 8](./architecture.md#section-8) for the full versioning mechanics (scripts, hooks, config files).

<a id="section-7"></a>

## 7. Technology Stack

### Server
| Technology | Version | Purpose |
|------------|---------|---------|
| NestJS | 12.x | Backend framework |
| TypeORM | 1.x | ORM / migrations |
| PostgreSQL | - | Database (via `pg` driver) |
| Passport | 0.7.x | Authentication strategies |
| passport-jwt | 4.x | JWT authentication |
| passport-local | 1.x | Email/password authentication |
| passport-google-oauth20 | 2.x | Google OAuth strategy |
| passport-facebook | 3.x | Facebook OAuth strategy |
| passport-vkontakte | 0.5.x | VK OAuth strategy |
| bcrypt | 6.x | Password hashing |
| class-validator | 0.15.x | DTO validation |
| class-transformer | 0.5.x | Serialization / @Exclude |
| @nestjs/swagger | 12.x | OpenAPI documentation |
| @nestjs/schedule | 12.x | Cron jobs (token cleanup) |
| @nestjs/cache-manager | 12.x | Caching (Redis via @keyv/redis when REDIS_URL set) |
| cache-manager | 7.x | Cache core used by @nestjs/cache-manager |
| @keyv/redis | 5.x | Redis cache adapter |
| bullmq | 6.x | Mail and billing job queues (when REDIS_URL set) |
| ioredis | 6.x | Redis client (ThrottlerStorage, notifications bus, health check) |
| Jest | - | Unit & E2E testing |

### Mock Server (Development & E2E Testing)
| Technology | Version | Purpose |
|------------|---------|---------|
| Express | 5.x | HTTP server |
| @faker-js/faker | 10.x | Seed data generation (reproducible via fixed seed) |
| cors | 2.x | CORS middleware |
| crypto (Node) | - | `randomUUID()` for record IDs |
| ts-node | - | TypeScript execution (`start:dev` adds `node --watch`) |
| Jest | 30.x | Unit testing |

### Client
| Technology | Version | Purpose |
|------------|---------|---------|
| Angular | 22.x | Frontend framework |
| Angular Material | 22.x | UI component library |
| Angular CDK | 22.x | Component utilities |
| RxJS | 7.8.x | Reactive programming |
| jwt-decode | 4.x | JWT parsing |
| Vitest | 5.x | Unit testing |
| Playwright | 1.66.x | E2E testing (uses mock-server) |
| TypeScript | 6.0.x | Language |
| SCSS | - | Styling |
| ESLint | 10.x | Linting |
| Prettier | - | Code formatting |
| Stylelint | - | SCSS linting |
| commit-and-tag-version | 13.x | Automated versioning and CHANGELOG generation |
| @commitlint/cli | 21.x | Conventional Commits enforcement |

**Shared Components**: `UserTableComponent` (reusable paginated table for user lists) and `PasswordToggleComponent` (reusable password visibility toggle). See [Architecture section 3.1](./architecture.md#section-3-1) for implementation details.

### Shared Module
| Technology | Purpose |
|------------|---------|
| Shared types and constants | Root `shared/` directory with common TypeScript definitions imported via `@app/shared/*` path alias |

The `shared/` directory holds the common TypeScript types, that is the DTOs and the response shapes. It also holds the constants, that is the validation rules, the pagination limits and the RBAC constants. The three workspaces use them through the `@app/shared/*` path alias. There is no build step, because each workspace imports the TypeScript source directly.

See [Architecture section 8](./architecture.md#section-8) for the full file tree and export list.

### Shared Tooling
| Tool | Purpose |
|------|---------|
| Prettier | Code formatting (single quotes, no trailing commas) |
| EditorConfig | Editor consistency (indentation, line endings, charset) |
| ESLint | TypeScript + Angular linting (shared base config) |
| Stylelint | SCSS linting (recess property order, no `px` units outside breakpoints, no `!important`, no `--mat-dialog-*` token outside `_dialogs.scss`) |
| Husky + lint-staged | Pre-commit hooks for linting/formatting |
| Commitlint | Conventional Commits enforcement |
| commit-and-tag-version | Automated versioning and CHANGELOG |
| check-imports | Repo-wide dependency cycles + barrel rules (`scripts/check-imports.mjs`, `npm run check:imports` from any workspace, CI-enforced in `Repo - Checks`). The script has no dependency, and that is necessary. ESLint ignores a file outside the directory it runs in, so the import rule of a workspace never sees `shared/`, where the two largest barrels are (`npm run lint:shared` runs only the base rules of `eslint.base.config.mjs` there, with no import rule). The script has a `--self-test` option, which fails when a detector stops working |
| dependency-cruiser | The import graph of the workspaces and modules (`server/scripts/dependency-graph.mjs`, `npm run graph` from `server/`). Writes the committed `architecture/dependency-graph.md`; `--html` writes interactive pages into the gitignored `architecture/html/` and needs Graphviz. CI-enforced in `Repo - Checks` with `graph:check`, which fails when the committed file is out of date, and when an entity of one data source imports an entity of the other as a value (`server/scripts/data-source-boundary.mjs`) |
| Docker graph | The Docker layout (`server/scripts/docker-graph.mjs`, written by the same `npm run graph`): production connections, start order, volumes, services and cell names, image build stages, delivery, and development and CI containers, from the compose files, the Dockerfiles, the configs that name another container, the workflows and the egress lists of `shared/`. Writes the committed `architecture/docker-graph.md`; the same `graph:check` fails when it is out of date |
| System model | The fact model of the topology (`server/scripts/system-model.mjs`, written by the same `npm run graph`): the regions and their deployed pools, the balancer and the failover parts, the services, the data sources and the settings replication, the entities and their links, the queues, the route files, the server modules and the client features. Writes the committed `architecture/system-model.json`; the same `graph:check` fails when it is out of date, when a service or a `*Id` or `*Key` property has no class, or when a queue name cannot be read. The model also holds the calls between the services and the outside services, and each of them needs a row in a closed map. Each server module has a role from a closed map and the list of the modules that it imports. `graph:check` also fails when a server module or a folder of `core` has no role, or when a role names no folder |
| System overview | Mermaid views of the system model (`server/scripts/system-overview.mjs`, written by the same `npm run graph`): the topology of each region, the capability map and one entity view for each server module. Writes the committed `architecture/README.md`; the same `graph:check` fails when it is out of date or when a view is over its readability budget |
| LikeC4 model | The system model as a LikeC4 model (`server/scripts/system-likec4.mjs`, written by the same `npm run graph`): views that open one into the other, for the landscape, the containers, the server modules, each module with its entities, all regions and each region with its pool. Writes the committed `architecture/likec4/system.c4`; `npm run graph:validate` (CI) fails on an error or a warning of `likec4 validate`, and `npm run graph:site` builds the interactive site into the gitignored `architecture/site/`. `.github/workflows/pages.yml` deploys that site to <https://tauinbox.github.io/client-server-starter-app/architecture/>, a section of the documentation site that VitePress builds from `docs/` (`npm run docs:build`), on each push to master that changes `docs/`, the model, a script of `server/package.json` or the version of `likec4` or `vitepress`. One more view shows the job queues, and the container view shows the calls between the services. The server view shows which module uses which module, and the view of `core` shows its parts. Each part of `core` with a connection has a view of its own |
| check-workspace-versions | A package that two or more workspaces declare has the same range and the same locked version (`scripts/check-workspace-versions.mjs`, `npm run check:versions` from any workspace, CI-enforced in `Repo - Checks` with `--self-test`). It reads only the package files, so a workspace that uses a package declares it |
| check-unused-deps | Each production dependency of each workspace has a use: an import or a SCSS `@use` or `url()` in a tracked file, a name in a tracked JSON config or an npm script, or a required (not optional) peer of another locked package; else an entry in `KEPT` with its reason (`scripts/check-unused-deps.mjs`, `npm run check:unused-deps` from any workspace, CI-enforced in `Repo - Checks` with `--self-test`). The same check fails when a tracked file imports a package that its workspace does not declare. A file of `shared/src` counts for each workspace. The client does not count the Node-only files of `shared/tsconfig.node.json` |
| check-lint-staged | The pre-commit hook covers each file of each lint and format gate (`scripts/check-lint-staged.mjs`): an entry of `.lintstagedrc.mjs` runs the tool of the gate on it, an entry that runs Prettier with ESLint or Stylelint runs Prettier last, and with `--eslint <workspace>` ESLint gives it the same rules from the repository root as from the directory of the gate. CI-enforced: the default mode and `--self-test` in `Repo - Checks`, `--eslint server`, `--eslint mock-server` and `--eslint client` in the jobs that install each workspace |
| `import-x/no-unused-modules` | The client lint refuses an export of `client/e2e/fixtures` that no other file of `client/e2e` imports (`unusedExports`, `src` is the `e2e` folder). It needs `eslint-plugin-import-x` 4.19.0 or later: on ESLint 10 an older version prints a warning and checks nothing |
| `import-x/no-cycle` | Editor-time cycle feedback in all three workspaces (`eslint-plugin-import-x` on ESLint 10). Complements the script rather than replacing it: it never sees `shared/`. Resolves imports through `settings['import-x/resolver-next']` (TypeScript and Node resolvers). Requires `settings['import-x/parsers']` mapping `.ts` to `@typescript-eslint/parser` in every workspace, or it silently passes on everything; `server/` and `mock-server/` exempt `**/*.entity.ts` |

See [Architecture section 8](./architecture.md#section-8) for config file tree, ESLint rules, and hook details.

<a id="section-8"></a>

## 8. Security

| Aspect | Implementation |
|--------|----------------|
| Password storage | bcrypt with salt rounds = 12 (shared `BCRYPT_SALT_ROUNDS` constant) over a pre-hash: `HMAC-SHA-256(fixed key, password)` in base64, 44 characters (`server/src/common/utils/password-hash.ts`). The pre-hash lets every character of a password up to 128 count, where bcrypt alone reads 72 bytes. The key is a constant, not a secret: it only stops a stolen hash from being tested against a corpus of plain SHA-256 hashes, and a lost secret would lock out every account. `users.password_hash_version` records the format: 2 is the pre-hashed form, and a hash of any other version never matches. Version 1, bcrypt over the raw value (every row written before 2026-09-26), is gone: the migration `1796215374026-drop-legacy-password-hashes` removed each such password and moved the rows to version 2, so the account signs in with its OAuth link or sets a new password through "forgot password". |
| Authentication | JWT access tokens (1h, in-memory only) + opaque refresh tokens (7d, HttpOnly cookie) |
| Token storage | **Refresh token:** HttpOnly, Secure, `sameSite: strict` cookie `__Host-refresh_token` (path `/`); JavaScript cannot access. Outside `local`, every cookie the server sets has the `__Host-` prefix (`__Host-refresh_token`, `__Host-reauth_proof`, `__Host-oauth_data`, `__Host-oauth_link`, `__Host-oauth_reauth`, `__Host-oauth_state_<provider>`, `__Host-nxs_anon_id`), `Secure`, `Path=/` and no `Domain` (ASVS 5.0 V3.3.1, V3.3.3). The browser refuses such a cookie from any other host, so a sibling host of the registrable domain cannot plant or shadow one. The server reads the prefixed name only; the bare name is what a sibling host can set. `local` is plain HTTP, where the browser refuses the prefix, so it keeps the bare names and the same path (`server/src/common/utils/host-cookie.ts`). Outside `local`, a bare `refresh_token` answers 401 on `POST /auth/refresh-token`, and `POST /auth/logout` ignores it. A bare `nxs_anon_id` is ignored too (a fresh value is issued only when a public percentage rule needs one). **Access token:** an Angular signal in `AuthStore`. The app never persists it. The project traded persistence across a page reload for protection against XSS. **User info:** the `auth_user` key in `localStorage` holds the user object only. The app uses it to detect a login after a page reload. A type guard validates the value on a read, because Web Storage is writable by the user and survives a deploy. The app discards a value that fails the guard, and it then treats the session as absent. The removal of that key is also the cross-tab logout signal. `AuthService` listens for the `storage` event and forces a logout on a removal. Thus a logout in one tab does not leave the other tabs usable for the remaining lifetime of their in-memory access token. **Idle timeout:** an open tab ends its session after `SESSION_IDLE_TIMEOUT_MS` (30 minutes) without user input (ASVS 5.0 V7.3.1). The `auth_last_activity` key in `localStorage` holds the time of the last input, thus input in any tab keeps every tab alive. The client calls `POST /auth/logout`, which revokes the session on the server, and the login page shows the reason (`session_ended=idle`). Accepted residual: the control is on the client, and a closed browser is bound by `JWT_REFRESH_EXPIRATION` (7 days) only. |
| Token rotation | Old refresh token revoked on use, inside the transaction that inserts its replacement. The revoke is **conditional**, with `WHERE id = :id AND revoked = false`. Two requests that present the same token at one time both read it as live under READ COMMITTED. Thus the row count of the UPDATE is the only thing that separates them. The loser gets `affected = 0`. It answers 401 with `errors.auth.invalidRefreshToken`. It writes a `TOKEN_REFRESH_FAILURE` audit row with `reason: 'concurrent_rotation'`. The throw rolls its own replacement token back. Thus one presented token gives exactly one live successor. The system intentionally does **not** treat the loser of the race as a compromise, and it does not purge the session. Two browser tabs with no Web Locks API can do a benign double refresh. A logout from each device for that condition is worse than the remaining exposure. **Replay protection.** A revoked refresh token that a person presents before its natural expiry starts the reuse detection. The server revokes each session of the user. It writes a `TOKEN_REUSE_DETECTED` audit row. It increases `auth_events_total{event="token_reuse_detected"}`. This follows the OAuth 2.0 BCP and RFC 6819. A token past the absolute lifetime of its session, or issued before `JWT_MIN_IAT`, starts no reuse detection: it ends its own session only. **Lost-response replay.** One exception applies. A rotation response can fail to reach the browser (a double reload, a closed tab, a sleeping laptop, a network drop), and the next page load then presents the old cookie, possibly a day later. The server reads a replay as a lost response when two conditions are true: the presented row has exactly one newer row in its session, and that row is not revoked (the successor was never used). The age of the successor does not matter (decision of 2026-10-09, which replaced a 60 second window after a production event signed out every device of an account). The server then deletes that one session only. It answers 401 with `errors.auth.invalidRefreshToken` and issues no token. It writes a `TOKEN_REFRESH_FAILURE` audit row with `reason: 'lost_response_replay'`, `sessionId`, `replayAgeMs` (the time since the rotation) and `sameIp` (whether the replay comes from the address that sent the lost rotation, `null` when either address is unknown), and increases `token_refresh_failure`. A long `replayAgeMs` with `sameIp: false` is the shape of a stolen token. It does not stamp `tokenRevokedAt` and does not touch the other sessions of the user. The residual risk is known: a thief who replays a stolen token before the owner uses its successor ends one session and gets no token, and the event is recorded as a refresh failure, not as reuse. A replay after the successor was used keeps the full purge. The `TOKEN_REUSE_DETECTED` row carries `tokenId` and `sessionId` in `details`. **Key-rotation refusal.** A refresh token created before `JWT_MIN_IAT` answers 401 `errors.auth.sessionInvalidated`, and the server deletes every row of that session, as the absolute lifetime does. A later replay of the same cookie is therefore an unknown token and not a reuse signal, thus it does not purge the sessions the user started after the rotation. **Revocation refusal.** A refresh token of a session that started before `User.tokenRevokedAt` answers 401 `errors.auth.invalidRefreshToken` with `reason: 'session_revoked'`, and the server deletes every row of that session. A revocation deletes the rows of the account, but a row that a sign-in inserts before the delete and commits after it survives the delete; this check ends that session too. Both values come from the clock of the application. A session that started at or after the stamp refreshes as before. The same condition keeps such a session out of `GET /auth/sessions`, out of `DELETE /auth/sessions/:sessionId`, out of the `count` of `DELETE /auth/sessions`, and out of the `hasLiveSession` check of `JwtStrategy` and of the notification stream, so its access token is refused at once. **Metric.** Every refusal of a refresh writes a `TOKEN_REFRESH_FAILURE` audit row and increases `auth_events_total{event="token_refresh_failure"}` once, including a deleted (`account_not_found`) and a deactivated (`account_deactivated`) account, the values that the exchange, the second factor and the provider callback write for the same causes. Only a reuse records `token_reuse_detected` instead |
| Token cleanup | Daily cron (00:00 UTC): remove expired, revoked or not |
| Role-based access | On the server, `PermissionsGuard` works with the typed tuple `@Authorize(['action', 'Subject'])`. On the client, there are `permissionGuard(action, subject)` and the `*nxsRequirePermissions="{ action, subject }"` directive. A role with the `isSuper` flag bypasses each permission check, through the CASL `manage all` rule. The system discovers the resources from the controllers automatically, and the RBAC API edits the actions. The app hydrates the CASL ability at bootstrap, before the route activation. The CASL reserved keywords `'manage'` and `'all'` are rejected as an action name, and `'all'` is rejected as a resource subject. The system rejects them on a write, and again when it builds the rules. It skips a stored row that carries one for an allow rule, and it keeps that row for a deny rule. The server and the rule packer of the mock do the same. A partial unique index on `roles.is_super`, with `WHERE is_super = true`, permits a maximum of one super role at the database level. The create and update role API cannot set `isSuper`. A delegated role with `update:User` or `delete:User` cannot change, delete or restore an account that holds the super role, or assign or remove a role on it (403, `errors.users.superTargetForbidden`), because a password it sets would give it the super power and a role change ends every session of that account |
| Input validation | The server DTOs use `class-validator`. A `@Transform` decorator trims and lowercases the email address in each DTO, and it trims a role name. The client forms use the Angular `Validators` API. The mock server copies the email format and the field length constraints, thus an E2E test gets the same behavior. The format check calls `validator.isEmail` with the default options on the two sides, and `shared/src/test-fixtures/email-address-corpus.ts` is the corpus a spec in each workspace runs to hold them together. The two sides also refuse an address that the mailer cannot send to (`hasUnmailableCharacter`, `shared/src/utils/email.ts`). `POST /auth/login` intentionally has **no** DTO, because a guard runs before a pipe. Thus that route never answers 422. A malformed, over-long or non-string credential is a 401. `LocalStrategy` canonicalizes the address of that route. It also applies the `LoginDto` caps (`MAX_EMAIL_LENGTH`, 255 characters, for the address, `MAX_PASSWORD_LENGTH` for the password): a value over a cap becomes an empty string, thus it is an ordinary failed credential. The mock login handler does the same. The OAuth strategies and `loginWithOAuth` do the same for an address that a provider asserts. The four use the shared `normalizeEmail` function (`shared/src/utils/email.ts`). The `UQ_users_email_lower` functional unique index on `lower(email)` is the backstop. An optional field must separate "omitted" from "explicitly null". `@IsOptional()` permits the two. Thus a field keeps that decorator only when its consumer treats a `null` exactly as an omitted property. Three such consumers are a `value ?? fallback` expression, a truthiness check, and a column that is truly nullable. Each other optional field uses `@ValidateIf(propertyIsDefined)` (`server/src/common/validators/property-is-defined.ts`). A `PartialType` DTO passes `{ skipNullProperties: false }`. That option does not reach a property that the parent class already marks `@IsOptional()`, thus a person converts such a property in the parent. Without these rules, two failures occurred. First, `PATCH /auth/profile` with `{"password": null}` set the credential to NULL and answered 200. Second, on the money path, `POST /billing/purchase` with `{"amountMinor": null}` got past the `=== undefined` guard for an omitted amount. The value then compared as `0` against the product bounds. Thus a custom-amount product with a lower bound of zero sent `null` to the payment provider, as the charge and as the receipt line. `POST /billing/subscription/cancel` had the same shape: a `null` `mode` value passed through a default parameter, which fills in only for an omitted property. The mock mirrors the same rejections. `ParseUUIDPipe` guards each id path parameter, on 29 `@Param` sites. Those sites are in the users, roles, RBAC, feature-flags and billing-admin controllers. Thus a malformed id is a 400 before any lookup. The mock mirrors this with `requireUuid()`, and it seeds UUID ids through `mockId()`. The pipe applies to a body in the same way: a DTO failure is a 422 before any lookup. Thus a mock handler that takes a body runs its shape checks above the entity lookup. It keeps each check that needs the entity below the 404. Those checks are the uniqueness, a state transition and a remaining total |
| SQL injection protection | `ILIKE` query patterns escape `%`, `_`, `\` via `escapeLikePattern()` utility |
| Data exclusion | `@Exclude()` hides password in API responses |
| Request body limits | Explicit `100kb` limit on JSON request bodies to prevent memory exhaustion. JSON is the only body type the API parses (see the CSRF row) |
| Open-redirect protection (client) | `safeReturnUrl()` (`client/src/app/features/auth/utils/`) is the single owner of the rule. It resolves a redirect target against `location.origin`. It follows the target only when the result carries that exact origin. The caller then navigates to the normalized `pathname + search + hash` value, and not to the raw input. `isSameOriginUrl()`, beside it, uses the same technique, and that function gates the access token. The rule rejects the authority forms that a browser accepts and a string check misses, for example `//evil.example` and `/\evil.example`. It accepts an ordinary internal URL whose query or fragment holds `//`. The rule applies to the post-login `?returnUrl=` query parameter, and to the return URL of the `oauth_intent` value that `OAuthIntentService` stores before a provider round trip. Each other value falls back to `/` for the login flow, or to `/profile` for the OAuth flow. A missing origin and an origin that the code cannot parse do the same |
| OAuth security | Conditional strategy registration (only when env vars set). Timing-attack prevention (dummy bcrypt hash). Open redirect protection (returnUrl validation). Token delivery via signed httpOnly cookie + exchange endpoint (not exposed in browser history). Cookie-based state parameter (CSRF protection). Token revocation on password change. Cannot unlink last auth method |
| CORS | `CORS_ORIGINS` holds the permitted origins, separated by commas. The value `CORS_ORIGINS=*` stops the startup when `ENVIRONMENT=production`. A pool whose region has an `apiSubdomain` permits the origin of `CLIENT_URL` only, the same origin as its `Origin` guard, and a set `CORS_ORIGINS` stops its startup. The local environment permits `localhost:4200` and `localhost:3000` only. Each other environment denies by default. Each response for a named origin carries `credentials: true`, thus a cross-origin flow with an HttpOnly cookie operates |
| Reverse-proxy trust | `TRUSTED_PROXIES` env var is forwarded to Express `app.set('trust proxy', ...)` so `req.ip` resolves to the real client IP (from `X-Forwarded-For`) instead of the proxy's address. Without it, each request behind a proxy counts under one IP. `@nestjs/throttler`, the login-long-window lockout throttler and the audit-log IP record then work at a global scope. Docker Compose defaults the `server` service to `loopback` and the subnets of the proxy network of the cell (`PROXY_SUBNET`, which `scripts/pool.sh` reads from the network); that network holds only the host proxy, the server and the client, so a container of another project cannot choose the client address. Override via shell export. `TRUSTED_PROXIES=true` is discouraged unless nothing untrusted can reach the app directly |
| CSRF protection | A route that acts for a signed-in user reads a Bearer token, which a cross-site request cannot attach. The session cookies (`__Host-refresh_token` `sameSite: 'strict'`, `__Host-oauth_data` and the OAuth intents `sameSite: 'lax'`, bare names in `local`) are not sent on a cross-site POST. Their `__Host-` prefix also stops a sibling host from planting one, which is the cookie-tossing form of login CSRF. **Login CSRF** is the remaining case: a cross-site HTML form can post to `POST /auth/login`, `/auth/mfa/verify` or `/auth/mfa/recovery` with the attacker's own credentials, and the browser stores the `refresh_token` cookie of the response even with `sameSite: 'strict'`, because the response is a top-level navigation. The defence is that the API parses JSON bodies only (`HTTP_BODY_APP_OPTIONS` + `applyBodyParsers`, `server/src/modules/core/http-body.config.ts`: `bodyParser: false`, then a JSON parser). An HTML form cannot send `application/json`, and a script on another origin that sends it triggers a CORS preflight, which `CORS_ORIGINS` refuses. A form body is left unparsed, so the login answers 401 and the MFA routes answer 422. The mock registers `express.json()` only, for the same reason. OAuth login uses a per-provider cookie-based state parameter with `sameSite: 'lax'` and `httpOnly: true`, plus PKCE |
| Security headers (server) | Helmet configured with explicit CSP: `default-src 'self'`; `script-src 'self'` (+ `'unsafe-inline'` only when Swagger UI is enabled); `style-src 'self' 'unsafe-inline'`; `img-src 'self' data:`; `connect-src 'self'`; `object-src 'none'`; `frame-ancestors 'none'`; `base-uri 'self'`; `form-action 'self'`. Also adds X-Frame-Options, X-Content-Type-Options, Strict-Transport-Security. `NoStoreMiddleware` (`CoreModule`, so every test app that imports it has it too) sets `Cache-Control: no-store` on every answer before the guard, thus a refusal carries it too and no browser, proxy or CDN keeps a copy of an answer with personal data. The SSE stream keeps the header that Nest writes (`private, no-cache, no-store, must-revalidate, max-age=0, no-transform`). A route that needs another policy sets it with `@Header`. The mock server sends the same headers |
| Security headers (nginx) | The `server` block sets the headers one time, and `add_header_inherit merge` keeps them on each `location` that adds its own `Cache-Control`. `client/scripts/check-nginx-headers.mjs` (`npm run check:nginx-headers`, with `--self-test`) enforces the set on each block in the `Client` CI job. The headers are `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` and `Strict-Transport-Security: max-age=31536000; includeSubDomains` (the same value as the API). `Permissions-Policy` disables the camera, the microphone and the geolocation. `Content-Security-Policy` sets `default-src 'self'`. Its `script-src` directive permits `https://challenges.cloudflare.com` for Turnstile and `https://cdn.paddle.com` for Paddle.js. Its `style-src` directive permits `'unsafe-inline'` and the Paddle CDN of each environment. Its `font-src` directive permits `'self'` only: the client serves Roboto and Material Icons from its own bundle (`@fontsource/roboto`, `@fontsource/material-icons`), not from Google Fonts. Its `img-src` directive permits `data:` and the Paddle CDN. Its `connect-src` directive permits `ws:`, `wss:` and `https://<apiSubdomain>.$host`, the API host of each region with an `apiSubdomain` in the shared region constants (`npm run check:regions` refuses a missing one). Its `frame-src` directive permits `https://challenges.cloudflare.com` for the Turnstile widget iframe and the Paddle checkout iframe of each environment. It also sets `object-src 'none'`, `base-uri 'self'`, `form-action 'self'` and `frame-ancestors 'none'` |
| Access log redaction (nginx) | The client nginx logs requests in the `nexus_redacted` format: method, path without the query string, protocol, status, size and user agent. It does not log the query string or the `Referer`, because the verify-email, reset-password and confirm-email-change links carry a one-time token in `?token=`. `client/scripts/check-nginx-log-redaction.mjs` (`npm run check:nginx-log`, with `--self-test`) enforces this in the `Client` CI job |
| Log redaction (server) | `buildLoggerOptions` (`server/src/modules/core/logger-options.ts`) writes an allowlist for the `err` and `req` objects. The `req` object holds `id`, `method`, `url`, `remoteAddress` and the `user-agent`, `x-request-id` and `content-type` headers only, thus no `Authorization` header, no cookie and no query object. Each logged URL goes through `redactSensitiveQuery`, which replaces the `code`, `state` and `token` query values with `REDACTED`. The client IP of a security event is in `audit_logs` |
| Request tracing | `RequestIdMiddleware` accepts incoming `X-Request-Id` only when it matches `^[A-Za-z0-9_-]{1,64}$`; otherwise (absent, empty, oversize, malformed, or repeated header) generates a fresh UUID v4. The middleware writes the validated value to `req.requestId`, and `extractAuditContext` reads that property, never the raw header. Thus the value is the same in the response, the audit-log rows, the log lines and the Prometheus labels. Thus a person cannot inject data into a log, and cannot make a label with a high cardinality |
| Account enumeration | **A person can discover that an account exists. The project accepts that trade-off. The `ENUMERATION_SAFE_*` responses do not hide it.** There are two oracles. `POST /auth/register` answers 409 with `errors.users.emailExists` for a taken address, and that costs one unauthenticated request. `POST /auth/login` answers 423 on the attempt that creates the lock, and that costs five requests and locks the account, which makes it the expensive and the loud path. Every later attempt answers the same 423 until the window ends, whatever the password. The server gives that answer before it checks the password, because a lock that answered 423 for a correct password and 401 for a wrong one would tell a caller which guess was correct. The two oracles are intentional. A generic registration response costs each legitimate user who returns. A generic answer on the attempt that locks the account removes the message that a locked-out user needs. The enumeration-safe responses on `forgot-password`, `resend-verification` and `profile/email/initiate` buy something narrower, and it is still worth having. They do not mail a third party whose address another person typed. They also do not tell a requester that an address belongs to another account. The region check of the declared country (`errors.auth.residenceOtherRegion`, `errors.auth.residenceRegionNotServed`) runs before the address lookup and reads only the country, so it adds no oracle. The mitigation for the register oracle is detection and not concealment. Each address conflict writes a `USER_REGISTER_CONFLICT` audit row; a region refusal writes none. That row carries the normalized address, the IP and the request id. Thus a bulk probe is visible in the audit log and on the dashboards. The five `USER_LOGIN_FAILURE` rows already covered the lockout oracle. The authenticated administrator create and update routes are not audited under this rationale. The caller there is a privileged actor, and the probe is not the threat. The ownership grant of the seeded `user` role reaches `PATCH /users/:id` for the own record, but a changed address there is refused with 403 `errors.users.credentialSelf` before the lookup of the address, so an ordinary account cannot use that route as a 409 oracle |
| Second-factor policy | ASVS 5.0 V6.3.3 asks for a second factor, or for a documented rationale with mitigating controls. Decision of 2026-09-25: **an account that holds a super role must hold a second factor** (`MFA_REQUIRED_FOR_ADMINS=true`, see the two-factor requirement row), and for every other account the factor stays optional. The rationale: an ordinary account reaches only its own data, and these controls bound a stolen password: the breach-corpus check on every password write, the per-account lockout, the step-up before each credential change, the mail after each credential change, the list and the revocation of active sessions, and the refresh-token reuse detection |
| Session lifetime rationale | ASVS 5.0 V7.1.1 asks for the deviation from NIST SP 800-63B to be justified. The limits are: access token 1 hour (`JWT_EXPIRATION`), refresh window 7 days (`JWT_REFRESH_EXPIRATION`), absolute session 30 days (`SESSION_ABSOLUTE_MAX_MS`), inactivity 30 minutes in an open tab (`SESSION_IDLE_TIMEOUT_MS`). SP 800-63B lets a single-factor (AAL1) session last up to 30 days, and it counts the AAL2 limit in hours. The project keeps 30 days for both, decided 2026-09-25, because every change that could extend an attacker's reach (password, address, second factor, provider link, session revocation) demands a fresh step-up whatever the age of the session, and because a session that a user did not start can be seen and ended from the session list. The inactivity timeout runs in the client only (accepted residual, see the changelog entry of 2026-09-24) |
| TOTP verification window | ASVS 5.0 V6.5.5 gives a TOTP a lifetime of 30 seconds. The server accepts the code of the current step and of one step on each side (`TOTP_EPOCH_TOLERANCE_SECONDS = 30`), so a code verifies for up to 90 seconds. Accepted deviation, decided 2026-09-25: phone clocks drift, and a narrower window refuses correct codes. The risk stays bounded, because each code is single use (the replay floor `totp_last_used_step`) and each account has a brake of 5 wrong codes per window |
| Provider sessions | The application session is independent of the session at Google, Facebook or VK (ASVS 5.0 V7.1.3, V7.6.1). A sign-out at the provider ends no application session, and a sign-out here does not sign the user out at the provider. A provider sign-in is one round trip that the user starts; the application keeps no provider token (the strategies discard it), so it never refreshes or checks a provider session later. Removing the provider link (`DELETE /auth/oauth/accounts/:provider`) stops future sign-ins through it and ends no session; the session list ends them |
| Sign-in pathways | ASVS 5.0 V6.1.3 and V6.3.4 ask for every way in, with the strength each one enforces, in one place. Every session comes from one method, `SessionIssuerService.issueSession`, reached through `SignInCompletionService.complete` on each path, so the plan session limit, the session id, the refresh cookie and the success audit row are the same on each path. **(1) Password** (`POST /auth/login`): one factor; per-account lock and per-IP throttle; refused until the address is verified. **(2) Provider** (`GET /auth/oauth/<provider>` then `POST /auth/oauth/exchange`): one factor, the provider credential; the account is found by provider id; no lock (see the lockout row); refused until the address is verified, as (1): the callback redirects with `email_not_verified`, and the sign-up answers `errors.auth.emailNotVerified` with no session. **(3) Second factor** (`POST /auth/mfa/verify` with a TOTP code, or `POST /auth/mfa/recovery` with a recovery code): required after (1) or (2) for an enrolled account, which is then two factors; a 300 s pending token links it to the first step; per-account brake on codes. **Not sign-in paths:** the password reset sets a password, ends every session and issues none, and the next sign-in still needs the second factor; the email verification and the email-change confirmation issue no session; the refresh token continues an existing session and never starts one; a step-up proof authorizes one change and is not a session. A new way in is added to this row in the same change |
| XSS prevention | Angular template escaping by default |
