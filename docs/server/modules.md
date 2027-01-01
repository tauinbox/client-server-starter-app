# Server modules

This page gives the detail of each directory of `server/src/modules/`. The module tree is in [`server/README.md`, "Module Structure"](https://github.com/tauinbox/client-server-starter-app/blob/master/server/README.md#module-structure).

## common

`server/src/common/dtos/` holds the cursor pagination DTOs. Each list endpoint uses them.

`server/src/common/utils/` holds the shared utilities. They are `escapeLikePattern`, `hashToken`,
`withTransaction`, `extractAuditContext`, the cursor encoder and decoder, and
`applyKeysetPagination`. It also holds `issue-mailed-token.util.ts`, `cache-version-counter.ts`,
`failed-attempt-counter.ts`, `single-use-token-ledger.ts`, `redis-client.ts` and
`money-column.transformer.ts`.

`issue-mailed-token.util.ts` issues every one-time token that is sent by mail: email verification,
password reset and email change. The token is 32 random bytes. The database keeps only its hash.

`redis-client.ts` gives the raw Redis client behind the cache, or null for the in-memory fallback.
The version counter, the attempt counter and the single-use ledger use it. It also holds the
warning that these classes write when Redis fails. The warning is written once in 30 seconds.
`redisClientOf` opens the lazy connection of the cache adapter before it gives the client. After a
failed connect it gives the closed client for 5 s. Thus a raw command fails at once, and the caller
uses its fallback.

`single-use-token-ledger.ts` records that a short-lived bearer credential was spent, so a second
presentation of the same value is refused. With Redis the claim is one conditional write,
`SET NX PX`, whose reply says whether this caller won the key. Thus two simultaneous presentations
cannot both proceed. The raw Redis client is used for the same reason the version counter uses it:
Keyv gives no conditional write. Without Redis one process owns the ledger, and the claims in flight
are also reserved synchronously, because the read and the write are two awaits. A ledger that cannot
record the claim fails closed: the claim is refused. A full Redis under `noeviction` refuses writes,
and accepting the claim then would reopen every spent value. The optional `onSpent` callback runs only
for a value that was already spent, so the exchange can audit a second use of its cookie.
There are three consumers. `POST /auth/oauth/exchange` claims the `jti` of the `oauth_data` cookie,
and `POST /auth/oauth/signup` the `jti` of the `oauth_signup` cookie under `oauth-signup:spent:`,
after the region check of the country, so a refused country leaves the cookie unspent.
`AuthService.isValidReauthProof` claims the `jti` of a `reauth_proof` under the prefix
`reauth-proof:spent:`, so one provider round trip authorises one sensitive change. That claim runs
after every other check on the proof, thus a proof offered for the wrong operation is refused and
stays unspent. A proof that carries no `jti` cannot be recorded, thus it is refused.

`server/src/common/validators/` holds `is-safe-mongo-query` and `permission-condition-shape`. It also holds
`property-is-defined.ts` and `is-mail-address.ts`, the check of every address field.

`property-is-defined.ts` supplies the `@ValidateIf` condition. That condition replaces
`@IsOptional()` on an optional field whose consumer reads the value instead of a default. Three
examples of such a consumer are a NOT NULL column, a bounds check and a provider call. Thus an
explicit `null` is a 422 and the server does not pass it on. A DTO that `PartialType` builds passes
`{ skipNullProperties: false }` for the same reason.

## core

`config/` uses `@nestjs/config` and loads `.env`. `config-validation.schema.ts` holds the Joi
validation for the bootstrap. It coerces the types and applies the defaults. A malformed variable, or
a missing necessary variable, stops the startup. Each default is a named constant, and a reader of a
variable has no fallback of its own: it calls `getOrThrow()`. The server ESLint refuses a literal
default in the schema and a `get('KEY') ??`, `get('KEY') ||` or `get('KEY', fallback)` in
`src/`. `ConfigModule` has no `load` factory: each value comes from the environment.

`cache/` uses `@nestjs/cache-manager`. `redis-cache.store.ts` registers the `@keyv/redis` adapter
under the `stores` option, which is plural. The provider factory ignores a singular `store` option
silently, and the cache then degrades to an in-memory cache in each process.

The cache falls back to memory when `REDIS_URL` is empty. That store has no size limit, because a
full store removes its oldest entry, and a removed claim makes a spent token valid again.

A connection timeout of 1 s stops an unreachable Redis from holding a request, and the server then
serves the data with no cache.

`database/` holds the TypeORM and PostgreSQL configuration.

`filters/` holds `GlobalExceptionFilter`. It gives a standard error response and maps a DB error.

`server/src/modules/core/interceptors/response-serializer.provider.ts` holds `RESPONSE_SERIALIZER`, a global
`ClassSerializerInterceptor`. It removes the `@Exclude()` fields and applies the
`@SerializeOptions` groups of the controller on each route, and on each SSE event. A controller does
not register its own serializer. A test that mounts a controller without `CoreModule` adds
`RESPONSE_SERIALIZER` to its providers.

`logger-options.ts` holds `buildLoggerOptions(ENVIRONMENT)`, the `nestjs-pino` configuration. The
Nest `Logger` gives each argument after the message to pino as a printf value, and pino drops a
value with no placeholder. Thus `logger.error('msg', err)` wrote no cause and no stack. A
`hooks.logMethod` hook moves the first `Error` after the message into the `err` field. On a line at
the `error` or `fatal` level, the hook also sends that `Error` to the error tracking sink. A line at those
levels with no `Error` goes to the sink with its message and `error: null`.

The `err` serializer writes an allowlist only: `type`, `message`, `stack` and `code`. It masks each
email address in `message` and `stack` with `maskEmail`. The default serializer copies each
enumerable field of the error, and these fields carry secrets and PII: `QueryFailedError.parameters`,
the axios request `config` (the YooKassa SDK puts the shop secret key in `config.auth`), and an SMTP
reply that quotes the recipient. Add a field to the allowlist only after you make sure that it
cannot carry PII or a secret. The allowlist keeps `message`, thus a third-party error message can
still carry PII that is not an email address.

The `req` serializer also writes an allowlist only: `id`, `method`, `url`, `remoteAddress`, and the
`user-agent`, `x-request-id` and `content-type` headers. `nestjs-pino` binds the request to each line
that code writes inside it, and the default serializer copies each header and the query. Thus
each 4xx warning wrote the Bearer token and the refresh cookie, and the OAuth callback lines wrote
the `code` and `state` values. The `url` goes through `redactSensitiveQuery`, and so does each
URL in a log message (`GlobalExceptionFilter`, `RequestLoggingMiddleware` and the two IP guards). The log keeps no
`query`, no `params` and no `x-forwarded-for`. The client IP of a security event stays in
`audit_logs`. Add a header to the allowlist only after you make sure that it cannot carry a secret.

`autoLogging` is off, because `RequestLoggingMiddleware` writes the request lines. Outside
production the output goes through `pino-pretty`, in color and on one line. Production writes raw
JSON.

`CoreModule.configure` applies five middleware to every route, in this order:
`RequestIdMiddleware`, `RequestLoggingMiddleware`, `HttpMetricsMiddleware`, `NoStoreMiddleware`
and `OriginGuardMiddleware`. `NoStoreMiddleware` sets `Cache-Control: no-store` before the handler,
so a refusal also carries it. The SSE stream replaces the value in `writeHead`. A route with
another policy uses `@Header`.

`OriginGuardMiddleware` is active only when the region of the pool has an `apiSubdomain`
([MR-16](../design/architecture.md#mr-16)). The allowed origin is `RegionService.requiredOrigin`,
the origin of `CLIENT_URL`. A pool with an API host of its own and no `CLIENT_URL` refuses to
start. A request other than GET, HEAD or OPTIONS with another `Origin`, `null` included, gets a 403
with no error key. A request with no `Origin` passes only when it has no `Cookie` header, as a
provider webhook does.

`region/` holds `RegionModule`, with `RegionService` (the `DATA_REGION` of the pool, validated at
boot). `region-registry/` holds `RegionRegistryModule` (the public status of each region in the
settings) and `RegionRegistryApiModule` (`GET /api/v1/config/region` and the admin route; a module
of its own, because `AuthModule` imports the registry). `RegionRegistryService.assertServesCountry`
refuses a registration whose declared country of residence belongs to another region, before any
other check of `POST /auth/register`: `errors.auth.residenceOtherRegion` while that region is
public, else `errors.auth.residenceRegionNotServed`. `POST /auth/oauth/signup` and both residence routes call it
first too. `POST /auth/profile/residence` is the first declaration of an account with no country
(an account from before the column, or one that an administrator created) and needs no step-up,
because it grants nothing. `PATCH /auth/profile/residence` changes a declared country: it needs
`update:Profile` and a step-up with the operation `residence_change`, and it mails a notice to the
owner. `UsersService.declareResidence` keys both writes on the country that the caller read, so a
concurrent write loses with a 409 and overwrites nothing.

`settings-change-log/` holds `SettingsChangeLogModule`. `CaslModule` imports and re-exports it.
`FeatureFlagsModule` and `RegionRegistryModule` import it too. The triggers of the migration `add-settings-change-log` write one
entry for each change of a table of `SETTINGS_TABLES`. An entry holds the version, the table, the
operation and the key of the row. An update that changes nothing, or only `updated_at` or
`last_synced_at`, writes no entry. `settings_change_epoch` holds the epoch and the heartbeat of the
primary. `settings_change_applied` holds the applied version of the pool.

`SettingsHeartbeatService.beat` writes `heartbeat_at` every 10 s, once for each pool, on the home
pool only ([MR-D16](../design/architecture.md#mr-d16)). `SettingsChangeLogService.poll` runs every
5 s and skips when another node applies. `removeOldEntries` runs each day and deletes the entries
older than 7 days. It runs only on the home pool (`RegionService.writesSettings`,
[MR-22](../design/architecture.md#mr-22)).

Each applied batch emits `SettingsChangedEvent`. The listeners are `RbacSettingsChangedListener`,
`FeatureFlagChangedListener`, `CatalogChangedListener` of the entitlements and
`NotificationsListener`. The RBAC listener updates the holder lists, the subject map and the
membership rows of a deleted role. A first apply, a new epoch, or entries that the retention
deleted drop every settings cache: this is a rebase.

`health/` holds `HealthModule`, with `GET /api/health/live` and `GET /api/health/ready`. The
readiness check pings the pool of each data source (`database`, `settingsDatabase`). It also sends a Redis PING when `REDIS_URL` has a value.

A dead Redis fails the readiness check, with a timeout of 2 s. A full Redis still answers PING, so
the check also reads `INFO memory` and exports `used_memory / maxmemory` as
`redis_memory_used_ratio`; Grafana alerts above 0.8. Production Redis runs with `maxmemory` and
`noeviction`, so at the cap it refuses writes: the single-use ledgers and the attempt counters
refuse, the throttler keeps a block that Redis holds and counts new hits in the memory of the
instance (`MemoryThrottlerStorage`) with a warning (an unreachable Redis gets one retry, so a
request does not wait for the reconnects), a cache invalidation whose `INCR` is refused
deletes the cached entries of the current version (a full Redis accepts a `DEL`), and a job schedule that cannot be
written at boot is logged and the boot goes on. The queue processors extend `LoggedWorkerHost`,
which logs a failed worker loop once in 30 seconds instead of the raw stderr dump of BullMQ.
During a rolling deploy a worker of the old build gives back a mail or webhook job that carries a
newer `format` number: the job goes back to delayed and spends no attempt. An SMTP failure degrades to a generic
warning. The server logs the raw SMTP error
and never returns it from the public endpoint.

The server keeps the SMTP verify result for 5 minutes behind an in-flight guard. Thus a probe does
not authenticate against the provider again at each request. A verify that does not finish in 3 s
counts as a failure, so an SMTP host that cannot be reached does not hold the probe.

Each result also goes to the `dependency_up` gauge. That gauge is what makes a degraded dependency
alertable while readiness reports it as up.

The cache also holds a single successful verify for 5 minutes. A provider that rejects almost all
logins can accept one, thus the gauge shows a 5-minute plateau of `1` that is not a recovery. The
alert rule reads the minimum of a 15-minute window for that reason. Refer to
[Alerting](../operations/alerting.md).

`metrics/` holds `MetricsModule`, which is `@Global`. It supplies the Prometheus metrics through
`@willsoto/nestjs-prometheus`.

`GET /metrics` is outside the `/api` prefix. `InternalNetworkGuard` gates it: the server answers only
a request whose `req.ip` is a loopback, private or unique-local address, and it answers 403 to each
other source.

The metrics are `http_requests_total`, `http_request_duration_seconds`, `auth_events_total`,
`rbac_permission_denied_total{action,subject,level}`, `mail_queue_jobs{state}`,
`mail_jobs_processed_total{outcome}`, `db_pool_connections{pool,state}`,
`settings_heartbeat_age_seconds`, `billing_catalog_change_age_seconds`,
`billing_catalog_watch_age_seconds`,
`cache_requests_total{cache,outcome}`,
`password_breach_lookups_total{outcome}`, `audit_write_failures_total{action}` and
`dependency_up{dependency}`. `CoreModule` applies `HttpMetricsMiddleware` to every route. Its `route` label is
the route template that Express matched (`/api/v1/users/:id`), never the raw path, so no label holds
a value that the caller sent. `server/test/metric-labels-no-personal-data.e2e-spec.ts` refuses a label that
holds a user id, an email or an IP address.

`MetricsService` starts each series of a closed label set at 0 in its constructor.
`ResourceSyncService` calls `startPermissionDenials` with the `@RegisterResource` pairs.
`NotificationsService` replaces the count function of `SSE_CONNECTIONS_REF`. `MailProcessor` connects
`MAIL_QUEUE_REF` to the job counts of its queue. With no queue (no `REDIS_URL`), that reference
gives no value.

`password_breach_lookups_total{outcome="unavailable"}` needs an alert. The breached-password check
fails open, so a blocklist that stops answering is silent in every other signal: registrations keep
succeeding and no error rate moves. That counter is the only place the gap shows.

`audit_write_failures_total{action}` counts the audit rows that a fire-and-forget write lost (a
self-service action, a refusal, a billing administrator route). The action took effect without
its row. Each `AuditAction` value starts at 0, and the Grafana rule "Audit rows lost" alerts on any
increase in 15 minutes. A shutdown waits for the open fire-and-forget writes and the runs of the
scheduled jobs, for at most 5 s in all (`ShutdownWaitService` of `server/src/modules/core/shutdown-wait.service.ts`),
and logs at error the count of tasks that did not end, because the counter stops with the process.

`schedule/` uses `@nestjs/schedule` for the cron jobs. Each node of a pool fires each cron job, and
`runOncePerPool` (`server/src/common/utils/pool-lock.util.ts`) lets one node run it: the node that gets the
Postgres advisory lock of the job runs it, and the others skip that fire. Each `@Cron` and
`@Interval` method runs its body through `ShutdownWaitService.run`, so a shutdown waits for a run
that started, and a fire after the shutdown starts does not run. Nest closes the data sources after
that wait; the Redis bus publisher closes then too, so a push of the run still reaches the other
nodes.

`ShutdownWaitService` has three entry points. `run(job)` wraps each scheduled job. `track(work)`
holds the work that no request awaits, and the close of each SSE response. Such work is an audit
row, a mail or the work of an event listener. The server ESLint refuses a listener class with no `track` call, unless
its handlers run under `emitAsync()`. `stopping$` emits once
when the shutdown starts, and a late subscriber also gets the value. Each SSE stream completes on
it. `beforeApplicationShutdown` emits `stopping$` first, then waits for all open work. The wait
has a limit of `SHUTDOWN_WAIT_MS` (5 s), which is less than the Docker stop grace of 10 s.

`HttpDrainService` (`server/src/modules/core/http-drain.service.ts`) closes the HTTP server on
`stopping$` and tracks the close. Thus the server refuses new connections at the start of the
shutdown. The wait also holds the requests that still run and the work that they start.

**Events between modules.** `EventEmitterModule` gives `EventEmitter2` to each module. A side
effect that crosses a module boundary uses an event, not `forwardRef`. `UsersController` emits
`UserDeletedEvent`, `UserCreatedEvent` and `UserRestoredEvent`. `UserAdminService` emits
`UserUpdatedEvent`.
`AuthService.register` and `OAuthService` also emit `UserCreatedEvent` for a new account.
`AuthService.confirmEmailChange`, the residence write of `AuthService`, `PATCH /auth/profile` (a
changed name) and `RolesController` also emit `UserUpdatedEvent`. `NotificationsListener` and `BillingUserDeletedListener` consume these
events. The caller emits them with `emit()` and does not wait, because their effects are
best-effort. A shutdown waits for the listeners that already started.

The two session-revocation events are the exception. `UserAdminService` emits
`UserSessionRevocationRequiredEvent` for an administrator password change, an email move, a
deactivation, a second-factor reset and a session revocation. `UsersController` emits it for a soft
delete. `RolesController` emits `UserRoleChangedEvent` for a role assign
and a role removal. Each caller uses `emitAsync()` and waits for the result. Nest ignores a listener
error by default, so a failed revocation needs both `emitAsync` and `suppressErrors: false` to fail
the request.

`RoleService` emits `RoleRenamedEvent` and `RoleDeletedEvent` with `emitAsync()` inside the
transaction of the rename or the delete. The event carries the `EntityManager` of that transaction.
`RoleRulesListener` rewrites the role rules of the flags through that manager, so a failed rewrite
rolls back the role write. The settings change log resets the flag caches, and it applies only
committed rows.

## auth

`controllers/` holds `AuthController`, which includes `GET /permissions`. It also holds
`OAuthController` and `RbacController`.

A controller reads the request, sets the cookies and redirects. The flow behind a route is in a
service, which writes the audit rows, sends the mails and ends the sessions. `ProfileService` edits
the own profile, `OwnSessionsService` ends the own sessions, and `OAuthFlowService` holds the provider
flows. The server ESLint refuses a controller that injects `MailService` or `AuditService`.

`services/` holds `AuthService`, `OAuthService`, `OAuthFlowService`, `ProfileService`, `OwnSessionsService`, `TokenGeneratorService`, `RefreshTokenService`,
`SessionIssuerService`, `SignInCompletionService`, `SessionLimitService`, `OAuthAccountService`,
`TokenCleanupService`, `ResourceService` and `ResourceSyncService`.

`ResourceSyncService` reads every `@RegisterResource` at startup. It starts the
`rbac_permission_denied_total` series of each declared action and subject at 0. It writes the declared `actions`
and `conditionalActions` to `resources.action_names` and `resources.conditional_action_names`,
writes the declared `displayName` only when it creates the row and the declared `description`
when the stored one is empty (an admin edit survives),
creates a missing `actions` row for a declared action, and creates a `permissions` row for each
declared pair only. It never creates an action named `manage` or `all`. The admin narrowing
`allowed_action_names` survives a sync. A second `@RegisterResource` with a `name` that the sync
already read is skipped with an `error` log line, and `npm run check:permissions` fails on it.
The nodes of a pool run the sync one at a time (`runSerializedInPool`): a second node waits for
the first, then runs its own sync, which fills its in-memory resource registry.
The sync orphans no resource: a node of the previous build can still serve it. The last step of a
deploy does (`scripts/orphan-resources.sql`, run by `scripts/cell.sh orphan-resources` with `psql`
in the db container, so no second Node runtime starts beside the server). It sets `is_orphaned` on
each resource outside `RESOURCE_NAMES` (`server/src/modules/auth/constants/resource-names.ts`), the closed list of the
names that `@RegisterResource` accepts. A new controller adds its name there, and a removed one
removes it; the compiler and `npm run check:permissions` refuse a difference.

`server/src/modules/auth/utils/auth-cookies.ts` holds `AuthCookies`, the one owner of the auth cookies: the `Secure`
decision, the refresh cookie (`SameSite=strict`) and its lifetime, and the short-lived cookies
(`SameSite=lax`) that the OAuth flows write: `oauth_data`, the link and re-authentication intents
and the re-authentication proof. The auth controllers, the OAuth provider guard and the OAuth
exception filter use it. It calls `server/src/common/utils/host-cookie.ts`. In the auth module, only the OAuth state store
(`cookie-state-store.ts`) calls `host-cookie.ts` directly, because the strategies construct it
without dependency injection.

`SignInCompletionService.complete` is the last step of each sign-in: the password sign-in, the
second-factor sign-in, `POST /auth/oauth/exchange` and `POST /auth/oauth/signup` (the provider
sign-up, after the country of residence). It ends the session that the browser presents,
issues the new session, writes the `USER_LOGIN_SUCCESS` audit entry and the `login_success` metric,
sets the refresh cookie and removes the refresh token from the body. The OAuth callback creates no
session. It signs only `{ userId, provider }` (or the second-factor challenge) into the `oauth_data`
cookie, because the provider redirect carries no refresh cookie and cannot end the session that the
browser replaces. The exchange loads the account again and refuses a deactivated or deleted account
with the same 401 `INVALID_OAUTH_DATA` that a bad cookie gets.

`SessionIssuerService.issueSession(user, client, presentedToken)` is the single place where a sign-in becomes a session. It
generates the tokens and resolves the allowance. Then `RefreshTokenService.startSession` ends the presented
session, persists the refresh token and prunes the sessions to that allowance, in one transaction. `AuthService.login` delegates to it and holds no session logic, and every sign-in reaches
`AuthService.login` through `SignInCompletionService.complete`. Thus the paths cannot diverge.

Neither path reaches it for an account that carries a second factor. `AuthController.login` answers
`{ mfaRequired, mfaToken, expiresIn }` before it calls `SignInCompletionService.complete`, and `loginWithOAuth`
resolves the account first and returns the same shape. `loginWithOAuth` creates no session on either
branch. The gate is not inside `issueSession` on purpose: `MfaController` reaches that
method through `SignInCompletionService.complete` after the code was verified, so a test there would
refuse the request that satisfies it.

Token rotation intentionally does NOT use that method. A rotation replaces a session instead of an
addition of one, and it runs no prune.

`SessionLimitService.maxSessionsFor(userId)` returns
`EntitlementService.limitFor(userId, 'sessions') ?? MAX_CONCURRENT_SESSIONS`. The concurrent-session
allowance is a plan dimension. Thus the sign-in path of the user cannot trim a paid allowance
silently. The method fails open: it catches a rejection from the resolver and uses the constant,
because a billing outage must never become a login outage.

`strategies/` holds `LocalStrategy`, `JwtStrategy` (which extracts the roles), `GoogleStrategy`,
`FacebookStrategy` and `VkStrategy`.

`guards/` holds `LocalAuthGuard`, `JwtAuthGuard`, and the Google, Facebook and VK OAuth guards. The
`createOAuthProviderGuard` factory makes the three OAuth guards.

`listeners/` holds two listeners. `SessionRevocationListener` reacts to
`UserSessionRevocationRequiredEvent`. It deletes the refresh tokens and stamps `tokenRevokedAt`. It
registers with `suppressErrors:false`, and the caller emits it with `emitAsync`. Thus a failed
revocation fails the request of the caller.

`UserRoleChangedListener` does the revocation after a role change.
`RoleService.assignRoleToUser` and `removeRoleFromUser` drop the permission cache themselves, so a
caller that emits no event gets the drop too. The listener uses the same two halves as
`SessionRevocationListener`: it registers with `suppressErrors:false`, and `RolesController` emits
`UserRoleChangedEvent` with `emitAsync` and awaits it. Thus a failed revocation fails the role
change. `UserRoleChangedListener` is the only handler of that event. The client learns of the
change from the heartbeat check of its stream (`session_invalidated`).

`JwtAuthGuard` is the global `APP_GUARD` of `CoreModule`. Each endpoint needs a valid Bearer token,
unless its handler or controller has `@Public()`. The guard reads the `IS_PUBLIC_KEY` metadata and
lets such a request through. The public endpoints are the sign-in, the registration, the password
reset, the OAuth start and callback, `/metrics` and `/health/*`.

`@Authorize([action, subject])` combines `MfaRequiredGuard`, `PermissionsGuard` and the typed
`@RequirePermissions` tuples. Both decorators need a tuple that is not empty, so a call with no
argument does not compile. An empty check list passes the guard. Through `getAllAndOverride`, it
would also cancel an `@Authorize` of the class. `MfaRequiredGuard` refuses an account that holds a
super role and has no second factor, while `MFA_REQUIRED_FOR_ADMINS` is on.

`PermissionService.getPermissionsForUser` and `getRoleNamesForUser` keep their result for 2
minutes. A `CacheVersionCounter` of the user keys both entries, and `invalidateUserCache`
increments it. Each entry also stores a global version, which `invalidateAll` increments on a
rebase of the settings change log. `findHolderIds` reads the holders of roles on the manager of the
apply. The rows of all roles merge only when the effect, the resource, the action and the
conditions are all equal. Thus two deny roles on one permission both apply.

`entities/` holds `RefreshToken`, `OAuthAccount`, `Resource` and `Action`.

`enums/` holds `OAuthProvider`.

`dto/` holds `LoginDto`, `RegisterDto`, `UpdateProfileDto`, `VerifyEmailDto`, `ForgotPasswordDto` and
`ResetPasswordDto`.

`captcha/` holds `CaptchaModule`, which `AuthModule` re-exports. `CaptchaService` holds the
`CaptchaVerifier` that `CAPTCHA_PROVIDER` selects, or none. `isEnabled()` is true only with a
verifier. `getConfig()` gives the public `CaptchaConfigResponse`. `verify()` lets the request
through with no verifier and refuses an empty token. `CaptchaController` serves
`GET /api/v1/auth/captcha-config`. The client reads it to decide whether it loads the Turnstile
script. `CaptchaRequiredGuard` refuses with a 500 `CAPTCHA_GATE_FAILURE` when the
`X-RateLimit-Remaining` header is missing or is not a finite number.

`breached-password/` holds `BreachedPasswordModule`. It is a module of its own because
`UsersModule` sets passwords too, and an import of `AuthModule` there would close a cycle.
`lookupBreachedPassword()` is a plain function with no Nest dependency, so `seed-admin.ts` applies
the same rule outside the app. The lookup sends the first 5 hex characters of the SHA-1 to the
range endpoint and compares the suffixes locally. It sets `Add-Padding`: a decoy has a count of 0,
so only a count above 0 is a match.

`BreachedPasswordService.assertNotBreached(password, context)` runs the local check first: the
shared `localPasswordRefusal`, with no network. Then it refuses a listed value. It fails open,
unlike `CaptchaService`: an unreachable blocklist accepts the password and increments
`password_breach_lookups_total{outcome="unavailable"}`. The lookup has a timeout of 2.5 s. The four
paths that set a password call it: `AuthService.register`, `AuthService.resetPassword`,
`UsersService.create` and `UsersService.update`. No sign-in path calls it, so an owner of a listed
password can still sign in and replace it.

## audit

`audit.service.ts` holds `AuditService`. It records the security-sensitive actions of `AuditAction` in the `audit_logs`
table. `log()` truncates `actorEmail`, `targetId`, `targetType`, `ipAddress` and `requestId` to
`AUDIT_FIELD_MAX_LENGTH` (255) before the insert. The columns are unbounded `varchar`, and some of
the values reach the row without a DTO: `POST /auth/login` takes no body DTO (`LocalStrategy`
applies the address cap first, and this truncation is the second layer), and `req.ip` is resolved
from a proxy header. The mock `logAudit` applies the same truncation. `newestOfTarget()` reads the
newest rows of one action on one target. The status history of an error issue uses it.

`audit-api.module.ts` holds `AuditApiModule`, the read API of the log: `AuditLogListService`
(`applyList` over `AUDIT_LOG_LIST_QUERY`) and `server/src/modules/audit/controllers/audit-logs-admin.controller.ts`
(`GET /admin/audit-logs`, resource `audit`, `search:AuditLog`). It is a module of its own because
the controller needs `AuthModule` for `@Authorize`, and `AuthModule` writes its rows through the
global `AuditModule`: a separate module keeps both edges one-way. `created_at` is `timestamptz(3)`, the precision of a keyset cursor.

`../../common/utils/audit-context.util.ts` holds `extractAuditContext(req)`. It reads `req.ip` and
`req.requestId`, which is the value `RequestIdMiddleware` validated. It never reads the raw
`x-request-id` header, so the audit row, the response header and the log line always agree.
`extractAuditActor(req)` adds the user id and the email of the session to that context. A
controller and `AuditLogInterceptor` spread this `AuditActor` into each audit row of the signed-in
caller, or pass it to the service that writes the row. Three routes build their own fields with
`extractAuditContext(req)`. The billing terms acceptance and the payment method removal record
only the email and the context, because the user id is the subject. The second-factor reset by
an administrator passes `actor: { id, email }`, the shape of `MfaService.resetByAdmin`.

`audit-cleanup.service.ts` holds `AuditCleanupService`. A nightly cron job deletes an entry that is
older than `AUDIT_LOG_RETENTION_DAYS` days.

`decorators/` holds
`@LogAudit({action,targetType,targetIdParam?,details?})` for declarative audit
logging.

`interceptors/` holds `AuditLogInterceptor`. It is a global `APP_INTERCEPTOR`. It reads the
`@LogAudit` metadata and calls `logFireAndForget` after a success. Only three billing
administrator routes use it: the cancel, the refund and the webhook replay. The usage route does
not, because a replay of an idempotency key is also a success: `MeteringService.consume` writes
the row with `logFireAndForget` only for a new record, not for a replay. An administrator change to a user, a role, a resource or a feature flag
writes its row with `AuditService.log(params, manager)` in the transaction of the change instead.

`entities/` holds the `AuditLog` entity, with `action`, `actorId`, `actorEmail`, `targetId`, `ip`,
`requestId` and `createdAt`.

## error-tracking

`error-tracking.module.ts` holds `ErrorTrackingModule`, a global module that `CoreModule` imports. It keeps
the errors of the pool in the regional tables `error_issues` and `error_events`.

`error-capture.service.ts` holds `ErrorCaptureService`. `GlobalExceptionFilter` and
`OAuthAuthenticationExceptionFilter` call `captureHttp` for each failed request. The service
keeps each event in a buffer. It writes the buffer every 5 seconds, or at 100 events, with one
write at a time. A capture never waits for the database and never throws. A write that reopens a
resolved issue also writes an audit row with no actor. When its module starts,
the service sets the sink of `server/src/modules/core/logged-error-sink.ts`. Then `captureLogged`
gets each Error of a log line at the `error` or `fatal` level, and makes a `server_background`
event of it. A log line and a request capture of one Error make one event, and requests that
share one Error make one event each. A line with no Error makes a `server_background` event with no
stack, grouped by the logger context and the message from `normalizeStateMessage`. That function
also replaces each id that mixes letters and digits, such as the provider id `sub_01h9...`. The lines with no Error of the
`HTTP` request log and of `GlobalExceptionFilter` are skipped, because `captureHttp` already has
that request.

`fatal-error-handlers.ts` holds `installFatalErrorHandlers`, which `main.ts` calls. An unhandled
rejection or an uncaught exception is logged at the `fatal` level. Then the HTTP server closes with
its connections, the buffer is written, and the process exits with code 1.

`http-error-capture.ts` builds the event of a request and skips the noise refusals.
`client-error-capture.ts` builds the event of a browser report with `storedClientReport` and
`clientErrorGroupBy` of `shared/src/utils/error-grouping.ts`, which the mock server uses too.
`captureClient` captures the reports of one request, and keeps one report in ten when the buffer
is half full. `error-fingerprint.ts` builds the fingerprint that groups the events into one issue.

`client-source-maps.service.ts` holds `ClientSourceMapsService`. `captureClient` calls it after
the sampling and before the grouping. It maps each application frame of a report with the hidden
source maps of the client build in `CLIENT_SOURCE_MAPS_DIR`. The mapped frame has the TypeScript
file, line, column and function, and the five source lines around it. A frame with no map stays
as the browser sent it. At the first report the node reads all maps once and keeps them, so the
mapping of a frame does not change with other reports. When the map files are larger than
`SOURCE_MAP_MAX_BYTES` (16 MiB), the node loads no map and logs an error.

`error-tracking-cleanup.service.ts` holds `ErrorTrackingCleanupService`. A nightly cron job deletes
the events that are older than `ERROR_TRACKING_RETENTION_DAYS` days. It keeps the newest 200 events of an
issue, and it deletes an `unresolved` issue with no event left. The design is in
[the observability section of the architecture](../design/architecture.md).

`error-tracking-api.module.ts` holds `ErrorTrackingApiModule`, the admin API of the errors. It is
a module of its own because the controller needs `AuthModule`, and the global `ErrorTrackingModule`
captures the errors of every module. Its second controller, `ErrorTrackingController`, takes the
browser reports at `POST /api/v1/error-tracking/client` (`@OptionalAuth`, a throttle of 10 a minute
for each IP). `ClientErrorBodyGuard` refuses a body over 32 KB with 413. `ErrorTrackingAdminService` lists the
issues and the events with `applyList`. Its `findEventNeighbors` uses the same function to find the
older and the newer event of one event.
It also sets the status of an issue and writes the audit row in the same transaction. Its `summarize`
counts the newest events with `errorIssueDistribution` of `shared/src/utils/error-issue-summary.ts`,
which the mock server uses too. It reads the status history from the audit log.
`server/src/modules/error-tracking/controllers/error-tracking-admin.controller.ts` holds the six
routes of `/admin/error-tracking`.

## mail

`mail.service.ts` sends the email messages for the verification and the password reset.

## roles

`controllers/` holds `RolesController`. It has the CRUD operations, the permission operations and the
user assignment at `/api/v1/roles`.

`services/` holds `RoleService` and `PermissionService`.

`entities/` holds `Role`, `Permission` and `RolePermission`.

`guards/` holds `PermissionsGuard`. It resolves and checks the typed permissions, and an
administrator with a super role bypasses it.

`decorators/` holds `@RequirePermissions([Actions,Subjects])`, the composite
`@Authorize([action,subject])`, and `@RegisterResource`.

`casl/` holds three files. `app-ability.ts` holds `AppAbility`, `Actions`, `Subjects`, the
`PermissionCheck` types, the `SYSTEM_ABILITY` sentinel and the `AbilityOrSystem` union.
`CaslAbilityFactory` builds the `AppAbility` object, and `AuthController` uses it for
`GET /permissions`. `constants.ts` holds the reserved keywords. The build skips such a keyword for an
allow rule and keeps it for a deny rule.

## notifications

`notifications.service.ts` manages a `Map<userId, Map<connectionId, Subject>>` structure. It supplies
`push(userId)`, `pushToAll()` and `pushToAuthorized()`.

`notifications-bus.ts` and `redis-notifications-bus.ts` carry each push to the other server
instances. With `REDIS_URL`, a push goes to the connections of this instance and to a Redis
pub/sub channel, and each other instance delivers it to its own connections. A Redis registry
holds the users that have a stream on each instance, so `pushToAuthorized` checks all of them on
the sending instance and sends only user IDs. One query first keeps the users that hold the grant
of the push (or a super role), so the abilities of the other users are not resolved. Without
`REDIS_URL`, and under Jest,
the bus does nothing.

`RedisNotificationsBus` uses two `ioredis` connections. The channel is `nexus:sse:push:<db>`:
pub/sub ignores the database, so the index keeps two deployments apart. A message carries the ID of
the origin instance, and the sender skips its own message. The registry is the sorted set
`nexus:sse:users` of `<instanceId>:<userId>`, scored by the refresh time. An instance refreshes its
entries every 30 s, and an entry expires after 90 s, so a crashed instance drops out. A Redis error
is logged, and the push still reaches the local connections.

`pushToUsers(userIds, event)` keeps the IDs that have a stream on any instance and sends one push.
With no such ID it sends no push and no bus message. `pushToAuthorized` reads the holders with
`PermissionService.filterGrantHolders`, with no cache: two queries with no join. A failed query
skips the push. The remaining abilities are resolved 50 at a time.

Each write that changes an ability pushes `permissions_updated`. A change that the resource sync
writes at startup, or that the last step of a deploy writes, pushes too. A sync that changes
nothing writes no log entry. No push goes to a user whose sessions end. The heartbeat check sends
`session_invalidated` to that user within one interval (30 s).

`notifications.listener.ts` holds the `@OnEvent()` handlers. They react to `UserDeleted`,
`UserCreated`, `UserUpdated`, `UserRestored`, `RolePermissionsChanged` and `SettingsChanged`,
and each one pushes a message. `SettingsChanged` is a batch of the settings change log
(`server/src/modules/core/settings-change-log/`): a change of a `roles` row sends `user_list_stale` to the clients
that may search users, and a change of `resources`, `permissions` or `actions` sends
`permissions_updated` to every connected user, because a holder of a grant on a resource can be
in any role. `RolePermissionsChanged` comes from the RBAC listener of the same batch, with the
holders of each changed role.

**Settings change log.** Triggers on the 9 settings tables write `settings_change_log` for each
change, whatever wrote it. A settings write of a service takes the log lock first
(`lockSettingsLog`) and, after its commit, waits for `SettingsChangeLogService.applyPending`, so
the request answers after the caches of the pool are dropped. A poll every 5 s applies the
entries of seeders and direct SQL writes. With Redis one node of the pool applies each entry;
with the memory cache each process applies every entry. `docs/design/architecture.md` [section 12.8](../design/architecture.md#section-12-8)
([MR-20](../design/architecture.md#mr-20), [MR-D2](../design/architecture.md#mr-d2)) has the design.

`user-notifications.service.ts` owns the table `user_notifications`: `notify(userId, content)`
stores a notice, pushes `notification_created` and sends the mail through
`MailService.sendUserNotice`; `list`, `unreadCount` and `markRead` filter on the user of the
token. `BillingNoticesListener` in the billing module is its caller (`docs/design/billing-design.md`
[section 25](../design/billing-design.md#section-25)).

`store(userId, content)` does the first two steps of `notify` and sends no mail.
`SecurityNoticesListener` calls it for each `AccountSecurityChangedEvent`. The auth and users
modules emit that event for a change of a credential or a sign-in method. They emit it after the
commit, beside the mail of the change. A failure of the listener goes to the log only, thus a notice never blocks the
change.

`notifications.controller.ts` holds `GET /`, `GET /unread-count`, `POST /:id/read` and
`GET /stream`. For the stream, the `@Sse()` decorator returns
`NotificationsService.openStream()`: the events of the connection, merged with a heartbeat each
30 s. The stream opens with one heartbeat frame, thus the client knows at once that it is live
and can reload the state that it missed while it was not connected. Each heartbeat also checks the session of the stream (`RefreshTokenService.hasLiveSession`).
When the session has ended, the stream sends `session_invalidated` as the last frame and ends.

## feature-flags

`feature-flags.module.ts` registers `TypeOrmModule.forFeature([FeatureFlag, FeatureFlagRule])`. It
registers no middleware.

`entities/` holds `FeatureFlag` and `FeatureFlagRule` with a cascade, plus their entity-contract
files.

`server/src/modules/feature-flags/services/feature-flag.service.ts` holds the CRUD operations. A PATCH with `If-Match` gives a 412 on
an optimistic-lock conflict (RFC 9110 §13.1.1); the controller sends the `ETag` of the version. The key check sits above the version comparison, because the version
goes into the `UPDATE ... WHERE` clause. Thus a request that is stale and duplicate-keyed gives
`errors.featureFlags.keyExists`. `create` and `update` accept an optional `rules` array. When it is
present, the flag row and the full rule set are written in one transaction, so a failed rule write
also rolls back the flag write. The service validates each rule payload after the lookup (the 404 of
`findOne`, or the 409 of a taken key) and before the transaction opens. The shape of a rule is
validated above that point, by the `ValidationPipe` on the `rules` field of `CreateFeatureFlagDto`.
A request without `rules` keeps the stored rules.

`server/src/modules/feature-flags/services/feature-flag-resolver.service.ts` does the evaluation. It caches the flag list only, not a
result for each user. A flag change increments the version of the list. A load that started before
the change writes its rows under the old version, and no reader reads that version again.

The resolver keeps the whole flag list under `featureflags:all:v<n>` for 300 s. `<n>` is the
`CacheVersionCounter` `featureflags:version`, and `invalidateAll()` increments it. `loadAllFlags()`
reads the version first, then the key of that version. Concurrent misses of one version share one
database load. `isEnabledForUserId(userId, key)` evaluates one flag with no request, for the
provider kill switches of the billing geo-router.

`server/src/modules/feature-flags/services/attribute-registry.service.ts` is the extensibility seam. Another module calls
`registerAttribute(key, resolver)` from its `onModuleInit` method. The built-in resolvers are
`email`, `emailDomain` and `createdAt`. A resolver runs on each evaluation. `req` is null when a
service checks a flag outside an HTTP request, so a rule on a request value never matches there.

`RoleRulesListener` keeps the role rules in step with the roles, because a role rule stores role
names. On `RoleRenamedEvent` and `RoleDeletedEvent` it calls `rewriteRoleName` in the transaction
of the role write. One `UPDATE` rewrites each role rule that names the role, keeps the order and
drops a duplicate. Each changed flag gets `version + 1`. After a delete, a later role with the same
name gets no targeting.

`FeatureFlagRuleUser` holds the members of a `user` rule, which are personal data. Its `rule_id`
has no foreign key, because the rule is a settings row. The apply of the settings change log
deletes the members of a removed rule. `server/src/modules/feature-flags/utils/rule-members.ts` writes the members with the rule
and refuses an id with no user row (`unknownRuleUser`). It reads them into `payload.userIds` from
the rows only. The stored payload of a `user` rule is `{ type: 'user' }`.

`evaluateFeatureFlag` returns `previewFeatureFlag(...).result`, so the live evaluation and the admin
preview run one algorithm. The body of `POST :id/preview` can carry `rules`, `enabled` and
`environments`. The server then evaluates these unsaved values instead of the stored flag. A rule
set in the body goes through the `validateRulePayload` of a save.

`server/src/modules/feature-flags/controllers/feature-flags-admin.controller.ts` holds 8 administrator endpoints below
`/admin/feature-flags`. The two list endpoints and `GET attribute-keys` check `search`,
`GET :id` and `POST :id/preview` check `read`, and the create, the update and the
delete check `create`, `update` and `delete` on `FeatureFlag`. All five actions are
`conditionalActions`: the two lists filter in SQL with `applyAbilityToFeatureFlagQuery`
(`GET attribute-keys` returns no flag data), and `FeatureFlagService` runs `assertCan` on each read or write of one flag.
The create checks the record with the defaults that the service writes. The update
also checks the record as it is after the write, so a grant scoped by a writable field (`enabled`,
`public`) cannot move a flag out of its own scope. The 3 mutating
endpoints each write an audit entry in the transaction of the change. The delete records
`details: { key }` of the flag that it removed. The update records `changedFields`, which compares
the request with the flag read before the write. The 3 read
endpoints and `POST :id/preview` write nothing, thus they make no audit entry.

`server/src/modules/feature-flags/controllers/feature-flags.controller.ts` holds `GET /feature-flags` with `@OptionalAuth()`. An
authenticated caller gets each flag that resolves true plus each public flag, and the server omits a
disabled non-public flag. An anonymous caller gets the public flags only.

`server/src/modules/feature-flags/constants/feature-flag-metadata.constants.ts` holds `FEATURE_FLAG_KEY`. It lives here and not in the
decorator, thus the guard and the decorator do not import each other. Refer to the barrel and cycle
rules in `CONTRIBUTING.md`, "Import hygiene and barrels".

`server/src/modules/feature-flags/decorators/require-feature.decorator.ts` holds the `@RequireFeature('key')` convenience decorator.
RBAC stays the true gate.

`server/src/modules/feature-flags/guards/feature-flag.guard.ts` returns 404 against enumeration when the named flag is disabled for
the caller.

`server/src/modules/feature-flags/utils/anon-id-cookie.ts` reads and writes the `nxs_anon_id` cookie. Only `GET /feature-flags`
uses it: for an anonymous caller, and for a signed-in caller while a live rule has
`bucketBy: 'device'`. The cookie uses `SameSite=Lax`, `Secure` in each
environment other than `local`, a life of 1 year and `httpOnly=true`. Outside `local` its name is
`__Host-nxs_anon_id`, and the read ignores a bare `nxs_anon_id`, because a sibling host can plant
that name to pick the rollout bucket of a visitor. The read also ignores a value that is not a UUID
(`ANON_ID_PATTERN`), because each value the server issues is a UUID.

`server/src/modules/feature-flags/listeners/feature-flag-changed.listener.ts` reacts to `SettingsChangedEvent`, a batch of the
settings change log that changed `feature_flags` or `feature_flag_rules`, whatever wrote it (the
admin routes, a role rename or delete that rewrote role rules, a seeder, SQL). It resets the whole
cache, so it does not need to know which flag changed, and calls `pushToAll` over SSE, through a
coalescing window of 500 ms. It does not handle
`UserRoleChangedEvent`: a role change ends the sessions of the user, and the next sign-in loads the
flags.

`server/src/modules/feature-flags/utils/validate-rule-payload.util.ts` wraps the shared `parseFeatureFlagRulePayload`
(`shared/src/utils/feature-flag-rule-payload.ts`) and throws its message as a 422. That function
validates the payload of each rule type separately, and the mock server calls it too, so both reject
with the same text. It rejects a custom attribute key that the registry does not hold. The value check itself is the shared
`attributeValueError`, which the mock server and the admin rule editor also call, thus the client
blocks a save that this file would reject. That shared function reads `toTimestamp` from
`shared/src/utils/feature-flag-timestamp.ts` and not from the evaluator, because the evaluator opens
with `node:crypto` and the client bundles the validator.

## billing

The billing module is the foundation of the subscriptions. `CoreModule.forRoot()` starts it through
`BillingModule.forRoot()`.

**Module wiring (`billing.module.ts`).** The dynamic module imports `FeatureFlagsModule` and
`NotificationsModule`. It needs the second module because the entitlement-changed listener pushes to
the client of the affected user.

It also imports `TypeOrmModule.forFeature([...])` with these entities: `CreditBalance`,
`CreditLedger`, `Customer`, `CustomerGrant`, `Plan`, `Product`, `Subscription`, `Invoice`,
`PaymentMethod`, `UsageRecord`, `WebhookEvent` and `User`. The `User` entity is read-only here, and
the module needs it for the email address on a 54-FZ YooKassa receipt.

The module supplies the `BILLING_PROVIDERS`, `PADDLE_CLIENT` and `YOOKASSA_CLIENT` factories.

When `REDIS_URL` has a value, the module registers the billing-webhook BullMQ queue, its processor,
`WebhookReconciliationService` and `WebhookRetentionService`. The processor also schedules two
repeatable sweeps at bootstrap, that is the reconciliation sweep and the ledger retention sweep. It
skips the two sweeps in a test.

When `REDIS_URL` has a value and the process is not a test, the module also registers the
self-managed renewal queue and its processor. The renewal scan schedules itself at bootstrap.

The module imports `EntitlementsModule` and re-exports it. Thus an importer continues to resolve
`EntitlementService` and `EntitlementGuard` through `BillingModule`. The module exports
`BillingService`, `BillingConfigService`, `EntitlementsModule`, `MeteringService` and `CreditService`.

**Geo-router (`billing.service.ts`).** `resolveProvider()` takes the provider from
the shared `effectiveProviderId` of `@app/shared/utils/billing-rules` (`providerOverride ?? geoDefault(country)`; the mock calls the same function). It answers 501 `PROVIDER_NOT_CONFIGURED` when the provider
is not configured, and 503 `PROVIDER_UNAVAILABLE` when it is disabled. "Disabled" is the full evaluation of the kill-switch flag for the user of the customer
(`FeatureFlagResolverService.isEnabledForUserId`), so the environments and the rules of the flag
apply. The file also holds the `getProviderById()` helper. A caller that needs only the geo default
imports `geoDefault` from `@app/shared/utils/billing-rules`. `getProviderById()` answers 500 for a provider that is not registered,
so a refund or a cancel cannot skip the provider call.

**Controllers.** `BillingPlansController` holds the `@Public()` route `GET /api/v1/billing/plans`. It
returns the active plans with the price of each provider.

`BillingUserController` uses JWT. Each route is scoped to `req.user`, thus IDOR fails. The routes
are:

- `GET subscription`, `GET invoices` (cursor-paginated) and `GET payment-method`.
- `GET usage` returns the credit units that metered uses took in the current calendar month (UTC),
  from the credit ledger. It returns null for a caller with no billing customer.
- `POST checkout` makes the local incomplete subscription for the self-managed provider, and then it
  redirects. It reuses an unpaid row that stays from an earlier attempt, through a conditional write
  that matches only while the row is `incomplete`. Thus a first-payment webhook that activates the
  row during the checkout gets a 409, and it does not reset a paid subscription. The release of a
  stale row on the provider-managed path uses the same guard. Only a self-managed row is reused or
  released: over a provider-owned `incomplete` row checkout answers 409
  `errors.billing.alreadySubscribed` and writes nothing.
- `POST checkout` and `POST purchase` take `acceptedTermsVersion`. While the terms of the
  jurisdiction of the resolved provider are published, a missing or different version answers 422
  `errors.billing.termsNotAccepted` before any write of the payment (only the customer row exists
  by then, because the check needs its provider), and an accepted version adds a
  `billing_consents` row and a `BILLING_TERMS_ACCEPT` audit row just before the provider call
  (`docs/design/billing-design.md` [section 23](../design/billing-design.md#section-23)).
- `POST subscription/change` does an immediate prorated change of the plan or of the mode.
  `POST subscription/change/preview` gives the cost and applies nothing.
- `POST subscription/cancel` cancels at the end of the period by default. A second period-end
  cancel answers 409 `errors.billing.cancellationAlreadyScheduled`.
- `POST payment-method` starts the card replacement at the provider. Paddle gives its
  payment-method-change checkout. YooKassa does a zero-amount re-bind, and its webhook changes the
  default method. A `past_due` subscription can use this route, because it is how dunning recovers.
- `DELETE payment-method` is the refusal of the saved card (consumer law, Article 16.1 p. 4.2). It
  deletes the local cards and ends the subscription at the close of its period: a self-managed row
  gets `cancelAtPeriodEnd`, a Paddle subscription is canceled at the provider. A first payment or
  a re-bind that was created before the removal saves no card ([section 24](../design/billing-design.md#section-24) of the billing design).
- `GET region` and `PUT region` read and write the `auto`, `ru` or `world` override. The write has an
  active-subscription guard, as in [section 19](../design/billing-design.md#section-19) of the billing design. Both responses carry
  `availableProviders`: the providers that `BillingService.isProviderAvailable` accepts now, and
  `termsVersion`: the terms version that a checkout or a purchase must accept, or null for a draft.
- `GET products` returns the one-time catalog. It holds each active product that carries a price for
  the effective provider, that is a fixed-price `sku` or `credits` entry, and a `custom` entry whose
  price holds the donation bounds. The route resolves the provider without the availability
  assertion, thus the catalog stays readable.
- `POST purchase` makes a one-time purchase on the resolved provider. The server is the authority on
  the price of a fixed-price product. It validates a custom amount against the minimum and maximum of
  the product. It sanitizes the note of the buyer into the receipt.
- `GET credits` returns the prepaid credit balance of the caller. It returns null until the customer
  buys a pack.
- `GET entitlements` returns the access that the billing state of the caller gives, that is
  `planKey`, `capabilities` and `limits`. It is a separate read and not a field on `GET subscription`,
  which answers null in exactly the Free-plus-grant case. It is also not a field on `/auth/me`, which
  must continue to operate while the billing flag is off. The plan catalog cannot substitute for it,
  because the catalog expresses neither a one-time grant, nor the expiry of such a grant, nor the Free
  fallback, nor the `past_due` grace window.
- `GET premium-content` is the worked example of `@RequireEntitlement('reports')`.

`BillingAdminController` uses the CASL subject `Billing` through `@RegisterResource Billing`. The
lists check `search`, the cancel and the webhook replay check `update`, the refund checks `refund`
and the usage record checks `create`. No check reads the record, so `Billing` declares no
`conditionalActions`. Its routes are:

- `GET subscriptions` and `GET invoices`. Each one takes a cursor DTO for its entity and returns the
  shared cursor envelope through `applyKeysetPagination`. Neither can return more than
  `MAX_PAGE_SIZE` rows.
- `POST subscriptions/:id/cancel` answers 409 when the subscription is no longer open. The route
  takes an id, thus a person can address a canceled row here. The self-service cancel cannot get
  such a row. Without the 409, a repeat asks the provider again, emits the cancel event again, and
  writes a second audit entry. A period-end cancel of a row with a scheduled cancel answers 409
  `errors.billing.cancellationAlreadyScheduled` for the same reason. A period-end cancel of an
  `incomplete` row answers 409 `errors.billing.noPaidPeriod`.
  An immediate cancel of such a row is allowed.
- `POST invoices/:id/refund`. The system tracks the refunds cumulatively in `refunded_minor`, and
  the sum cannot be more than `amount_minor`. When the cumulative refunds reach the total, the
  invoice becomes `refunded`. That flip revokes the `CustomerGrant` of a one-time sku and takes the
  units of a credit pack back. After the commit, a revoked grant emits `InvoiceRefundedEvent`, thus
  the entitlement listener drops the cached entitlements of the buyer and pushes
  `entitlements_updated`. The balance can become
  negative, which blocks usage until the customer adds credits. A refund that leaves a remaining
  balance keeps the grant and the credits.
- `POST usage` is the internal metering ingest. It is idempotent on
  `(customer_id, idempotency_key)`. The server validates the meter against the meter catalog
  (`METERS`), and `occurredAt` against the server clock. There is no public meter endpoint.

**Services.** `PlanService` supplies `findActive()`.

`CatalogWatchService.watch()` runs every 10 seconds, once per pool. It compares `plans` and
`billing_products` with `billing_catalog_snapshot` (a one-row regional table) and writes a
`BILLING_CATALOG_CHANGE` audit row for each difference. The rows and the new snapshot commit together.

`BillingUserService` does this work:

- It gets or makes the customer. The geography comes from the declared country of residence (`billingGeo`); an account with no country falls back to its locale.
- It does the checkout and the cancel.
- It makes the usage summary: the credit units that metered uses took this calendar month (`CreditService.spentOnMetering`).
- It reads and sets the region, with the guard against a cross-provider migration.
- It lists the one-time catalog (`listProducts`) and does a purchase. The purchase calls
  `resolveProvider` and then `createOneTimePayment`. On Paddle, an `sku` or a `credits` product with
  no `paddlePriceId` gets a 500 `PRODUCT_NOT_CONFIGURED`, because the webhook finds the product by
  the paid catalog price. The
  service answers `{ provider, url|null, sessionRef }` to the client.
- It starts a payment-method update. The dispatch uses the provider of the subscription, as the
  cancel does. It returns the hosted session, and the return URL is the billing settings page.

`PlanChangeService` does the plan change and the proration preview. The next paragraphs describe
that flow.

**The plan change.** An optimistic `version` compare-and-swap on the subscription serializes the
change before any money moves. A concurrent change loses the CAS and gets a 409. Thus the system
never asks the provider for a second conflicting charge. The CAS stays outside the DB transaction,
thus no row lock is held across the HTTP call to the provider.

Paddle delegates the change. The webhook takes the new plan from the new price id.

YooKassa records the charge leg as a `pending` invoice BEFORE the call to the provider. A plan change
is user-driven and runs one time, thus no later scan reconciles it, unlike a renewal. Without the
early record, a capture that the request then loses is recorded nowhere. The true payment reference
of the provider goes into its own committed write the moment that the call returns.

The service charges the prorated new plan FIRST. A declined card stops the change and flips that row
to `failed`, which is the one charge failure with a known result. Each other rejection leaves the row
`pending`, because the deadline bounds our call and not the request of the provider.

Then the service refunds the remainder of the outgoing plan. The refund goes against the invoice that
paid for the current coverage of that plan.

The service reserves that leg on the source invoice under a `FOR UPDATE` lock. The reservation
happens BEFORE the refund call to the provider and AFTER the charge, thus a declined card leaves no
reservation.

The lookup for the source invoice excludes the charge leg of the switch BY INVOICE ID.
`provider_event_id` is nullable, thus a `!=` on that key drops each row that has none. Thus a switch
can never refund the payment that it just took.

The cap of the unrefunded remainder applies inside that reservation. Thus an administrator refund of
the same invoice that lands during the flow makes this leg smaller, and this leg does not overwrite
it. A failed refund at the provider releases the reservation.

The closing transaction settles the charge leg to `paid` under a status guard. The confirming webhook
runs the identical flip, thus exactly one of the two emits `InvoicePaidEvent`. The same transaction
inserts the refund leg and applies the plan. Thus there is no window in which the customer is charged
and the plan is not applied. Each leg has its own unique `change-charge` or `change-refund` event id.

A switch during a trial moves no plan money. The route is guarded to the `active` and `trialing` statuses.
It refuses a subscription with a scheduled cancel. It requires a price for the same provider.

**`BillingAdminService`** does the cross-customer read, the cancel and the refund.

The administrator cancel differs from the self-service cancel in two ways only: how it finds the row,
and how it names the owner. The two run the same `cancelOpenSubscription` tail. That tail refuses a
row that is not open, and a period-end cancel of a row that is `incomplete` or already scheduled. It
asks the provider, and writes the cancel columns under a predicate: an open status for an immediate
cancel; `trialing`, `active` or `past_due` with no scheduled cancel for a period-end cancel. It
answers 409 when the predicate matches nothing. Thus a cancel that lands during the provider round
trip loses, and it does not overwrite the row.

The refund runs as three steps in two short transactions: reserve, call, settle. Thus no row lock and
no pool connection is held across the HTTP call to the provider.

The first transaction commits the amount of the leg onto `refunded_minor` under a `FOR UPDATE` lock.
Thus a concurrent leg prices against the reservation and gets a 422 before any money moves.

Then the service calls the provider outside any transaction. The idempotency key is
`refund-{id}-{cumulativeAfter}`, that is the cumulative total after the leg. A failure releases the
reservation in a compensating transaction. The retry computes the same key, and the key scans of the
providers collapse it into the original money move.

The settling transaction does the one-way flip from paid to refunded only. It gates on the OWN
cumulative value of the settling leg. Thus a concurrent in-flight reservation cannot revoke a grant
for money that can still fail to move. This keeps the grant revocation and the credit clawback
exactly-once.

A full refund of a credit pack calls the `CreditService` clawback.

A crash between a successful provider call and the settle leaves the status `paid` with
`refunded_minor` at the full amount. That is the signature to reconcile on.

The reserve and release primitives are in `server/src/modules/billing/utils/refund-reservation.util.ts`. The self-service
proration leg shares them. `lockInvoice` is the single site that takes the `FOR UPDATE` lock on an
invoice. `remainingRefundable` is the single expression of the bound
`0 <= refunded_minor <= amount_minor`. `releaseRefund` is the single compensating release, with its
clamp at zero. The policy stays at the call site: the proration caps silently, and this route rejects
with a 422.

**`MeteringService`** does the prepaid metering (pay as you go, since 2026-11-13). `consume()` takes
the units of one use from the credit balance of the customer at the moment of use:

- Before the transaction it refuses, with a 422, a meter outside the meter catalog (`METERS`,
  `errors.billing.meterNotDeclared`) and an `occurredAt` more than 5 minutes
  (`USAGE_FUTURE_TOLERANCE_MS`) after the server clock (`errors.billing.usageInFuture`).
- In one transaction it reads the balance row `FOR UPDATE` (`CreditService.lockedBalance`), so two
  debits of one customer serialize. A covered use of a customer with no balance row takes no lock:
  the unique index on `(customer_id, idempotency_key)` refuses the second of two inserts with one
  key, and `consume` answers that call as a replay. A known key with the same body is a replay: it answers the first
  record and debits nothing. A known key with another `meterKey`, `quantity` or `occurredAt` gets a
  409 (`errors.billing.usageKeyReused`). A subscriber whose plan has the capability of the meter is
  not debited: the record is stored with the `subscription_id` of the entitled subscription
  (`EntitlementService.entitledSubscription`) and no ledger row, so a retry of the key after the
  plan ends is a replay and takes no credits. A balance below the units gets a 409
  (`errors.billing.insufficientCredits`) and nothing is written. Else it inserts the record (no
  subscription) and calls `CreditService.spendOnMetering`, which writes the delta and a ledger row
  tied to the record.
- After the commit it writes the audit row of each new record and emits `CreditBalanceCrossedEvent`
  when the debit took the balance to 0.

The answer is `{ recordId, debited, replayed, balanceAfter }`.
`server/test/billing-metering-race.e2e-spec.ts` proves the lock on a real PostgreSQL.

**`CreditService`** is the single owner of the prepaid balance. Each change is an atomic upsert of
`balance += delta`, and not a read, modify and write sequence. Each change also appends a
`CreditLedger` entry with the reason `purchase`, `usage` or `refund`. Each mutator joins the
transaction of the caller and returns the balance before and after the delta (`BalanceChange`);
`crossesZero` (`shared/src/utils/billing-rules.ts`) tells when the pay-as-you-go entitlements start
or stop. `spentOnMetering` sums the metered debits of a
period for `GET /billing/usage`. Thus the exactly-once property rides on the winning `provider_event_id`
insert.

**Entities.** The module has 11 entities: `Plan`, `Customer`, `CustomerGrant`, `CreditBalance`,
`CreditLedger`, `PaymentMethod`, `Product`, `Subscription`, `Invoice`, `UsageRecord` and
`WebhookEvent`. Each one has an entity-contract file and serialization specs.

**DTOs.** The response DTOs cover the subscription, the invoice, the payment method, the checkout
session, the region, the usage, the usage summary, the proration preview, the product, the customer
grant, the credit balance, the entitlements and the purchase session. Each one has the `WireType` and
`StructuralDiff` contract checks.

The request DTOs cover the checkout, the change, the cancel, the region, the refund, the usage record
and the purchase.

**Events (`server/src/modules/billing/events/billing.events.ts`).** The events are `SubscriptionActivated`,
`SubscriptionRenewed`, `SubscriptionPastDue`, `SubscriptionCanceled`, `PlanChanged`, `InvoicePaid`,
`InvoiceRefunded` and `PaymentFailed`. Each one carries a `userId`. `UsagePeriodClosed` comes from a provider-managed
usage rollover or from a cancellation, and the usage-invoicing listener reads it.

**Listeners.** `entitlement-changed.listener` reacts to each event that changes an entitlement. It
invalidates the cached entitlements of that user, and THEN it pushes `entitlements_updated` to them.
The order is important: a read against a value that is still cached re-caches the stale set.

`billing-user-deleted.listener` reacts to `UserDeletedEvent`. It cancels a provider-managed
subscription at the provider. It cancels a self-managed subscription locally and emits
`SubscriptionCanceledEvent`. It is best-effort.

**Providers.** The directory holds the `PaymentProvider` interface and the `NormalizedEvent` type
behind the `BILLING_PROVIDERS` token.

`verifyAndParseWebhook` has three results. A `NormalizedEvent` object is a delivery to reduce.
`WEBHOOK_IGNORED` is an authentic delivery that carries nothing to reduce, and the server
acknowledges it with a 200 and writes no ledger row. `null` is a payload that the server cannot
verify, and the answer is a 400. A throw is a fault of the provider or of the server: the answer is
a 502, or a 504 after the deadline. The provider then sends the delivery again.

`PaddleProvider` is the true Paddle client:

- `verifyAndParseWebhook` uses `webhooks.isSignatureValid` for the HMAC verification. Then
  `webhooks.unmarshal` reads the event, and the provider makes a `NormalizedEvent` object.
  A subscription event and a one-time transaction carry the paid `items[].price.id` values as
  `providerPriceIds`. The reducer finds the plan or the product from them, never from the
  transaction custom data, which a Paddle.js checkout in the browser can set.
- `startCheckout` creates a transaction whose `checkout.url` is `/billing/success`. Paddle adds
  `?_ptxn=<transaction id>` to it, and the client opens the Paddle.js overlay of that transaction.
- `clientConfig` gives the public values of Paddle.js to `GET /api/v1/billing/paddle-config`: the
  `PADDLE_CLIENT_TOKEN` and the `PADDLE_ENVIRONMENT`. The token is null while the server has no
  Paddle client.
- `createOneTimePayment` calls `transactions.create`. It uses the catalog `paddlePriceId`, or an
  inline non-catalog price for a custom amount. The one-time marker goes into the custom data of the
  transaction. For a custom amount, the `productId` goes into the custom data of the inline price.
  The `url` value is optional. Without it, the client opens `/billing/success` with the transaction
  id, and Paddle.js opens the checkout there.
- `changePlan` and `previewChangePlan` call `subscriptions.update` and `previewUpdate` with
  `prorated_immediately`.
- `updatePaymentMethod` calls `getPaymentMethodChangeTransaction`. Its checkout URL is the default
  payment link of the Paddle account, which must be `/billing/settings`. The provider ignores the zero-amount completed and failed webhooks of that flow by their origin. It
  acknowledges them and does not reject them.
- `cancel` cancels the subscription.
- `refund` makes an adjustment. The Paddle API has no idempotency key from the client. Thus the
  refund key of the caller goes into the reason of the adjustment. A retry finds the existing
  adjustment through `adjustments.list` and does nothing. Thus there is no double refund.

**Paddle needs catalog price ids, and the seeders do not write them.** A Paddle price id belongs to
one Paddle account, thus `billing-plans.seeder.ts` and `billing-products.seeder.ts` leave it out.
Before you turn Paddle on, create the prices in the Paddle dashboard and write their ids into the
database:

- each active fixed plan: `plans.prices -> paddle -> providerPriceId`.
  The checkout and the change-plan dialog offer every active fixed plan, and the server asks Paddle
  for the price of the target plan. The `usage` plan needs no price id: pay as you go is a credit
  pack, and checkout and plan change refuse the plan (`errors.billing.payAsYouGoIsPrepaid`).
  Free needs no price id: it is the absence of a subscription, so checkout and plan change refuse
  it (`errors.billing.freePlanNotPurchasable`), and a subscriber returns to it through a cancel;
- each `sku` and `credits` product: `billing_products.prices -> paddle -> paddlePriceId`.

Each pool records this write, and the alert "Billing catalog changed" fires for 15 minutes.

No API edits these fields, and the seeders create rows but do not update them. Thus the operator
writes them with SQL, for example
`UPDATE plans SET prices = jsonb_set(prices, '{paddle,providerPriceId}', '"pri_..."') WHERE key = 'pro';`.
Without a price id, Paddle checkout, plan change, plan-change preview and the purchase of that
product answer 500 (`PLAN_NOT_CONFIGURED`, `PRODUCT_NOT_CONFIGURED`). A `custom` product needs no
price id. The mock seed carries placeholder
`providerPriceId` values on its plans and `paddlePriceId` values on its products, so that the mock
checkout, plan change and purchase flows work. The mock answers the same 500 when an id is missing.

**Paddle also needs these settings before a buyer can pay.** Do them in the Paddle dashboard of
each environment:

1. Create a client-side token, and put it in `PADDLE_CLIENT_TOKEN` (the `PADDLE_CLIENT_TOKEN`
   secret of the pool in production). A `test_` token is for sandbox, a `live_` token is for
   production, and it must agree with `PADDLE_ENVIRONMENT`.
2. Approve the domain of `CLIENT_URL` as a checkout domain. Paddle refuses a transaction whose
   `checkout.url` has a domain that is not approved. Sandbox approves a domain automatically.
3. Set the default payment link to `<CLIENT_URL>/billing/settings`. The payment-method change of a
   subscription opens there, because its transaction takes the default payment link.

The CSP of `client/nginx.conf` allows the Paddle.js hosts: the script from `cdn.paddle.com`, CSS and
images from `cdn.paddle.com` and `sandbox-cdn.paddle.com`, and the checkout frame from
`buy.paddle.com` and `sandbox-buy.paddle.com`.

`YooKassaProvider` is the true YooKassa client, and it is self-managed:

- Each receipt line states `payment_subject = service` and a `payment_mode` from
  `ReceiptItem.paymentMode`: a credit pack is `full_prepayment`, every other charge is
  `full_payment`. A payment with a receipt keeps the mode in its metadata (`receiptPaymentMode`),
  and `refund` states that mode on the refund receipt (`full_payment` when the key is absent).
- `startCheckout` calls `createPayment` with `save_payment_method` and a redirect. A trial uses a
  zero-amount binding. The caller decides the trial: a customer gets one trial, thus a checkout
  after `billing_customers.trial_used_at` is set charges the full price with a receipt.
- `chargeOffSession` charges with the saved `PaymentMethod` token, in the currency of the price that
  the caller passes (never `Customer.currency`). It attaches the 54-FZ receipt and
  an `Idempotence-Key`. It reports `captured` only for a `succeeded` payment. It reports a
  payment-after-receipt in the `pending` or `waiting_for_capture` state as uncaptured, thus the core
  records the invoice as pending and does not give the period. A `canceled` payment throws an error.
- `findOffSessionCharge` scans the metadata of `getPaymentList`. It reports the same captured and
  pending statuses. This is the fallback path: `getPaymentList` cannot filter by customer, by payment
  id or by metadata, thus the scan walks the whole shop. The scan is page-bounded. The core reaches
  it only when a charge threw an error and no confirming webhook arrived after it.
- `getOffSessionCharge` calls `getPayment` directly with the recorded payment reference. It reports
  the same statuses. The core uses it wherever it already stored that reference. The method asserts
  that the payment carries the expected `chargeKey`. It fails loudly on a mismatch, and it does not
  report that there is no charge.
- `createOneTimePayment` calls `createPayment` with a receipt and a redirect. The metadata carries
  `purpose:one_time`. The provider does NOT save the card.
- `updatePaymentMethod` does a zero-amount re-bind with `purpose:method_update`, in the currency of
  the price of the current plan. The success webhook
  becomes `payment_method.updated`. The provider ignores an abandoned re-bind.
- `refund` sends a refund receipt and an `Idempotence-Key`. The header deduplicates only inside the
  key store of YooKassa, which lives approximately 24 h. Thus the refund key of the caller also
  travels in the refund description. A replay finds it: it scans `getRefundList` for a match that is
  not canceled before it makes a refund. The scan is page-bounded and fails loudly when the result is
  not conclusive. It never refunds again on a guess.
- `verifyAndParseWebhook` reads the object again with a GET by id, and then makes a
  `NormalizedEvent` object.
- `cancel` does nothing.

`paddle.client.ts` and `yookassa.client.ts` build each SDK from the environment. Each one returns
null when the provider is not configured.

**Rating.** The directory holds the `RatedAmount` type, `FixedRating` and
`ProrationCalculator`.

`FixedRating` uses the plan price. No class rates usage: a metered use is a prepaid debit
(`MeteringService.consume`).

`ProrationCalculator` computes the split of a self-managed plan change. It uses a whole-day
remainder. It refunds the old plan and charges the new plan, as in [section 17.4](../design/billing-design.md#section-17-4) of the billing
design. The amounts come from `prorationAmounts` in `shared/src/utils/billing-rules.ts`, which the
mock server also calls.

**Renewals.** `RenewalService` is the renewal loop of the self-managed (YooKassa) provider. [Section 8](../design/billing-design.md#section-8)
of the billing design describes it.

The scan skips a subscription whose owning user is soft-deleted, and it joins `billing_customers`
to `users` for that check.

A renewal prepays the next period, and the invoice covers that period.

A net charge of zero advances the period with a zero invoice and no call to the provider. The service
decides this only after two steps: it inspects the invoice that the period already recorded, and it
polls any charge that is still open at the provider. Thus a period that rates to zero again during
the flow settles from what the system charged, and never from the new rating. The service spends the
applied credits inside the period-advance transaction.

The off-session charge uses an `Idempotence-Key` that is stable for each pair of subscription and
period. Its form is `renewal:{subId}:{anchorMs}`, and it is also the unique `provider_event_id` of
the renewal invoice. Thus a dunning retry reconciles the previous attempt instead of making a second
charge.

A charge that throws an error also records that invoice, as `failed` with an empty payment reference.
The deadline rejects the call of the core and does not cancel the socket, thus the provider can hold
a payment that the core never saw. The confirming webhook writes the payment reference onto that row,
and the dunning retry then reads that one payment with `getOffSessionCharge`.

A charge that the provider accepts but does not capture (`pending`) becomes a pending invoice with NO
period advance. The confirming webhook or the poll of the next scan resolves it. A captured payment
settles the invoice and advances the period. A payment that cancels at capture becomes `failed`, and
dunning starts.

That poll reads the single payment that the pending invoice recorded, with `getOffSessionCharge`. It
falls back to the shop-wide scan only for a row with no stored reference.

The advance is a compare-and-swap on the period end AND on the chargeable status. The statuses are
`trialing`, `active` and `past_due`, read at the start of the scan. Thus the advance runs exactly one
time. Thus a cancel that lands during the provider round trip does not go back to active. The paid
invoice stays recorded and refundable, and the service logs the blocked advance at warn level.

`cancel_at_period_end` is intentionally outside the predicate, thus the period that the customer paid
for still opens.

A subscription with `cancel_at_period_end` that reaches its boundary is canceled with no charge: the
period that closes was prepaid. The period does NOT advance.

A self-managed plan change after the renewal anchor (`trial_end` for a trial, else
`current_period_end`) gets `409` until the scan renews the period.

When Paddle applies a switch that the local write did not record, the webhook snapshot writes the
new `plan_key` and its `billing_mode`.

The service advances the period and converts a trial. The new boundary is
`nextPeriodEnd(billing_anchor_at, boundary, interval)`. That helper steps one interval and restores
the day of the month of the anchor. Thus a short month clamps one time, and the billing day does not
move backwards permanently. The invoice period of a fixed plan uses the same helper, and a trial
anchors again to `trial_end`.

The service walks dunning: 3 attempts across a grace window of approximately 7 days, then `past_due`,
then `canceled`. The customer keeps the entitlements through the grace window.

The dunning write is itself a compare-and-swap. It compares the rung and the chargeable status that
the scan claimed at its start. The period-end cancel compares the status and the cancel flag. Each
one emits an event only when it wins. Thus two overlapping scans that react to one decline walk a
single rung, cancel one time, and notify the customer one time.

One scan takes a maximum of `RENEWAL_SCAN_MAX_PER_RUN` (200) due rows, with the oldest boundary
first. Thus a backlog drains across successive scans, and not in one unbounded sequential pass. The
service logs the ceiling at warn level. A deferred row is safe by construction: the worker reads it
again, the charge key is per period, and the advance is a CAS.

`RenewalProcessor` is the BullMQ repeatable scan. The module upserts it at bootstrap, thus it is safe
with more than one instance. Each tick runs `RenewalService.runDueRenewals` and then
`RenewalNoticeService.sendRenewalNotices`, which tells the user 3 days
(`RENEWAL_NOTICE_LEAD_MS`) before a self-managed charge, once for each period: a guarded update
claims the row through `subscriptions.renewal_notice_for` (`docs/design/billing-design.md` [section 25](../design/billing-design.md#section-25)).

**Webhooks.** The `@Public()` routes are `POST webhooks/paddle` and `POST webhooks/yookassa`. They
take a `RawBodyRequest` object.

`WebhookIngestionService` verifies the delivery through the provider seam. A delivery that it cannot
verify gets a 400. An authentic delivery with nothing to reduce gets a 200 and no ledger row.

The service does an idempotent insert on the unique pair `(provider, provider_event_id)`. It persists
the verified `NormalizedEvent` object on the row. Then it enqueues the reduction on BullMQ. Without
Redis it reduces inline.

The deduplication is status-aware. A delivery becomes a permanent no-op only when it reaches
`processed`. A row that is still `received` comes from a reduce that threw an error, or from a worker
that stopped. The service processes such a row again at the next redelivery, and it does not drop it.

A periodic `WebhookReconciliationService` sweep replays each row that stays `received` past a
threshold, from the persisted event. That recovery is provider-independent, thus it covers the queued
path.

A daily `WebhookRetentionService` sweep bounds the ledger. A `processed` row loses its `payload`
after `BILLING_WEBHOOK_PAYLOAD_RETENTION_DAYS`, and the row goes after
`BILLING_WEBHOOK_RETENTION_DAYS`. The sweep measures the two ages from `received_at`. It never prunes
a `received` row or a `dead_letter` row, because a person can still replay the two. The work is
batched and capped for each sweep. Thus a ledger that nobody pruned before is worked off across
several days, and not in one long transaction.

`BillingEventReducer` applies the `NormalizedEvent` object onto a `Subscription` or an `Invoice`
inside a transaction, and it is idempotent. It stamps the row with `event.provider` and with the
lifecycle owner that follows from it: Paddle is `provider`, and YooKassa is `self`. Then it emits the
matching domain event.

On the self-managed first-payment path it flips the incomplete subscription, found by customer id, to
`active` or `trialing`, but only while that row is still `incomplete` on the plan of the payment
(`planKey` from the payment metadata). Then it persists the saved card as the default `PaymentMethod`
of the customer and points the subscription at it. A flip to `trialing`, and a provider snapshot
with the status `trialing`, set `billing_customers.trial_used_at` once; checkout gives no trial after
that. A paid first payment that activates nothing (a
second tab, a plan that a later checkout replaced, a cancelled row) emits
`FirstPaymentUnclaimedEvent`, and `FirstPaymentUnclaimedListener` refunds the whole invoice through
`BillingAdminService.refundInvoice`.

A `payment_method.updated` event comes from a method-update re-bind. It changes the default card. The
old method is demoted and kept for the history. The autopay pointer of the customer and the open
subscription move to the new row. There is no invoice and no status change.

A webhook that carries an off-session charge key never inserts a row, because the core already
recorded that invoice:

- A succeeded event settles a row that is still pending. The flip from `pending` to `paid` is status
  gated, and it writes `paid_at` and the reference. It spends the credit units that the rating used.
  Then it emits `InvoicePaid`.
- If the row is already settled, the event reconciles the reference only.
- If the key matches no pending row, the reducer reports it at error level on
  `billing_off_session_charges_unmatched_total{provider}`. It reports only the flows that record
  before the charge, that is `change-charge:`, as `server/src/modules/billing/utils/charge-keys.util.ts` says. The `renewal:` and
  `cancel:` charges record after the provider answers, thus a webhook that wins that race matches
  nothing frequently. The report is never a throw. A throw leaves the delivery `received`, and the
  reconciliation sweep then replays it forever.
- A canceled event comes from a pending charge that the provider declined at capture. The reducer
  flips the pending row to failed silently. The renewal scan sees that and owns the dunning ladder.

A paid one-time purchase carries `kind one_time`. The product comes from the YooKassa metadata, from
the custom data of a Paddle inline price, or from the paid Paddle catalog price id. Our server
writes the first two, and Paddle sets the third. The reducer applies it onto an invoice with
`kind 'one_time'`, `subscription_id NULL` and the `product_id` value. A payment that matches no
product is recorded with `product_id NULL` and grants nothing. It applies the effect of the product one time for each paid invoice. An `sku`
makes a `CustomerGrant` row, with the expiry from `grant.durationDays`, or permanent with no such
value. A `credits` product adds to the prepaid balance and writes a ledger entry. A `custom` product
gives no grant.

The reducer never links or activates a subscription for a one-time purchase, and it saves no card.
The seam ignores a failed or canceled one-time payment, because nothing is pending locally and there
is no dunning signal.

**Configuration.** `BillingConfigService` supplies the `paddle` and `yookassa` configured booleans,
which come from the environment. YooKassa also needs `REDIS_URL`, because the server renews its
subscriptions on the renewal queue. With the YooKassa keys and no `REDIS_URL`, the service logs one
warning at bootstrap and YooKassa stays unconfigured. An existing YooKassa subscription still
cancels and refunds.

**Registrars.** `BillingConfiguredAttributesRegistrar` registers the `paddleConfigured`,
`yookassaConfigured` and combined `billingConfigured` feature-flag attributes. The public `billing`
flag gates the UI on the configuration. The per-provider `billing-paddle` / `billing-yookassa` administrator
kill switches gate the geo-router. Each one carries an `attribute / custom / eq true` rule on its
`<provider>Configured` attribute (seeder, and migration `1785600000000` for existing rows).

## entitlements

`EntitlementsModule` is a PEER of auth and of billing. It is not a subdirectory of either one,
because the two import it.

`entitlements.module.ts` imports only `TypeOrmModule.forFeature` with `CreditBalance`, `Customer`,
`CustomerGrant` and `Subscription`, and `Plan` from the settings data source. It has no edge to auth.
Thus `AuthModule -> EntitlementsModule` and `BillingModule -> EntitlementsModule` are both one-way,
and the existing `BillingModule -> AuthModule` edge stays acyclic. There is no `forwardRef`.

`BillingModule` re-exports the module. Thus a consumer that imports `BillingModule` continues to
resolve the service and the guard with no change.

The module reads four row types from `server/src/modules/billing/entities/`. That is a schema dependency and not a
behavioral one.

`entitlement.service.ts` supplies `capabilitiesFor(userId)`. A subscription with the status active,
trialing or past_due in the grace window gives `plan.entitlements` (`entitledSubscription`, which
`MeteringService` also reads, with the id of the subscription). Else a credit balance above 0 gives the pay-as-you-go plan `usage`,
which has every capability. Else the result is the Free entitlements. The result is the union with
the active `CustomerGrant` rows, that is the grants that are not revoked and not expired, from a paid
one-time sku purchase. A delta that moves the balance across 0 emits `CreditBalanceCrossedEvent`,
which invalidates the cache of that user.

The per-user cache key carries the `CacheVersionCounter` value of that user
(`server/src/common/utils/cache-version-counter.ts`), which `invalidateUser` increments on a subscription
change. A read gets the version before its query, so a read that started before an invalidation
writes a key that no later read uses. A plan edit in the seeder reaches a cached user when the entry
expires, after 60 s. The counter uses an atomic Redis `INCR`. Without Redis it falls back to an
in-memory read, modify and write sequence. `PermissionService` (one counter for each user, for the
permissions and the roles) and `ResourceService.getSubjectMaps` (one global counter) use the same
mechanism.

`limitFor(userId, key)` reads the resolved limits from that same cache. A `null` result means that
the plan carries no limit under that key, and the caller then applies its own default.

`entitlement.guard.ts` holds `EntitlementGuard`, which answers 403.
`require-entitlement.decorator.ts` holds `@RequireEntitlement('<cap>')`.

`entitlement.constants.ts` holds `ENTITLEMENT_KEY`. It lives here and not in the decorator, thus the
guard and the decorator do not import each other. Refer to the barrel and cycle rules in
`CONTRIBUTING.md`, "Import hygiene and barrels".

`entitlement.types.ts` holds the `EntitlementCapability` union and `ResolvedEntitlements`. The shared
`EntitlementLimits` map types the limits.

`EntitlementChangedListener` is NOT here. It stays in `server/src/modules/billing/listeners/`, because it binds events
that billing owns and pushes through `NotificationsService`.

## users

`controllers/` holds `UsersController`. It has the CRUD operations and the search. Each endpoint uses
`@Authorize([action, 'User'])`.

`services/` holds `UsersService` and `UserAdminService`. `UserAdminService` holds the administrator
flows that also end the sessions of the target: the update, the second-factor reset and the session
revocation.

`UsersApiModule` hosts `UsersController` and `UserAdminService`, because the service injects `AuthService` for the
step-up, and `AuthModule` imports `UsersModule` for `UsersService`. A controller in `UsersModule`
would need `forwardRef()`. With the second module both edges stay one-way.

Each `UsersService` method that reads or writes one user takes a required `ability` of the type
`AbilityOrSystem`. A caller with no requesting principal passes `SYSTEM_ABILITY`. The auth, sign-in
and self-service paths load the caller themselves and pass `SYSTEM_ABILITY` to `findOne`.
`findCursorPaginated` narrows the query with `applyAbilityToUserQuery`
(`server/src/common/utils/apply-ability.util.ts`), and it hides a soft-deleted user unless `includeDeleted`
is true. `findOne`, `create`, `update`, `remove` and `restore` take an optional `actorId`, so a
denial names its actor. `create` checks the record without the password, before the
breached-password and address checks. `restore` clears `deletedAt` only. The `update` action gates
`isActive`, so `restore` never writes it.

`create`, `update`, `remove` and `restore` take an optional `audit: UserAuditRows`, a function of
the saved record. Its rows are written in the transaction of the write, so a failed row rolls the
write back. `UsersService.update` clears `passwordResetToken`, `passwordResetExpiresAt` and the
pending email fields on each password change. It clears the two reset fields on an email move and
on `isActive=false` too. `UsersService.remove` clears them before the soft delete. Thus a reset
link from before the change stays dead after it.

`entities/` holds the `User` entity and the `UserRole` entity (`user_roles`, one row for each role that a user holds). `User.roles` is not a relation: `server/src/modules/users/utils/user-roles.ts` reads the membership rows, then the roles, in two queries with no join, because the roles are settings and the memberships are personal data.

`dto/` holds `CreateUserDto`, `UpdateUserDto` and `UserResponseDto`. `UserResponseDto` is the public
form, and its `roles` field is a `RoleResponse[]` array. `AdminUserResponseDto` extends
`UserResponseDto`. It adds `lockedUntil`, and its `roles` field is a `RoleAdminResponseDto[]` array.
