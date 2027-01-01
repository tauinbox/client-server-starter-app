# Server authentication

**LocalStrategy** validates the email address and the password with bcrypt at a login.

`POST /auth/login` has no `@Body()` DTO. A guard runs before a pipe, thus a DTO never executes there.
For that reason the strategy is the single place that canonicalizes the raw credentials. The address
goes through the shared `normalizeEmail` function (`shared/src/utils/email.ts`). A credential that is
not a string becomes an empty string. The strategy also applies the two caps that `LoginDto` declares:
an address over `MAX_EMAIL_LENGTH` (255) and a password over `MAX_PASSWORD_LENGTH` (128) become an empty string
too. It counts length with the `maxLength` function of `class-validator`, which `@MaxLength` uses.
Thus a login answers 401 and never 422, and the lookup and the audit row never get an over-long value.

**Email canonicalization.** `normalizeEmail` trims the address and makes it lowercase. The DTO
`@Transform` decorators apply it. `LocalStrategy` applies it. The three OAuth strategies apply it. It
also runs once more in `OAuthService` before a provider sign-up (`signupProfile`), whose canonical
profile `createOAuthUser`, the only writer of a user that OAuth makes, receives. The
`UQ_users_email_lower` index in the schema is the backstop.

**JwtStrategy** verifies the signature of the Bearer token. It pins the issuer, the audience and the
signing algorithm. It requires the `access` token purpose and a `sub` claim that is not empty. It
applies the `JWT_MIN_IAT` cutoff and the per-user `tokenRevokedAt` cutoff, which it floors to whole
seconds because `iat` has no finer unit. That rule is `issuedBeforeRevocation` in
`shared/src/utils/token-revocation.ts`, and only the access token uses it: the floor accepts a token
minted earlier in the second of a revocation, and the session check below refuses that token. It then requires a `sid`
claim and asks `RefreshTokenService.hasLiveSession`, which looks for a row of that session which is
not revoked, not expired and of a session that started at or after `tokenRevokedAt`, so a sign-out
on one device refuses that device on its next request while the other devices continue. The last
condition is `stampedBeforeRevocation` in the same shared file. It ends a session whose row a
sign-in committed after the delete of a revocation, which the delete cannot see. It returns
`PayloadFromJwt`, that is `{ userId, email, sessionId }`. There is no `isAdmin` flag.

**Purpose tokens.** The `oauth_data` cookie, the pending sign-in token, the link and
re-authentication intents and the re-authentication proof have no session. `PurposeTokenService.sign`
mints each of them with `iatMs`, the issue time in milliseconds, and `PurposeTokenService.verify`
refuses a token without it. `signedTokenAccount` and the proof check compare `iatMs` with
`tokenRevokedAt` through `stampedBeforeRevocation`, with no floor, so a sign-out everywhere ends a
token minted earlier in the same second. The mock stores the same milliseconds.

**Sessions.** A sign-in mints a session id in `SessionIssuerService`. The access token carries it as
`sid` and the refresh row stores it as `session_id`. Rotation revokes one row and inserts the next
under the **same** session id, so a refresh in one tab does not strand the access token another tab
of the same device holds. `POST /auth/logout` calls `AuthService.logoutSession`. It deletes every row
of the session of the access token. When the refresh cookie names another session of the same user,
that session ends too. `AuthService.revokeAllUserSessions` deletes every row of the account and
stamps `tokenRevokedAt`; it belongs to the password change and to the other account-wide paths. It is
the only owner of that pair: the session-revocation and role-change listeners call it.

`RefreshTokenService.startSession` starts the session of each sign-in in one transaction. It deletes
the session of the refresh cookie that the request carries, whatever account owns it, because the
browser replaces that cookie. Then it inserts the new row and applies the session limit, which never
ends the new session. A sign-in that fails at the insert keeps the old session. The old session ends
before the count, so the session limit does not evict another device. `POST /auth/oauth/exchange`
issues the provider sign-in session for the same reason: the provider callback is a cross-site
redirect that carries no `sameSite: strict` cookie, so a session issued there would be counted
before the replaced one ends.

**The session lock.** `withSessionLock` (`session-lock.util.ts`) locks the row of the user
(`FOR NO KEY UPDATE`) as the first statement of a transaction. The rotation, the sign-in and each end
of a named session take it. Without it, a delete does not see the row that a concurrent rotation
inserts, and the ended session continues. A sign-in that ends a session of another account locks the
two users in the order of their ids. Thus two such sign-ins cannot deadlock.

**Active sessions.** Each sign-in stores the `User-Agent` header of the device on the refresh row
(`user_agent`, cut to 512 characters with control characters removed by `normalizeUserAgent`), and
rotation copies it. Each row also stores the client address (`ip_address`, from `req.ip`, so it
needs `TRUSTED_PROXIES` behind a proxy; an IPv4-mapped IPv6 address is unwrapped) and the location
resolved from it (`country_code` as ISO 3166-1 alpha-2, `city` in English). Sign-in and every
rotation write the address of that request, so the list shows where the device was last active. A
rotation from the same address copies the location; a new address is resolved again.

`GeoIpService` resolves the location from a local DB-IP Lite city database (MMDB, CC BY 4.0) at
`GEOIP_DB_PATH`. No address leaves the server. The file is about 130 MB and is read whole, so it is
loaded on demand and its reference is dropped after 60 s without a lookup; V8 frees the memory at
the next major GC. Measured in the production image with a 384 MiB cap: 93 MiB after boot, a peak
of 223 MiB after a sign-in. With no path, or with a file that cannot be read, the location stays
null and the sign-in is not affected. The Docker image downloads the database at build time (the
current month, else the previous one), so the weekly scheduled rebuild keeps it current. A failed
download leaves the image without a database instead of failing the build. The client shows the
required DB-IP credit next to the list.

`SessionsController` (`/auth/sessions`) lists the live session of each device
and ends one other session or every other session. Both deletes demand a step-up with the
operation `session_revoke` and name the user id beside the session id
(`RefreshTokenService.deleteUserSession` and `deleteOtherSessions`), so an id of another account
answers 404 exactly as an unknown id does. Neither writes `tokenRevokedAt`, which would also end
the caller. The delete is the existence check: `deleteUserSession` is one `DELETE` guarded by
`EXISTS` on a live row, so of two concurrent requests for one session only one answers 200 and
writes the audit row. `deleteOtherSessions` counts the live sessions in the rows that its own
delete returns. The list is bounded by the plan session allowance, so it is not cursor paginated.

**Two-factor authentication.** TOTP, optional for every account and forced on none. The profile
page shows a QR code and a manual key, and the factor stays off until a code from the
authenticator proves the setup worked. Enrolment answers with ten single-use recovery codes,
stored as hashes and readable exactly once. The card can replace that set at any time, which is
what an account that spent all ten needs; the replacement retires every earlier code. After the
enrolment, a correct password no longer signs the account in. It returns a 300 second
`mfa_pending` token, which the bearer strategy refuses, and only a code or a recovery code turns
it into a session.

An owner who lost the recovery codes as well is reset by an administrator, who proves their
identity outside the system and then confirms with their own factor on the user edit page
(`POST /users/:id/mfa/reset`). The reset ends every session of the account. The shared secret is
encrypted at rest with `MFA_ENCRYPTION_KEY`; while that key is empty, enrolment answers HTTP 501
and every other path is unchanged. An account created through a provider holds no password, so
the card takes it through a round trip at that provider and picks the enrolment up on the return,
and it turns the factor off with a code from the authenticator instead of a password.
`MFA_REQUIRED_FOR_ADMINS=true` makes the factor mandatory for an account that holds a super role:
it still signs in and still reaches its profile, but every route behind an authorization check
answers 403 until the enrolment is complete.

**Two-factor codes are single use.** `MfaService.consumeTotp` is the one funnel for every path
that reads a code: the enrolment, the sign-in challenge and the step-up. It reads the account row
under a write lock, hands `users.totp_last_used_step` to the verifier as `afterTimeStep`, which
refuses a match at or below that floor, and records the RFC 6238 step the code matched at. The
accepted skew keeps three codes live at any instant, so without that floor each of them stays
usable for its whole window and an observed code buys a second session, or turns the factor off.
The lock is what makes it hold under load: a plain read-then-write lets two requests carrying one
code both see it unspent. Starting a new enrolment and turning the factor off clear the floor.

**The challenge carries a per-account brake as well.** The route throttles are keyed by client
address, so they bound one caller and not one account: a caller who already holds the password buys
a fresh budget of guesses with every address they add. `POST /auth/mfa/verify` therefore counts
refused codes against the account itself, `MAX_FAILED_ATTEMPTS` inside `LOCKOUT_DURATION_MS`, that is
the same budget the password gets. The answer after that is HTTP 423 `errors.auth.mfaChallengeLocked`
with `lockedUntil` and `retryAfter`, and a correct code is refused for the rest of the window too.
The window opens on the first refused code and is never extended. A correct code closes it, and so
does a spent recovery code.

`POST /auth/mfa/recovery` is outside the brake on purpose. A recovery code is 120 bits of base32,
so brute force is not the threat there, and it is the owner's way back in while the authenticator is
shut: a brake that closes every door lets a caller who holds only the password deny the owner the
account. The enrolment stage is not counted either, because that caller is an authenticated owner
setting up their own device.

The state is `FailedAttemptCounter` (`server/src/common/utils/failed-attempt-counter.ts`), not a column. With
Redis it is one Lua script: `INCR`, then `PEXPIRE` when the key has no expiry. Redis runs a script
atomically, so the key cannot expire between the two steps. Separate commands can leave a counter
with no expiry, that is an account barred for ever. The script also repairs a key that already has
no expiry. Without Redis one process map holds the window. It **fails closed**: when Redis refuses
or cannot take the write, it reports an infinite count, so the user is barred for the window. The
per-IP throttle counts in each instance only in that state, so an open counter would leave the
secret with a weaker limit.
Each of the three counters takes the slot of an attempt before the secret is checked, and checks the
secret only when that slot is inside the budget. A read of the count before the check let every
request of a concurrent burst see the same open budget, so all of them were checked.
The counter is deliberately not bound to the `mfa_pending` token: a fresh token costs one
`POST /auth/login` with the password the caller already holds.

**The step-up code carries the same brake, in a namespace of its own.**
Every step-up route that accepts a code spends one, and the operation that
`POST /auth/mfa/disable` opens removes the second factor.
`MfaService.isValidStepUpCode` therefore counts refused codes against the account too, on a second
`FailedAttemptCounter` keyed `mfa:step-up-failures:`, with the same threshold, the same window and
the same 423 envelope. The error key is `errors.auth.mfaStepUpLocked`, because the challenge message
sends the reader to a recovery code and that route answers a sign-in challenge, not a step-up.

The namespaces are separate on purpose. A shared window would let a caller who holds a stolen access
token, and nothing else, bar the account out of its own sign-in code step for the whole window by
firing wrong codes at the disable route. That is an availability fan-out rather than an escalation,
and it is the same one the recovery route is kept open to prevent. A step-up that offers no code
never touches the counter: every step-up reaches that method, `PATCH /auth/profile` and
`POST /auth/oauth/link-init` included, and counting those would let an ordinary password step-up
burn the budget of an account that never offered a code. The wrong code that spends the last of the
budget does not throw: it returns `{ kind: 'refused', lockedMs }`, so `assertStepUp` writes its
`STEP_UP_FAILURE` row with `factor: code` before it answers 423, as it does for the password. An
attempt on an account that is already barred is not checked, but it gets the same rows as the
attempt that set the bar, so the audit log holds every refused attempt (ASVS 16.3.1).

**The step-up password carries the third brake.** `AuthService.stepUpFailure` counts refused
passwords against the account on a `FailedAttemptCounter` keyed `step-up:password-failures:`, with
the same threshold, the same window and the same 423 envelope, under the key
`errors.auth.stepUpLocked`. The route throttles are keyed by client address, so before this the
whole ceiling was four guesses per address per route, repeated on each of the nine routes that take
a step-up, and the account never locked however many were wrong. The counter reports the bar to
`assertStepUp` through the `lockedMs` field of the verdict rather than throwing past it, so the
attempt that spends the last of the budget still writes its `STEP_UP_FAILURE` row, and so does each
attempt on the barred account.

This namespace is separate from `users.failed_login_attempts` as well. A caller that holds only a
stolen session can spend this budget and bar the owner's step-up for the window, and the sign-in
must stay open under it, because a fresh sign-in and the password reset are the owner's way back. A
step-up that offers no password never touches the counter, and neither does the `reauth_proof`
branch of an account that holds no password.

**Token purpose.** The service signs six token types: access, OAuth link, OAuth data, OAuth
re-authentication, step-up proof and two-factor pending. The six use the same key. Thus each token carries an explicit `purpose` claim, and each consumer accepts only
its own purpose.

Without that claim, a token from one flow authenticates on another flow. An OAuth-data token carries
no `sub` claim, and a user lookup with no id then resolves to an arbitrary row instead of a failure.

One factory (`jwt-module-options.factory.ts`) pins the issuer, the audience and the algorithm for
the signing and for the verification. `JwtModule` and `JwtStrategy` both get the key, the algorithm
and the claims from its `buildJwtVerification`. Thus the verifiers cannot diverge.

`JwtStrategy` checks the access token. `PurposeTokenService.verify` checks the other five token
types: it compares the `purpose` claim, requires an `iat`, and refuses a token issued before
`JWT_MIN_IAT`. Both read the cut-off through `readJwtMinIat`, so a forced re-login ends every token
type, not only the sessions.

**GoogleStrategy, FacebookStrategy and VkStrategy** do the OAuth2 login. The module registers each
one only when its environment variables have a value.

**Routing is secure by default.** `CoreModule` registers `JwtAuthGuard` globally through `APP_GUARD`.
Each endpoint requires a valid Bearer token, and `@Public()` on a handler or on a controller is the
only exception. Thus a new endpoint is protected when a person forgets to mark it. The
`check-auth-coverage` e2e suite reads the per-feature route manifests in `contracts/routes/` and
enforces this. It asserts the entries that declare `expectedStatus: 401` only. Every other entry is
asserted against the mock server alone, in `mock-server/src/__tests__/contract.spec.ts`, thus a
wrong status there records mock behaviour and not server behaviour. Measure a new value against the
real application before you write it.

Each manifest entry also declares its access `policy` (`contracts/README.md`, "Access policy").
`npm run check:route-policy` compares it with the `@Public`, `@OptionalAuth`, `@Authorize`,
`@StepUpRoute`, `@CountFailuresOnlyWhenBody`, `@SkipMfaEnrolmentGate`, `@Throttle` and
`@SkipThrottle` decorators of the handler and its class, and with the guard of the mock-server
route. Routes that write the same `<action>:<Subject>` must have the same `access`, unless one
states an `accessExempt` reason.

Every reader of `contracts/routes/` (`check:routes`, `check:route-policy`, `check:scenarios`,
`docs:api`, the `check-auth-coverage` e2e suite and the mock `contract.spec.ts`) uses the one loader
`shared/src/utils/route-contracts.ts`. It validates each entry against one schema before it
returns: an unknown key, a wrong type, a duplicate route, or a `writes` permission that no `access`
checks stops every reader with the same message. Before this loader, an `expectedStatus` written as
the string `"401"` passed every check and dropped the route from `check-auth-coverage` without a
failure.

**Request scenarios** (`contracts/scenarios/`) state the result of one request: the actor, the state
before the request, the status, the `errorKey` and the audit rows it writes (the action, or the
action with its reason and target). The e2e suite
`server/test/scenarios.e2e-spec.ts` runs them against the real server and database, and
`mock-server/src/__tests__/scenarios.spec.ts` runs the same files against the mock server. Thus a
difference between the two servers fails one of the two runs. `npm run check:scenarios` fails when a
POST, PUT, PATCH or DELETE route has no scenario with a status below 400. The routes in its
`PENDING_ROUTES` list have no scenario yet. Since 2026-10-30 the list is empty: each such route has a
success scenario. A listed route that gets a scenario must leave the list.
CI runs the check with `-- --base origin/master`, which refuses a listed route that is not pending
on `master`, so the list can only get shorter. The check also refuses a sign-in route (password,
refresh, provider exchange, code, recovery code) with no scenario for one of the account states
(deactivated, soft-deleted, revoked, locked, not verified, no password), and a refused sign-in whose
audit reason is not in `SIGN_IN_REFUSAL_REASONS`. `server/test/sign-in-state-matrix.e2e-spec.ts` runs the
provider callback, link and step-up, which the mock cannot run, against the same states.
Before the coverage rules, the check validates each scenario against one schema: an unknown key, a
value outside its closed list (a fixture, a placeholder, an error key of `ERROR_STATUS`, an
`AuditAction`) and a status that is not the status of its `errorKey` in `ERROR_STATUS` fail.
`npm run check:scenarios -- --self-test` proves each rule of the check and of the schema. The format
is in `contracts/README.md`.

**The `@Public()` decorator** marks an endpoint that a caller can reach with no authentication. The
routes are the login, the register, the password reset, the OAuth init and callback, the health check
and `/metrics`.

**The `@OptionalAuth()` decorator** is a variant of `@Public()`. It still calls
`JwtStrategy.validate()` when the request has a Bearer token, thus the handler gets a populated
`req.user` object. It never rejects a request with a missing, invalid, expired or revoked token.

`GET /feature-flags` uses it. Thus one endpoint serves an anonymous browser, with the public flags
only, and an authenticated user, with the full evaluation of the role, userId and email attribute
rules.

Do not put `@OptionalAuth()` and `@Public()` on the same handler. If a person sets the two, `@Public()`
wins and the strategy does not run.

**PermissionsGuard** resolves the permissions of the user and caches them for 5 minutes. It checks
the permissions that the typed `@RequirePermissions([Actions, Subjects])` decorator names. A role
with the `isSuper` flag bypasses each check.

**The `@Authorize([action, subject])` decorator** is a composite. It applies `JwtAuthGuard`,
`PermissionsGuard` and the typed `@RequirePermissions()` decorator. It replaces the
`@UseGuards(JwtAuthGuard, RolesGuard) @Roles()` pattern.

The two decorators take a tuple that is not empty
(`[PermissionCheck, ...PermissionCheck[]]`). Thus `@Authorize()` is a compile error. An empty check
list makes `PermissionsGuard` return `true`. Also, the guard reads the metadata with
`getAllAndOverride`, thus an empty call on a handler cancels an `@Authorize(...)` call on the class.

`@RequirePermissions` is marked `@internal`. On its own it attaches the metadata and does not apply
the guard. Thus it looks protective and enforces nothing.

**CaslAbilityFactory** builds an `AppAbility` object from the roles and the permissions of the user.
`resolveForUser(userId)` loads both lists through `PermissionService` and returns them with the
ability. It is the one entry point for `PermissionsGuard`, `AuthController`, `UsersController` and
`NotificationsService`. `AuthController` uses it to return the packed CASL rules from
`GET /permissions`, through `packRules()`.

The factory puts the allow rules first and the deny rules last. Thus a permission with
`conditions.effect === 'deny'` becomes a CASL `cannot()` rule. Such a rule reliably overrides an
earlier allow for the same pair of resource and action.

The conditions are fail-closed. When `resolveConditions()` vetoes a permission, an `allow` registers
nothing and a `deny` registers as an unconditional `cannot()`.

These inputs cause a veto:

- A malformed branch shape, per the shared finders in `permission-condition-shape.ts`. That covers a
  `fieldMatch` value that is not an array or that is an empty array, a `userAttr` attribute that is
  not a string, an invalid `ownership.userField`, and a prototype-pollution key.
- An unknown `userAttr` attribute.
- Invalid or non-object `custom` JSON.
- A `custom` object with a `$`-key outside `ALLOWED_MONGO_OPERATORS`.
- A `custom` `$in` or `$nin` whose value is not an array of JSON scalars.
- A `fieldMatch`, `userAttr` or `custom` key that collides with the protected `ownership.userField`
  key. Such a key replaces the owner-scoping predicate with a broader one.
- A restriction branch that resolves to an empty query.
- A condition that is not an object. `@IsObject()` refuses one on a write, but a row written before
  that check can hold an array. `isDenyCondition` treats such an array as a deny when any entry is a
  deny, so the row registers as an unconditional `cannot()`.

The runtime check runs the same `validateMongoQueryKeys()` allow-list that the DTO applies on a
write. Thus CASL cannot honor a stored condition that the SQL list-filter translator drops.

The factory never registers a partial resolution. A drop of the malformed fragment alone widens the
authored restriction silently. Only a condition with no branch, that is a bare `effect`, registers
unconditionally.

`PermissionConditionDto` enforces the same shape rules at the input, through the custom validators in
`server/src/common/validators/permission-condition-shape.validator.ts`. Thus the server rejects a partly
malformed condition with a 422 at authoring time.

**Instance-level enforcement.** The service behind each single-entity endpoint loads the target
record and runs `assertCan(ability, { action, subject: subject(<Subject>, entity) })` of
`AccessRefusalService` BEFORE it returns or changes
the record. The controller only passes `@CurrentAbility()`; the service method takes it as a
required `AbilityOrSystem` (`docs/design/architecture.md` [§2.5](../design/architecture.md#section-2-5)).
Those endpoints are `GET/PATCH/DELETE /users/:id`, `GET /users/:id/permissions`, `POST /users/:id/mfa/reset`, `POST /users/:id/sessions/revoke`,
`GET/PATCH/DELETE /roles/:id`, `GET /roles/:id/permissions`, `PATCH /rbac/resources/:id` and
`POST /rbac/resources/:id/restore`.

`POST /users`, `POST /roles` and `POST /admin/feature-flags` run the same check against the record
that they make. The subject comes from the submitted DTO. `UsersService.create` removes `password`
from it, which no authorization
condition can legitimately test. Thus the server enforces a `create` grant with a `fieldMatch` or
`custom` condition, and that grant does not collapse to the type-level check.

**A condition only where every check reads the record.** An action goes into the
`conditionalActions` of its resource only when each route that checks it also runs one of the
checks above (or, for `search`, the SQL filter of `applyAbilityToQuery`). The lists are
`User` and `FeatureFlag`: all five actions; `Role`: `create`, `update`, `delete`, `assign`;
`Permission`: `update`; `Profile` and `Billing`: none. `read:Role` is not in the list, because
`GET /roles` and `GET /roles/cursor` return every role. `RoleService.assignRoleToUser` and
`removeRoleFromUser` check `assign` on the role after `update` on the target user, so a role can be
limited to assigning some roles. `RoleService.assertGrantsApplicable` answers 422
`errors.roles.conditionNotSupported` for a restriction on any other action, and
`errors.roles.actionNotGrantable` for an allow on an action that the resource does not offer.
`buildAbility` fails closed on a stored row that breaks either rule: the allow registers nothing,
and the deny becomes a blanket deny.

This blocks the type-level `@Authorize` bypass. Without it, a conditional grant that an administrator
configured becomes unconditional on a single-entity route.

`UsersService.update`, `UsersService.remove`, `UsersService.restore`,
`RoleService.assignRoleToUser`, `RoleService.removeRoleFromUser` and the mutations of the permission
set of a role apply the same check, as every instance check does, in the service layer. The permission-set mutations are
`PUT /roles/:id/permissions`, `POST /roles/:id/permissions` and
`DELETE /roles/:id/permissions/:permId`. `RoleService` checks them before the system-role lock and
before the grant check. Each of these writes runs the check again on the row that it locks
`FOR UPDATE` in its transaction (the user before the role, for an assignment), so a concurrent
change cannot move the record out of the rights of the caller between the check and the write.

The server blocks the assignment and the removal of a super role for every actor, a super actor
included. No API path grants or removes a super role.

`AccessRefusalService.assertNotSuperTarget` (`server/src/modules/audit/access-refusal.service.ts`) runs after `assertCan` in
`UsersService.update`, `remove` and `restore` (through `UsersService.assertCanWrite`) and in
`RoleService.assignRoleToUser` and `removeRoleFromUser`. It refuses an actor without `manage all`
when the target holds a super role: 403 with `errors.users.superTargetForbidden`, a
`PERMISSION_CHECK_FAILURE` row with `details.superTarget === true`, and the `instance` denial
metric. A role change adds nothing to a super account, but `UserRoleChangedListener` ends every
session of the target, so the role routes need the rule too. `UserAdminService.update` calls it
before the credential step-up, so a refused request spends no code of the caller.

Each denial writes a `PERMISSION_CHECK_FAILURE` audit row. The row has `details.instanceCheck === true`
and `actorId` set to the refused caller. Each service method that takes an `ability` parameter also
takes the actor for this purpose. Each denial also increases
`rbac_permission_denied_total{level="instance"}`.

An administrator route also refuses some writes on the account of the caller: moderation,
credentials, the second-factor reset and the session revocation.
`AccessRefusalService.refuseOwnRecord` writes the same row and the same metric, with
`details.ownRecord === true`.

**A delegated grant can narrow the condition of the caller, and never widen it.**
`grantRefusalOf` requires the caller to hold the granted pair of action and subject. When
each matching allow rule of the caller is conditional, the granted condition must **contain** one of
them.

A grant qualifies in three conditions. It is equal. It adds predicates. Or it narrows the value set
of an existing predicate, for example `[true]` under a caller that holds `[true, false]`, or a scalar
that the `$in` of the caller admits.

Anything that the check cannot *prove* narrower gets a 403 with
`errors.roles.conditionBroaderThanCaller`. That covers a changed value, a dropped predicate, and a
shape that the check does not decide, such as a tighter `$gt` range.

A request that omits the conditions gets a 403 with `errors.roles.cannotGrantPermission`. A condition
that the resolver vetoes gets a 403 with `errors.roles.conditionUnresolvable`, because it restricts
nothing at run time.

The check compares the two sides as resolved MongoQuery objects. It runs the request body through the
same `resolveConditions` function that the ability factory uses, with the id of the caller. Thus it
compares two resolved queries and not two authored shapes.

A super role bypasses the check. The server does not validate a grant that a person wrote before this
rule again.

**A deny row is lifted only by an unrestricted holder.** A deny row is always in its own role, so
its removal widens the reach of every holder. A non-super caller can remove a deny row
(`DELETE /roles/:id/permissions/:permId`), omit it from `PUT /roles/:id/permissions`, delete its
role (`DELETE /roles/:id`) or remove its role from a user (`DELETE /roles/assign/:userId/:roleId`)
only when they hold the pair with an unconditional allow and no deny. Otherwise the server answers
403 with `errors.roles.cannotLiftDeny`. A `PUT` that sends a deny row back unchanged keeps it. A
caller under a deny on a pair also cannot grant an allow on it: the answer is 403 with
`errors.roles.cannotGrantPermission`. The mock server applies both rules.

**The server rejects an unsatisfiable grant on a write.** `ownership` and `userAttr` resolve to the
id of the acting user. A record that does not exist yet can never carry that id. Thus either branch
on a `create` permission denies each create instead of a restriction.

`RoleService.assertConditionsApplicable` rejects such a grant with a 422
(`errors.roles.conditionNotApplicable`) on `PUT /roles/:id/permissions` and
`POST /roles/:id/permissions`, for each caller and for a super role. The check is a validity rule and
not an authorization rule, thus it runs before the can-grant check that a super role bypasses.

The method resolves only the items that carry one of those branches. Thus the common case adds no
query.

**JWT payload.** `CustomJwtPayload` carries `email` and an optional `roles: string[]` field, above
the standard `JwtPayload` claims. An access decision goes through CASL and RBAC, and never through
the payload.

**Field-level response gating.** The `class-transformer` decorators on an entity control the wire
shape.

`@Exclude()` always hides a field, for example `User.password` and `User.failedLoginAttempts`.

`@Expose({ groups: ['privileged'] })` hides a field by default. The field appears only on a
controller with `@SerializeOptions({ groups: ['privileged'] })`. Examples are `User.lockedUntil`,
`Role.isSystem` and `Role.isSuper`.

`@Authorize` decides who can call the endpoint. The serialization decides which fields the authorized
caller sees.

The self and auth endpoints, that is `AuthController` and `OAuthController`, carry no group. Thus
they give the public form. The administrator endpoints, that is `UsersController` and
`RolesController`, carry the `privileged` group. Thus they give the administrator form.

This works on an entity instance only. A handler that spreads an entity into a plain object removes
the metadata that the interceptor reads. Thus a response must return the entity itself. A payload
that leaves the reach of the interceptor, such as a signed cookie, must go through `instanceToPlain`
at the point where a person builds it, or carry no entity at all, as the `oauth_data` cookie does.

**Refresh tokens.** A refresh token is an opaque hex string of 80 characters. The database keeps it
as a SHA-256 hash. The server delivers it as an `HttpOnly SameSite=Strict` cookie with the path
`/api/v1/auth`. The server rotates it at each use. It never appears in a response body.

The rotation revokes the presented row **conditionally**, with
`WHERE id = :id AND revoked = false`. That happens in the same transaction that inserts the
replacement.

The service treats `affected === 0` as the loser of a concurrent rotation. It answers 401 with
`errors.auth.invalidRefreshToken`. It writes a `TOKEN_REFRESH_FAILURE` audit row with
`reason: 'concurrent_rotation'`. The throw rolls the replacement back.

Without that condition, the two racers read the row as unrevoked under READ COMMITTED, and each one
committed a live successor.

The loser gets a plain 401 and not a session purge, because a benign double refresh from two tabs
must not log the user out everywhere.

**Absolute session lifetime.** A rotation keeps the `session_id` of the row it replaces and writes a
new `expires_at`, thus `JWT_REFRESH_EXPIRATION` alone never ends a device that refreshes ahead of
expiry. Each row therefore carries `session_started_at`, the moment the session began, and the
rotation copies that value over unchanged.

`refreshTokens()` refuses a session whose age is at or past `SESSION_ABSOLUTE_MAX_MS`, which is
2592000000 ms (30 days) by default. The answer is 401 with `errors.auth.sessionExpired`, and the
audit row carries `reason: 'session_absolute_lifetime_exceeded'`. `endSessions` then removes
every row of that session, the revoked ancestors included, thus a later replay of the same cookie is
an unknown token and not a reuse signal.

The check sits **before** the `JWT_MIN_IAT` branch, and the two sit **before** the reuse detector. A
session past one of these limits is over, so a replay of its revoked token gives nothing to a thief.
Such a replay ends that session only, and the sessions that the user started later continue. Its
audit row also carries `replayed: true`. The value `0` disables the cap. A non-zero value
below `JWT_REFRESH_EXPIRATION * 1000` aborts the boot, because it would end a session sooner than the
refresh window promises.

The `JWT_MIN_IAT` branch ends the session the same way. A refresh token created before that value
answers 401 with `errors.auth.sessionInvalidated`, and `endSessions` removes the session. A
second presentation of the same cookie is therefore an unknown token, and it does not purge the
sessions that the user started after the key rotation.

The refusal of a deactivated account (401, `errors.auth.userDeactivated`) also removes the session
with `endSessions`. A deactivation deletes the refresh tokens, so this branch sees a row only
when that revocation failed. A replay is then an unknown token, and it does not purge the other
sessions of the account.

The column is real and not derived. `MIN(created_at)` of a session looks sufficient, because a
rotation revokes an ancestor instead of deleting it, but `removeExpiredTokens` deletes each row,
revoked or not, once it is past its own expiry. The oldest row of a long session is therefore gone well
before a 30-day cap would read it.

**Reuse detection** follows the OAuth 2.0 BCP and RFC 6819. It applies to a session inside the two
limits above. When `refreshTokens()` sees a token where
`revoked === true && !isExpired()`, the server deletes each refresh token of the user and stamps
`User.tokenRevokedAt`. That also invalidates the live access tokens. The server writes a
`TOKEN_REUSE_DETECTED` audit row and increases
`auth_events_total{event="token_reuse_detected"}`.

A **lost rotation response** is the one exception. A double reload, a closed tab, a sleeping laptop
or a network drop can stop the rotation response before the browser stores the new cookie, and the
next load presents the old one, possibly a day later.
`RefreshTokenService.findLostResponseSuccessor` reads the replay as a lost response when the
presented row has exactly one newer row in its session and that row is not revoked, that is, the
successor was never used. The age of the successor does not matter: until it is used, the browser
cannot hold it. The ordering and the age run in SQL, because `created_at` holds microseconds and a
JS `Date` holds milliseconds. The server then deletes that one session, answers 401
`errors.auth.invalidRefreshToken`, issues no token, writes `TOKEN_REFRESH_FAILURE` and does not
stamp `tokenRevokedAt`. The row's `details` hold `reason: 'lost_response_replay'`, `sessionId`,
`replayAgeMs` (the time since the rotation) and `sameIp` (whether the replay comes from the address
that sent the lost rotation; `null` when either address is unknown). A thief who replays a stolen
token before the owner uses its successor gets no token either and ends the session of the owner;
that event is recorded as a refresh failure, not as reuse, and a `sameIp: false` with a long
`replayAgeMs` is the shape to look at. The `TOKEN_REUSE_DETECTED` row carries `tokenId` and
`sessionId` in `details`.

A token that is revoked and expired falls through to the standard 401. That is the natural cleanup
window.

**OAuth accounts.** The user manages the linked providers. A link and an unlink both demand a
step-up first, and an unlink also has a safety check.

The row an unlink deletes is a sign-in credential that no password reset removes, so the route
runs `AuthService.assertStepUpForUser` with the operation `oauth_unlink` before it deletes
anything. The password or a code from the authenticator rides in the body of the `DELETE`; an
account with neither presents a `reauth_proof` minted for that operation instead. The provider name is
validated first, so a typo costs no factor. The route clears the proof cookie once the provider is
removed, as every consumer of a proof does.

The check and the delete run in one transaction that holds a `FOR UPDATE` lock on the user row
(`OAuthAccountService.unlinkProvider`). Thus two concurrent unlink requests cannot both see "one
other provider remains". Without the lock, they leave an account with no password and no way to
authenticate. The loser gets a 409.

An unlink of a provider that is not linked returns 404 (`errors.auth.oauthProviderNotLinked`) and
writes no audit row.

An account holds one identity of each provider, because the routes address a provider by its name.
A link of a second identity of a linked provider gets 409 (`errors.auth.oauthProviderAlreadyLinked`)
and the callback redirects with `oauth_error=link_failed`. The unique `(user_id, provider)`
constraint on `oauth_accounts` enforces this for concurrent links too.

**A credential change tells the owner.** An audit row is read by an operator during an investigation.
A message is read by the owner in minutes, and that is what turns a silent takeover into a reported
one. A password change mails the account address from `ProfileService.update` (self-service),
`UserAdminService.update` (administrator) and `AuthService.resetPassword` (a completed reset). A
provider change mails it from `OAuthService.linkOAuthToUser` and `OAuthFlowService.unlink`. When a
password or email change removes the linked providers, `AuthService` mails it for each one. The other
changes that mail the owner are an email change, a two-factor change and a change of the country of
residence. The full set of the messages is in [Email](email.md). Each send
is fire-and-forget with a logged `.catch`, thus a mail outage never turns a password change into a
500.

The address always comes from the account row, never from the request. `unlinkProvider` returns the
address and the locale that it read under the row lock, and `OAuthFlowService.unlink` sends after that
transaction commits. Thus a rejected unlink sends no message.

The notices carry no action link. The recipient can be the victim of the change, and a clickable
control in a message that reaches a mailbox of the attacker is a new credential-bearing surface. The
body names the change, the UTC time and the IP address, and it says to reset the password and to
review the connected accounts. The message of an email change goes to the old address. It names the
new address and says to contact support. OWASP ASVS 5.0 requirement 6.3.7 asks for this notification.

The owner also gets a stored notice behind the bell for each change that sends such a message.
`AccountSecurityChangedEvent` carries it to the notifications module
([Notifications](../features/notifications.md)).

`mock-server/` prints these mails to stdout beside the audit calls that it already makes.
The mock has no link path to mirror, because both provider halves answer 501.

**Automatic linking is disabled.** When a local account already exists for the email address that
OAuth asserts, or another account has that address as its `pendingEmail`, the callback throws
`OAuthAuthenticationFailedException(email_already_registered)`. A unique violation on the user insert gives the same
refusal. It redirects to `/login?oauth_error=email_already_registered`. The user must log in with their password and then link
the provider with `POST /auth/oauth/link-init`, which asks for their password first: a linked
provider signs the account in and outlives every session. An account recovery (a password reset, or an
administrator who sets a new password or address) removes every linked provider.

**A linked account signs in without an email.** `findUserForOAuth` finds a returning user by the
provider and the `providerId`, and it does not read the address there. Facebook and VK send no address
when the person declines the email permission. Only the creation of an account needs the address: without
one, the service throws `OAuthAuthenticationFailedException(no_email)` before any write, and the callback
redirects to `/login?oauth_error=no_email`. An address that the mailer refuses (`hasUnmailableCharacter`) gets the
same refusal.

**A new identity creates no account at the callback.** The country of residence decides which
deployment may keep the data, so the callback signs the provider profile into the single-use
`oauth_signup` cookie (10 minutes), and `POST /auth/oauth/exchange` answers `{ residenceRequired: true }`.
`POST /auth/oauth/signup` checks the region of the declared country as the registration does, then
`createOAuthUser` creates the user, the link and the role in one transaction and the route signs the
account in.

A new user that OAuth makes takes the `email_verified` flag of the provider. Google gives
`profile.emails[0].verified`. Facebook and VK always give `false`: the account-level `verified` flag of
Facebook does not show that the person owns the mailbox. An account whose flag is false gets no
session from a provider: `OAuthService.loginWithOAuth` refuses it with `email_not_verified`, and
`POST /auth/oauth/signup` answers `errors.auth.emailNotVerified` after it creates the account and
sends the mail.

**An OAuth callback failure redirects, and does not answer 401.** Passport rejects a callback inside
the guard. Three examples are a denied consent screen, a missing or expired state cookie, and a
failed code exchange. Thus the handler that redirects back to the client never runs.

`createOAuthProviderGuard` overrides `handleRequest`. It raises
`OAuthAuthenticationFailedException` instead of `UnauthorizedException`. The controller-scoped
`OAuthAuthenticationExceptionFilter` answers with `302 CLIENT_URL/login?oauth_error=auth_failed`. The
browser is in the middle of a navigation here, and it is not calling an API. The filter also writes
the audit row of the failure through `OAuthFailureAudit`, the class that the callback handler uses:
`STEP_UP_FAILURE` or `OAUTH_LINK_FAILURE` for an intent that this flow claimed, with the account of
the intent when it verifies and with no actor when it does not (an expired intent), else
`USER_LOGIN_FAILURE` with no actor.

The guard selects the two halves of that redirect from a fixed set, and never from the request. The
query `?error=access_denied`, which is how each provider reports a declined consent screen, becomes
`oauth_error=oauth_cancelled`, which the login page shows with its own message. An `oauth_link`
intent that this flow claimed makes the target `/profile` instead of `/login`. Thus a link attempt that started on the profile page ends there. The
filter also clears that cookie, because the attempt is over. An intent that another flow claimed, or
that no flow claimed, leaves the failure a plain sign-in, and the cookie stays for its own flow. The
guard, the filter, the callback and the audit read the intents through one method,
`AuthCookies.claimedIntents`, and the guard, the callback and the audit select the flow from them
through one function, `claimedFlow`, so the redirect, the handler, the error key and the audit row
cannot disagree. The callback logs a refusal at warn and a fault at error with its stack, as the
global exception filter does (`logCallbackFailure`).

A claimed `oauth_reauth` intent of a step-up selects the same target, and the key `reauth_failed`,
which is the message the profile page holds for a change that did not happen. The guard reads that
intent first, as the callback does, so a flow that claimed both intents is a step-up. The filter
clears only the claimed intents. Without this the browser went to `/login`, where the client guest guard
sends an authenticated user to `/profile` and drops the query string, so the user saw no message.

**The link intent belongs to one authorization flow.** `CookieStateStore.store` ties an unclaimed
intent to the one-time state it mints, and rewrites the cookie as `b:<state>:<token>`. The callback
takes the link branch only when that bound state equals the state the callback presents, compared
with the same timing-safe helper the store uses. An intent that a different flow claimed, and an
intent that no flow claimed, are both a plain sign-in. An intent that an earlier flow already claimed
is never rebound: handing it to the flow that runs now is the same defect in a new place. A
mismatched intent is left in place rather than cleared, because its own flow may still finish.

The marker and the separator are both `:`, which appears neither in a hex state nor in a JWT. The
intent is not carried inside the `oauth_state_<provider>` cookie, whose separators are `.` and `-`,
and a JWT holds both. The binding runs inside `store` and adds no parameter, because
`passport-oauth2` dispatches on `store.length` and `verify.length`: `store` takes the five
arguments of the PKCE form, and `verify` takes four.

**The link intent also ends with the session.** `POST /auth/logout` clears the `oauth_link` cookie,
and so does a self-service password change, which revokes the sessions for the same reason. The
refresh-token clear removes only the refresh cookie, so each handler clears the intent by name. `linkOAuthToUser` also refuses a link token whose
`iat` is earlier than `User.tokenRevokedAt`, which is the comparison the JWT strategy makes. That leg
holds when the cookie reaches the callback from a different tab or a different device, and it fires
only on the paths that still write that column: a password change, a password reset, an administrator
action and the reuse detector. The per-device logout writes none, so there the cookie clear plus the
300 second expiry are the bound. A link token with no `iat` links nothing.

The two session legs do not fire when the session does not end, which is why the flow binding above
exists. Without all three, an abandoned link attempt attaches the next provider identity in that
browser to the account that started it.

**The callback page belongs to one tab.** The callback page finishes only a round trip that this browser tab started with a click on a provider button. A provider that already
has consent returns with no screen, so without this rule any page could send a browser through the
provider and sign its owner in with no action from them.

A provider proves one credential. An account that carries a second factor is therefore not signed
in by the round trip: the callback page asks for a code, exactly as the login card does after a
correct password, and no session exists until the code is accepted. The application never reads
`amr` or `acr` from a provider, so it cannot know whether a second factor was presented there.

A provider that nobody configured still returns 404. The validated `CLIENT_URL` value comes from one
provider (`server/src/modules/auth/providers/client-url.provider.ts`), which the controller and the filter share.

**The OAuth state is scoped for each provider and for each flow in progress.** `CookieStateStore`
writes an `oauth_state_<provider>` cookie. The cookie is `httpOnly`, uses `sameSite: 'lax'` and the
path `/`. Its value is a list of a maximum of 5 `<state>-<expiresAt>-<verifier>`
entries. The verifier is base64url and can contain `-`, so it is the last field and is read as the
remainder of the entry.

**All three strategies use PKCE (`pkce: true`, method `S256`).** `passport-oauth2` makes a verifier
for each flow and hands it to `store`, which keeps it beside the state. `verify` reports the verifier
of the matched entry in place of `true`, and `passport-oauth2` sends it as `code_verifier`. Thus a
code that was stolen from one flow cannot be exchanged through the flow of another browser: the state
check passes there, and the verifier does not match the challenge. An entry with no verifier makes
the exchange send none, because the flow that wrote it sent no challenge. The published typings of
`passport-oauth2` allow a boolean only for that report, so `verify` casts its callback once.

Thus two flows can run together. Two providers use two different cookies, and two tabs of one
provider each hold their own entry.

A state is single-use, and a successful verify consumes it. Each entry expires 5 minutes after the
server issued it, and a later flow that refreshes the `maxAge` of the cookie does not change that.

A callback whose state matches nothing leaves the other entries as they are. Thus it cannot cancel a
flow that it does not own.

A flow that starts on a request with no response object fails there. It does not make a state that
nothing persisted.

**Token cleanup.** A daily cron job at 00:00 UTC removes the expired tokens, revoked or not.

**Account lockout.** 5 failed logins lock the account for 15 minutes, and the answer is HTTP 423 with
`lockedUntil`, `retryAfter` and the standard `Retry-After` header. An open lock answers 423 before
the password is compared, for a correct and a wrong password alike. If the answer depended on the
password, a locked account would still tell a caller which guess was correct. The cost is that a
locked address shows as an account, which the project accepts (see the account enumeration row of
the spec). An attempt takes its slot in the counter before the comparison, so a concurrent burst gets
at most 5 comparisons: an attempt whose slot is above the threshold answers 423 without one. A
correct password clears the counter. A burst that lands after the lock opened does not extend the
window. A password reset clears the lock. The end of the window clears it. An administrator can also unlock the account with a user update.

The lock covers the password path only, and `failed_login_attempts` and `locked_until` count password
guesses alone. The second factor is a gate on both ways in, so a brake that reused those columns
would shut every door at once. The counter on a refused code is therefore separate, and it stays off
the recovery route. See the two-factor section above.

**Email verification.** It is necessary before a login. The token expires in 24 hours, and the user
can request the email again.

An OAuth user becomes verified only when the provider asserts `email_verified=true` for that same
address. Google does this; Facebook and VK never do. The rule applies at the creation of the
account and at each later login. If the provider does not assert it, the server sends a
verification email. The flag then stays false until the user opens the link, and until then the
provider sign-in is refused as the password sign-in is: the callback redirects to
`/login?oauth_error=email_not_verified`, and `POST /auth/oauth/signup` creates the account but
answers 403 `errors.auth.emailNotVerified` with no session.

An administrator email change through `PATCH /api/v1/users/:id` sets `isEmailVerified` to false. It
issues a new hashed token and sends a verification email. It also revokes each session of the target,
through `UserSessionRevocationRequiredEvent`, which the code awaits as it awaits an administrator
password change. A person moves an address to recover an account, thus the access token and the
refresh tokens of the previous holder must die with it. A resubmitted address that does not change
revokes nothing. A deactivation (`isActive` set to false) revokes each session through the same
event. The refresh flow refuses a session that started before `tokenRevokedAt`, thus a later
re-activation does not make the refresh tokens of the previous holder valid again.

A real move also writes a `USER_EMAIL_CHANGE_COMPLETE` audit row with
`details: { oldEmail, newEmail, source: 'admin' }`, because the `USER_UPDATE` row of the same
request records field names only. The server mails the previous address with the new address
masked. This path recovers an account whose old address an attacker can hold. Thus that mailbox
learns of the move, but not the new address.

The server enforces the uniqueness of the address. A conflict answers HTTP 409 with
`errorKey: errors.users.emailExists`.

**Self-service email change.** The flow has two steps and confirms at the new address.

`POST /api/v1/auth/profile/email/initiate` stores a hashed token and the new address on the user row,
with an expiry of 1 hour. It sends a confirmation link to the new address. It also sends a masked
alert with no link to the old address.

`POST /api/v1/auth/profile/email/confirm` applies the change inside a transaction. It checks the
uniqueness again for the race window. It revokes each refresh token, and it notifies the old address.
It refuses an account that is not active, with the same body as an unknown token, thus the answer
reports no account state. This matches the `isActive` gate on `forgotPassword` and `resetPassword`.

The route demands a step-up with the operation `email_change`. An account that holds a password
sends it or a code from its authenticator. An account with OAuth only sends a code when it carries
an authenticator, and presents a `reauth_proof` from a provider round trip when it does not.

The endpoint has a throttle of 3 calls each hour. It is enumeration-safe, because a conflict on a
taken address gives the same response shape.

The server clears the `pendingEmail*` fields that are in progress on a `resetPassword` call, on an
administrator email change, on a deactivation (`isActive` set to false), on a soft delete, and on
`UserDeletedEvent`. A re-activation does not restore a cancelled change. The user starts a new one.
The same writes also clear `passwordResetToken` and `passwordResetExpiresAt`, and so does the
self-service confirmation. Thus a reset link mailed to the previous address, or before a deactivation
or a delete, does not take the account. `resetPassword` keys its write on the token hash, thus a
concurrent password change that clears the token wins, and the reset answers 422.

The writers of a proof are keyed on the state that they read, so a change that commits between the
read and the write wins over them. `forgotPassword` and `resendVerificationEmail` write the token
keyed on the address they mail it to, and mail nothing when an administrator moved it. The
initiation writes the pending change keyed on the address and the credential that its step-up read,
and answers 401 `errors.auth.tokenRevoked` after a reset in between. The cleanup of an expired
confirmation is keyed on its token, so a newer change that the owner started stays.

A partial unique index on `LOWER(pending_email)`, plus the dual-email checks in `register`,
`users.create`, `users.update` and the OAuth sign-up, keep the set of `{email}` and `{pendingEmail}` globally unique
under a concurrent write.

On the client, one Save action carries the whole form. If the user confirms an address change, the
client sends the initiate request and the `PATCH /api/v1/auth/profile` request in sequence. The
initiate request goes first, because a password update makes a new hash of the credential that the
initiate request verifies.

`mock-server/` mirrors the new endpoints. It uses the same response shapes and the same
enumeration-safe behavior.

**Password reset.** The forgot-password and reset-password flow uses a token that expires in 30
minutes. The reset invalidates each session, clears the lockout, and sets `isEmailVerified = true`.
The server mails the token only to `user.email`. The same transaction clears the `pendingEmail*`
fields, thus a reset cannot confirm a change to another address that is in progress. The redemption
of the token proves control of the mailbox. Thus an account that OAuth created recovers in one step,
and the server does not answer 403.

**CAPTCHA soft trigger.** `CaptchaRequiredGuard` gates `/register`, `/forgot-password` and
`/resend-verification` with the challenge of the provider that `CAPTCHA_PROVIDER` selects (Cloudflare
Turnstile is the only one). These are the three unauthenticated routes that mail an address that the
caller names. The challenge activates only when `X-RateLimit-Remaining` is 1 or less for the IP of
the caller. Thus a legitimate user usually does not see it. `CaptchaService` holds one
`CaptchaVerifier` (`TurnstileVerifier`), or none.

The CAPTCHA is **disabled by default**, because `CAPTCHA_PROVIDER` is empty. To activate
it in production you need a free Cloudflare account. The full steps are in
[Enabling CAPTCHA in production](../operations/captcha.md).

The client reads the public site key from `GET /api/v1/auth/captcha-config`. It loads the Turnstile
script only when the script is necessary.

The server bounds each `siteverify` call at 2.5 s, and it fails closed. Thus a Cloudflare endpoint
that does not answer refuses the caller quickly, and it does not hold a request handler open.

The log level shows who must act. A token that Cloudflare refuses is a warning. A wrong secret key,
an outage or an answer with an unknown code is an error, and it raises the alert on background errors.

The test keys (`1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`) operate for
local development and for CI. They are **public and give no protection in production**.
