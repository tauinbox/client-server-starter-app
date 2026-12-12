# Architecture

<a id="section-1"></a>

## 1. High-Level Overview

```
┌─────────────────────────────────────────────────────────┐
│                        Client                           │
│                    Angular 22 SPA                       │
│  ┌──────────┐  ┌──────────┐  ┌────────┐                  │
│  │  Auth    │  │  Users   │  │  Core  │                  │
│  │ Feature  │  │ Feature  │  │        │                  │
│  └────┬─────┘  └────┬─────┘  └───┬────┘                  │
│       │             │            │                       │
│       └─────────────┼────────────┘                       │
│                     │    imports @app/shared/*          │
│                     │    (types, constants)             │
└─────────────────────┼───────────────────────────────────┘
                      │
        ┌─────────────┴─────────────┐
        │    Shared Module          │
        │  (root shared/ directory) │
        │  - Common types           │
        │  - Constants              │
        │  - No build step          │
        └─────────────┬─────────────┘
                      │
┌─────────────────────┼───────────────────────────────────┐
│   Server + Mock Server imports @app/shared/*            │
└─────────────────────┬───────────────────────────────────┘
                      │ /api/v1/*
            ┌──────────┴──────────┐
            │    Dev Proxy        │  (proxy.conf.mjs)
            │  localhost:4200 ->  │
            │  localhost:3000     │
            └──────────┬──────────┘
                       │
┌──────────────────────┼───────────────────────────────────┐
│                      │          Server                   │
│                NestJS 12 API                             │
│  ┌───────────────────┴───────────────────────────────┐   │
│  │              Global Middleware                    │   │
│  │  Helmet · Compression · CookieParser              │   │
│  │  RequestIdMiddleware (X-Request-Id) · JSON parser │   │
│  │  ValidationPipe · CORS · ThrottlerGuard           │   │
│  │  GlobalExceptionFilter · API Versioning (/api/v1) │   │
│  └───────────────────┬───────────────────────────────┘   │
│                      │                                   │
│  ┌──────────┐  ┌─────┴────┐                               │
│  │   Auth   │  │  Users   │                               │
│  │  Module  │  │  Module  │                               │
│  └────┬─────┘  └─────┬────┘                               │
│       └──────────────┘                                   │
│                      │                                   │
│               ┌──────┴──────┐                            │
│               │   TypeORM   │                            │
│               └──────┬──────┘                            │
└──────────────────────┼───────────────────────────────────┘
                       │
                ┌──────┴──────┐
                │ PostgreSQL  │
                └─────────────┘
```

---

<a id="section-2"></a>

## 2. Server Architecture

<a id="section-2-1"></a>

### 2.1 Module Dependency Graph

The tree below is the Nest module wiring. The import graph between the modules of every workspace
is generated from the code: `architecture/dependency-graph.md` ([section 8](#section-8), "Dependency graph"). The
containers, their connections, the image builds and the delivery are generated as well:
`architecture/docker-graph.md` ([section 8](#section-8), "Docker graph"). The regions, the pool, the entity
links and the queues are in the fact file `architecture/system-model.json` ([section 8](#section-8), "System
model"), and `architecture/README.md` draws them at one glance ([section 8](#section-8), "System overview").

```
CoreModule.forRoot() (Dynamic Root Module)
│
├── ConfigModule.forRoot({ isGlobal: true, validationSchema: configValidationSchema })
│     ├── Reads .env (no custom `load` factory - values come straight from the environment)
│     └── Joi schema (config-validation.schema.ts) validates DB_*, JWT_*, APPLICATION_PORT, ENVIRONMENT at startup;
│           coerced values + defaults are what ConfigService.get() returns, so a malformed env var aborts bootstrap
│
├── CacheModule.registerAsync({ isGlobal: true })
│     ├── REDIS_URL set → @keyv/redis adapter passed as `stores: [...]` (shared Redis store)
│     │     └── built by redis-cache.store.ts; a singular `store` key is silently
│     │           ignored by the provider factory and degrades to in-memory
│     │     └── raw commands (CacheVersionCounter, FailedAttemptCounter, SingleUseTokenLedger)
│     │           take the client from redisClientOf: it opens the lazy adapter connection
│     │           first, and after a failed connect returns the closed client for 5 s, so the
│     │           command fails at once and the caller falls back
│     └── REDIS_URL absent → in-memory store (local dev fallback)
│
├── ScheduleModule.forRoot()
│     └── Enables @Cron decorators
│
├── ShutdownWaitService (core/shutdown-wait.service.ts; provided and exported by CoreModule)
│     ├── run(job) — each @Cron and @Interval method runs its body through it; a job that fires after the shutdown starts does not run
│     ├── track(work) — a write that no request awaits (AuditService.logFireAndForget), and the close of each SSE response (NotificationsController.stream)
│     ├── stopping$ — emits once at the start of the shutdown (a replay, so a late subscriber sees it); each SSE stream completes on it (NotificationsService.openStream)
│     └── beforeApplicationShutdown() — emits stopping$ first, then one wait for all open runs, writes and stream closes, at most SHUTDOWN_WAIT_MS (5 s, below the Docker stop grace of 10 s),
│           before TypeORM destroys the data sources in onApplicationShutdown; logs at error the count of tasks that did not end.
│           The resources that a job uses close after it: the Redis bus publisher and the flag broadcast timer in onApplicationShutdown
│
├── TypeOrmModule.forRootAsync()
│     └── postgres.config.ts → pg driver
│
├── ThrottlerModule.forRootAsync([
│     { ttl: 60000, limit: 120 },                              // default: 120 req/min globally (SPA-wide soft ceiling; sensitive routes tightened per-route)
│     { name: 'login-long-window', ttl: 900000, limit: 5000 } // effectively disabled globally; login overrides to 3 req/min (default) + 4 req/15min (long window, below the 5-attempt lockout); every mfa route and the profile password branch take the same 4 req/15min
│   ])
│     ├── Options built by buildThrottlerOptions(REDIS_URL) (throttler-options.ts)
│     ├── REDIS_URL set → RedisThrottlerStorage (sorted-set sliding window, shared across instances)
│     ├── REDIS_URL absent → MemoryThrottlerStorage (own sliding window, the same algorithm as RedisThrottlerStorage, single instance)
│     │     └── both satisfy DecrementableThrottlerStorage; the library's own storage does not declare decrement, so wiring one that lacks it is a compile error rather than a silently skipped refund
│     ├── LoginThrottlerGuard via APP_GUARD (global rate limiting; refunds the login-long-window increment on any response < 400, so only failed attempts spend that budget)
│     │     └── @CountFailuresOnlyWhenBody('password') on PATCH /auth/profile (failure-counter.decorator.ts): the counter reads only the requests that carry the field, so a name edit keeps the SPA-wide ceiling and never spends the password budget; every step-up route (a StepUpFactorsDto or MfaSetupDto body) gets it from @StepUpRoute (step-up-route.decorator.ts), with 'currentPassword' and 'code' ('currentPassword' for MfaSetupDto), so a request that presents only a reauth_proof spends nothing
│     └── @SkipThrottle() on billing webhook receivers (providers deliver from few egress IPs → one shared per-IP bucket; authenticity = signature/re-fetch, ingestion idempotent)
│           └── WebhookIpAllowlistGuard bounds the now-unthrottled receivers: 403 unless req.ip matches BILLING_WEBHOOK_IP_ALLOWLIST (IP/CIDR CSV, IPv6 ok; empty = disabled for dev/e2e; malformed entry fails bootstrap; prod default = published Paddle + YooKassa egress ranges in docker-compose.yml). Runs before the YooKassa payment re-fetch, closing the forced-outbound-call hole (unsigned YooKassa notifications); defense in depth for HMAC-verified Paddle
│
├── LoggerModule (nestjs-pino, @Global)
│     ├── Structured JSON logging via Pino for all NestJS Logger instances
│     ├── autoLogging: false (HTTP request logging delegated to RequestLoggingMiddleware)
│     ├── Options built by buildLoggerOptions (core/logger-options.ts)
│     ├── hooks.logMethod: moves an Error passed after the message into `err` (pino drops a printf value with no placeholder)
│     ├── serializers.err: allowlist type/message/stack/code, email addresses masked (no QueryFailedError.parameters, no axios config)
│     ├── serializers.req: allowlist id/method/url/remoteAddress + user-agent/x-request-id/content-type headers, url through redactSensitiveQuery (no Authorization, no Cookie, no query)
│     └── Non-production: pino-pretty with color + single-line output; production: raw JSON
│
├── middleware/
│     ├── RequestIdMiddleware (applied globally)
│     │     ├── Accepts incoming X-Request-Id only if it matches `^[A-Za-z0-9_-]{1,64}$`
│     │     ├── Generates UUID v4 when header is absent, empty, oversize, malformed, or repeated (array)
│     │     ├── Propagates X-Request-Id in response headers for tracing
│     │     └── Writes the validated value to req.requestId, which extractAuditContext reads
│     ├── RequestLoggingMiddleware (applied globally, skips /api/v1/health)
│     │     ├── Logs HTTP method, URL, status code, duration, X-Request-Id on response finish
│     │     ├── redactSensitiveQuery (shared/src/utils/redact-url.ts) replaces the code, state and token query values (OAuth callback) with REDACTED
│     │     ├── Log level: error (5xx), warn (4xx), log (2xx/3xx)
│     │     └── Filterable via REQUEST_LOG_LEVEL env var (all | warn | error)
│     ├── NoStoreMiddleware (applied globally)
│     │     ├── Sets Cache-Control: no-store before the handler, so refusals carry it too
│     │     └── The SSE stream replaces it in writeHead with the Nest value (private, no-cache, no-store, ...); a route with another policy uses @Header
│     └── OriginGuardMiddleware (applied globally; on only when the region of the pool has an apiSubdomain, MR-16)
│           ├── RegionService.requiredOrigin: the origin of CLIENT_URL; a pool with an API host of its own and no CLIENT_URL refuses to start
│           ├── A request other than GET, HEAD or OPTIONS with another Origin (also "null") gets a keyless 403 "Origin not allowed" before the handler
│           └── A request with no Origin passes only with no Cookie header (a provider webhook); a cookie with no Origin is refused, because Firefox before 70 and Edge before 79 sent no Origin on a POST
│
├── MetricsModule (@Global)
│     ├── PrometheusModule — exposes GET /metrics (excluded from /api prefix, internal Docker network only)
│     │     └── Default Node.js metrics: heap, GC, event loop lag (eventLoopMonitoringPrecision = EVENT_LOOP_RESOLUTION_MS, 10 ms), process CPU
│     ├── providers:
│     │     ├── nodejs_heap_size_limit_bytes Gauge — collect callback reads v8.getHeapStatistics().heap_size_limit (runtime.gauges.ts)
│     │     ├── cgroup_memory_bytes Gauge {kind=working_set|limit} — async collect callback reads the cgroup v2 (else v1) memory files; no series outside a container (runtime.gauges.ts)│     │     ├── MetricsService — starts each closed-label counter series at 0 in its constructor; startPermissionDenials(pairs) (called by ResourceSyncService with the @RegisterResource pairs); recordHttpRequest({ method, route, statusCode }, durationMs | null), recordAuthEvent(event), recordMailJob(outcome), recordCacheAccess(cache, outcome), recordUnmatchedOffSessionCharge(provider), recordBreachLookup(outcome), recordAuditWriteFailure(action)
│     │     ├── http_requests_total Counter {method, route, status_code}
│     │     ├── http_request_duration_seconds Histogram {method, route, status_code} — 10 buckets 5ms–5s
│     │     ├── auth_events_total Counter {event} — login_success, login_failure, token_refresh_*, logout, register
│     │     ├── SseConnectionsRef (SSE_CONNECTIONS_REF token) — shared ref overridden by NotificationsService constructor
│     │     ├── sse_connections_active Gauge — collect callback reads SseConnectionsRef.getCount() at each scrape
│     │     ├── MailQueueRef (MAIL_QUEUE_REF token) — shared ref wired by MailProcessor to queue.getJobCounts(); no-ops when no queue (REDIS_URL unset)
│     │     ├── mail_queue_jobs Gauge {state} — async collect callback reads MailQueueRef.getJobCounts() at each scrape
│     │     ├── mail_jobs_processed_total Counter {outcome=completed|retried|failed} — incremented by MailProcessor @OnWorkerEvent('completed'|'failed'); a failed attempt that BullMQ retries is `retried`
│     │     ├── http_server_errors_total Counter — no label; each answer with a status of 500 or above
│     │     ├── billing_off_session_charges_unmatched_total Counter {provider} — incremented by BillingEventReducer when a confirmed off-session charge matches no pending invoice; no customer label (cardinality)
│     │     ├── password_breach_lookups_total Counter {outcome=clean|breached|unavailable} — incremented by BreachedPasswordService on every set-password path; `unavailable` is the fail-open branch and is the only signal that the check went dark
│     │     ├── audit_write_failures_total Counter {action} — incremented by AuditService.logFireAndForget when a row is lost; every AuditAction value starts at 0 so the first loss is an increase
│     │     ├── settings_heartbeat_age_seconds Gauge — collect callback reads the age of the settings heartbeat in the settings database of the pool; no series while it cannot be read (MR-D16)
│     │     ├── billing_catalog_change_age_seconds Gauge — collect callback reads the age of the last BILLING_CATALOG_CHANGE audit row of the pool; no series before the first one (MR-D17)
│     │     ├── billing_catalog_watch_age_seconds Gauge — collect callback reads the age of `taken_at` of billing_catalog_snapshot (MR-D17)
│     │     └── db_pool_connections Gauge {pool=regional|settings, state=total|idle|waiting} — collect callback reads the pg pool (DataSource.driver.master) of each of the two data sources at each scrape, after one setImmediate; emits nothing for a pool that is uninitialized or not pg
│     ├── middleware (applied by CoreModule.configure):
│     │     └── HttpMetricsMiddleware (global, after RequestLoggingMiddleware)
│     │           ├── Records each answer on res 'close': the sent status, so guard, middleware and filter refusals and 404s count; 499 when the client closed before the answer
│     │           ├── Skips health probes and /metrics (isObservabilityPoll, shared with RequestLoggingMiddleware)
│     │           ├── A server-sent event stream counts once and records no duration
│     │           └── route label = the Express route template (req.route.path, e.g. /api/v1/users/:id),
│     │               never the raw path: a path value can be an email or an IP address and has no bound
│     └── exports: MetricsService, SSE_CONNECTIONS_REF, MAIL_QUEUE_REF
│
├── RegionModule (core/region/)
│     └── RegionService — DATA_REGION of the pool (validated at boot, section 12.3)
│
├── RegionRegistryModule (core/region-registry/; section 12.8, MR-D12)
│     ├── RegionRegistryEntry — settings table region_registry: the public status of each region
│     ├── RegionRegistryService — publicRegions() (the home region always), setPublic() (a settings
│     │     write through writeSettings, audit REGION_STATUS_UPDATE; a repeat writes nothing),
│     │     assertServesCountry() (residenceOtherRegion while the region is public, else
│     │     residenceRegionNotServed; AuthModule imports this module)
│     └── RegionRegistryApiModule — the controllers, a module of their own because they need AuthModule
│           ├── RegionConfigController — GET /api/v1/config/region, public: { region, publicRegions }
│           └── RegionsAdminController — PUT /api/v1/admin/regions/:region { public }, update:Region
│                 (@RegisterResource 'regions', no grant seeded: super administrators only)
│
├── SettingsChangeLogModule (core/settings-change-log/; imported by CaslModule, which
│     re-exports it, and by FeatureFlagsModule; section 12.8, MR-20 and MR-D2)
│     ├── triggers of migration add-settings-change-log write `settings_change_log` (version,
│     │     table, operation, the key of each row) for each change of the 9 tables of
│     │     SETTINGS_TABLES; an update that changes nothing, or only `updated_at` or
│     │     `last_synced_at`, writes nothing; `settings_change_epoch` holds the epoch
│     │     and the heartbeat of the primary, `settings_change_applied` the applied version of the pool
│     ├── lockSettingsLog(em) — the first statement of every settings write of a service
│     ├── SettingsHeartbeatService.beat() — @Interval 10 s, on the home pool only, once per pool:
│     │     writes `heartbeat_at` (MR-D16)
│     └── SettingsChangeLogService
│           ├── applyPending() — after the commit of a settings write: waits for the apply
│           │     lock (10 s at most) and applies on its connection; reads the log and the
│           │     epoch through the settings data source
│           ├── deleteOrphanRows(managers, kind) (data-sources.ts) — used by the listeners:
│           │     regional ids first, settings rows second, then the delete of the missing
│           ├── poll() — @Interval 5 s, skips when another node applies
│           ├── removeOldEntries() — @Cron daily, entries older than 7 days; only on the
│           │     home pool (`RegionService.writesSettings`, MR-22)
│           └── emits SettingsChangedEvent for each batch; listeners: RbacSettingsChangedListener
│                 (holder lists, subject map, membership rows of a deleted role),
│                 FeatureFlagChangedListener, CatalogChangedListener (entitlements),
│                 NotificationsListener. A first apply, another epoch or entries lost to the
│                 retention drop every settings cache (a rebase)
│
├── interceptors/
│     └── RESPONSE_SERIALIZER: ClassSerializerInterceptor via APP_INTERCEPTOR (global; applies @Exclude and the @SerializeOptions groups of the controller to every JSON response and every SSE event; no controller registers its own)
│
├── filters/
│     └── GlobalExceptionFilter via APP_FILTER
│           ├── Standardized error response shape
│           ├── TypeORM error mapping (QueryFailedError → PG codes)
│           ├── EntityNotFoundError → 404
│           └── Centralized logging (5xx error, 4xx warn)
│
├── common/
│     ├── dtos/
│     │     ├── cursor-pagination-query.dto.ts → CursorPaginationQueryDto (cursor, limit, sortBy, sortOrder)
│     │     ├── cursor-paginated-response.dto.ts → CursorPaginatedResponseDto<T> (data, meta)
│     │     ├── list-query.dto.ts → ListQueryDto(spec), ListCursorQueryDto(spec): a list DTO from its shared definition
│     │     ├── entity-cursor-query.dto.ts → the admin catalog DTOs, each ListCursorQueryDto(<definition>)
│     │     └── index.ts → barrel export
│     ├── utils/
│     │     ├── escape-like.ts → escapeLikePattern() for LIKE queries
│     │     ├── hash-token.ts → hashToken() SHA-256 for refresh tokens
│     │     ├── with-transaction.util.ts → withTransaction<T>(dataSource, fn) wrapper
│     │     └── audit-context.util.ts → extractAuditContext(req) → { ip, requestId }
│     │           reads req.requestId (the sanitised value RequestIdMiddleware wrote), never the raw header
│
├── MailModule (@Global)
│     ├── providers: MailService (nodemailer; Handlebars layout, EN/RU per user.locale)
│     │     ├── Console transport (local env — logs to stdout)
│     │     └── SMTP transport (prod — the `mail` relay of the cell, DKIM signed by the server with SMTP_DKIM_*; STARTTLS required on 587 when authenticated, implicit TLS on 465 or SMTP_SECURE=true; an unauthenticated relay or local sink exempt)
│     ├── Transactional messages (the complete set; each caller sends fire-and-forget)
│     │     ├── Verification link - register, resend, OAuth-created account, admin email change
│     │     ├── Password-reset link - forgot-password request
│     │     ├── Email change - confirmation to the new address, alert and completion notice to the old address
│     │     ├── Password changed - self-service change, administrator change, completed reset (the body names the source)
│     │     └── Sign-in provider linked / unlinked - the body names the provider
│     │           The notices above carry no action link, and the unlink notice is sent after the transaction commits
│     └── exports: MailService
│
├── AuditModule (@Global)
│     ├── imports: TypeOrmModule.forFeature([AuditLog])
│     ├── providers:
│     │     ├── AuditService
│     │     │     ├── log(params, manager?) — awaited, throws on error; with a manager it writes in that transaction
│     │     │     └── logFireAndForget(...) — not awaited; a lost row is logged and increments audit_write_failures_total (self-service actions, refusals, billing-admin @LogAudit, a new usage record);
│     │     │           the shutdown waits for the open writes (ShutdownWaitService.track)
│     │     └── AuditCleanupService
│     │           └── @Cron(EVERY_DAY_AT_MIDNIGHT) — deletes entries older than AUDIT_LOG_RETENTION_DAYS days (default 90)
│     ├── exports: AuditService
│     └── Entity: AuditLog (id, action, actorId, actorEmail, targetId, targetType, details JSONB, ipAddress, requestId, createdAt)
│           AuditService.log truncates actorEmail, targetId, targetType, ipAddress and requestId to 255 characters
│           (AUDIT_FIELD_MAX_LENGTH) before the insert, because the columns are unbounded varchar.
│           createdAt is timestamptz(3): the audit log list sorts and pages on it
│
├── AuditApiModule (the read API of the log; apart from the global AuditModule, which every module imports)
│     ├── imports: TypeOrmModule.forFeature([AuditLog]), AuthModule (for @Authorize)
│     ├── providers: AuditLogListService — list(query): applyList over AUDIT_LOG_LIST_QUERY
│     └── controllers: AuditLogsAdminController
│           └── GET /admin/audit-logs — @RegisterResource 'audit' (subject AuditLog, action search),
│                 @Authorize(['search', 'AuditLog']); the rows of the region of the pool (MR-05);
│                 settingsOutcome is @Exclude, so the response is AuditLogResponse
│
├── EventEmitterModule.forRoot() (@Global)
│     └── Provides EventEmitter2 globally; used for cross-module events — preferred pattern over
│         forwardRef for side effects that cross module boundaries. Events: UserDeletedEvent,
│         UserCreatedEvent, UserUpdatedEvent, UserRestoredEvent
│         (from UsersController; UserCreatedEvent also from AuthService.register and OAuthService,
│         UserUpdatedEvent also from AuthService.confirmEmailChange, AuthController.updateProfile
│         and RolesController), UserRoleChangedEvent (from RolesController). Consumed by
│         NotificationsListener (SSE push) and BillingUserDeletedListener — all best-effort,
│         dispatched with emit() and never awaited.
│         The two session-revocation events are the exception: both are emitted with emitAsync()
│         and awaited — UserSessionRevocationRequiredEvent by UsersController (admin password
│         change, admin email move, deactivation, soft delete), UserRoleChangedEvent by RolesController (role assign, role
│         unassign). Their revocation handlers, SessionRevocationListener and
│         UserRoleChangedListener, are registered with { suppressErrors: false } so a failed
│         revocation fails the request instead of returning 200 with the target's tokens alive.
│         Nest's subscriber loader swallows listener errors by default, so both halves — emitAsync
│         and suppressErrors: false — are required for the failure to surface.
│         RoleRenamedEvent and RoleDeletedEvent are emitted with emitAsync() by RoleService INSIDE
│         the transaction that renames or deletes the role, and carry its EntityManager.
│         RoleRulesListener ({ suppressErrors: false }) rewrites the flag role rules through that
│         manager, so a failed rewrite rolls the role write back and fails the request. The flag
│         caches are reset by the settings change log, which applies only committed rows.
│         UserRoleChangedListener is the only handler of UserRoleChangedEvent; the client learns
│         of the change from the heartbeat check of its stream (session_invalidated)
│
├── AuthModule
│     ├── imports: UsersModule, CaslModule, CaptchaModule,
│     │           BreachedPasswordModule, EntitlementsModule,
│     │           PassportModule, JwtModule,
│     │           TypeOrmModule.forFeature([RefreshToken, OAuthAccount, Role,
│     │           Permission, RolePermission, Resource, Action, User])
│     │     └── The EntitlementsModule edge is one-way and exists so the
│     │         concurrent-session allowance can be plan-driven. It does not
│     │         close a cycle with BillingModule → AuthModule: EntitlementService
│     │         injects five billing repositories, the cache and metrics, and
│     │         nothing from auth. It appeared unreachable from auth only because
│     │         the file sat under modules/billing/; it now lives at
│     │         modules/entitlements/, a peer of auth and billing, so the path
│     │         matches the role. Its only remaining reach into billing is
│     │         billing/entities/ for the five rows it reads — a schema
│     │         dependency, the same kind AuthModule already has on
│     │         users/entities/user.entity
│     ├── providers:
│     │     ├── AuthService (login, register, loginWithOAuth, verifyEmail, forgotPassword, resetPassword)
│     │     ├── LocalStrategy (email/password → Passport)
│     │     ├── JwtStrategy (Bearer token → Passport; extracts roles; requires the
│     │     │   `access` token purpose + non-empty sub; pins issuer/audience/algorithm;
│     │     │   requires a `sid` naming a session that still holds a live refresh row)
│     │     ├── jwt-module-options.factory.ts — single source of sign + verify options,
│     │     │   so issuer/audience/algorithm cannot drift between the two;
│     │     │   JwtStrategy reads buildJwtVerification + readJwtMinIat from it;
│     │     │   readJwtExpirationSeconds is the one reader of JWT_EXPIRATION, and
│     │     │   issuedBeforeMinIat is the one JWT_MIN_IAT compare (strategy,
│     │     │   purpose tokens, refresh)
│     │     ├── PurposeTokenService (verify(token, purpose) for the five non-access
│     │     │   tokens: OAuth link/data/re-auth, step-up proof, two-factor pending;
│     │     │   checks the purpose, requires iat, refuses iat below JWT_MIN_IAT)
│     │     ├── GoogleStrategy (conditional, if GOOGLE_CLIENT_ID set)
│     │     ├── FacebookStrategy (conditional, if FACEBOOK_CLIENT_ID set)
│     │     ├── VkStrategy (conditional, if VK_CLIENT_ID set)
│     │     ├── RefreshTokenService (the one reader of JWT_REFRESH_EXPIRATION on the
│     │     │   row side, as lifetimeSeconds; buildRow hashes the token and sets
│     │     │   expires_at for the sign-in row and the rotation row alike;
│     │     │   createRefreshToken stamps session_started_at,
│     │     │   the anchor of the absolute session lifetime; deleteBySessionId ends
│     │     │   one session with its revoked ancestors, which is what the cap uses;
│     │     │   pruneOldestTokens deletes the oldest sessions whole in the same way;
│     │   findLiveSessions, deleteUserSession and deleteOtherSessions back the
│     │   session list and never touch another account)
│     │     ├── SessionIssuerService (issueSession(user, userAgent) — the single place a
│     │     │   sign-in becomes a session: generateTokens → createRefreshToken →
│     │     │   pruneOldestTokens(maxSessionsFor). AuthService.login delegates to
│     │     │   it and carries no session logic of its own. The session the
│     │     │   browser replaces ends outside it:
│     │     │   AuthService.endPresentedSession(refresh cookie) runs before
│     │     │   AuthService.login in SignInCompletionService.complete, the shared
│     │     │   last step of the password, second-factor and provider paths (so the
│     │     │   prune never evicts another device for it). A provider sign-in
│     │     │   reaches it at POST /auth/oauth/exchange (POST /auth/oauth/signup
│     │     │   for a new account), never at the callback,
│     │     │   because only the exchange carries the refresh cookie. Token rotation
│     │     │   deliberately does NOT go through it: it replaces one session inside a
│     │     │   revoke-then-insert transaction and runs no prune, because the session
│     │     │   count is unchanged. The revoke is conditional on the row still being
│     │     │   unrevoked and the loser of a concurrent rotation is answered 401, so
│     │     │   one presented token can never yield two live successors.
│     │     │   The reuse detector has one exception: a replay of the immediate
│     │     │   predecessor of an unused successor, at any age, is a lost rotation
│     │     │   response. It deletes that one session
│     │     │   (RefreshTokenService.findLostResponseSuccessor, the ordering and
│     │     │   the age run in SQL), answers 401 and writes TOKEN_REFRESH_FAILURE
│     │     │   'lost_response_replay' with sessionId, replayAgeMs and sameIp.
│     │     │   AuthService.refreshTokens also enforces the absolute session
│     │     │   lifetime: SESSION_ABSOLUTE_MAX_MS (30 days by default, or the
│     │   refresh window when that is longer; 0 disables)
│     │     │   against tokenDoc.sessionStartedAt, which the rotation carries over
│     │     │   unchanged. Past the cap the route answers 401
│     │     │   errors.auth.sessionExpired and deletes the whole session. The check
│     │     │   sits after the reuse detector, so a replay is still reported as a
│     │     │   possible compromise, and before the JWT_MIN_IAT branch. That
│     │     │   branch deletes the whole session too, so a replay of a cookie
│     │     │   refused for key rotation is an unknown token, not a reuse signal.
│     │     │   The refusal of a deactivated account deletes the whole session
│     │     │   the same way)
│     │     ├── SessionLimitService (maxSessionsFor(userId) →
│     │     │   EntitlementService.limitFor(userId, 'sessions') ?? MAX_CONCURRENT_SESSIONS,
│     │     │   so a paid allowance survives whichever sign-in path the user takes.
│     │     │   Fails open by design: a rejection from the
│     │     │   resolver is caught and degrades to the constant, because a billing
│     │     │   outage must never become a login outage, and never resolves to 0)
│     │     ├── OAuthAccountService (unlinkProvider runs the last-login-method check
│     │     │   and the delete in one transaction holding a FOR UPDATE lock on the user
│     │     │   row, so concurrent unlinks serialize instead of both passing the check;
│     │     │   returns the address and locale it read, so the caller notifies the owner
│     │     │   after the commit)
│     │     ├── TokenCleanupService (@Cron daily)
│     │     ├── PermissionService (getPermissionsForUser cached 2min, hasPermission,
│     │     │   getRoleNamesForUser cached 2min, both keyed by a CacheVersionCounter of
│     │     │   the user, invalidateUserCache increments it; each entry also stores a
│     │     │   global version, which invalidateAll increments on a rebase of the
│     │     │   settings change log; findHolderIds reads the holders of roles on the
│     │     │   manager of the apply; rows of all roles
│     │     │   dedup only when effect, resource, action AND conditions are equal, so two
│     │     │   deny roles on one permission both apply)
│     │     ├── RoleService (CRUD, assign/remove role to user with instance-level check +
│     │     super-role escalation prevention, assign/remove permissions). Every public
│     │     method that reads or writes one role takes a REQUIRED `ability: AbilityOrSystem`
│     │     and runs the instance check itself (§2.5). Membership
│     │     changes resolve the target user first (404 when missing or soft-deleted),
│     │     so the instance check always runs and the raw user_roles write can never
│     │     reach a deleted account
│     │     ├── CaslAbilityFactory (resolveForUser(userId) is the one entry point for
│     │     │   PermissionsGuard, AuthController, UsersController and NotificationsService:
│     │     │   it loads the roles + permissions of the user through PermissionService and
│     │     │   calls createForUser; createForUser loads the resource subject maps and builds
│     │     │   AppAbility from roles + permissions through the pure buildAbility() in
│     │     │   casl/build-ability.ts, which check:grant-scope also calls. buildAbility passes
│     │     │   the raw rules of compileAbilityRules() (shared/src/utils/ability-rules.ts,
│     │     │   also called by the mock buildAbilityForUser) to createMongoAbility; it delegates
│     │     │   condition translation to resolveConditions() in shared/src/utils/resolve-conditions.ts —
│     │     │   one pure function that merges each branch of PermissionCondition into a single
│     │     │   MongoQuery in a fixed order ownership → fieldMatch → userAttr → custom via
│     │     │   Object.assign (later writes win, except the protected ownership.userField key —
│     │     │   a later branch writing it would widen the owner scoping, so the collision
│     │     │   vetoes the permission). The custom branch applies the runtime
│     │     │   operator allow-list via validateMongoQueryKeys() — the same check the DTO
│     │     │   validator runs, so any $-key outside ALLOWED_MONGO_OPERATORS (including
│     │     │   $where/$function/$expr) and any prototype-pollution key vetoes the entire
│     │     │   permission; also vetoes
│     │     │   fail-closed any malformed branch shape (validated by the shared finders in
│     │     │   shared/utils/permission-condition-shape.ts — non-array/empty-array fieldMatch
│     │     │   values, non-string userAttr attributes, invalid ownership.userField, any
│     │     │   $-prefixed key or attribute name), an unknown
│     │     │   userAttr attribute, invalid/non-object custom JSON, and restriction branches
│     │     │   resolving to an empty query — partial resolution is never registered (it would
│     │     │   silently widen the authored restriction); the factory registers nothing for a vetoed allow and an
│     │     │   unconditional cannot() for a vetoed deny; a branch-less condition (bare effect)
│     │     │   still registers unconditionally; partitions
│     │     │   permissions by conditions.effect (allow first, deny last) so CASL's
│     │     │   last-matching-rule semantics let a deny override a prior allow — deny branches
│     │     │   call cannot() instead of can(), carrying the same MongoQuery conditions; logs
│     │     │   unknown resources via Logger; produces packed rules via packRules() for
│     │     │   GET /permissions. Add a new condition type by adding a branch to
│     │     │   resolveConditions() and extending shared/types/role.types.ts PermissionCondition
│     │     │   with the new optional field.)
│     │     ├── SessionRevocationListener (@OnEvent('UserSessionRevocationRequiredEvent',
│     │     │   { suppressErrors: false }) — calls AuthService.revokeAllUserSessions, which
│     │     │   deletes refresh tokens and sets tokenRevokedAt.
│     │     │   The stamp is the rule: a session that started before it is not live
│     │     │   (hasLiveSession, findLiveSessions) and its refresh is refused with
│     │     │   reason session_revoked, which also ends a row that a sign-in commits
│     │     │   after the delete. The delete removes the rows that nobody presents again)
│     │     └── UserRoleChangedListener (@OnEvent('UserRoleChangedEvent',
│     │         { suppressErrors: false }) — calls AuthService.revokeAllUserSessions;
│     │         triggered on role assign/remove. RoleService drops the permission cache
│     │         itself, so SYSTEM_ABILITY callers that emit no event get it too. RolesController
│     │         awaits the emit, so a failed revocation fails the role change with a 500)
│     ├── guards:
│     │     ├── JwtAuthGuard — registered globally as APP_GUARD in CoreModule.
│     │     │   Every endpoint requires a valid Bearer token unless the handler or
│     │     │   controller is marked with @Public(). The guard reads IS_PUBLIC_KEY
│     │     │   metadata via Reflector and short-circuits to true on a match.
│     │     ├── PermissionsGuard — checks resolved permissions; admin bypasses DB call
│     │     ├── MfaRequiredGuard — refuses an account that holds a super role and
│     │     │   owes a two-factor enrolment, while MFA_REQUIRED_FOR_ADMINS is on
│     │     ├── @Public() decorator — opt-out marker for endpoints that must be
│     │     │   reachable without authentication (login, register, password reset,
│     │     │   OAuth init/callback, /metrics, /health/*).
│     │     └── @Authorize([action, subject]) decorator — combines MfaRequiredGuard,
│     │         PermissionsGuard +
│     │         typed @RequirePermissions([Actions, Subjects]) tuples (JwtAuthGuard
│     │         is already global). Both take a non-empty tuple, so a zero-argument
│     │         call is a compile error — an empty check list passes the guard, and
│     │         via getAllAndOverride would also cancel a class-level @Authorize.
│     ├── controllers: AuthController (includes GET /permissions), OAuthController,
│     │               RolesController (CRUD + permission assignment + user assignment),
│     │               SessionsController (GET/DELETE /auth/sessions: list the devices,
│     │               end one or all others, step-up session_revoke, scoped by user id)
│     ├── CaptchaModule (re-exported)
│     │     ├── CaptchaService (holds the CaptchaVerifier that CAPTCHA_PROVIDER
│     │     │     selects, or none; isEnabled() true only with a verifier;
│     │     │     getConfig() gives the public CaptchaConfigResponse; verify()
│     │     │     passes through with no verifier and refuses an empty token)
│     │     ├── TurnstileVerifier (the only CaptchaVerifier: Cloudflare
│     │     │     siteverify via fetch, fails closed on network errors. 2.5 s
│     │     │     timeout, the same bound the breach lookup uses: an endpoint that
│     │     │     accepts the connection and never answers cannot hold a request
│     │     │     handler. The config validation requires both TURNSTILE_* keys
│     │     │     when it is selected and refuses them when it is not)
│     │     ├── CaptchaRequiredGuard (route-level @UseGuards on /register,
│     │     │     /forgot-password and /resend-verification - the three
│     │     │     unauthenticated routes that mail a caller-named address;
│     │     │     runs after the global LoginThrottlerGuard so
│     │     │     `X-RateLimit-Remaining` is already on the response. Soft-trigger:
│     │     │     when remaining ≤ 1, requires a `captchaToken` in the body and
│     │     │     verifies it via CaptchaService. No-op when CAPTCHA is disabled.
│     │     │     Fails closed (500 CAPTCHA_GATE_FAILURE) when the header is
│     │     │     missing or does not parse to a finite number.)
│     │     └── CaptchaController — GET /api/v1/auth/captcha-config, public
│     │           configuration consumed by the client to decide whether to lazy-load
│     │           the Turnstile script
│     ├── BreachedPasswordModule (its own module, not a provider of AuthModule,
│     │     because UsersModule sets passwords too and importing AuthModule there
│     │     would close a cycle)
│     │     ├── lookupBreachedPassword() — plain function, no Nest dependency, so
│     │     │     seed-admin.ts applies the same rule outside an app context.
│     │     │     k-anonymous: sends the first 5 hex characters of the SHA-1 to the
│     │     │     range endpoint and compares suffixes locally, with Add-Padding on
│     │     │     (decoys carry a count of 0, so a match counts only above 0)
│     │     └── BreachedPasswordService.assertNotBreached(password, context) — first
│     │           the local check (shared localPasswordRefusal: common-password list
│     │           plus product name, email local part and names, no network) with
│     │           422 PASSWORD_TOO_COMMON; then 422 PASSWORD_BREACHED on a listed
│     │           value. Fails OPEN, inverted from CaptchaService: an
│     │           unreachable blocklist accepts the password, logs, and increments
│     │           password_breach_lookups_total{outcome="unavailable"}. 2.5 s timeout.
│     │           Called by AuthService.register, AuthService.resetPassword,
│     │           UsersService.create and UsersService.update — the four paths that
│     │           SET a password. Never on a verify path, so an owner whose password
│     │           is listed can still sign in to replace it
│     ├── password-hash (common/utils/password-hash.ts) — the only bcrypt caller for
│     │     a user password. hashPassword gives bcrypt HMAC-SHA-256(fixed key, password)
│     │     in base64 (44 characters), so the 72 bytes bcrypt reads no longer limit a
│     │     password; verifyPassword takes users.password_hash_version and matches
│     │     only version 2 (pre-hashed). Version 1 (bcrypt over the raw value) is
│     │     gone: migration 1796215374026 removed each such password. Every password
│     │     field, set or verify, caps at MAX_PASSWORD_LENGTH (128 characters).
│     │     LoginDto never runs (the route has no @Body()), so LocalStrategy applies its
│     │     caps: an address over 255 or a password over 128 becomes '' and gets a 401
│     └── exports: AuthService, PermissionService, RoleService, CaslAbilityFactory
│
├── NotificationsModule
│     ├── providers:
│     │     ├── NotificationsService — Map<userId, Map<connectionId, Subject<MessageEvent>>>
│     │     │     ├── createStream(userId, connectionId) → Subject<MessageEvent>
│     │     │     ├── closeStream(userId, connectionId) — completes subject, removes map entry
│     │     │     ├── openStream(userId, sessionId, connectionId) — the subject merged with a heartbeat
│     │     │     │     that starts with one frame at once and calls RefreshTokenService.hasLiveSession; a dead session gets
│     │     │     │     session_invalidated as the last frame and the stream completes;
│     │     │     │     throws 429 when the user already has MAX_SSE_STREAMS_PER_USER (10) streams
│     │     │     ├── push(userId, event: NotificationEvent) — pushes to all connections for userId
│     │     │     ├── pushToAll(event: NotificationEvent) — pushes to all connected users
│     │     │     ├── pushToUsers(userIds, event) — keeps the ids with a stream on any instance
│     │     │     │     (this instance and NotificationsBus.connectedUserIds) and sends one push
│     │     │     │     with them; no connected id, no push and no bus message
│     │     │     ├── pushToAuthorized(event, allows: (ability) => boolean, grant: { action, subject })
│     │     │     │     — two queries with no join (PermissionService.filterGrantHolders, no
│     │     │     │     cache: the user_roles rows of the live users, then the roles among them
│     │     │     │     that are super or allow `grant`) keep the connected users that hold
│     │     │     │     such a role; only their
│     │     │     │     CASL abilities are resolved per push, 50 at a time, and the push goes to
│     │     │     │     those that `allows` passes; a failed query skips the push (fail closed);
│     │     │     │     the users of every instance (NotificationsBus.connectedUserIds) are checked
│     │     │     │     on the sending instance, so only the allowed user IDs go to the bus
│     │     │     └── each push goes to the connections of this instance, then to NotificationsBus.publish
│     │     ├── UserNotificationsService — the stored notices (entity UserNotification,
│     │     │     table user_notifications); notify(userId, content) stores the row, pushes
│     │     │     notification_created and sends MailService.sendUserNotice; a soft-deleted
│     │     │     user gets nothing; list / unreadCount / markRead filter on the user of the
│     │     │     token; NotificationsController serves GET /, GET /unread-count and
│     │     │     POST /:id/read; BillingNoticesListener (BillingModule) is the one caller
│     │     │     of notify (billing-design.md section 25)
│     │     ├── NotificationsBus (abstract class, DI token) — carries pushes between instances
│     │     │     ├── RedisNotificationsBus — when REDIS_URL is set and NODE_ENV is not `test`:
│     │     │     │     two ioredis connections; channel `nexus:sse:push:<db>` (pub/sub ignores the
│     │     │     │     database, so the index keeps deployments apart); a message carries the
│     │     │     │     origin instance ID, which skips it on the sender; registry ZSET
│     │     │     │     `nexus:sse:users` of `<instanceId>:<userId>` scored by refresh time
│     │     │     │     (refresh 30 s, TTL 90 s, so a crashed instance drops out); a Redis error
│     │     │     │     is logged and the push still reaches the local connections
│     │     │     └── LocalNotificationsBus — no REDIS_URL, or under Jest (the parallel suites share one Redis)
│     │     └── NotificationsListener — @OnEvent() handlers
│     │           (user_crud_events: reads the user with soft-deleted rows and checks
│     │            can('search', subject('User', user)), so a conditional grant sees only
│     │            the users its list shows; no row, no push. An admin update also checks
│     │            UserUpdatedEvent.previous, the record before the write)
│     │           ├── UserDeletedEvent → pushToAuthorized(user_crud_events:deleted, search:User)
│     │           ├── UserCreatedEvent → pushToAuthorized(user_crud_events:created, search:User)
│     │           ├── UserUpdatedEvent → pushToAuthorized(user_crud_events:updated, search:User)
│     │           ├── UserRestoredEvent → pushToAuthorized(user_crud_events:restored, search:User)
│     │           ├── SettingsChangedEvent (the apply of the settings change log, after
│     │           │     the commit of the change) → a change of a `roles` row:
│     │           │     pushToAuthorized(user_list_stale, type-level search:User); a change
│     │           │     of `resources`, `permissions` or `actions`: pushToAll(permissions_updated),
│     │           │     because any role can hold a grant on a resource. The pushes do not
│     │           │     wait: the apply holds a lock that settings writes wait for
│     │           └── RolePermissionsChangedEvent (emitted by the RBAC listener of the same
│     │                 apply, with the holders of each changed role) → pushToUsers(holderIds,
│     │                 permissions_updated)
│     │           Rule: every write that changes an ability pushes permissions_updated. A
│     │           change that the startup resource sync writes (a new action) or the last
│     │           step of a deploy writes (an orphaned resource) pushes too; a sync that changes nothing writes no log entry
│     │           No push goes to a user whose sessions end (delete, admin password change,
│     │           role assign or remove): the heartbeat check of openStream sends
│     │           session_invalidated within one heartbeat interval (30 s)
│     │           Emit sites outside the admin user routes: AuthService.register and
│     │           OAuthService (new account) emit UserCreatedEvent; AuthService.confirmEmailChange,
│     │           PATCH /auth/profile (name changed) and RolesController assign/remove (after the
│     │           awaited UserRoleChangedEvent) emit UserUpdatedEvent
│     └── controllers: NotificationsController
│           └── GET /stream — @Sse() returns NotificationsService.openStream(...);
│               JWT-protected; sets X-Accel-Buffering: no; auto-closes via finalize()
│
├── UsersModule (the data layer; its controller is hosted by UsersApiModule below)
│     ├── imports: TypeOrmModule.forFeature([User]), BreachedPasswordModule
│     │           (no auth dependency — session revocation is handled by AuthModule listener)
│     ├── providers: UsersService
│     │     (the `ability` parameter below is REQUIRED and typed `AbilityOrSystem`; callers acting
│     │      without a requesting principal pass the SYSTEM_ABILITY sentinel explicitly)
│     │     ├── findCursorPaginated(params: SearchUsersCursorQueryDto, ability) → CursorPaginatedResponseDto<User> (excludes soft-deleted by default; includeDeleted=true in query shows deleted);
│     │     │     the ability narrows the query via applyAbilityToUserQuery (common/utils/apply-ability.util.ts)
│     │     (each mutation below also takes a trailing optional `actorId`, forwarded to assertCan so a
│     │      denial is attributed; SYSTEM_ABILITY callers have no actor and skip the check entirely)
│     │     (create, update, remove and restore take a last optional `audit: UserAuditRows`, a function of
│     │      the saved record; its rows are written in the transaction of the write, so a failed row
│     │      rolls the write back; SYSTEM_ABILITY callers pass none)
│     │     ├── findOne(id, ability, actorId?) → audited instance-level check via AccessRefusalService.assertCan('read', user);
│     │     │     the auth, sign-in and self-service paths load the caller and pass SYSTEM_ABILITY
│     │     ├── create(dto, { ability, actorId?, audit? }) → audited assertCan('create', dto without password)
│     │     │     before the breached-password and address checks
│     │     ├── update(id, dto, { ability, actorId?, audit?, expected? }) → audited instance-level check via assertCan('update', user)
│     │     ├── remove(id, { ability, actorId?, audit? }) → audited instance-level check via assertCan('delete', user)
│     │     └── restore(id, { ability, actorId?, audit? }) → audited instance-level check via assertCan('delete', user);
│     │           clears deletedAt only — isActive is gated by the 'update' action and is never written here
│     ├── controllers: none (UsersController is registered in UsersApiModule)
│     │     UsersController, as registered there:
│     │     ├── All endpoints protected by @Authorize(PERMISSIONS.USERS_*)
│     │     ├── GET /users/cursor → accepts SearchUsersCursorQueryDto query params (includes includeDeleted flag)
│     │     ├── GET /users/search/cursor → accepts SearchUsersCursorQueryDto query params (includes includeDeleted flag)
│     │     │     SearchUsersCursorQueryDto = ListCursorQueryDto(USER_LIST_QUERY)
│     │     │     (q/email/name capped at MAX_LIST_FILTER_LENGTH, ids a comma-separated
│     │     │     list of at most MAX_PAGE_SIZE UUIDs, isActive/isEmailVerified strictly boolean,
│     │     │     mfaEnabled/hasPassword = column set or NULL, isLocked = lockedUntil > now());
│     │     │     role and includeDeleted are `params` of the definition, applied by the service
│     │     │     (a join and withDeleted); see "List search and filters" below
│     │     ├── DELETE /users/:id → soft delete; @CurrentAbility() → service; emits UserDeletedEvent via EventEmitter2,
│     │     │   then awaits UserSessionRevocationRequiredEvent (emitAsync) so a failed revocation fails the request
│     │     ├── POST /users/:id/restore → restore soft-deleted user; @CurrentAbility() → service; emits UserRestoredEvent
│     │     ├── POST /users/:id/mfa/reset → refuses a self-target, then assertCanWrite and the enrolment check
│     │     │   before the CALLER step-up (USER_CREDENTIAL_CHANGE); MfaService.resetByAdmin clears the four
│     │     │   totp_* columns conditionally and audits MFA_RESET_BY_ADMIN in one transaction, then mails
│     │     │   the owner; then awaits UserSessionRevocationRequiredEvent (emitAsync) and emits UserUpdatedEvent
│     │     ├── POST /users/:id/sessions/revoke → refuses a self-target, then assertCanWrite; no step-up
│     │     │   (a deactivation needs none either); audits SESSION_REVOKE with details
│     │     │   { scope: 'all', source: 'admin' } first, then awaits UserSessionRevocationRequiredEvent (emitAsync)
│     │     ├── POST /users → create user; emits UserCreatedEvent
│     │     └── PATCH /users/:id → update user; @CurrentAbility() → service; emits UserUpdatedEvent;
│     │         a password change,
│     │         a real email move (pre-image address read before the update, so a resubmitted
│     │         unchanged address is a no-op) OR isActive=false awaits
│     │         UserSessionRevocationRequiredEvent (emitAsync), once for any mix of them - the
│     │         stamp ends every session that started before it, so a re-activation revives
│     │         no refresh row; a real email move also writes a second audit row,
│     │         USER_EMAIL_CHANGE_COMPLETE with details { oldEmail, newEmail, source: 'admin' },
│     │         because the USER_UPDATE row records field names only. The self-service row
│     │         carries the same action with no `source` and with actorId equal to targetId.
│     │         UsersService.update nulls passwordResetToken, passwordResetExpiresAt and the
│     │         pendingEmail trio on each password change, thus both password surfaces void the
│     │         mailed proofs of ownership, as AuthService.resetPassword does. It nulls the
│     │         two reset columns on a real email move and on isActive=false too, and
│     │         UsersService.remove nulls them before the soft delete, thus a reset link
│     │         mailed before a move, a deactivation or a delete stays dead after it.
│     │         A changed password or a changed email on the caller's own record answers
│     │         403 errors.users.credentialSelf; on another record it first needs the step-up of the CALLER
│     │         (AuthService.assertStepUp, operation user_credential_change), after an
│     │         UsersService.assertCanWrite('update', target), so a forbidden target answers
│     │         403 before a factor is read. currentPassword and code are stripped from the
│     │         DTO before the service and the audit row
│     └── exports: UsersService
│
├── UsersApiModule
│     ├── imports: UsersModule, AuthModule
│     ├── controllers: UsersController
│     └── Its own module because the controller injects AuthService for the step-up, and
│         AuthModule imports UsersModule for UsersService. Hosting the controller in
│         UsersModule would need forwardRef(); here both edges stay one-way
│
├── FeatureFlagsModule
│     ├── imports: TypeOrmModule.forFeature([FeatureFlag, FeatureFlagRule]),
│     │           AuthModule, UsersModule, NotificationsModule
│     ├── providers:
│     │     ├── FeatureFlagService
│     │     │     ├── CRUD over FeatureFlag + cascaded FeatureFlagRule rows
│     │     │     ├── create() / update() take an optional `rules` array.
│     │     │     │   Each payload goes through validate-rule-payload.util.ts
│     │     │     │   BEFORE the tx opens; then one transaction writes the flag
│     │     │     │   row and, when `rules` is present, deletes the old rows and
│     │     │     │   inserts the new set in order. A failed rule write rolls
│     │     │     │   the flag write back
│     │     │     └── update() applies `version: () => 'version + 1'` inside a
│     │     │         `WHERE id = :id AND version = :expected` query — when
│     │     │         `affected === 0` throws HTTP 409 with
│     │     │         `errorKey: errors.featureFlags.versionConflict` and no
│     │     │         rule is written
│     │     ├── FeatureFlagResolverService
│     │     │     ├── `featureflags:all:v<n>` — full flag/rule set, TTL 300 s;
│     │     │     │   `<n>` is the `CacheVersionCounter` `featureflags:version`
│     │     │     ├── no per-user cache: each call evaluates the cached flag
│     │     │     │   list against the user as loaded now (0.05 ms for 10
│     │     │     │   flags, 0.7 ms for 200 - less than two Redis round trips),
│     │     │     │   so a change of email or roles applies on the next check
│     │     │     ├── evaluateForUser(user, req) → returns full map
│     │     │     ├── evaluateAnonymous(anonId, req) → returns only flags with
│     │     │     │   `public: true`
│     │     │     ├── isEnabledForUser(user, req, key) → boolean, evaluates
│     │     │     │   only the named flag; used by FeatureFlagGuard
│     │     │     ├── isEnabledForUserId(userId, key) → boolean, the same
│     │     │     │   evaluation with no request; used by the billing
│     │     │     │   geo-router for the provider kill switches
│     │     │     ├── invalidateAll() → bumps the version. A load in any
│     │     │     │   instance that read the rows before the change writes
│     │     │     │   under the old version, which no reader reads again
│     │     │     └── loadAllFlags() reads the version first, then the key of
│     │     │         that version. It is single-flight per version:
│     │     │         concurrent misses (the refetches after a broadcast) share
│     │     │         one DB load, and a miss of a newer version starts its own
│     │     ├── AttributeRegistryService — extensibility seam from FF design.
│     │     │   Built-in resolvers: email, emailDomain, createdAt.
│     │     │   registerAttribute(key, (user, req) => unknown) called from
│     │     │   onModuleInit in other modules to expose tenant/org/region/
│     │     │   subscription-tier attributes to the evaluator without modifying
│     │     │   the evaluator. Concrete user: OAuthProviderFlagAttributesRegistrar
│     │     │   (wired in CoreModule) registers oauth{Google,Facebook,Vk}Configured
│     │     │   from the *_CLIENT_ID env vars; the seeded public oauth-* flags carry
│     │     │   an attribute/custom/eq-true rule on these, gating the login + profile
│     │     │   OAuth UI on provider configuration. BillingConfiguredAttributesRegistrar
│     │     │   (wired in BillingModule) mirrors this: registers paddleConfigured/
│     │     │   yookassaConfigured (each true when both of the provider's env vars are
│     │     │   set; yookassa also needs REDIS_URL, which runs its renewals)
│     │     │   + the combined billingConfigured; the seeded public `billing` flag
│     │     │   carries an attribute/custom/eq-true rule on billingConfigured, gating
│     │     │   the billing UI on provider configuration. getKnownCustomKeys() is consulted by
│     │     │   validate-rule-payload to reject `attribute` rules with
│     │     │   `field: 'custom'` referencing an unregistered customKey, and it
│     │     │   backs GET /admin/feature-flags/attribute-keys, which the admin
│     │     │   rule editor reads to offer the same set as an autocomplete.
│     │     │   A resolver runs on every evaluation. `req` is null when a
│     │     │   service checks a flag outside an HTTP request
│     │     │   (isEnabledForUserId), so a rule on a request-derived value
│     │     │   never matches there.
│     │     ├── FeatureFlagChangedListener
│     │     │     ├── @OnEvent(SettingsChangedEvent.name) — a batch of the settings
│     │     │     │   change log that changed `feature_flags` or `feature_flag_rules`
│     │     │     │   (or a rebase): invalidateAll per batch + coalesced
│     │     │     │   pushToAll({ type: 'feature_flags_updated' })
│     │     │     │   (500 ms window: a burst of changes → one global broadcast,
│     │     │     │   mirrored by the mock-server's broadcastFlagsUpdated)
│     │     │     └── no UserRoleChangedEvent handler: a role change ends the sessions of
│     │     │         the user, and the next sign-in loads the flags
│     │     ├── RoleRulesListener (role rules store role names, not role IDs)
│     │     │     ├── @OnEvent(RoleRenamedEvent.name, { suppressErrors: false }) —
│     │     │     │   rewriteRoleName(em, old, new) in the transaction of the
│     │     │     │   rename: one UPDATE of every role rule that names the role
│     │     │     │   (order kept, duplicate dropped) + version + 1 on each changed
│     │     │     │   flag; the rewritten rows reach the flag cache through the
│     │     │     │   settings change log after the commit
│     │     │     └── @OnEvent(RoleDeletedEvent.name, { suppressErrors: false }) —
│     │     │         rewriteRoleName(em, name, null) in the transaction of the
│     │     │         delete: a later role with the same name inherits no targeting
│     │     └── FeatureFlagGuard — reads `@RequireFeature('key')` metadata,
│     │         resolves the flag for the current user, throws 404 on disabled
│     │         (anti-enumeration). RBAC remains the authorization gate;
│     │         @RequireFeature is convenience only
│     ├── utils/anon-id-cookie.ts — reads and writes the `nxs_anon_id`
│     │     cookie. GET /feature-flags issues it for an anonymous caller only
│     │     when a live public flag has a percentage rule. SameSite=Lax,
│     │     Secure outside local, 1-year maxAge, httpOnly=true, UUID values
│     │     only. Seeds the percentage-bucket hash for anonymous users so a
│     │     10 % rollout of a public flag converges on the same 10 % of
│     │     anonymous browsers across reloads. A signed-in caller gets it
│     │     only while a live rule has bucketBy 'device'; that rule hashes
│     │     the cookie instead of the userId and never opens a
│     │     @RequireFeature route.
│     │         Registered globally in FeatureFlagsModule.configure().
│     ├── controllers:
│     │     ├── FeatureFlagsAdminController
│     │     │     ├── @RegisterResource({ name: 'feature-flags',
│     │     │     │   subject: 'FeatureFlag', displayName: 'Feature Flags',
│     │     │     │   description: 'Feature flag administration' })
│     │     │     ├── actions: search (lists, attribute-keys), read (detail,
│     │     │     │   preview), create, update, delete;
│     │     │     │   conditionalActions: all five. The two lists filter by
│     │     │     │   applyAbilityToFeatureFlagQuery (fields key, enabled,
│     │     │     │   public, id); attribute-keys returns no flag data.
│     │     │     │   FeatureFlagService runs assertCan on every read or write
│     │     │     │   of one flag; create checks the
│     │     │     │   record with its defaults; PATCH also checks the
│     │     │     │   record as it is after the write, so a grant scoped by a
│     │     │     │   writable field cannot move a flag out of its own scope
│     │     │     ├── an audit entry on every mutating endpoint — actions
│     │     │     │   FEATURE_FLAG_CREATE/UPDATE/DELETE (TOGGLE and RULES_REPLACE
│     │     │     │   stay for historical rows); `ruleCount` in the details
│     │     │     │   when `rules` is present; FeatureFlagService commits each
│     │     │     │   entry before the write and sets it `applied` after the
│     │     │     │   commit (MR-D7; a failed entry fails the request before
│     │     │     │   the write, HTTP 500); the delete logs the
│     │     │     │   removed key, the update logs changedFields against
│     │     │     │   the row read before the write
│     │     │     ├── GET    /admin/feature-flags/cursor      — the list page,
│     │     │     │                                            cursor paginated
│     │     │     ├── GET    /admin/feature-flags/:id         — detail with rules
│     │     │     ├── GET    /admin/feature-flags/attribute-keys
│     │     │     │                                          — the registered `custom`
│     │     │     │                                            attribute keys; declared
│     │     │     │                                            above /:id so the literal
│     │     │     │                                            segment wins. Keys only,
│     │     │     │                                            never resolved values
│     │     │     ├── POST   /admin/feature-flags             — create, with
│     │     │     │   optional `rules`
│     │     │     ├── PATCH  /admin/feature-flags/:id         — update; requires
│     │     │     │   `If-Match` header with the entity tag of the expected
│     │     │     │   version (`"<version>"`, from the `ETag` of GET, POST and
│     │     │     │   PATCH; 428 when absent, 400 when malformed, 412 when
│     │     │     │   stale); the key is immutable (a body with `key` is a
│     │     │     │   422); optional
│     │     │     │   `rules` replaces the rule set in the same transaction
│     │     │     ├── DELETE /admin/feature-flags/:id         — cascade-deletes rules
│     │     │     └── POST   /admin/feature-flags/:id/preview — dry run against a
│     │     │         synthetic context; non-mutating, no audit log. The body can
│     │     │         carry `rules`, `enabled` and `environments`. The server then
│     │     │         evaluates those unsaved values in place of the stored flag,
│     │     │         thus the admin editor answers for the draft on screen. A
│     │     │         supplied rule set goes through the same validateRulePayload
│     │     │         call as the `rules` field of a save. Thus preview cannot accept a payload
│     │     │         that the save path rejects
│     │     └── FeatureFlagsController
│     │           └── GET /feature-flags — @OptionalAuth(): the global JwtAuthGuard
│     │               runs the JWT strategy and a missing or bad token falls back
│     │               to anonymous, never 401. Authenticated callers see each flag they resolve true plus
│     │               any public flag (disabled non-public flags omitted);
│     │               anonymous callers see only flags with `public: true`. The
│     │               runtime workhorse for the client FeatureFlagsStore.
│     │           Evaluation semantics (shared evaluator, `shared/src/utils/
│     │           feature-flag-evaluator.ts`): an enabled flag with NO
│     │           include-effect rules resolves true for everyone (reason
│     │           `no-rules-default-on`; exclude rules still subtract). `public`
│     │           gates anonymous (logged-out) visibility ONLY — for authenticated
│     │           callers the rule set is evaluated regardless of `public`, so a
│     │           non-public enabled flag with no include rules still ships to
│     │           every signed-in user. The admin UI therefore confirms before
│     │           enabling (list switch, `PATCH { enabled }` with `If-Match`) or saving (form) an enabled flag that has
│     │           zero include rules.
│     │           `evaluateFeatureFlag` returns `previewFeatureFlag(...).result`,
│     │           so the live evaluation and the admin preview run one algorithm.
│     │           Rule-payload validation is shared. The server util and the
│     │           mock middleware both wrap `parseFeatureFlagRulePayload`
│     │           (`shared/src/utils/feature-flag-rule-payload.ts`), so they
│     │           reject the same payloads with the same message. It caps
│     │           `userIds` (100 UUIDs), `roleNames` (32 names of 1-100
│     │           characters) and requires an integer `percent`. That function
│     │           and the admin dialog call `attributeValueError` (`shared/src/
│     │           utils/feature-flag-attribute-value.ts`), so the client blocks
│     │           a save the server would reject with the same rule set. That module
│     │           needs `toTimestamp`, which lives apart in `shared/src/utils/
│     │           feature-flag-timestamp.ts`: the evaluator opens with
│     │           `node:crypto` (for `percentageBucket`), and an Angular build
│     │           that reaches it fails with `Could not resolve "node:crypto"`.
│     │           The client imports the validator and never the evaluator.
│     │           `FEATURE_FLAG_ATTRIBUTE_FIELD_OPS` (shared constants) lists
│     │           the operators that can match each field. The validator
│     │           rejects any other pair, and the admin rule row offers only
│     │           the operators of the selected field. `createdAt` takes only
│     │           `before`/`after`: the server resolves it to a Date, and `eq`
│     │           compares with `===`. The mock resolves it to a Date too.
│     │           The one check the shared module cannot carry is the `custom`
│     │           attribute key: the registry is filled in `onModuleInit`, so the
│     │           valid set is a deployment fact. The dialog reads it from
│     │           `GET /admin/feature-flags/attribute-keys` on open, offers it as
│     │           an autocomplete on the key box, and matches the typed key
│     │           verbatim, as the server does. A failed or pending request
│     │           leaves the set null and the membership check off, so a catalog
│     │           the admin cannot read never blocks a save the server accepts.
│     ├── exports: FeatureFlagService, FeatureFlagResolverService,
│     │           AttributeRegistryService
│     └── Entities:
│           ├── FeatureFlag (id, key (unique), description, enabled, environments
│           │   text[], public, version int, updatedByUserId, timestamps; OneToMany
│           │   FeatureFlagRule with cascade)
│           ├── FeatureFlagRule (id, flag_id (FK CASCADE), effect,
│           │   payload jsonb, timestamps; the rule type is payload.type only,
│           │   with no column of its own, so the entity and
│           │   FeatureFlagRuleResponse have the same fields)
│           └── FeatureFlagRuleUser (rule_id, user_id (FK to users CASCADE)):
│               the members of a `user` rule, personal data. rule_id has no
│               foreign key (the rule is a settings row); the apply of the
│               settings change log deletes the members of a removed rule.
│               `utils/rule-members.ts` writes them with the rule (an id with
│               no user row refuses the write, unknownRuleUser) and reads them
│               into `payload.userIds` from the rows only. The stored payload
│               of a `user` rule is `{ type: 'user' }`
│               (`utils/stored-rule-payload.transformer.ts` on every ORM write)
│
```

Rules in the block above: [MR-16](#mr-16), [MR-D16](#mr-d16), [MR-D17](#mr-d17), [MR-D12](#mr-d12), [MR-20](#mr-20), [MR-D2](#mr-d2), [MR-22](#mr-22), [MR-05](#mr-05), [MR-D7](#mr-d7).

<a id="section-2-2"></a>

### 2.2 Request Pipeline

```
Incoming HTTP Request
       │
       ▼
┌─────────────────────┐
│  Global Middleware   │
│  - Helmet           │
│  - Compression      │
│  - JSON body only   │
│  - CookieParser     │
│  - RequestIdMiddle- │
│    ware (X-Request- │
│    Id, UUID v4)     │
│  - CORS             │
│  - ThrottlerGuard   │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Module Middleware   │
│  (e.g. FeatureLog)  │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Guards             │
│  - JwtAuthGuard     │
│    (global APP_GUARD│
│     unless @Public) │
│  - LocalAuthGuard   │
│  - PermissionsGuard │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Interceptors       │
│  - HttpMetrics      │
│  - ClassSerializer  │
│  - FeatureIntercept │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Pipes              │
│  - ApiValidation-   │
│    Pipe (body 422,  │
│    query/path 400)  │
│  - NameValidatorPipe│
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Controller Handler │
│  (business logic)   │
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Interceptors       │
│  (response phase)   │
│  - Timing, transform│
└────────┬────────────┘
         │
         ▼
       Response

  On exception at any stage:
┌─────────────────────────────┐
│  GlobalExceptionFilter      │
│  - HttpException → original │
│  - QueryFailedError → PG    │
│    error code mapping       │
│  - EntityNotFoundError→ 404 │
│  - Unknown → 500 generic    │
│  - Logs: 5xx error, 4xx warn│
└─────────────────────────────┘
```

The envelope is closed: the filter copies `message`, `errors`, `errorKey`,
`lockedUntil` and `retryAfter` out of the exception body and drops every other
key, thus a field added to an `HttpException` never reaches the wire on its
own. A present `retryAfter` also sets the standard `Retry-After` response
header through `httpAdapter.setHeader`.

**One status for each error key (decided 2026-10-27).** A refusal is
`new ApiError(key, message, extra?)` (`server/src/common/errors/api-error.ts`).
The status comes from `ERROR_STATUS` (`shared/src/constants/error-status.ts`),
so a key has the same status on every route, and the mock server reads the
same table through `sendError`. The server and mock ESLint configs refuse a
hand-built keyed body. `npm run check:error-status` refuses a key whose name
pattern and status disagree. The statuses follow RFC 9110, RFC 6585 and
RFC 4918:

| Status | Meaning in this API |
|--------|---------------------|
| 400 | The request cannot be parsed: bad JSON, a bad query or path parameter, a malformed `If-Match`, a bad cursor |
| 401 | No valid credential: a bad token, a bad password at sign-in, a wrong sign-in code, a missing or spent OAuth handoff cookie. Each 401 sends `WWW-Authenticate: Bearer`, with `error="invalid_token"` for `INVALID_TOKEN`, `TOKEN_REVOKED` and `TOKEN_INVALIDATED_ROTATION` |
| 403 | An authenticated caller may not do this: a permission, a self-target, a system role, a billing region, and every step-up refusal (`INVALID_CURRENT_PASSWORD`, `REAUTH_REQUIRED`, `MFA_STEP_UP_INVALID_CODE`) |
| 404 | The target does not exist, a path parameter included (`INVALID_OAUTH_PROVIDER`) |
| 409 | The state of the resource refuses the request (`MFA_NOT_ENABLED`, `UNLINK_LAST_PROVIDER`, `PAYMENT_DECLINED`, a name that is taken) |
| 412 | `If-Match` names a version that is not current |
| 422 | Well-formed content that fails a check: a DTO body, a mailed token, a CAPTCHA, a password policy, a grant or condition, an amount, an unknown plan, product, permission or role named in the body |
| 423 | A lock (login, two-factor challenge, step-up) |
| 428 | `If-Match` is required and absent |
| 500 | A server misconfiguration (`PRODUCT_NOT_CONFIGURED`, `PLAN_NOT_CONFIGURED`, `CURRENT_PLAN_MISSING`) |
| 501 | A feature this deployment does not configure (`PROVIDER_NOT_CONFIGURED`, `MFA_UNAVAILABLE`) |
| 502 | A payment provider answered with an error (`PROVIDER_ERROR`, `PROVIDER_CHECKOUT_FAILED`, `PROVIDER_REFUND_FAILED`, `PROVIDER_STATE_UNCERTAIN`) |
| 503 | A payment provider that a flag turned off (`PROVIDER_UNAVAILABLE`) |
| 504 | A payment provider did not answer in time (`PROVIDER_TIMEOUT`); money may have moved |

`ApiValidationPipe` (`server/src/common/pipes/api-validation.pipe.ts`) keeps
the `main.ts` options and answers 422 when a body fails its DTO, 400 when a
query or a path parameter fails. The feature-flag routes send
`ETag: "<version>"` on GET, POST and PATCH, and a PATCH reads `If-Match` by the
RFC 9110 grammar (`parseIfMatch`, `shared/src/utils/if-match.ts`): `*`, a list,
and weak tags are accepted. The client error interceptor reloads the
permissions and repeats a request only for a 403 with
`INSUFFICIENT_PERMISSIONS`; any other 403 goes to the caller at once.

<a id="section-2-3"></a>

### 2.3 Observability Stack

```
┌───────────────────────────────────────────────────┐
│                NestJS Server                      │
│  GET /metrics ← HttpMetricsMiddleware             │
│              ← MetricsService                     │
│              ← prom-client (Node.js default stats)│
└───────────────────┬───────────────────────────────┘
                    │ scrape every 15s (internal Docker network)
                    ▼
            ┌───────────────┐
            │  Prometheus   │  prom/prometheus:v3.12.0
            │  port 9090    │  retention: 30d
            │  (no ports:)  │  config: monitoring/prometheus.yml
            └───────┬───────┘
                    │ datasource
                    ▼
            ┌───────────────┐
            │   Grafana     │  grafana/grafana:13.0.1
            │ 127.0.0.1:3001│  provisioned datasource + dashboard + alerting
            │  shared-net   │  monitoring/grafana/provisioning/
            └───────┬───────┘
                    │ POST on firing/resolved ($ALERT_WEBHOOK_URL)
                    ▼
            ┌───────────────┐
            │ Webhook sink  │  n8n workflow (separate stack, public HTTPS URL)
            └───────────────┘
```

The UI port is loopback only (`GRAFANA_HOST_PORT`, default 3001). An operator opens it through an
SSH tunnel; no reverse-proxy route points to Grafana ([MR-33](#mr-33)).

**Logs:** the Docker daemon sends the stdout of each server node (`fluentd` log driver of `server`,
async) to `log-collector` (Fluent Bit `fluent/fluent-bit:5.2.1`, `monitoring/fluent-bit/fluent-bit.yaml`)
on `127.0.0.1:${LOG_FORWARD_PORT:-24224}` of the host. The collector writes into `loki`
(`grafana/loki:3.7.11`, `monitoring/loki/loki.yaml`, volume `loki_data`, retention 14 days, no
port), and Grafana reads it as the data source `Loki`. Labels: `pool`, `service`; the node is
structured metadata. The collector has no Docker socket and no host path: a socket, even mounted
read-only, gives the whole Docker API, with the env of every container of the host. Measured
(2026-12-05, CI pool, four nodes over two rolls): `loki` 113 MiB of its 160m cap (`GOMEMLIMIT`
128MiB), `log-collector` 17 MiB of 32m.

**Metrics collected:**

| Metric | Type | Labels | Source |
|--------|------|--------|--------|
| `http_requests_total` | Counter | method, route, status_code | HttpMetricsMiddleware, on the `close` of each response: guard, middleware and filter refusals count with the sent status; a client that closed before the answer counts as 499; health probes and `/metrics` are not counted |
| `http_request_duration_seconds` | Histogram | method, route, status_code | HttpMetricsMiddleware; a server-sent event stream records no duration (its life is not a latency) |
| `http_server_errors_total` | Counter | - | HttpMetricsMiddleware, each answer with a status of 500 or above; no label, so the series is 0 from startup and `increase()` sees the first error |
| `auth_events_total` | Counter | event | AuthService + AuthController |
| `rbac_permission_denied_total` | Counter | action, subject, level | `AccessRefusalService.refuse`: PermissionsGuard and MfaRequiredGuard (level=guard), `assertCan`, `assertNotSuperTarget`, the role and resource refusals (level=instance) |
| `sse_connections_active` | Gauge | - | collect callback to SseConnectionsRef (set by NotificationsService) |
| `mail_queue_jobs` | Gauge | state=waiting\|active\|delayed\|failed | collect callback to MailQueueRef (wired by MailProcessor); no `completed`, which `removeOnComplete` keeps at 0 |
| `mail_jobs_processed_total` | Counter | outcome=completed\|retried\|failed | MailProcessor @OnWorkerEvent; `failed` only for the last failed attempt |
| `db_pool_connections` | Gauge | pool=regional\|settings, state=total\|idle\|waiting | async collect callback to the pg pool of each injected DataSource (default and `settings`); it reads after one `setImmediate`, so the queries of the query gauges of the same scrape are not counted as waiting |
| `dependency_up` | Gauge | dependency=smtp\|redis | collect callback to DependencyHealthRef (written by SmtpHealthIndicator / RedisHealthIndicator on every readiness probe) |
| `redis_memory_used_ratio` | Gauge | dependency=redis | collect callback to RedisMemoryRef: `used_memory / maxmemory` from `INFO memory`, read by RedisHealthIndicator on every readiness probe; absent while Redis has no `maxmemory` |
| `settings_heartbeat_age_seconds` | Gauge | - | collect callback that reads `settings_change_epoch.heartbeat_at` in the settings database of the pool at each scrape; absent while it cannot be read |
| `billing_catalog_change_age_seconds` | Gauge | - | collect callback that reads the last `BILLING_CATALOG_CHANGE` row of `audit_logs` at each scrape; absent before the first one |
| `billing_catalog_watch_age_seconds` | Gauge | - | collect callback that reads `billing_catalog_snapshot.taken_at` at each scrape; absent before the first run |
| `billing_webhook_dead_letter_events` | Gauge | - | collect callback that counts the rows of `billing_webhook_events` with `status = 'dead_letter'` at each scrape (`createQueryGauge`, like the three gauges above); a delivery there failed every replay of the reconciliation sweep and had no effect until an admin requeues it |
| `cache_requests_total` | Counter | cache, outcome | CacheVersionCounter consumers (permissions, roles, resources, feature flags, entitlements) |
| `billing_off_session_charges_unmatched_total` | Counter | provider | BillingEventReducer. A confirmed off-session charge that settled onto no pending invoice (plant-before-charge flows only) |
| `password_breach_lookups_total` | Counter | outcome=clean\|breached\|unavailable | BreachedPasswordService, on every path that sets a password. `unavailable` means the blocklist could not answer and the password was accepted unchecked |
| `audit_write_failures_total` | Counter | action | AuditService.logFireAndForget, when an audit row is lost. Every `AuditAction` value starts at 0, so `increase()` sees the first loss |
| `nodejs_heap_size_limit_bytes` | Gauge | - | collect callback that reads `v8.getHeapStatistics().heap_size_limit` (`runtime.gauges.ts`) |
| `cgroup_memory_bytes` | Gauge | kind=working_set\|limit | async collect callback that reads `memory.current`, `memory.stat` and `memory.max` of `/sys/fs/cgroup`, or the cgroup v1 files under `memory/` (`runtime.gauges.ts`); working_set is the usage without the inactive file cache; absent outside a container || `nodejs_heap_size_*` | Gauge | - | prom-client default |
| `nodejs_eventloop_lag_*_seconds` | Gauge | - | prom-client default, `monitorEventLoopDelay` with `EVENT_LOOP_RESOLUTION_MS` = 10; each statistic includes the 10 ms timer interval |
| `process_cpu_seconds_total` | Counter | - | prom-client default |

**Grafana dashboard "App Metrics"**, with the uid `nexus`, at version 7.

The Overview section shows the RPS, the error rate, the p95 latency, the active SSE streams, the used heap as a percentage of the V8 heap ceiling and the p99 event-loop delay.

The dashboard also shows the request rate and the p95 latency of each route, for the top 10 routes. It shows the error rate by status code. It shows a time series of the authentication events, plus the login failure and registration stats. It shows a time series of the SSE connections. It shows the Node.js heap (used, committed and ceiling), the CPU usage as a percentage of one core, the event-loop delay at p50, p90, p99 and max, and the share of time in GC. Each event-loop query subtracts the 10 ms timer interval, so an idle process shows 0. `server/test/grafana-metric-names.e2e-spec.ts` fails when a dashboard or alert query names a metric that the server does not register, reads an event-loop statistic without that subtraction, or divides by the committed heap.

The **RBAC and Reliability** section shows the permission denials by level and by action and subject. It also shows the process memory (the container working set against the container limit, the RSS and the used heap), the token-reuse-detected alarm, the uptime, and the active handles and requests.

The **Mail Queue** section shows the BullMQ depth by state, and the counts of the failed and completed jobs over 1 h.

The **Database** section shows the connection-pool size by state, with an alarm for the waiting connections.

The **Audit** section shows the audit rows lost in 15 minutes by action, and the count of rows lost over 1 h.

The stack provisions the dashboard from `monitoring/grafana/provisioning/dashboards/nexus.json`. The UI shows it as read-only. To change it, edit the JSON file.

The `uid` value is `nexus`, thus the URL is `/d/nexus`. Note that this value was `nestjs-app` before. The file provider runs with `disableDeletion: true`. Thus Grafana does not remove the old `nestjs-app` dashboard, and a person must delete it one time in the Grafana UI after the deploy.

**Grafana-managed alerting** comes from `monitoring/grafana/provisioning/alerting/`. There are three files, and the provisioning API reads each one back with `provenance: file`.

`alert-rules.yml` holds the group `platform`, in a `Platform` folder that Grafana makes automatically. `contact-points.yml` holds one `webhook` receiver, and its `url` value comes from `$ALERT_WEBHOOK_URL`. `notification-policies.yml` holds the routing.

The policy file is necessary and not cosmetic. Without a root policy, Grafana continues to route to its built-in email contact point. It would then try to deliver an alert about a dead SMTP server by email.

There are fifteen rules, and `npm run check:alert-rules` tests each one with promtool (a firing case and a quiet case in `monitoring/alert-rules.test.yml`, and a reversed comparison that must fail them). **Billing webhook in dead letter** uses `max(billing_webhook_dead_letter_events) > 0` with `for: 0m` and `noDataState: KeepLast`: the reconciliation sweep quarantines a delivery that failed every replay and only logged one warning before, so a payment, refund or cancel event could have no effect with no signal. **Server errors** uses `sum(increase(http_server_errors_total[15m])) > 0` with `for: 0m` and `noDataState: OK`: the counter has no label, so its series is 0 from startup and the first 5xx fires; in 30 days of prod data no user route answered 5xx. **Server restarting in a loop** uses `max(changes(process_start_time_seconds{job="nestjs-server"}[15m])) > 3` with `for: 0m`: an OOM kill or a heap stop restarts the process at once, between two evaluations of the memory rules; a deploy starts it 1 or 2 times. **Heap near its ceiling** uses `max(nodejs_heap_size_used_bytes / nodejs_heap_size_limit_bytes) > 0.85` with `for: 10m` and `noDataState: OK`: at the ceiling V8 stops the process (in 30 days of prod data the heap stayed at or below 34 % of it). **Container memory near its limit** uses `max(cgroup_memory_bytes{kind="working_set"} / ignoring(kind) cgroup_memory_bytes{kind="limit"}) > 0.85` with `for: 2m` and `noDataState: OK`: memory outside the heap counts against `mem_limit` too, and the kernel kills the container at the limit. **Event loop blocked** uses `max(clamp_min(nodejs_eventloop_lag_p99_seconds - 0.01, 0)) > 0.1` with `for: 5m` and `noDataState: OK`: on the old 1-vCPU host five episodes of host starvation held a p99 delay above 100 ms for 5 minutes in 30 days; the new host had none. **DB pool exhausted** uses `sum by (pool) (db_pool_connections{state="waiting"}) > 0` with `for: 5m` and `noDataState: OK`: the pools set no `connectionTimeoutMillis`, so a request that finds every connection in use waits with no limit and no error, and this rule is the only signal of it; it fires for each `pool` label. **Billing catalog watch stopped** uses `max(billing_catalog_watch_age_seconds) > 60` with `for: 2m` and `noDataState: KeepLast`: no run of the watch ended, so the next rule cannot fire ([MR-D17](#mr-d17)). **Billing catalog changed** uses `min(billing_catalog_change_age_seconds) < 900` with `for: 0m` and `noDataState: KeepLast`: this pool saw a change of a plan or a product in the last 15 minutes ([MR-D17](#mr-d17)). **Settings out of date** uses `max(settings_heartbeat_age_seconds) > 60` with `for: 2m` and `noDataState: KeepLast`: the heartbeat of the settings primary does not reach this pool ([MR-D16](#mr-d16)). **Redis memory near its cap** uses `max(redis_memory_used_ratio) > 0.8` with `for: 5m` and `noDataState: OK`: a full Redis still answers PING, so the dependency rule cannot see it, and at the cap it refuses every write ([MR-D5](#mr-d5)). **Dependency degraded** uses `min_over_time(dependency_up[15m]) < 1` with `for: 10m` and `noDataState: KeepLast`. **Server unreachable** uses `up{job="nestjs-server"} < 1` with `for: 5m` and `noDataState: Alerting`. **Audit rows lost** uses `sum by (action) (increase(audit_write_failures_total[15m])) > 0` with `for: 0m` and `noDataState: OK`: the series exist from startup, so missing data means a dead server, which the second rule reports.
The dependency rule and the server rule are complementary. The dependency rule keeps its last state on missing data, because a dead server is the subject of the other rule.

The window of 10 minutes is above the 5-minute verify cache of `SmtpHealthIndicator`. Thus a stale sample cannot raise an alert for a dependency that already recovered.

The rule reads the minimum of a 15-minute window, and not the sample. One healthy sample is not a recovery: a mail provider that rejects almost all logins can accept one, and the verify cache holds that success for 5 minutes. On the raw gauge the plateau cleared the condition and sent `RESOLVED`, and the next failed check sent `FIRING` 11 minutes later. The window is longer than the cache, thus one plateau cannot clear it. `KeepLast` gives a scrape gap the same treatment, because a restart or a stale series is not a recovery either. The cost of both is the recovery message, which needs 15 minutes of healthy samples.

**Start ordering:** Prometheus uses `depends_on` on the server with `service_started`, and not with `service_healthy`. A scraper needs the start order only. It retries a target that does not answer, and monitoring is most necessary while the application is unhealthy. A health gate also made `docker compose up -d` wait without a limit when the server stayed in `health: starting`. The deploy script then lost its SSH budget before its health check, its rollback and its record of the deployed SHA. The `client` service uses the same condition, for a related reason.

**Security:** Prometheus scrapes `/metrics` over the internal Docker network. The endpoint is outside the global `/api` prefix, and no reverse proxy exposes it. `GRAFANA_ADMIN_PASSWORD` shell env var controls the Grafana admin password (set via GitHub Secret in production; defaults to `admin` in compose for local use only).

**Grafana access:** Grafana publishes its UI on `127.0.0.1:${GRAFANA_HOST_PORT:-3001}` of the host only, and `GF_SERVER_ROOT_URL` is `http://localhost:<that port>/`. An operator opens it through an SSH tunnel (`ssh -L 3001:127.0.0.1:3001 <user>@<host>`, then `http://localhost:3001/`). No reverse-proxy route points to Grafana: on the origin of the SPA, a flaw in Grafana could read the session of the SPA ([MR-33](#mr-33)). Grafana is not on the `proxy` network: it posts alerts to the public URL of the receiver, and `scripts/sync-prod-env.sh` refuses an `ALERT_WEBHOOK_URL` whose host is a container name.

**App reverse-proxy setup:** `server` and `client` also join the external `proxy` network (`nexus-<region>-proxy`, `nexus-intl-proxy` for the intl cell), with the aliases `nexus-<region>-server` and `-client`. Caddy reaches them by the alias ([section 12.6a](#section-12-6a)): it routes `<domain>/api/*` to the server nodes and `<domain>/nexus/*` to the client, where it removes the `/nexus` prefix (`deploy/caddy/cell.caddy`). The network holds only Caddy, the server and the client, and the compose default of `TRUSTED_PROXIES` trusts loopback and its subnets (`PROXY_SUBNET`, read from the network by `scripts/pool.sh`), so no container of another project on the host can choose the client address of a request.

The compose file must declare the membership of the proxy network. Without that declaration, a recreate of a container drops the service from the network. Each image deploy recreates a container. Caddy then answers 502 although the containers are healthy.

`db` and `redis` stay on the `default` network only. Nothing on the shared proxy network can reach them.

---

<a id="section-2-4"></a>

### 2.4 Authentication Flow (Server Side)

```
                   POST /login
                       │
                       ▼
              ┌────────────────┐
              │ LocalAuthGuard │
              │   (Passport)   │
              └───────┬────────┘
                      │
                      ▼
              ┌────────────────┐
              │ LocalStrategy  │
              │ validate()     │
              │ - normalizeEmail
              │ - Find by email│
              │ - bcrypt.compare
              └───────┬────────┘
                      │ user object
                      ▼
              ┌────────────────┐
              │ AuthService    │
              │ login()        │
              │ - Delete old   │
              │   refresh tkns │
              │ - Sign JWT     │
              │ - Create       │
              │   refresh tkn  │
              │ - Save to DB   │
              └───────┬────────┘
                      │
                      ▼
              { tokens, user }
```

**The second factor splits this flow in two.** An account carrying a verified
TOTP enrolment (`users.totp_enabled_at`) never reaches `AuthService.login` from
the password route. `AuthController.login` reads the column on the user the
guard resolved, and answers `{ mfaRequired: true, mfaToken, expiresIn }`:

```
              LocalStrategy validated the password
                      │
                      ▼
              ┌────────────────────┐
              │ totp_enabled_at?   │
              └──┬──────────────┬──┘
                 │ no           │ yes
                 ▼              ▼
        { tokens, user }   MfaService.issuePendingToken()
        session issued     purpose = mfa_pending, 300 s
        USER_LOGIN_SUCCESS no cookie, no audit entry
                                │
                                ▼
             POST /auth/mfa/verify  |  POST /auth/mfa/recovery
                                │
                                ▼
                      MfaService.verifyChallenge()
                      - decode, demand mfa_pending purpose
                      - load the user, refuse an inactive one
                      - refuse an iat older than tokenRevokedAt
                      - refuse while the per-account brake holds (423)
                      - decrypt the secret, verify and spend the code
                      - count a refused code, clear on acceptance
                                │
                                ▼
                      AuthService.login() → { tokens, user }
                      USER_LOGIN_SUCCESS { factor: 'mfa' }
                      (plus method, provider after a provider round trip)
```

After a provider round trip, `issuePendingToken(user, { provider })` signs the
provider into the pending token. The token is signed by the server, so the
caller cannot change the provider that the success row names.

`JwtStrategy` accepts the `access` purpose only, so the intermediate token is
not a bearer credential; that is the property the whole split rests on. The
freshness bound against `tokenRevokedAt` is what stops a pending token from
outliving an account-wide revocation that happened between the password and the
code. A per-device sign-out writes no such stamp, and it does not need to: the
pending token belongs to the sign-in that is still in progress on that device,
and it expires in 300 seconds.

**The secret is encrypted, not hashed.** Verification needs the original value
back, so `SecretEncryptionService`
(`server/src/common/crypto/secret-encryption.service.ts`) applies AES-256-GCM
with `MFA_ENCRYPTION_KEY` and stores `v1.<iv>.<tag>.<ciphertext>`. The key is
optional: without it the service reports itself unconfigured and every
enrolment path answers 501 `MFA_UNAVAILABLE`, because a deployment with no key must not fall back
to clear text and must not fail to boot either. A malformed key does abort the
boot, in the Joi schema, as a configuration error.

**The factor can be made mandatory for a super role.** `MFA_REQUIRED_FOR_ADMINS`
is the opt-in and `MFA_ENCRYPTION_KEY` is the precondition: enrolment answers
501 without the key, so a requirement in that state would be a lockout with no
way out of it. [Section 2.5](#section-2-5) describes the guard that enforces it.

**The challenge carries a per-account brake, and the recovery route does not.**
The `@Throttle` values on both challenge routes are keyed by client address plus
handler name, so they bound one caller and not one account: a caller who already
holds the password buys a fresh budget of guesses with every address they add.
`POST /auth/mfa/verify` therefore counts refused codes against the user id,
`MAX_FAILED_ATTEMPTS` inside `LOCKOUT_DURATION_MS`, and answers 423
`errors.auth.mfaChallengeLocked` for the rest of that window, a correct code
included. The state is `FailedAttemptCounter`
(`server/src/common/utils/failed-attempt-counter.ts`): one Redis Lua script that
runs `INCR` and sets the expiry on a key that has none, or one process map
without Redis. It fails closed: when Redis refuses or cannot take the write, it
reports an infinite count, so the user is barred for the window ([MR-D1](#mr-d1)).

The check sits on `verifyChallenge` and not inside `signInFromPendingToken`,
because that helper serves `POST /auth/mfa/recovery` as well, and the recovery
route is deliberately outside the brake. A recovery code is 120 bits of base32,
so brute force is not the threat there, and it is the owner's way back in while
the authenticator is shut. The password lockout columns are not reused for the
same reason at one level up: since the second factor became a gate on the
provider path too, a brake built on `failed_login_attempts` would shut every
door at once, which is what the recorded lockout decision forbids.

**The step-up code carries the same brake, under its own namespace.** Every
step-up route that accepts a code reaches `MfaService.isValidStepUpCode`
through `AuthService.stepUpFailure`, and that
method counts refused codes against the user id as well, on a second
`FailedAttemptCounter` keyed `mfa:step-up-failures:`. It answers 423
`errors.auth.mfaStepUpLocked` for the rest of the window, a correct code
included. The namespaces are separate on purpose: sharing one would let a caller
who holds a stolen access token, and nothing else, bar the owner out of the
sign-in code step by firing wrong codes at the disable route, which is the
availability fan-out the recovery route stays open to prevent. A step-up that
offers no code never touches the counter, because every step-up runs through
that method, including the ones that pass `undefined`. The wrong code that
spends the last of the budget does not throw: `isValidStepUpCode` returns
`{ kind: 'refused', lockedMs }`, so `assertStepUp` writes its
`STEP_UP_FAILURE` row with `factor: code` before it answers 423, as it does for
the password. An attempt on an account that is already barred does not throw
either: it is not checked, but it writes the same `MFA_CHALLENGE_FAILURE` row
(`stage: step_up`, with its attempt number) and the same `STEP_UP_FAILURE` row
as the attempt that set the bar. The sign-in challenge and the step-up password
do the same, so each refused attempt has a row (ASVS 16.3.1). The rows do not
count the checks; the route throttles and the brakes bound the row count.

**The step-up password carries the third brake, in the third namespace.** The
password branch of `AuthService.stepUpFailure` records the attempt before
`bcrypt.compare`, compares only when that slot is inside the budget, and clears
the window on a pass,
on a `FailedAttemptCounter` keyed `step-up:password-failures:`. It answers 423
`errors.auth.stepUpLocked` for the rest of the window, a correct password
included. Without it the route throttle was the whole ceiling, and that key is
the client address: four guesses per address per route per window, on each of
the nine routes that take a step-up, with no per-account lock at any point.
`stepUpFailure` therefore returns `{ factor, lockedMs }` rather than the factor
alone, so the attempt that spends the last of the budget still writes its
`STEP_UP_FAILURE` row in `assertStepUp` before the caller is barred. The
namespace is separate from `users.failed_login_attempts` for the availability
reason above: a caller that holds only a session must not be able to shut the
owner out of the sign-in, which is where the owner recovers. A step-up that
offers no password never touches this counter either.

**Recovery codes are single use by storage, not by a flag.** `enable` writes
ten SHA-256 hashes; `recovery` deletes the hash it matched, so a second use
matches nothing there is to match.

**A spent set is refilled, not re-enrolled.** `enable` is the only other writer
of that column and it refuses an account that already carries the factor, so
`POST /auth/mfa/recovery-codes` exists to replace the ten hashes on a live
enrolment. It sits behind its own `mfa_recovery_codes` step-up operation rather
than reusing `mfa_disable`: the operation refuses a proof taken for a different
change, which one provider round trip must never authorise. It writes
`totp_recovery_codes` and nothing else, which leaves the secret, the enrolment
timestamp and the replay floor as they were, and it audits
`MFA_RECOVERY_CODES_REGENERATED`. It also mails the account address. A disable
is loud on its own - the card shows the factor off - while a replacement leaves
every visible thing as it was and silently retires the codes the owner saved, so
the notice is the only signal they get.

**The administrator reset is the way back when the recovery codes are gone
too.** `POST /users/:id/mfa/reset` lives in `UsersController` and calls
`MfaService.resetByAdmin`, which `AuthModule` already exports, so no module edge
changes. It reuses the caller step-up of `PATCH /users/:id`
(`assertCredentialStepUp`), not the owner step-up of `mfa/disable`: the
factor proven is the administrator's, and the owner's own account is refused,
because the owner path must keep demanding the owner's factor. The clear is an
`UPDATE ... WHERE totp_enabled_at IS NOT NULL` and a zero `affected` count
answers `mfaNotEnabled`, so two concurrent resets produce one audit row and one
mail. Unlike `disable`, it ends every session of the target: those sessions
were opened with a factor the owner no longer holds.

**Every write of the factor is conditional on the state it was checked
against.** The caller passes a copy of the row that another request can have
changed since it was read. `beginEnrolment` writes only `WHERE
totp_enabled_at IS NULL` and answers `mfaAlreadyEnabled` on a zero count, so a
stale setup cannot turn an enabled factor off. `disable` and
`regenerateRecoveryCodes` write only `WHERE totp_enabled_at IS NOT NULL` and
answer `mfaNotEnabled`, as the reset does, so of a disable and a reset only one
audits and mails, and no recovery set lands on an account with no factor.
`completeEnrolment` turns the factor on through the `onAccepted` callback of
`consumeTotp`: in the transaction and under the row lock of the code check, and
only `WHERE totp_secret` is the secret the code was checked against. A setup
that runs concurrently waits for the lock and then finds the factor on.

**A TOTP code is single use too, and that is a ledger.** RFC 6238 section 5.2
forbids a second acceptance of a code that already validated. The tolerance
keeps three codes live at any instant, so without a record every one of them is
replayable for as long as it stays inside the window: an observed code buys a
second session at `POST /auth/mfa/verify`, or turns the factor off at
`POST /auth/mfa/disable`. `MfaService.consumeTotp` is the single funnel for all
three code paths (`completeEnrolment`, `verifyChallenge` and
`isValidStepUpCode`). It reads the row under `pessimistic_write`, passes
`users.totp_last_used_step` to `verifySync` as `afterTimeStep`, which refuses a
match at or below that floor, and stores the step the code matched at. The step
comes from the verification result rather than from the clock, or a code
accepted one step in the past is recorded as the current step and leaves the
two steps below it open. The lock is what the property rests on: a plain
read-then-write lets two requests carrying the same code both see it unspent.
`beginEnrolment` and `disable` clear the floor, because it belongs to the
secret it was recorded against.

One user-visible consequence, and it matches every other TOTP verifier: an
account that has just spent a code waits for the next one. Two devices signing
in inside the same 30 seconds need two different codes.

**Email canonicalization.** Identity lookups compare the address exactly, so
every entry point canonicalizes through the shared `normalizeEmail`
(`shared/src/utils/email.ts`, trim + lowercase). DTO `@Transform`s cover the
validated routes; login and the OAuth strategies do it themselves because
`POST /auth/login` has no `@Body()` DTO (guards run before pipes) and OAuth
profiles arrive from the provider. `loginWithOAuth` normalizes once more before
the duplicate check and the insert, and a functional unique index on
`lower(email)` (`UQ_users_email_lower`) backstops data written outside those
paths. The client uses the same function: `ProfileComponent` compares the form's
address against the loaded one through it, so an account stored with uppercase
does not read as an e-mail change on an untouched form.

```
                 Protected Route
                       │
                       ▼
              ┌────────────────┐
              │ JwtAuthGuard   │
              │   (Passport)   │
              └───────┬────────┘
                      │
                      ▼
              ┌────────────────┐
              │ JwtStrategy    │
              │ - Extract from │
              │   Bearer header│
              │ - Verify key   │
              │   (HS256/RS256)│
              │ - Check expiry │
              │ - Require      │
              │   finite iat   │
              │   (fail closed)│
              │ - Check        │
              │   JWT_MIN_IAT  │
              │   (rotation)   │
              │ - Check        │
              │   tokenRevokedAt│
              │ - Require sid, │
              │   demand a live│
              │   session row  │
              │ - Return       │
              │   payload      │
              └───────┬────────┘
                      │ { userId, email, sessionId }
                      ▼
              req.user = payload
```

```
          OAuth Login Flow

         GET /api/v1/auth/oauth/:provider
                       │
                       ▼
         ┌──────────────────────┐
         │ OAuth Guard          │
         │ (Google/Facebook/VK) │
         │ - Appends a state and│
         │   a PKCE verifier to │
         │   oauth_state_<prov> │
         │   cookie (CSRF)      │
         │ - Sends the S256     │
         │   code_challenge     │
         │ - Redirects to       │
         │   provider login     │
         └──────────────────────┘
                       │
            User authenticates at provider
                       │
         GET /api/v1/auth/oauth/:provider/callback
                       │
                       ▼
         ┌──────────────────────┐
         │ OAuth Strategy       │
         │ validate()           │
         │ - Verify state param │
         │   (CookieStateStore) │
         │ - Send the matched   │
         │   code_verifier      │
         │ - Extract profile    │
         │ - normalizeEmail     │
         │ - Return OAuthUser   │
         │   Profile            │
         └──────────┬───────────┘
                    │
                    ├── on failure (denied consent, bad/expired
                    │   state, code exchange error)
                    │        │
                    │        ▼
                    │   ┌──────────────────────────┐
                    │   │ OAuth Guard              │
                    │   │ handleRequest() raises   │
                    │   │ OAuthAuthenticationFailed│
                    │   │        │                 │
                    │   │        ▼                 │
                    │   │ OAuthAuthentication      │
                    │   │ ExceptionFilter          │
                    │   │ - 302 CLIENT_URL/login   │
                    │   │ or /profile (link flow)  │
                    │   │   ?oauth_error=…         │
                    │   └──────────────────────────┘
                    │
                    ▼
         ┌──────────────────────┐
         │ OAuthService         │
         │ loginWithOAuth()     │
         │ findUserForOAuth:    │
         │ 1. Find OAuth link   │
         │    (by providerId;   │
         │    no email needed)  │
         │ No link (sign-up):   │
         │ 2. No email → throw  │
         │    no_email, no write│
         │ 3. email or          │
         │    pendingEmail held │
         │    → email_already_  │
         │    registered        │
         │ 4. else the canonical│
         │    signupProfile; NO │
         │    account yet       │
         │ Linked account:      │
         │ 5a. totpEnabledAt →  │
         │     mfa_pending token│
         │ 5b. else the User    │
         │ NO session on any    │
         └──────────┬───────────┘
                    │
                    ▼
         ┌──────────────────────┐
         │ handleOAuthCallback  │
         │ - On a service error:│
         │   USER_LOGIN_FAILURE │
         │   {method, provider, │
         │   reason}            │
         │ - Sign-up: signs the │
         │   profile into the   │
         │   'oauth_signup'     │
         │   cookie (600s TTL,  │
         │   'jti') and         │
         │   {residenceRequired}│
         │   into oauth_data    │
         │ - Else signs {userId,│
         │   provider} or the   │
         │   challenge as JWT   │
         │   (60s TTL, 'jti')   │
         │ - Sets HttpOnly      │
         │   'oauth_data' cookie│
         │ - Redirects to       │
         │   /oauth/callback    │
         └──────────┬───────────┘
                    │
                    ▼
         Client calls POST /api/v1/auth/oauth/exchange
         (cookie sent automatically)
                    │
                    ▼
         ┌──────────────────────┐
         │ exchangeOAuthData    │
         │ - Reads oauth_data   │
         │   cookie             │
         │ - Verifies JWT       │
         │ - Claims the 'jti'   │
         │   once (SET NX PX)   │
         │ - Challenge or       │
         │   residenceRequired: │
         │   returns it, no     │
         │   session            │
         │ - Else loads the user│
         │   (inactive/gone, or │
         │   cookie iat before  │
         │   tokenRevokedAt →   │
         │   401), then         │
         │   SignInCompletion-  │
         │   Service.complete:  │
         │   ends the presented │
         │   session, issues,   │
         │   USER_LOGIN_SUCCESS │
         │   {method: 'oauth',  │
         │   provider}, refresh │
         │   cookie, {tokens,   │
         │   user}              │
         │ - Clears cookie      │
         └──────────┬───────────┘
                    │
                    ▼
         ┌──────────────────────┐
         │ OAuthCallbackComponent
         │ - no proof that this │
         │   tab started the    │
         │   trip: no exchange, │
         │   /login?oauth_error │
         │   =auth_failed       │
         │ - on a challenge:    │
         │   renders            │
         │   nxs-mfa-challenge  │
         │   and stops here     │
         │   until a code lands │
         │ - on residence-      │
         │   Required: renders  │
         │   nxs-oauth-residence│
         │   → POST /auth/oauth/│
         │   signup creates the │
         │   account and signs  │
         │   it in              │
         │ - saveAuthResponse   │
         │ - awaits AuthService.│
         │   completeAuthentica-│
         │   tion(): the same   │
         │   routine login()    │
         │   runs - flags,      │
         │   entitlements,      │
         │   permissions, RBAC  │
         │   metadata, SSE      │
         │ - then navigates to  │
         │   the intent URL     │
         └──────────────────────┘
```

The await is load-bearing: `permissionGuard` denies without issuing a request,
so navigating before the permissions land bounces the user to `/forbidden`. If
that routine rejects, the component redirects to
`/login?oauth_error=auth_failed` - the spinner is its only other state, so an
unhandled rejection would strand the user there.

**The callback finishes only a round trip that this tab started.** Any page can
send a browser to `GET /api/v1/auth/oauth/<provider>`, and a provider that
already has consent returns with no screen (Google documents this for a missing
`prompt`; VK skips its dialog without `revoke=1`). Without a gate, a page on
another origin could create a session in the browser of the victim with no
action from the victim (ASVS 7.6.2). A provider parameter was rejected: it adds a
click to every provider sign-in, and Facebook has no one-click form. The gate is
on the client instead. The login page and the providers card call
`AuthService.startOAuth(provider, { returnUrl })`, which writes the intent
(`oauth_intent` in `sessionStorage`: the return URL and the region of the API
host that starts the round trip) just before the browser leaves for the
provider. The provider returns to that host, which keeps the result in
host-only cookies, so the callback sets that region as the region of the
sign-in (`AuthStore.setSignInRegion`): the exchange, the second factor and the
country form go to that host, and the session keeps that region.
A failed callback sets the home region again before it redirects to `/login`.
An app initializer creates
the service at bootstrap, and the service takes the value out of storage, so the
proof is good for one page load only. A round trip that ends anywhere else (a
refused sign-in on `/login`, a link on `/profile`, a Back to the app) drops it,
and a `pageshow` from the back/forward cache drops it too. `OAuthCallbackComponent`
calls `take()` once; with no value it sends no exchange and redirects to
`/login?oauth_error=auth_failed`. The unused `oauth_data` cookie expires after
60 s. Cost: a round trip that returns in another tab (for example through a
mobile provider app) is refused, and the user clicks again.

A provider proves one credential. An account that carries a second factor is
therefore not signed in by the round trip: `loginWithOAuth` returns the same
`MfaRequiredResponse` the password route returns, no session and no refresh row
are created, and the callback page shows `nxs-mfa-challenge`. That component is
shared with the login card, because both cards reach the same two routes,
`POST /auth/mfa/verify` and `POST /auth/mfa/recovery`, with the same pending
token. `verifyMfa` runs the full post-login routine, so the callback has only
the destination left to pick. A cancel on the callback page has no password
form to fall back to, so it restarts the sign-in at
`/login?oauth_error=oauth_cancelled`.

**A provider identity that no account holds creates no account at the callback**
(data residency, [section 12.4](#section-12-4)). The country of residence
decides which cell may keep the personal data, so the account waits for it.
The callback runs the checks that do not depend on the country (no address:
`no_email`; an address that an account holds or reserves:
`email_already_registered`), then signs the canonical provider profile into the
`oauth_signup` cookie (purpose `oauth_signup`, a token id, 10 minutes, the same
`HttpOnly` `SameSite=Lax` writer as `oauth_data`) and `{ residenceRequired: true }`
into `oauth_data`. The exchange answers that object with no session, and the
callback page shows `nxs-oauth-residence`: the country select of the register
form (`nxs-residence-country-field`), preset from the region of the browser
language. `POST /auth/oauth/signup` with `{ residenceCountry }` reads the cookie
(missing: 401 `errors.auth.missingOauthData`; forged, expired or of another
purpose: 401 `errors.auth.invalidOauthData`), then checks the region with
`RegionRegistryService.assertServesCountry`, the check of `POST /auth/register`. A
refused country spends nothing and writes no row, so the user can pick another
country without a second round trip. Then the server clears the cookie, claims
its token id in a `SingleUseTokenLedger` (a captured value is refused once it is
spent), and `OAuthService.createOAuthUser` inserts the user (with
`residence_country`), the provider link and the `user` role in one transaction.
It checks the address again, because the address can be taken since the
callback; that refusal, and a unique violation of a concurrent sign-up of the
same address or identity, answer 409 `errors.users.emailExists` and write
`USER_LOGIN_FAILURE` with `reason: 'email_already_registered'`. The client then
restarts the sign-in at `/login?oauth_error=email_already_registered`, the
message of that refusal at the callback. On success the route writes
`USER_REGISTER`. When the provider asserted the address,
`SignInCompletionService.complete` issues the session. When it did not
(Facebook, VK), the account exists and the verification mail is sent, as at
`POST /auth/register`, but the route writes `USER_LOGIN_FAILURE` with
`reason: 'email_not_verified'` and answers 403 `errors.auth.emailNotVerified`
with no session. The client restarts at `/login?oauth_error=email_not_verified`.
The callback of a linked account applies the same gate: after the provider
upgrade of the address, `OAuthService.loginWithOAuth` refuses an account with
`isEmailVerified = false` with `OAuthAuthenticationFailedException(email_not_verified)`,
before a second-factor challenge, and the failure row names the account. The
login page shows only the message that tells the user to open the mailed link:
it has no resend button, because the page knows no address, and a field for
one would tell whether an address is registered.
Rejected: a separate client route for the form. The return URL proof of
`OAuthIntentService` is good for one page load, which the callback page has
already taken.

A provider sign-in writes the same audit rows as a password sign-in, and it
increments the same `auth_events_total` counters. The callback writes
`USER_LOGIN_SUCCESS` only when it issues a session. On the challenge branch,
`POST /auth/mfa/verify` writes the one success row. A new account gets
`USER_REGISTER` and the success row at `POST /auth/oauth/signup`. Each of these rows is written fire-and-forget: the account or
the session exists before the write, so an audit outage must not redirect to
`auth_failed`. A failure row carries the provider name and a reason, which is
the `oauth_error` code, an account refusal or the server `errorKey`. It does not carry the address
from the provider profile, because this server did not verify that address.
A refusal for an account that the server found from a value it trusts names
that account as the target (`targetId`, `targetType: 'User'`), with no actor:
the callback for an account found by its linked identity that is
soft-deleted or deactivated, the link and the step-up for the account of a
verified intent that is missing, deactivated or revoked since the intent, the
exchange of a signed `oauth_data` cookie whose account is missing, deactivated
or revoked since the callback, and `POST /auth/mfa/verify` or
`/auth/mfa/recovery` with a valid pending token whose account is refused
(`details.factor: 'mfa'`). The reason is `account_not_found`,
`account_deactivated`, `session_revoked` or, for the pending token,
`mfa_not_enabled`. `shared/src/utils/token-revocation.ts` gives the first three
to the server and the mock: `accountRefusal` checks that the account exists
and is active, and `signedTokenAccount` adds the revocation check. It compares
the `iatMs` of the token (the issue time in milliseconds, which
`PurposeTokenService.sign` adds) with `tokenRevokedAt` and does not floor it to
whole seconds: no session guards these tokens, so a floor would accept a token
minted earlier in the second of a sign-out everywhere. The provider
halves throw `AccountRefusedException`
(`auth/exceptions/account-refused.exception.ts`), which carries the account id
and the reason. The answer does not change, so the route tells the caller
nothing new.
A failure that ends at the Passport guard (a declined consent, a state
mismatch, a failed code exchange) never reaches the callback handler.
`OAuthAuthenticationExceptionFilter` logs it and writes its audit row through
`OAuthFailureAudit` (`auth/utils/oauth-failure-audit.ts`), the class that the
callback handler also uses. `claimedFlow` (`auth/utils/auth-cookies.ts`)
selects the flow from the intents that this request claimed, and the guard
redirect, the error key and the audit row all follow it. When this flow claimed
an `oauth_reauth` or `oauth_link` intent, the row is `STEP_UP_FAILURE` or
`OAUTH_LINK_FAILURE`, for the account of the intent when it verifies and with
no actor when it does not (an expired intent). With no claimed intent the row
is `USER_LOGIN_FAILURE` with no actor, and `login_failure` is counted. The
reason is the `oauth_error` code for a refusal and `unexpected_error` for a
provider fault; the provider comes from the guard. The guard sets `fault` of
`OAuthAuthenticationFailedException` from `providerFault`
(`auth/utils/oauth-provider-fault.ts`). Passport gives no error for a refusal
(a bad state, a declined consent screen), and an error for everything else.
An error is a refusal when the browser causes it: `BROWSER_REFUSALS` lists
these for each provider. Google and VK send the RFC 6749 `invalid_grant` for
a code that was replayed or that expired (`TokenError`); Facebook sends its
own body, a `FacebookTokenError` with code 100 and the message "This
authorization code has been used." or "This authorization code has
expired.". Code 100 alone also covers a `redirect_uri` mismatch, so the
message selects the case. Passport reads the error parameters of the
callback query before it verifies the state, so anyone can send an error
redirect (`AuthorizationError`, `FacebookAuthorizationError`). A real one
repeats the state of its flow (RFC 6749 4.1.2.1), so it is a fault only when
`CookieStateStore.issued` finds that state among the pending flows of this
browser. The filter logs a fault at error with its reason and a refusal at
warn, the level rule of `GlobalExceptionFilter`.

```
          OAuth "Connect" (Link) Flow

         POST /api/v1/auth/oauth/link-init
         (JWT-protected, body { currentPassword?, code? })
                       │
                       ▼
         ┌──────────────────────┐
         │ OAuthController      │
         │ - assertStepUpForUser│
         │   (oauth_link)       │
         │ - Signs JWT with     │
         │   userId             │
         │ - Sets HttpOnly      │
         │   'oauth_link' cookie│
         └──────────────────────┘
                       │
         Client redirects to GET /api/v1/auth/oauth/:provider
                       │
                       ▼
         ┌──────────────────────┐
         │ CookieStateStore     │
         │ - Mints the state    │
         │ - Ties the unclaimed │
         │   intent to it:      │
         │   b:<state>:<jwt>    │
         └──────────────────────┘
                       │
              (normal OAuth flow with provider)
                       │
         GET /api/v1/auth/oauth/:provider/callback
                       │
                       ▼
         ┌──────────────────────┐
         │ handleOAuthCallback  │
         │ - Reads oauth_link   │
         │ - Links only if the  │
         │   intent is bound to │
         │   the presented      │
         │   state              │
         │ - Verifies JWT,      │
         │   extracts userId    │
         │ - Calls              │
         │   linkOAuthToUser()  │
         │   (links by userId)  │
         │ - Clears cookie      │
         └──────────┬───────────┘
                    │
                    ▼
         Redirect to client:
         /profile?oauth_linked=<provider>
```

**A link is a credential change, so the route demands a step-up first.** A
linked provider signs the account in on its own and outlives every session. A
stolen access token would otherwise plant a sign-in credential that keeps
working after the owner signs the intruder out. `link-init` therefore takes `StepUpFactorsDto`, the body
every step-up route reads, and calls `assertStepUpForUser` with the operation
`oauth_link` before it mints anything. An account with no password sends a code
when it carries an authenticator. With neither factor it proves itself at the
provider it already holds, so it makes two round trips to add a second
provider: one for the proof, one for the link.

**Account recovery removes every linked provider.** A provider that an intruder
linked while holding the password signs in as the account, so a recovery that
ends only the sessions does not end the intrusion. Two writes count as recovery:
a password reset (`AuthService.resetPassword`, in its own transaction) and an
administrator who sets a new password or a new address
(`UsersController.update` calls `AuthService.removeLinkedProviders` after the
session revocation). Each removed provider gets an `OAUTH_UNLINK` audit row with
`details.source` `password_reset` or `admin`, and the owner gets the
provider-removed mail. A deactivation, an MFA reset, a session sign-out and a
soft delete change no credential, so they keep the providers. The profile
password change (`PATCH /auth/profile`) removes them only when the body carries
`removeLinkedProviders: true` and the new password replaces an existing one
(`source` `self`); the profile page sends it checked by default, and the
password-changed mail names each provider that still signs in.
`OAuthAccountService.removeAllForUser` deletes with one `DELETE ... RETURNING`,
so no row is deleted without a report.

A link callback can run while the recovery runs. `linkOAuthToUser` reads the user
row `FOR SHARE` and inserts the link in the same transaction. Both recovery
paths update that row: when the recovery comes first, the link sees the new
`tokenRevokedAt` and is refused with `TOKEN_REVOKED`; when the link comes first,
the recovery waits for its commit and then deletes the new row.
`server/test/recovery-removes-linked-providers.e2e-spec.ts` forces both orders on
the real tables.

**An account holds one identity of each provider.** The routes and the
providers card address a linked provider by its name only, so a second identity
of a linked provider has no row of its own to show or remove. The unique
`(user_id, provider)` constraint on `oauth_accounts` refuses it, and
`linkOAuthToUser` maps that violation to 409
`errors.auth.oauthProviderAlreadyLinked` (the callback redirects with
`oauth_error=link_failed`). The index is the only check, because a lookup before
the insert cannot stop two concurrent links.

**Removing a provider is the same credential change in the other direction, so
it demands the same step-up.** `DELETE /auth/oauth/accounts/:provider` takes an
optional `currentPassword` or `code` in its body and calls `assertStepUpForUser`
with the operation `oauth_unlink` before it deletes anything. Without that gate a stolen
access token strips the owner of a way in, and the notification mail is the
only trace, which leaves the repair to the owner. The provider name is
validated first, so a typo costs no factor. An account that holds neither a
password nor an authenticator proves itself at a provider it still holds, which works even when that is the
provider it is removing: the proof is minted on the callback, before the unlink
request is sent. The step-up runs before `unlinkProvider`, so such an account
reaches the last-provider refusal only after a completed round trip.

**The link intent belongs to one authorization flow, and it does not outlive
the session that created it.** The `oauth_link` cookie holds an instruction to
attach the next provider identity to one user id. Three independent legs confine
it.

`CookieStateStore.store` ties an unclaimed intent to the one-time `state` it
mints for the flow that is starting, and rewrites the cookie as
`b:<state>:<token>`. The callback takes the link branch only when that bound
state equals the `state` the callback presents, compared with the same
timing-safe helper the store uses. Every other case is a plain sign-in: an
intent that a different flow claimed, and an intent that no flow claimed at all.
An intent that an earlier flow already claimed is never rebound, because handing
it to the flow that runs now is the same defect in a new place. A mismatched
intent is left in place rather than cleared: it is consumable by its own flow
alone, so the owner may still finish that link from another tab.

The marker and the separator are both `:`, which appears neither in a hex state
nor in a JWT. The intent is not carried inside the `oauth_state_<provider>`
cookie, whose separators are `.` and `-`: a JWT holds both.

This leg is what covers the owner who walks away without a sign-out. The two
legs below both key off the session ending, thus neither one fires then.

`POST /auth/logout` clears the cookie, and so does a self-service password
change, which revokes the sessions for the same reason. The refresh-token clear
removes the refresh cookie only, so the two handlers clear the link cookie by
name. Every server cookie shares the path `/`, and outside `local` it carries
the `__Host-` prefix (`common/utils/host-cookie.ts`), so a sibling host of the
same registrable domain cannot plant one.

`linkOAuthToUser` also refuses a link token that is older than the last session
revocation. It compares the `iat` of the token against `User.tokenRevokedAt`,
which is the same comparison the JWT strategy makes. The second leg holds when
the cookie reaches the callback anyway, from a different tab or a different
device. A callback with no `iat` links nothing. Only the account-wide paths
stamp that column now: a password change, a password reset, an administrator
action and the reuse detector. An ordinary logout is per device and stamps
nothing, so on that path the cookie clear plus the 300 second expiry are the
whole bound.

All three legs exist because the callback links whatever identity signs in
next. A cookie that survived a logout, or one that stayed browser-wide while its
owner was away, would attach the provider account of the next person at that
browser to the account of the person who left.

**Step-up re-authentication uses the same machinery for a different purpose.**
A sensitive change asks for a fresh proof of identity with the factor the
account actually holds. An account with a password supplies it. An account
created through a provider holds none, so it proves itself at that provider.

`POST /auth/oauth/reauth-init` sets an `oauth_reauth` intent cookie, the same
shape as `oauth_link` and bound to one flow by the same `CookieStateStore`
code. The body names the operation the proof is for, and the intent token
carries it. `handleOAuthCallback` tests the re-authentication intent **before**
the link intent; the two are set by separate endpoints, so a browser holding
both has one abandoned, and the order only decides which of two live intents
wins. The proof is the narrower outcome, because it links nothing.

`OAuthService.assertReauthenticated` is what makes the round trip mean
something. It requires an active account, an intent no older than
`User.tokenRevokedAt`, and - the part that is not implied by the others - that
the provider identity which just authenticated **already belongs to the
caller**. Without that last check a second account at the same provider would
satisfy the gate. On success the callback mints `reauth_proof`; on any failure
it mints nothing and redirects to `/profile?oauth_error=reauth_failed`. When the
intent verified, the failure also writes `STEP_UP_FAILURE` with
`factor: reauth_proof`, the provider name and the reason, so a step-up with the
identity of another account is on record. A refused link writes
`OAUTH_LINK_FAILURE` in the same way. Both intent tokens carry the email of the
caller as well as the id, so both rows name the actor id and the actor email, as
the rows of `assertStepUp` do. The email is only copied into the row; no
decision reads it. An intent that does not verify names no account, so its row
has no actor and `reason: 'intent_invalid'`. A failure at the provider guard
writes the same rows, see the OAuth sign-in flow above.

A failure that never reaches the callback is answered the same way.
The redirect and `resolveErrorKey` in the provider guard follow `claimedFlow`
of the intents that `AuthCookies.claimedIntents` returns, the one reader of the
rule "an intent belongs to the flow that claimed it" that the callback uses
too; `OAuthFailureAudit.guardFailure` and the callback handler follow the same `claimedFlow`. A declined consent screen or an
expired state cookie inside a step-up therefore returns to
`/profile?oauth_error=reauth_failed`, and `OAuthAuthenticationExceptionFilter`
clears only the intent cookie that this flow claimed. An intent of another flow
leaves the failure a plain sign-in to `/login`, and that intent stays for its
own flow. `claimedFlow` tests the re-authentication intent first, so a flow that claimed both is a step-up at the guard and at the callback.

The callback answers each failure with a redirect, so no exception reaches the global exception
filter. `logCallbackFailure` (`oauth.controller.ts`) applies the level rule of that filter: a
refusal (an `HttpException` below 500, an `OAuthAuthenticationFailedException`, an intent that does
not verify) is a warning with its message, and any other error is an error with its stack.
Without this the browser went to `/login`, where `guestGuard` rewrites the URL to
`/profile` with `createUrlTree` and drops the query string, so the message never
reached the signed-in account that started the step-up.

`reauth_proof` is an HttpOnly JWT on `/api/v1/auth`, 300 seconds, carrying the
purpose `reauth_proof` and the operation the intent declared.
`AuthService.assertStepUp` consumes it in place of a password, checking purpose,
subject, operation and `iat` against `User.tokenRevokedAt`, then claiming the
`jti` in a single-use ledger. Every consumer clears the cookie once the change is
accepted - not before, so a rejected attempt keeps its remaining window.

`assertStepUp` offers three factors, tried in this order: a code from an
enrolled authenticator, then the password, then this proof. The code branch is
what lets an account created through a provider step up without leaving the
application once it carries a second factor. The method has five callers - the
first password on `PATCH /auth/profile`, the e-mail change, the two-factor setup
and disable routes, and `POST /auth/oauth/link-init` - and each one names its own
operation, which is the whole reason the operation is in the token.

A refused step-up authorises nothing, so no other row records the attempt.
`assertStepUp` therefore writes `STEP_UP_FAILURE` itself, with the operation,
the factor that refused (`password`, `reauth_proof`, or `code` when a wrong
code was the only factor offered) and whether a code was
offered. It never records the value that was tried. All five routes carry the
long-window throttler as well, so a stolen access token buys four refused
guesses each 15 minutes instead of the 120 each minute the SPA-wide ceiling
allowed. Every step-up route counts a failure only when the body carries
`currentPassword` or `code`, so an account with no password does not spend that
budget on a round trip it must take. `CHALLENGE_THROTTLE` lives in
`server/src/modules/auth/constants/throttle.constants.ts`, because five
controllers use it: `auth`, `mfa`, `oauth`, `sessions` and `users`.

The client mirrors that order on the two-factor card. `ProfileComponent` owns
every round trip, because the provider, its label and the return address belong
to the page and not to a card inside it: `TwoFactorComponent` emits
`reauthRequested`, the page calls `initOAuthReauth(mfa_setup)` and stores
`{ operation: 'mfa_setup' }` under the `pending_reauth` session-storage key. Every
round trip on the page uses that one key, because one trip is bound to one
operation. On the return load the page reads the record and hands the
card a `resumeSetup` signal, which the card answers with a setup request that
carries no factor of its own. `loadProfile` clears the signal, because a reload
rebuilds the card and a stale signal would ask for a second secret. The disable
step takes the code branch instead of a round trip: an account with no password
holds the authenticator it just enrolled, so the card sends `{ code }` and
`assertStepUp` accepts it before it looks for a password.

The linked-providers card (`LinkedProvidersComponent`) uses the same split for a
link and an unlink. The card owns the provider list, the password prompt and the
`link-init` and unlink requests. On an account with no password it emits
`reauthRequested` with `{ operation, provider }`, and the page runs the trip. The
page keeps the account list, because its email and password flows read it to
find a provider for their own trips. The card reports an unlink through
`unlinked`, and the page then drops the row and opens the offer to end the other
sessions. The `busy` model is two-way bound, so the card stays disabled while the
page starts a trip for it. The return from a trip stays on the page:
`?oauth_linked=` and `?oauth_error=` report the result of any trip, not only of a
link. The card host is `display: contents`, so the card leaves no empty cell in
the profile grid when no provider qualifies.

**The proof is single use since 2026-09-11.** `OAuthController` signs a `jti`
into it, and `isValidReauthProof` claims that id in a `SingleUseTokenLedger`
under the prefix `reauth-proof:spent:`, for the 300 seconds of the proof. The
claim runs after every other check, so a proof presented for the wrong
operation, or before the last session revocation, is refused without burning the
one the user still holds. A proof that carries no `jti` cannot be recorded, so it
is refused. The ledger fails closed, as it does for `oauth_data` ([MR-D1](#mr-d1)): a full
Redis under `noeviction` refuses the write, and accepting the claim then would
reopen every spent proof, so the step-up stops until Redis can write. The other
bounds stay - the expiry, the `httpOnly` flag, the
operation, and a session revocation on the paths that still write one - because
each of them refuses a proof the ledger would otherwise accept as unspent.

A presentation is a use. A step-up that passes and is then refused further down
the handler, such as an email change to the address the account already holds,
spends the proof; that caller takes the round trip again.

`STEP_UP_OPERATION` in `shared/src/constants/auth.constants.ts` is the closed
set both halves read, and `isStepUpOperation` narrows a value that arrives out
of a token payload or off the wire. An unknown value mints nothing: the callback
refuses the intent and redirects to `/profile?oauth_error=reauth_failed`.

The client cannot infer the account shape from the linked-accounts list, because
an account can hold both a password and a provider. `UserResponse.hasPassword`
carries it instead, as a `@Expose()` accessor on the `User` entity rather than a
column. Two consequences follow from it being an accessor: TypeScript omits it
from an object-spread type, and `Object.assign` onto a real `User` instance
throws when the source carries the key. Neither reaches production - nothing
there spreads a user entity - but both surface in specs.

```
                  Token Cleanup
              ┌────────────────────────┐
              │  TokenCleanupService   │
              │  @Cron(EVERY_DAY)      │
              │  - Remove expired tkns │
              │                        │
              │  @Cron(SUNDAY_2AM)     │
              │  - Remove revoked +    │
              │    expired tokens      │
              └────────────────────────┘
```

---

<a id="section-2-5"></a>

### 2.5 RBAC & ABAC

The authorization stack is DB-driven: roles, permissions, resources, and actions live in Postgres; `@RegisterResource` decorators auto-sync subject names and action lists on boot; the display name and the description are admin fields, written on the first sync only. CASL (`@casl/ability`) evaluates rules in-process; nothing is checked against the DB at request time. Two enforcement layers coexist:

1. **Guard-level** (coarse, route-scoped): `PermissionsGuard` runs on routes decorated with `@RequirePermissions(...)` / `@Authorize(...)`. It loads the user's roles + permissions (cached), builds an `AppAbility`, and rejects the request if any required `[action, subject]` tuple fails `ability.can(...)`. The built ability is attached to the request for downstream instance checks. **This check is type-level only.** CASL returns true when any allow rule exists for the pair of action and subject. The MongoQuery conditions do not change that result. The engine cannot evaluate a condition without an instance.
1a. **Enrolment gate** (coarse, applies to the same route set): `MfaRequiredGuard` runs in front of `PermissionsGuard`, because `@Authorize` applies both. While `MFA_REQUIRED_FOR_ADMINS` is on and `MFA_ENCRYPTION_KEY` holds a value, an account whose role carries `isSuper` and whose `users.totp_enabled_at` is null gets 403 `errors.auth.mfaEnrolmentRequired` from every route the decorator protects. Sign-in, the profile read and the enrolment routes carry no such decorator and stay open, which is deliberate: an administrator refused at sign-in could never reach the enrolment screen. The two writes of the own profile record, `PATCH /auth/profile` and `POST /auth/profile/email/initiate`, do carry `@Authorize(['update', 'Profile'])` and are exempted with `@SkipMfaEnrolmentGate()`, because the gate shuts the administration surface and never the account's own credentials. The address is the recovery channel of the password, so a role without `update:Profile` cannot move it either. The security self-service routes (two-factor, sessions, provider link and unlink) carry no `@Authorize`, so no role can stop an account from securing itself. The client reads the same grant: without it the profile page shows no profile form (the header card still shows the name and the address, as the user editor shows its own address as text), and the language choice is locked. Setting a password is no longer the only way to reach the enrolment: an account with no password satisfies the setup step-up with a provider round trip, which the profile card starts. `MfaPolicyService` holds the decision and is provided by `CaslModule`, beside `PermissionService`, so it resolves in every module that hosts an `@Authorize` controller. `GET /auth/permissions` reports the same policy to the client as `mfaMandatory`.
2. **Instance-level** (fine, entity-scoped): services call `ability.can(action, entity)` against a loaded row to enforce ABAC conditions (ownership, fieldMatch, userAttr, custom MongoQuery). Denials go through `AccessRefusalService.assertCan(...)` or `RoleService.assertGrantAllowed(...)` (role grants). The two emit audit events and the `rbac_permission_denied_total` metric with `level=instance`. **A single-entity endpoint that loads a row by id and returns or changes it MUST run this check.** Examples are `GET/PATCH/DELETE /users/:id`, `GET/PATCH/DELETE /roles/:id`, `PATCH /rbac/resources/:id` and `POST /rbac/resources/:id/restore`. **An update checks the record twice: before the write and after it.** A grant scoped by a field that the body can write (for example `update:User` with `fieldMatch: { name: ['Alpha'] }`) must not let the caller move the record out of its own scope. `withChanges(record, body)` (`shared/src/utils/changed-fields.ts`) builds the record as the write leaves it; `UsersService.update`, `RoleService.update`, `ResourceService.update` and `FeatureFlagService.update` check it, and so do the mock handlers.

   **Where the check lives (decided 2026-10-20).** The service does the instance check, not the controller. Each public service method that reads or writes one record of a subject with `conditionalActions` takes a REQUIRED `ability: AbilityOrSystem` (`server/src/modules/auth/casl/app-ability.ts`), as a positional parameter or as a required field of its options object, and calls `AccessRefusalService.assertCan` itself, after the lookup that answers 404. A controller passes `@CurrentAbility()` and calls no `assertCan`. A caller with no requesting principal (a seeder, a test, a self-service route whose record is the caller, a background job) passes `SYSTEM_ABILITY`, so each skipped check is written down and can be found with a search. The services that follow the rule are `UsersService`, `RoleService`, `ResourceService` and `FeatureFlagService`. **Exception (decided 2026-10-23):** a method whose caller selects the record by a key that the server holds (a token hash, a user id from a signed server token, a refresh row, an event payload) takes no ability. In `UsersService` these are the twelve lookup, login-counter and mailed-token methods from `findById` to `clearPendingEmailChange`, and `declareResidence` (keyed on the user id of the access token). A required ability there would be hollow: every caller passes `SYSTEM_ABILITY`, so the check never runs. The real risk is a controller that passes a client-chosen id to one of them. Thus the server ESLint `no-restricted-syntax` refuses a call of these methods in a `*.controller.ts` file; a call whose key the server chose disables the line and gives the reason (the OAuth exchange in `oauth.controller.ts` reads the id from the signed, single-use `oauth_data` cookie). Rejected: a check in the controller only, because a second caller of the service then runs with no check. `SYSTEM_ABILITY` keeps the old meaning of a missing ability in `RoleService`: it skips the instance, grant-scope and super-role checks, and it does not lift the system-role lock. No API route passes it to `assignRoleToUser`, so no API path assigns a super role. Proof: the `// @ts-expect-error` cases in `role.service.spec.ts` ("the ability argument"), `users.service.spec.ts`, `resource.service.spec.ts` and `feature-flag.service.spec.ts`, which fail `npm run typecheck` if the argument becomes optional again. `UsersService.update` keeps the secrets of the body (`password`, `currentPassword`, `code`) out of that record. Proof: `server/test/rbac-update-post-image.e2e-spec.ts`.

   **The check judges the row that the write changes (decided 2026-11-06).** A write runs its instance checks before its transaction, to answer early and to keep slow work (the breached-password lookup, the hash) out of the lock, and then again inside the transaction, on the row read with `lock: { mode: 'pessimistic_write' }`. Without the second check a concurrent change can move the record out of the rights of the caller between the check and the write: a probe showed a non-super administrator re-offering a narrowed resource action, and an administrator scoped to active users editing a user who was just deactivated. The locks: `lockUserWithRoles` (`users/utils/lock-user.ts`; the user row, then its roles by a second query) for `UsersService.update`, `remove`, `restore` and `MfaService.resetByAdmin` (which takes the check of the caller as its `check` option); `RoleService.lockRole` for every change of a role, of its grants and of its holders; `ResourceService.lockResource` for the edit and the restore; `FeatureFlagService.delete` locks the flag. A role assignment locks the user, then the role; no path locks a role, then a user. A flag update needs no lock: its write is keyed on the version that its checks read. The role events and the audit rows of a role update and delete are built from the locked row, so `RoleRenamedEvent` carries the name that the write changed. `npm run check:race` refuses a service method that runs an instance check before the transaction of its write and not inside it; a create, which has no stored row, carries `// race-checked:`. Proof: `server/test/stale-entity-write-race.e2e-spec.ts`.

   **At most 3 positional parameters (decided 2026-11-01).** A function, a method, an interface method and a function type take at most 3 positional parameters, in production code and in tests of all three workspaces. Keep the subject of the call positional (an id, a DTO, a record) and put the other values in one options object, for example `UsersService.update(id, dto, { ability, actorId, audit, expected })` and `RoleService.assignRoleToUser(userId, roleId, { ability, actorId, audit })`. A boolean flag becomes a named option. A helper that takes services from each caller becomes a method of an injectable service, so DI supplies them: `AccessRefusalService` (global `AuditModule`) holds `refuse`, `assertCan` and `assertNotSuperTarget`. Exempt: a constructor (DI injects each dependency through it), a Nest route handler (a decorator binds each parameter) and the callback of `it.each(...)`. A signature that a framework defines keeps its shape with `// eslint-disable-next-line no-restricted-syntax -- <framework> defines this signature` (Passport `validate`, `AuthGuard.handleRequest`, `ThrottlerStorage.increment`, the passport-oauth2 `StateStore`, an Express error handler). Enforced: five `no-restricted-syntax` selectors in `eslint.base.config.mjs`, which each workspace config spreads. Rejected: the core and typescript-eslint `max-params` rules, because neither can exempt a constructor.

**Field-level rules.** CASL grants in this project have no field list, so a grant on `update:User` reaches every field of `UpdateUserDto`. The controller applies the field-level rules. The seeded `user` role holds `update:User` with `ownership: { userField: 'id' }`, thus a field that a self-edit must not change needs its own rule:

| Field of `PATCH /users/:id` | Own record | Another record |
|---|---|---|
| `name`, `locale` | allowed | allowed |
| `email` (a different address), `password` | refused, 403 `errors.users.credentialSelf`, before the step-up | allowed with the step-up of the caller; an address change mails the old address |
| `isActive`, `unlockAccount` | refused, 403 `errors.users.moderationSelf`, before the step-up | allowed |

The refusal covers every caller, an administrator included: another administrator deactivates or unlocks the account. The own address and password change only through `/auth/profile`: `PATCH /auth/profile` sets the password, and `POST /auth/profile/email/initiate` starts the address change, which waits for a link from the new mailbox and alerts the old one. The credential refusal compares the submitted address with the stored one, because the user editor resubmits the unchanged address on every save. That resubmit stays accepted. On the own record the editor shows the address as text instead of a field, hides the new-password field and links to the profile. A read-only field was rejected: Material gives it no visual cue, so it looked editable and ignored input. When an administrator changes the address of another account, the old address gets `sendEmailChangeCompletedNotification` with the new address masked: the case this route exists for is an old mailbox that an attacker holds. A locked owner clears the lock with the password reset. `POST /users/:id/mfa/reset` has the same self-refusal (`errors.users.mfaResetSelf`). `PATCH /auth/profile` takes only the fields of its own DTO, and the global pipe refuses an unknown property. A new moderation field on `UpdateUserDto` MUST be added to the refusal in `UsersController.update` and in the mock handler.

**Permission rows from several roles.** `PermissionService.getPermissionsForUser` merges the rows of all roles of the user. It removes a row only when an earlier row has the same effect, resource, action and conditions (key `effect:resource:action:<JSON of conditions>`). `role_permissions` is unique on `(role_id, permission_id)`, thus one role cannot hold an allow and a deny for one permission, and each deny comes from a separate restriction role. Two restriction roles on one permission therefore give two deny rows, and both apply. Two conditional allows give the union of both scopes. The merge is `dedupPermissions` (`shared/src/utils/ability-rules.ts`); the mock resolver `getResolvedPermissionsForUser` calls the same function.

**The ceiling of the `user` role.** The `user` role reaches every account, so before the merge both resolvers drop each allow of that role that `isWithinUserRoleCeiling` (`shared/src/utils/grant-scope.ts`) refuses: an allow outside `USER_ROLE_PERMISSION_CEILING` (`update:Profile`, and `update:User` with `{ ownership: { userField: 'id' } }`, conditions compared exactly). A deny is always kept. The server logs a warning once for each dropped pair. The filter is at the flattening, not only at the write, because a row written straight to `role_permissions` skips every service check ([MR-10](#mr-10)). `RoleService.assertGrantsApplicable` refuses such a grant on `PUT` and `POST /roles/:id/permissions` with a 422 and `errors.roles.grantOutsideUserRole`, for each caller, a super caller included; the mock `findGrantError` does the same.

The user listing uses the SQL projection below instead. The RBAC catalog lists are intentionally unscoped. Refer to "Scope of the projection" below.

The permission-set mutations of a role run the same `update:Role` instance check inside `RoleService`, as every role route does. Those routes are `PUT /roles/:id/permissions`, `POST /roles/:id/permissions` and `DELETE /roles/:id/permissions/:permissionId`. The check runs before the system-role lock and before the grant-scope check. Thus the server answers 403 for a role that is out of scope, whatever the request grants.

Each of these mutations, and `DELETE /roles/:id`, clears the permission cache of each holder of the role after the commit, and not before it, through the settings change log ([section 12.8](#section-12-8), [MR-20](#mr-20) and [MR-D2](#mr-d2)): the write takes the log lock first, a trigger writes the log entry, and after the commit the request waits for the apply of the pool, which reads the holders, drops their lists and pushes `permissions_updated` to them. If the cache is cleared first, a request of a holder between the two steps loads the old rows and caches them again for the TTL (120 s). `user_roles` has no foreign key to `roles` since 2026-11-24: a role delete leaves the membership rows, the apply reads them as the holders and then deletes them (only an apply for the pool; with the memory cache every process reads them), and a row of a deleted role gives nothing in the meantime (the role is not found). `role-delete-permission-cache.e2e-spec.ts` puts a holder read inside the remove and asserts that the cache has no grant of the deleted role; `settings-change-log.e2e-spec.ts` asserts that the rows are gone when the delete answers.

**A creation endpoint also runs the check**, against the record that it makes and not against a loaded row. The three creation endpoints are `POST /users`, `POST /roles` and `POST /admin/feature-flags`. `UsersService.create`, `RoleService.create` and `FeatureFlagService.create` build the subject from the submitted DTO (the flag with the defaults that the create writes), then call `assertCan(ability, { action: 'create', subject: subject(<Subject>, dto) })` before any other check. `UsersService.create` removes `password` from the subject first, because no authorization condition can legitimately test that field. Thus the server enforces a `create` grant that carries a `fieldMatch` or `custom` condition. Without that call, the type-level guard check is the only gate, and the server ignores the conditions silently.

```
 HTTP request
     │
     ▼
┌─────────────────────────────────────────────────────────────┐
│ PermissionsGuard                                            │
│   ability = CaslAbilityFactory.resolveForUser(userId)       │
│     (loads cached roles + user-permissions)                 │
│   requiredPermissions.every(([a,s]) => ability.can(a,s))    │
└──────┬───────────────────────────────┬──────────────────────┘
       │ false                          │ true
       ▼                                ▼
 audit(PERMISSION_CHECK_FAILURE)    req.ability = ability
 metric(rbac_permission_denied,             │
        level=guard)                        ▼
 throw ForbiddenException      ┌────────────────────────┐
                               │ Controller +           │
                               │ @CurrentAbility()      │
                               └────────────┬───────────┘
                                            │
                                            ▼
                               ┌────────────────────────────────────┐
                               │ Service                            │
                               │  user, flag lists:                 │
                               │    applyAbilityToQuery             │
                               │              → Mongo→SQL filter    │
                               │  catalog lists: unscoped           │
                               │                                    │
                               │  mutation: assertCan(ability, {    │
                               │              action, subject })    │
                               │              → 403 on deny +       │
                               │                metric(level=       │
                               │                instance)           │
                               └────────────────────────────────────┘
```

**Condition branches.** `resolveConditions()` in `shared/src/utils/resolve-conditions.ts` translates them. It merges them in this order: ownership, then fieldMatch, then userAttr, then custom. A later branch wins on a shared key. The `ownership.userField` key is the exception, because it is protected. A collision on that key vetoes the permission.

| Type | Example condition | Use case |
|------|-------------------|----------|
| `ownership` | `{ ownership: { userField: 'id' } }` | Only the record whose `id` is the id of the current user |
| `fieldMatch` | `{ fieldMatch: { isActive: [true] } }` | Match a record field against a list of values |
| `userAttr` | `{ userAttr: { id: 'id' } }` | Match a record field against an attribute of the current user (only `id` today) |
| `custom` | `{ custom: '{"email":{"$nin":["ceo@example.com"]}}' }` | Allow-listed MongoQuery fragment, as a JSON string |

Adding a new condition type = add a branch to `resolveConditions()` + extend `PermissionCondition`; no changes to `CaslAbilityFactory`.

**Fail-closed resolution.** The system vetoes a condition that it cannot honor as the author wrote it. It never degrades the condition into a wider rule.

Seven inputs cause a veto.

First, a malformed branch shape. That is a `fieldMatch` value that is not an array or that is empty. It is also a `userAttr` attribute that is not a string. It is also an `ownership.userField` value that is empty or not a string. It is also a prototype-pollution key, or a `$`-prefixed key or attribute name in a structured branch. Such a key lands in the field position of the MongoQuery, and the engine reads it as an operator. An allow rule then matches no record, and a deny rule stops denying, while the SQL translator drops the rule. The shared finders in `shared/src/utils/permission-condition-shape.ts` validate the shape.

Second, an unknown `userAttr` attribute.

Third, invalid or non-object `custom` JSON.

Fourth, a `custom` object with a `$`-key outside `ALLOWED_MONGO_OPERATORS`, or a `$in` or `$nin` whose value is not an array of JSON scalars. The runtime check runs `validateMongoQueryKeys`. That is the same allow-list and the same element rule that `PermissionConditionDto` applies on a write. Thus a stored row cannot mean one thing to CASL and a different thing to the SQL translator. `fieldMatch` always enforced the same element rule.

Fifth, a `custom` object that nests deeper than `MAX_MONGO_QUERY_DEPTH`, which is 32 levels (`shared/src/utils/mongo-query-safety.ts`). That cap bounds the recursive operator scan. Thus the server rejects deep input that a person crafted, and the call stack does not overflow.

Sixth, a `fieldMatch`, `userAttr` or `custom` key that collides with `ownership.userField`. Such a collision replaces the owner-scoping predicate with a broader one. A restriction branch that resolves to an empty MongoQuery also vetoes the permission.

Seventh, a condition that is not an object. Since 2026-10-26 `@IsObject()` on `conditions` refuses one on a write, but a row written before that can hold an array: `ValidateNested` validated each entry and let the array through. A deny in any entry of such an array makes the row a deny (`isDenyCondition`, `shared/src/utils/grant-scope.ts`), so the grant-scope checks treat it as a deny and the ability registers an unconditional `cannot()`. Otherwise the row grants nothing. The `check:grant-scope` report lists such a row as inert.

The system never registers a partial resolution. A drop of the malformed fragment alone widens the authored restriction silently.

A vetoed `allow` grants nothing. A vetoed `deny` registers an unconditional `cannot()`, because a broken deny must not disappear silently. Only a condition object with no branch, that is a bare `effect`, registers unconditionally.

`PermissionConditionDto` enforces the same shape rules at the input, and it answers 422 on a malformed branch. The client editors mirror them as inline errors. The mock server mirrors them too, through `assignPermissionsErrors` and `setPermissionsErrors` in `roles.middleware.ts`, which list every violation of the body with the path that the `ValidationPipe` gives (`items.0.conditions.effect`), and through the veto behavior of `getPackedRulesForUser` in `mock-server/src/state.ts`. The server validator of `custom` and the mock call the same `findCustomQueryError` (`shared/src/utils/mongo-query-safety.ts`).

**Action applicability, at write time.** `ownership` and `userAttr` resolve to the id of the acting user (`resolve-conditions.ts`). A record that does not exist yet can never carry that id. Thus either branch on a `create` permission denies each create instead of a restriction. The grant then looks like a restriction in the administrator UI and enforces nothing.

`RoleService.assertGrantsApplicable` rejects such a grant with a 422 and `errors.roles.conditionNotApplicable`. It does this on `PUT /roles/:id/permissions` and on `POST /roles/:id/permissions`, and it uses the shared `findConditionActionError` finder.

The check is a validity rule and not an authorization rule. Thus it also applies to a super caller. It runs before the grant-scope check, which a super caller bypasses.

`fieldMatch` and `custom` stay usable on `create`. The instance-level check in `UsersService.create`, `RoleService.create` and `FeatureFlagService.create` evaluates them against the submitted payload. The mock server mirrors the rejection, through `findGrantError` in `roles.middleware.ts`.

**Condition fields.** A condition can name only the record fields in `CONDITION_FIELDS` (`shared/src/constants/permission.constants.ts`) for its subject. `User` and `FeatureFlag` use the `ABILITY_FILTER_FIELDS` of the list filter. `User` also allows `locale`, so a `create:User` grant can restrict the locale of a new user; a list filter drops a rule on `locale` and fails closed. `Role` uses `id`, `name`, `isSystem` and `isSuper`. `Permission` uses `id`, `name`, `subject`, `displayName` and `isSystem`, because its checks evaluate the condition against the `Resource` record. A subject with no entry allows no field.

The in-memory check reads the whole entity, which includes the columns that carry `@Exclude()`. Without the list, a condition could decide access on a password hash, and a deny on a misspelt field matched no record and so denied nothing. The shared finder `findConditionFieldError` reads `ownership.userField`, the `fieldMatch` and `userAttr` keys, and each field key of `custom` under `$and`, `$or`, `$nor` and `$not`.

`RoleService.assertGrantsApplicable` refuses an unknown field with a 422 and `errors.roles.conditionFieldUnknown`, for each caller, a super caller included. `buildAbility` vetoes a stored row with an unknown field: the allow grants nothing, the deny becomes a blanket deny. `npm run check:grant-scope` lists such a row in section A. The mock server applies the same finder in `findGrantError`, and its `buildAbilityForUser` compiles the rules with the same `compileAbilityRules` as `buildAbility`. The role permissions dialog shows the allowed fields of each conditional permission.

**Grant scope (write-time):** `grantRefusalOf` (`server/src/modules/auth/utils/can-grant.util.ts`) enforces "can only grant what you have" on all three grant paths, which funnel through `RoleService.assertGrantAllowed` (`assignRoleToUser`, `setPermissionsForRole`, `assignPermissionsToRole`). For an allow, a caller must hold the granted pair of action and subject; a deny passes (see "Deny rows" below). If each matching allow rule of the caller is conditional, the granted condition must **contain** one of them.

Three forms qualify. An equal condition qualifies. Extra predicates on top qualify. A narrower value set on an existing predicate qualifies. The third form has two examples. One is a grant of `[true]` under a caller who holds `[true, false]`. The other is a scalar that the `$in` of the caller admits.

The check decides a narrower value set only where the two sides express a set. That is a bare scalar, or one `$in` of scalars. Each other shape falls back to strict equality, and the server rejects it. A truly tighter `$gt` range is such a shape. The check does not guess.

A request that drops a predicate gets a 403 with `errors.roles.conditionBroaderThanCaller`. A request that changes a predicate to a value that the caller does not hold gets the same answer. A request that omits the conditions gets a 403 with `errors.roles.cannotGrantPermission` and `reason: 'condition-escalation'`.

The comparison uses two resolved MongoQuery objects. The body carries the authored `PermissionCondition` value. `ability.rulesFor()` returns what `CaslAbilityFactory` already resolved. Thus the code first runs the body through the same `resolveConditions` function, with the id of the **caller**.

Containment is a plain superset test on the resolved keys. Nobody can decide whether one arbitrary MongoQuery is narrower than another in the general case. Thus the server refuses anything that is not a superset, and it does not guess.

The server also rejects a body condition that the resolver vetoes, with `errors.roles.conditionUnresolvable`. A vetoed condition restricts nothing at run time. Thus acceptance of it as "the request supplied conditions" is the same escalation by another route. Supers bypass the whole check (`manage:all`), and rows authored before this rule are not retro-validated.

**Deny rows.** A removal is not always a de-escalation. A `deny` row is always in its own role, because `role_permissions` is unique on `(role_id, permission_id)`. Thus removing it widens the reach of every holder. For a non-super caller, `RoleService` applies these rules to each (action, subject) pair:

- **Lift a deny.** The caller removes a deny row, omits it from `PUT /roles/:id/permissions`, deletes a role that holds one, or removes such a role from a user. `liftRefusalOf` allows this only when the rules of the caller for the pair include an unconditional allow and no inverted rule. Otherwise the server answers 403 with `errors.roles.cannotLiftDeny`. A `PUT` keeps a deny row only when the request sends it back with the same conditions. An edited deny is a lift of the stored row. The four writes run this check in their transaction, after they lock the role row (`RoleService.lockRoleForLift`). A grant row goes in only under a key-share lock on its role, so a deny that another request adds after the other checks is still seen.
- **Grant an allow.** `grantRefusalOf` refuses an allow with 403 and `errors.roles.cannotGrantPermission` (`reason: 'caller-restricted'`) when the caller has any inverted rule for the pair. An allow carries no copy of the deny of the caller, so the grantee would reach the rows that the caller cannot reach.
- **Add a deny.** `findGrantRefusal` passes every item with `effect: 'deny'` before its other checks. A deny only narrows the reach of its holders, so it is not an escalation. Thus a caller can add or assign a deny on a pair that it does not hold, or holds only with a condition. The lift of that deny stays under the strict rule above.

Both refusals write a `PERMISSION_GRANT_DENIED` audit row. `npm run check:grant-scope` also flags an existing grant whose author is under a deny.

**Dormant grants.** A narrowing of `allowedActionNames` and an orphaned resource keep the `role_permissions` rows of the actions they take away. `buildAbility` only skips those allows. Thus offering such an action again, or restoring an orphaned resource, wakes every dormant grant of it in every role, the grants of the caller included. Only a super caller may do it: no other caller holds a dormant action, because `buildAbility` registers no allow on it, so no other caller can answer for the grants it wakes. `ResourceService.assertCanWiden` refuses a non-super caller with 403 and `errors.resources.cannotWiden`, and writes a `PERMISSION_GRANT_DENIED` audit row with `targetType: 'Resource'`. A narrowing, and a restore of a resource that offers no action, stay open to each holder of `update:Permission`.

The pure checks are `findGrantRefusal` and `findLiftRefusal` in `shared/src/utils/grant-scope.ts`. They return a refusal (status, message, `errorKey`, audit details) and do not throw. On the server, `grantRefusalOf` and `liftRefusalOf` (`can-grant.util.ts`) return the same value for an `AppAbility`. `RoleService` writes the audit row from its `details` and throws `grantDenied(refusal)`, the `HttpException` of the refusal; `npm run check:grant-scope` reads the value and throws nothing. The mock server calls the same two functions from `assertGrantScope` (`mock-server/src/helpers/grant-scope.helpers.ts`) on the three grant paths and on each path that removes a deny row, so it applies the condition containment too. The same helper file holds the dormant-grant rule.

**Server-side SQL projection (list endpoints):**

The user and feature-flag list endpoints cannot apply the CASL ability to each row in memory. The listing query must filter in SQL before the pagination.

`applyAbilityToQuery` (`server/src/common/utils/apply-ability.util.ts`) walks the CASL rules of the caller for the requested action on one subject. `applyAbilityToUserQuery` and `applyAbilityToFeatureFlagQuery` bind the subject and the query alias. The translation itself is in `shared/src/utils/ability-sql-translation.ts` (`translateRuleSet`). It translates the MongoQuery of each rule into a `WHERE` fragment, and reports each rule that it drops. Then the server combines the fragments with an OR inside a `Brackets` group.

The mock server runs the same `translateRuleSet` in `filterByAbility` (`mock-server/src/helpers/ability-filter.helpers.ts`). It keeps only the rules that survive the translation, and CASL evaluates them against each record. Thus the mock drops the same rules as the server and shows the same rows.

The translator handles the `allow` rules and the `deny` rules separately. It combines them as `allow AND NOT deny`. It joins the rules of one polarity with an OR. Then it subtracts the deny group from the allow group.

That is an exact translation of the in-memory behavior and not an approximation. `CaslAbilityFactory` registers each allow before each deny. CASL resolves a check with the last matching rule that a person declared. Thus a matching deny always outranks each allow.

An unconditional deny reduces the whole query to `1 = 0`. A drop of a deny *widens* the result set, which is the mirror image of the allow case. Thus a deny that the translator cannot handle also reduces the query to `1 = 0`, and the server logs a `warn` message. The translator does not skip it, as it skips an allow that it cannot handle.

The translator supports comparison operators `$eq`/`$ne`/`$gt`/`$gte`/`$lt`/`$lte`, list operators `$in`/`$nin`, logical operators `$and`/`$or`/`$nor`/`$not`, against the field whitelist of the subject in `ABILITY_FILTER_FIELDS` (`shared/src/constants/permission.constants.ts`): `User` has `id`, `email`, `name`, `isActive`; `FeatureFlag` has `id`, `key`, `enabled`, `public`. Every listed column is NOT NULL, so SQL `<>` and `NOT IN` cannot drop a NULL row that the in-memory check keeps. This set is identical to the input whitelist `ALLOWED_MONGO_OPERATORS` (`shared/src/utils/mongo-query-safety.ts`). The DTO validation rejects each other operator at the start. Thus the server can no longer accept a `custom` condition and then drop it silently at list time. A drift-guard test in `apply-ability.util.spec.ts` asserts that the two sets stay equal.

`CaslAbilityFactory` applies the same allow-list at run time. Thus an operator outside the set, in data that already exists, vetoes the permission before the factory builds any rule. The query then goes directly to `1 = 0`.

Only a scalar can hold an operand position. The scalar types are string, number, boolean, `Date` and `null`. The translator checks the value of a comparison operator, and each element of a `$in` or `$nin` array. Only a scalar can go into the `IN (:...p)` clause.

`validateMongoQueryKeys` applies the same rule on a write. Thus a `custom` condition that carries `{"$in":[{...}]}` is a 422, and not a stored rule that grants nothing.

As defense in depth, the translator drops the **whole rule that holds** anything that it still cannot handle. That covers an unknown field and a value shape that it does not support. The drop is fail-closed, and the server logs a `warn` message. This applies to an allow rule.

If the translator drops each allow, the query goes to `1 = 0`. If a *deny* rule is untranslatable, the query also goes to `1 = 0`. Refer to the paragraph above.

This is important, because a partial translation makes SQL that is less restrictive than the source rule. It then shares too much data silently. That was the original defect.

**The scope of the projection is `users` and `feature-flags`, and that is intentional.** Its call sites are `UsersService.findCursorPaginated`, and `FeatureFlagService.findCursorPaginated` and `findAll`.

The RBAC catalog lists stay unscoped intentionally. Each one returns every row behind its route-level permission. Those routes are `GET /roles` and `GET /roles/permissions` (`RolesController.findAll` and `findAllPermissions`, both with `read:Role`), plus `GET /rbac/resources` (`RbacController`, with `read:Permission`).

The reason: these are administrator-console catalogs and not business data. The role list also feeds the assign-role picker in the user editor. The resource list is the display-name lookup of the permissions viewer. Thus a projection hides an entry that a condition-scoped administrator must still select, or it leaves a row with no label.

**A refusal that names a gone catalog entry reads the catalog again (decided 2026-11-12).** This is the client rule of `billing-design.md` ("A refusal of the current state reads that state again") applied to the two RBAC pickers. Both keys answer 422, so `isStaleStateRefusal` does not recognise them, and the check is on the key. After `errors.roles.unknownRole` the user editor (`UserEditComponent`) reads `GET /roles` again and removes each selected role that is gone. After `errors.roles.unknownPermission` the role permissions dialog (`RolePermissionsDialogComponent`) reads `GET /roles/permissions` again and removes each selected permission that is gone. A failed second read keeps the current state, and the error interceptor shows its own message, as for any other load. Other refusals read nothing again.

The exposure is catalog metadata only, that is the names and the descriptions of the roles and the resources. The server still enforces the ABAC conditions on each mutation, and on each single-entity read. Those reads are `GET /roles/:id`, `GET /roles/:id/permissions`, `PATCH /rbac/resources/:id` and `POST /rbac/resources/:id/restore`.

Because the role lists are unscoped, `read:Role` is not in the `conditionalActions` of the `roles` resource: a restriction on it would hide nothing from the lists. The grant write answers 422 `errors.roles.conditionNotSupported` for it, and `buildAbility` fails closed on a stored one.

Each of the four handlers carries a comment that states this. Thus a reader sees a decision and not an oversight.

Operational tooling: `npm run check:grant-scope` (in `server/`) is the read-only counterpart to the write-time grant rule. The system intentionally never validates a stored `role_permissions` row again. Thus this report is how an operator finds a grant that the rule now rejects.

The report has two groups. The first group holds each condition that the resolver vetoes. Such a condition is inert today, and it does not depend on the actor. The second group holds each grant whose author could not authorize it today. The report attributes the author through the most recent `PERMISSION_ASSIGN` audit row, and it judges the grant with the true `grantRefusalOf` function.

The report marks a grant whose author still holds the granted role separately. That is the signature of an escalation that a person assigned to themselves.

The analysis is in `modules/auth/utils/grant-scope-report.ts`, and it has unit tests. The script itself only runs SQL and prints the result. The report builds the ability of each author with `buildAbility` (`modules/auth/casl/build-ability.ts`), the same function that `CaslAbilityFactory` calls. Thus the report maps a resource name to its CASL subject as the application does, and it cannot drift from the application.

The report cannot be complete. The system prunes the audit trail after `AUDIT_LOG_RETENTION_DAYS`. An audit row records the permission ids and not the conditions. The report also reads each ability as it is now.

Operational tooling: `npm run check:role-conditions` (in `server/`) connects to the configured database and flags any `role_permissions.conditions.custom` rows that the translator will drop. Run before deploying changes that touch the translator or before promoting a fresh staging dump.

**Denial signals:**

- Audit log: `AuditAction.PERMISSION_CHECK_FAILURE` (guard + instance), `AuditAction.PERMISSION_GRANT_DENIED` (role grant, resource widening)
- **One exit for every refusal (decided 2026-10-21) — MUST follow.** Every authorization refusal goes through `AccessRefusalService.refuse` (`server/src/modules/audit/access-refusal.service.ts`, provided by the global `AuditModule`). It writes the audit row with the request context (IP and request id), increments `rbac_permission_denied_total`, and throws the given exception. The callers are `PermissionsGuard`, `MfaRequiredGuard`, `assertCan`, `assertNotSuperTarget`, `RoleService` (grant and deny-lift refusals, the super-role assign and remove, the system-role permission change) and `ResourceService.assertCanWiden`. A service does not take the request: `PermissionsGuard` binds the context to the ability that it builds for the request (`bindAuditContext`, `server/src/modules/auth/casl/ability-context.ts`), and the refusal reads it with `auditContextOf(ability)`. An ability that no guard built (`SYSTEM_ABILITY`, an ability built in a test) has no context, and its row holds a null IP. A change to the permissions of a system role by a caller without a super role is a refusal by privilege, so it answers 403; `SYSTEM_ABILITY` is refused with the same 403 key and no audit row. The mock writes the same rows with `logRefusal` (`mock-server/src/helpers/auth.helpers.ts`); it keeps no request id.
- Prometheus metric: `rbac_permission_denied_total{action,subject,level}`. The `level` label separates a guard-level route denial from an instance-level entity denials, useful for spotting which layer is rejecting traffic

**Client mirror:** `packRules` serialises the server ability into a JSON payload sent on `/auth/me`. The Angular `AuthStore` deserialises it into a matching `AppAbility` used by `*appRequirePermissions` structural directives and route guards. Effective permissions stay source-of-truth on the server; the client mirror is advisory (UI gating) and is re-verified by the guard on every request.

**Client checks of a conditional action (decision, 2026-10-21).** A route guard checks the type only (`permissionGuard(action, subject)`), because a route has an id and not the record. A condition can name any field of a record, so a check against `{ id }` does not match a `fieldMatch` grant. The page loads the record and checks it; `UserEditComponent` returns to the detail page when `update:User` refuses the loaded user, and goes to `/forbidden` when the load answers 403. A check of an action in `conditionalActions` on one record passes the whole record as `instance`: the user form passes the loaded user, and the role, resource and flag lists check each row (`canUpdate(row)`, `canDelete(row)`). A page asks only for data that the caller may read: the user form requests the role catalog only with `read:Role`.

---

<a id="section-3"></a>

## 3. Client Architecture

<a id="section-3-1"></a>

### 3.1 Component Tree

```
AppComponent
├── HeaderComponent
│   ├── ThemeToggleComponent
│   │    └── ThemeService (signal: 'light' | 'dark')
│   └── LanguageSwitcherComponent
│        └── LanguageService (signal: 'en' | 'ru', localStorage, Transloco active lang;
│                 setLanguage loads the new language and every scope loaded so far before the switch)
│
├── SidenavComponent  (shown only when authenticated)
│   └── SidenavStateService (signals: isWide, isMobile, sidenavOpened, width, navLinks, defaultRoute)
│       │  navLinks: the visible part of a tree of at most three levels (NavRoot > NavBranch > NavLeaf in
│       │         core/services/nav-tree.ts; a fourth level does not compile), filtered by visibleNavItems.
│       │         Each node is a route; a tab of a page is a child route shown in a mat-tab-nav-bar.
│       │         The admin pages come from ADMIN_SECTIONS. SidenavComponent opens them in a CDK overlay
│       │         panel (inline popover) in the narrow rail, and as a tree in the wide rail and the drawer.
│       │         e2e/nav-tree-routes.spec.ts opens each URL of the tree in a fresh load.
│       │  defaultRoute: first accessible nav link route, or /profile fallback — consumed by app.routes.ts root redirectTo
│       │  width: returns var(--nav-width-narrow|wide) — the tokens published by styles/layout/_sidenav.scss from
│       │         $nav-width-* in _variables.scss, so the drawer, the content offset and the rail share one definition
│       └── LayoutService (signals: isHandset, isTablet, isWeb — central CDK BreakpointObserver source)
│
└── <router-outlet>
    │
    ├── /login            → LoginComponent           [guestGuard]
    │                        ├── PasswordToggleComponent
    │                        └── MfaChallengeComponent (shown when the password buys a challenge)
    ├── /register         → RegisterComponent        [guestGuard]
    │                        └── PasswordToggleComponent
    ├── /forgot-password  → ForgotPasswordComponent  [guestGuard]
    ├── /reset-password   → ResetPasswordComponent   [guestGuard]
    │                        └── PasswordToggleComponent
    ├── /verify-email     → MailedTokenComponent     (data.action: verifyEmail)
    ├── /confirm-email-change → MailedTokenComponent (data.action: confirmEmailChange)
    ├── /profile          → ProfileComponent         [authGuard]
    │                        └── PasswordToggleComponent
    ├── /users            → UserListComponent         [permissionGuard('search', 'User')]
    │                        (/users, /users/:id and /users/:id/edit come from `userRoutes` in
    │                        `features/users/users.routes.ts`; /admin/users uses the same array)
    │                        ├── UserTableComponent    (shown on tablet/desktop)
    │                        └── UserCardListComponent (shown on handset via LayoutService.isHandset())
    ├── /users/:id        → UserDetailComponent       [permissionGuard('read', 'User')]
    ├── /users/:id/edit   → UserEditComponent          [permissionGuard('update', 'User')]
    │                        ├── PasswordToggleComponent
    │                        └── mat-select (roles, shown if assign:Role permission; a role
    │                            that hasPermissions('assign', Role, role) refuses, or a super role, is a
    │                            disabled option; a mat-hint says why when the catalog holds a super role)
    ├── /admin            → AdminPanelComponent        [adminPanelGuard: mustEnrolMfa() → /profile, else canAccessAdminPanel — any of ADMIN_PANEL_CHECKS: search/User OR read/Role OR read/Permission OR search/FeatureFlag OR search/Billing OR search/AuditLog]
    │                        No tabs: the sections are the pages of the sidenav tree. ADMIN_SECTIONS (features/auth/casl/
    │                        admin-panel-checks.ts) lists each section with its segment, label key, check and flag;
    │                        ADMIN_PANEL_CHECKS, the default redirect of /admin and the sidenav entries are built from it.
    │                        AdminPanelComponent has an `effect()` calling the shared `canAccessAdminPanel(authStore)` helper
    │                        (in `features/admin/utils/`); when it flips false WHILE the user is still authenticated (SSE-driven
    │                        RBAC update) the user is auto-redirected to /forbidden. The isAuthenticated() gate prevents the
    │                        same effect from firing during logout. The admin entry in SidenavStateService.navLinks uses the
    │                        same helper for its visible Signal.
    │   ├── /admin/users  → UserListComponent          [permissionGuard('search', 'User')]
    │   ├── /admin/users/:id              → UserDetailComponent       [permissionGuard('read', 'User')]
    │   ├── /admin/users/:id/edit         → UserEditComponent          [permissionGuard('update', 'User')]
    │   ├── /admin/users/:id/permissions  → UserPermissionsComponent   [permissionGuard('read', 'User')]
    │   │                                     └── mat-accordion (resource-grouped, deny indicator + allow/deny/conditional summary chips, expandable CASL condition JSON)
    │   ├── /admin/roles  → RoleListComponent          [permissionGuard('read', 'Role')]
    │   │                      ├── RoleFormDialogComponent      (create / edit role; saves through RolesStore and stays open with an inline error when the save fails)
    │   │                      └── RolePermissionsDialogComponent (assign permissions + CASL conditions; one mat-expansion-panel per checked permission, its header shows the deny and condition chips)
    │   └── /admin/resources → ResourceListComponent  [permissionGuard('read', 'Permission')]
    │                          ├── ResourceFormDialogComponent  (edit displayName / description + offered-actions picker over resource.actionNames)
    │                          └── restore button (inline) — shown only when `isOrphaned && isRegistered`; calls POST /rbac/resources/:id/restore
    ├── /oauth/callback   → OAuthCallbackComponent
    │                        └── MfaChallengeComponent (shown when the provider buys a challenge)
    ├── /legal/:jurisdiction/:kind → LegalDocumentComponent   [legalDocumentGuard (canMatch)]
    │                        (public; a JSON asset per jurisdiction, kind and locale; a draft
    │                         version is matched only outside a production build)
    ├── /forbidden        → ForbiddenComponent
    └── /**               → PageNotFoundComponent
```

**Shared Components:**
- `UserTableComponent` comes from user-list and user-search. It handles 7-column table with sorting and actions (view/edit/delete). A soft-deleted row has a `deletedAt` value. Such a row shows a "Deleted" status chip. It also replaces the full action set with one restore button, because the detail endpoint and the edit endpoint exclude a soft-deleted row. It has no paginator, because a parent component handles the scroll. Uses `input()` for data binding and `output()` for events. Exports `COLUMN_TO_SORT_MAP` constant for sort field mapping
- `MfaChallengeComponent` (`nxs-mfa-challenge`) is the code step of a sign-in, shared by the login card and the OAuth callback page. It takes the `MfaRequiredResponse` as an input, calls `POST /auth/mfa/verify` or `POST /auth/mfa/recovery` itself, and reports `verified`, `cancelled` or `expired` to the host. The pending token stays inside the component, so it never reaches the router state or any storage
- `PasswordToggleComponent` comes from 5 components (login, register, profile, reset-password, user-edit), provides password visibility toggle with internal `show` signal and template reference pattern
- `ConfirmBottomSheetComponent` is the handset variant of `ConfirmDialogComponent`, opened as a Material bottom sheet instead of a dialog. Shares `ConfirmDialogData` type. Used by `AdaptiveDialogService`
- `ListSkeletonComponent` (`nxs-list-skeleton`) is the first-load placeholder of every cursor list: users, roles, resources, actions, feature flags, and the admin billing subscriptions and invoices. Inputs: `rows` (default 5), `cells`, one `ListSkeletonCell` width (`narrow`, `wide`, `medium`, `chip`, `actions`) for each column of the list, and `topBorder` (default true; the users list turns it off because its filter divider sits right above). Each list shows it under `loading() && list.length === 0`, so a reload keeps the rows on screen. The container has `role="status"`, `aria-busy="true"` and a visually hidden `common.loading` text; the rows are `aria-hidden`. Every cell has a flex basis and may shrink, so a handset width scales the row inside the card
- `CreateButtonComponent` (`nxs-create-button`) is the create action of every list page that can create its entity (roles, feature flags). Input `label` (the translated `<list>.create` key, "New role" / "Новая роль"), output `pressed`. The page puts it in `mat-card-header` after the spacer, under its create permission. It renders a filled button with the `add` icon; on a handset (`LayoutService.isHandset()`) it renders an extended FAB fixed at the bottom right instead. A card that holds the FAB gets `padding-bottom: rem(80)` from `.mat-mdc-card:has(.create-fab)` in `styles/material/_cards.scss`, so the last row scrolls clear of it. `e2e/admin/create-action.spec.ts` checks both pages at 375, 768 and 1366 px in both schemes
- `ListEmptyComponent` (`nxs-list-empty`) is the empty state of every list page: users, roles, resources, feature flags, the admin billing subscriptions and invoices, and the invoices of `/billing/settings`. Inputs: `icon` (a Material icon name), `message` (the translated `<list>.empty` key, "No roles yet." / "Пока нет ролей.") and `filtered` (default false). The page binds `filtered` to `hasActiveFilters()` of its list store. With `filtered` true the component shows `common.noFilterResults`, so an empty list and a filter with no match show different text. It uses the `empty-state` mixin: a centred 48 px icon above the text

**Shared Services:**
- `AdaptiveDialogService` opens a confirm dialog adaptively: `MatBottomSheet` on handset viewports (`LayoutService.isHandset()`), `MatDialog` on larger screens. Returns `Observable<boolean | undefined>` in both paths. All confirm-dialog callers use this service

All components are standalone (no NgModules) and use `OnPush` change detection. Change detection is zoneless: the client does not load zone.js and does not call `provideZoneChangeDetection`, so Angular uses its zoneless default (Angular 21 and later). A change shows on screen only after a signal write, a template event, an `AsyncPipe` emission or `markForCheck`; a timer or a third-party callback that changes the view writes a signal.
All routes use `loadComponent` for lazy loading.

A deploy removes the lazy chunks of the previous build, and nginx answers a missing `.js` file with 404 (`try_files $uri =404`). A page that was loaded before the deploy then fails its first navigation into a route it has not fetched, and the router shows nothing. `reloadOnStaleChunk` (`core/navigation/stale-chunk-reload.ts`, registered with `withNavigationErrorHandler` in `app.config.ts`) catches the failed `import()` (the Chromium, Firefox and Safari messages) and loads the target URL in full, but only an app path (it starts with `/` and not with `//`); the refresh cookie restores the session. A mark in `sessionStorage` stops a second reload of the same URL inside 10 s, so a chunk that is missing from the current build is reported, not reloaded in a loop. `e2e/stale-chunk-reload.spec.ts` answers every chunk with 404 after the code step of a second-factor sign-in and asserts the profile page.

<a id="section-3-2"></a>

### 3.2 Service & Store Layer

```
┌──────────────────────────────────────────────────┐
│              NgRx Signal Stores                  │
│                                                  │
│  AuthStore (providedIn: 'root') — pure state     │
│  ├── State: authResponse (AuthResponse | null),  │
│  │   ability (AppAbility | null)                 │
│  ├── Computed: user, isAuthenticated,            │
│  │   roles (from user.roles[])                   │
│  │   — RBAC checks via hasPermissions()          │
│  ├── Methods: getAccessToken (returns in-memory),│
│  │   isAccessTokenExpired, getTokenExpiryTime,   │
│  │   saveAuthResponse, updateCurrentUser,        │
│  │   clearSession, setRules(rules),              │
│  │   setMfaMandatory(flag), mustEnrolMfa(),      │
│  │   hasPermissions(check: PermissionCheck        │
│  │     | PermissionCheck[]): boolean             │
│  ├── Access token: signal (in-memory only)       │
│  ├── localStorage persistence ('auth_user',      │
│  │   'auth_region')                              │
│  │   → user object for page-reload detection,    │
│  │     region whose API holds the session        │
│  ├── Refresh token: HttpOnly cookie (automatic)  │
│  └── JWT parsing via jwt-decode                  │
│                                                  │
│  AuthService (providedIn: 'root') — HTTP/orchestr│
│  ├── Methods: login, register, logout,           │
│  │   getProfile, updateProfile, refreshTokens,   │
│  │   forgotPassword, resetPassword, verifyEmail, │
│  │   resendVerificationEmail,                    │
│  │   fetchPermissions(): Promise<void>           │
│  ├── completeAuthentication(): the post-login    │
│  │   routine (refresh timer, flags, entitlements,│
│  │   permissions, SSE) shared by every sign-in   │
│  │   and the bootstrap restore;                  │
│  │   awaits flags + permissions                  │
│  ├── cancelRefresh (delegates to TokenService)   │
│  ├── restoreSession (bootstrap initializer):     │
│  │   refresh, then completeAuthentication()      │
│  ├── Injects TokenService for token lifecycle    │
│  └── One session teardown for every exit path:   │
│      SSE disconnect + clearSession + RBAC,       │
│      flags and entitlements cleared; run by      │
│      logout(), by TokenService via               │
│      sessionCleared$, and by the guards and the  │
│      bootstrap initializer through the public    │
│      clearSession() delegate                     │
│                                                  │
│  TokenService (providedIn: 'root') — token mgmt │
│  ├── refreshTokens() — dedup via shareReplay,    │
│  │   Web Locks cross-tab coordination,           │
│  │   POST /refresh-token (cookie), reschedules   │
│  ├── scheduleTokenRefresh() — timer before exp   │
│  ├── cancelRefresh() — voids timer + in-flight   │
│  └── forceLogout(returnUrl?) — client-side only  │
│      (cancelRefresh + clearSession + navigate,   │
│       no HTTP call; used after failed refresh);  │
│       emits sessionCleared$ so AuthService can   │
│       drop the caches it owns                    │
│                                                  │
│  IdleTimeoutService (providedIn: 'root')        │
│  ├── start() / stop() — run by the session start │
│  │   and the session teardown                    │
│  ├── input outside the zone -> localStorage      │
│  │   auth_last_activity, shared by all tabs      │
│  ├── check each 60 s and on visibilitychange     │
│  └── timedOut$ after SESSION_IDLE_TIMEOUT_MS ->  │
│      AuthService.logout(url, 'idle')             │
│                                                  │
│  NotificationsService (providedIn: 'root') — SSE│
│  ├── connect() — opens HttpClient SSE stream     │
│  │   (observe: 'events', reportProgress: true)   │
│  │   JWT interceptor attaches Bearer token.      │
│  │   Parses HttpDownloadProgressEvent.partialText│
│  │   with offset tracking. One reconnect loop on │
│  │   complete/error: 3s→60s backoff x random     │
│  │   0.5-1, reset by the first frame             │
│  ├── reconnected$ — first frame of a reopened    │
│  │   stream; AuthService waits 0-5s, then reloads│
│  │   flags, permissions, loaded entitlements;    │
│  │   UsersStore.markStale() (no reload)          │
│  ├── recycle every 4-8h (jittered): reopens the  │
│  │   stream so HttpClient's cumulative response  │
│  │   buffers cannot grow unbounded               │
│  ├── disconnect() — unsubscribes stream          │
│  ├── sessionInvalidated$ — AuthService calls     │
│  │   forceLogout(currentReturnUrl(...))          │
│  ├── permissionsUpdated$ — AuthService waits     │
│  │   0-5s, then calls fetchPermissions()         │
│  ├── userCrudEvents$ — UsersStore.applyUserEvent │
│  │   updates or removes a loaded row in place,   │
│  │   or marks the list stale (no reload)         │
│  └── userListStale$ — UsersStore.markStale(),    │
│      after a role rename or delete               │
│                                                  │
│  NotifyService (providedIn: 'root') — snackbar  │
│  ├── success/info/warn(messageKey, params?)      │
│  ├── error(messageKey, params?)                  │
│  ├── error(httpError, fallbackKey?) — delegates  │
│  │   to shared parseHttpErrorMessage:            │
│  │   errorKey → throttle text for a 429 →        │
│  │   generic for message[] →                     │
│  │   fallbackKey → message → status              │
│  ├── reportLater(httpError, show) — the error    │
│  │   interceptor: shows one macrotask later,     │
│  │   unless a caller reported the same error     │
│  ├── markReported(httpError) — a caller that     │
│  │   shows the refusal in another way            │
│  ├── Opens the snackbar after the active language│
│  │   and the scope of the key (TRANSLATION_SCOPES│
│  │   of transloco-loader.ts) load; a failed load │
│  │   still opens it. When two messages wait, the │
│  │   last one asked for stays on screen. No      │
│  │   caller waits for a translation by hand      │
│  └── Translates close action via common.close;   │
│      relies on MAT_SNACK_BAR_DEFAULT_OPTIONS for │
│      duration/position                           │
│                                                  │
│  RolesStore (route-level, /admin/roles)
│  ├── withList({ spec: ROLE_LIST_QUERY, urlKey: 'roles' })
│  ├── Methods: load, loadMore (both send filters()),
│  │   createRole, updateRole, deleteRole
│  └── RoleService (HTTP → /api/v1/roles) — administration only
│        ├── getAllCursor, create, update, delete
│        ├── getAllPermissions() → GET /permissions
│        ├── getRolePermissions(id) → GET /:id/permissions
│        └── setPermissions(id, items) → PUT /:id/permissions
│        Reading the catalog for a picker or a filter is
│        RoleCatalogService (core) — see Services below
│
│  ResourcesStore (route-level, one store per list)
│  ├── withList({ spec: RESOURCE_LIST_QUERY, urlKey: 'resources' })
│  │   — load() / loadMore() over /rbac/resources/cursor with filters()
│  ├── ResourcesStore: updateResource, restoreResource
│  ├── The resource edit dialog offers resource.actionNames: the actions come
│  │   from the code, so the client reads no action catalog
│  └── RbacAdminService (HTTP → /api/v1/rbac/*)
│        ├── getResourcesCursor, updateResource → /rbac/resources[/cursor|/:id]
│        ├── getResources() → GET /rbac/resources, the whole catalog; only
│        │   UserPermissionsComponent reads it, for the display names, and
│        │   only for a viewer with read:Permission
│        └── restoreResource(id) → POST /rbac/resources/:id/restore
│
│  UsersStore (route-level, /users)                │
│  ├── withList({ spec: USER_LIST_QUERY,           │
│  │   urlKey: 'users' })                          │
│  ├── State: detailLoading, detailError           │
│  ├── Computed: displayedUsers, loadedUsers       │
│  ├── Methods: load, loadMore (search endpoint    │
│  │   when a filter is active),                   │
│  │   loadOne, updateUser, deleteUser,            │
│  │   restoreUser, resetMfa, applyUserEvent,      │
│  │   markStale                                   │
│                                                  │
├──────────────────────────────────────────────────┤
│                  Services                        │
│                                                  │
│  UserService                                     │
│  ├── CRUD operations via /api/v1/users           │
│  └── Search with flexible criteria               │
│                                                  │
│  UserRoleService (features/users)                │
│  ├── assignRole(userId, roleId) → POST           │
│  │   /roles/assign/:userId                       │
│  └── removeRole(userId, roleId) → DELETE         │
│      /roles/assign/:userId/:roleId               │
│                                                  │
│  RoleCatalogService (core)                       │
│  ├── getAll() → GET /api/v1/roles                │
│  └── Reference load: the whole catalog in one    │
│      response, read by the user list filter,     │
│      the user edit role picker and the feature-  │
│      flag form dialog (once, for every rule row  │
│      and the preview). Not cursor                │
│      paginated, and outside features/admin so    │
│      that neither feature depends on the other   │
│                                                  │
│  ThemeService                                    │
│  ├── Light/dark toggle                           │
│  ├── System preference detection                 │
│  ├── localStorage persistence (value validated   │
│  │   against light/dark before it is applied)    │
│  └── Signal: theme                               │
│                                                  │
│  KeyboardShortcutsService                        │
│  ├── Global document:keydown listener            │
│  ├── Stack-based registry (last registered wins) │
│  ├── OS auto-detection (isMac via navigator)     │
│  ├── registerSave() — Cmd+S on Mac, Ctrl+S else  │
│  └── Signal: shortcuts (active top-of-stack)     │
│                                                  │
│  LocalStorageService                             │
│  └── localStorage wrapper (JSON get/set)         │
│                                                  │
│  SessionStorageService                           │
│  └── sessionStorage wrapper (JSON get/set)       │
│                                                  │
│  web-storage.ts (shared helper)                  │
│  ├── Parse/serialize rules for both wrappers     │
│  ├── Strings persisted unquoted (read pre-boot)  │
│  └── Optional type guard on read; a value that   │
│      fails it is discarded, not cast             │
└──────────────────────────────────────────────────┘
```

**A store that boots from Web Storage validates what it reads (decision).** `AuthStore` seeds its
`user` from `auth_user` at construction time, before anything can vet the value. It passes a narrow
predicate from `features/auth/store/storage-guards.ts` to `getItem`, so a stale entry written by an
earlier deploy - or any other malformed payload - is discarded rather than cast. A rejected value
lands on a state the code already handles: no persisted user, which `ensureAuthenticated` answers by
clearing the session and routing to login. The predicate deliberately does not repair a partial
object. The resource catalog is not persisted. Reads whose value is validated inline right after the call - the density level, the language, the OAuth
return URL, the sidenav width flag - keep that form and pass no guard.

**Session-lifecycle fan-out lives in `AuthService` (decision).** `AuthService` reaches into two
other feature stores, that is `FeatureFlagsStore` and `EntitlementsStore`, to reload them after a
successful login (`completeAuthentication()`) and to clear them on every exit path
(`#clearSessionState()`, shared by `logout()`, `TokenService.sessionCleared$` and the public
`clearSession()` delegate the guards, the bootstrap initializer and `ProfileComponent` after a
password change call). The delegate exists
because the exits that do not go through `logout()` - `ensureAuthenticated`, `guestGuard` and the
failed bootstrap refresh - used to call `AuthStore.clearSession()` directly, which drops the access
token and the persisted user but leaves the cached RBAC catalog in `localStorage` and the
notifications stream open. Both imports use
the `@features/*` alias, so the coupling is visible to the obvious audit query. This is a
*feature-level* dependency in both directions (`features/billing` imports `authGuard` and
`AuthStore`), which neither `import-x/no-cycle` nor `npm run check:imports` reports, because no
file-level cycle exists.

The inverse design puts a session-lifecycle signal in `core/`, and each feature store subscribes to, the
shape used when the role catalog moved to `core/services/role-catalog.service.ts`. That option was considered
and **not** adopted. Two reasons: the teardown is deliberately one explicit list that a reader can
check in a single place against both exit paths, and event fan-out would scatter it across the
stores that happen to subscribe; and a store subscribing in its own initializer only reacts once
something has constructed it, so a lazily-provided store would silently skip its own teardown. The
trade-off is accepted while exactly two features need session-lifecycle notification; a third is
the trigger to revisit it.

<a id="section-3-3"></a>

### 3.3 State Management

The application uses **NgRx Signal Store** (`@ngrx/signals`) for state management.

```
AuthStore (signalStore, providedIn: 'root') — pure state
│
│  state: { authResponse: AuthResponse | null,
│           ability: AppAbility | null }
│
├── user = computed(() => authResponse()?.user)
├── isAuthenticated = computed(() => authResponse() !== null)
├── roles = computed(() => authResponse()?.user?.roles ?? [])
│
│  RBAC checks always go through hasPermissions(); the previous
│  isAdmin computed was removed to keep the SYSTEM_ROLES.ADMIN
│  string out of state surface.
│
├── Methods: getAccessToken (in-memory only),
│   isAccessTokenExpired, getTokenExpiryTime,
│   saveAuthResponse, updateCurrentUser, clearSession,
│   setRules(rules), setMfaMandatory(flag), hasPermissions(check: PermissionCheck
│   | PermissionCheck[]), mustEnrolMfa() (mfaMandatory AND the profile carries
│   no factor - guards send such a session to /profile)
│   (ability built from CASL packed rules via unpackRules();
│    an empty check array denies - [].every() would grant)
│
├── Token storage:
│   ├── Access token: signal in authResponse (in-memory, never persisted)
│   ├── Refresh token: HttpOnly cookie (automatic, JS-inaccessible)
│   ├── User info: localStorage ('auth_user') for page-reload detection
│   └── Region of the session: localStorage ('auth_region'); missing = home
│
└── Init: loads 'auth_user' from localStorage; the
    provideAppInitializer in app.config.ts then restores the
    access token via the /refresh-token endpoint

AuthService (@Injectable, providedIn: 'root') — HTTP orchestration
│
├── login, register, logout, getProfile, refreshTokens (delegates)
│   logout() refreshes before it calls the server when the in-memory access
│   token has already expired: POST /auth/logout is JWT-guarded and sits in
│   TOKEN_REFRESH_EXCLUDED_URLS, so posting it with a stale token answers 401
│   and leaves the refresh token minting sessions behind a logged-out UI. A
│   refresh that fails means the server has already invalidated the session,
│   so that path falls through to the local teardown
├── cross-tab logout listener (constructor) — the access token is
│   per-tab and in memory, so a logout elsewhere would otherwise leave
│   this tab working for the token's full remaining lifetime. The
│   'storage' event fires in every other same-origin tab and never in
│   the one that wrote, so a removal of 'auth_user' from localStorage
│   is handed to TokenService.forceLogout(currentReturnUrl(...)). Narrow by
│   design: a write to the key (a login, a profile save) and a change
│   to any other persisted key are ignored, and a tab holding no
│   session is left where it is
├── cancelRefresh (delegates to TokenService)
├── bootstrap hydration is driven by restoreSession
│   (features/auth/utils/restore-session.ts), registered with
│   provideAppInitializer in app.config.ts; it calls
│   completeAuthentication() after the cookie refresh
│
└── Injects TokenService for all token lifecycle operations

TokenService (@Injectable, providedIn: 'root') — token lifecycle
│
├── refreshTokens() — deduplicates via shareReplay(1), acquires Web
│   Locks cross-tab lock before POST /refresh-token, reschedules timer
├── scheduleTokenRefresh() — reads exp from JWT, starts timer 60s before
│   expiry; a token whose whole lifetime fits inside that window is
│   refreshed on a timer at half the remaining life, never synchronously
├── cancelRefresh() — cancels the pending subscription and bumps the session
│   epoch, so a refresh already on the wire resolves to null instead of
│   writing the cleared session back into the store
│
└── forceLogout(returnUrl?) — client-side logout without HTTP call
    (cancelRefresh + clearSession + sessionCleared$ + navigate); called
    by jwtInterceptor when token refresh fails (tokens already invalid
    server-side). AuthService subscribes to sessionCleared$ and clears the
    feature flags and entitlements, and disconnects the SSE
    stream, so a forced logout leaves the same empty state as logout()

jwtInterceptor
│
├── Injects TokenService directly (valid injection context, no workaround)
├── Attaches Authorization: Bearer from AuthStore signal — only to
│   same-origin requests (isSameOriginUrl: relative URLs resolve against
│   the app origin, absolute cross-origin URLs never get the token,
│   unparseable URLs fail closed)
└── On 401: calls tokenService.refreshTokens(); on failure/null calls
    tokenService.forceLogout(currentReturnUrl(...)); cross-origin 401s pass
    through without a refresh attempt. TOKEN_REFRESH_EXCLUDED_URLS holds
    the session-guarded route whose 401 is a verdict on the request and
    not on the session: POST /auth/logout. It needs the Authorization
    header, so it cannot move to AUTH_EXCLUDED_URLS, which also suppresses
    the header. A wrong enrolment code at POST /auth/mfa/enable answers 422
    (decided 2026-10-27), so that route needs no entry. AUTH_EXCLUDED_URLS
    holds POST /auth/oauth/exchange: a missing or spent handoff cookie
    answers 401 there

UsersStore (signalStore, route-level at /users)
│
│  withList({ spec: USER_LIST_QUERY, urlKey: 'users' }) — withEntities +
│    withCursorList (cursor, hasMore, loading, isLoadingMore, stale, sortBy,
│    sortOrder; markStale(), and a first-page load clears stale) +
│    withListFilters (filters, hasActiveFilters) + load/loadMore
│  state: { detailLoading, detailError }
│    detailError is the HTTP status of a failed loadOne (0 when no response
│    arrived). The detail page shows a no-access card for 403, "User not
│    found" for 404, and the load-failed text with a retry for other statuses.
│    UserService.getById is silent (no global error snackbar), so the page
│    is the only place that reports a failed load. UserEditComponent does the
│    same: /forbidden for 403, "User not found" for 404, the load-failed text
│    with a retry for other statuses. UserService.getPermissions is silent
│    too; UserPermissionsComponent shows the failure in its card.
│
└── Methods: load (first page: /users/search/cursor when a filter is
    active, else /users/cursor), loadMore (appends),
    loadOne (rxMethod), updateUser, deleteUser, restoreUser, resetMfa,
    applyUserEvent (rxMethod; the latest event of each user wins):
      created -> markStale; a row that is not loaded -> nothing;
      deleted -> remove the row, or markStale when deleted users are shown
        and the row does not show the delete yet;
      updated / restored -> UserService.getListRow (GET /users/:id, no
        error snackbar) and updateEntity; a 404 removes the row (markStale
        when deleted users are shown), another error marks the list stale

UserListComponent shows the banner "The user list has changed." with a
Refresh action (load()) while stale() is true. A live event never reloads
the list by itself, because a reload drops the pages the admin scrolled.
A reopened stream (reconnected$) also marks the list stale: an event sent
while the stream was down is lost.

Filters and sort: UserListComponent calls bindListToUrl(store). The
nxs-list-filters bar (the search after 350 ms of idle time, a select or
the checkbox at once) and the table header sort only write the URL
(users.q, users.isActive, users.sortBy, ...); the binding reads each URL
change, writes it to the store and loads the first page once. Infinite
scroll: the nxsInfiniteScroll sentinel calls loadMore. See "List state in
the URL" below.

ThemeService
│
└── theme = signal<'light' | 'dark'>()
         │
         └── effect() → document.documentElement.setAttribute('data-theme', ...)

FeatureFlagsStore (signalStore, providedIn: 'root')
│
│  state: { flags: Record<string, boolean>, loaded: boolean }
│
├── isEnabled(key: string): Signal<boolean>
│   ├── Per-key computed() so every consumer that reads the same key
│   │   gets the same memoised signal, and Angular's signal graph tracks
│   │   it across directive / pipe / guard / component bindings
│   └── Returns false until load() completes; falls back to false for
│       unknown keys (never throws)
│
├── load() — ensures flags are loaded: joins an in-flight fetch instead
│   of issuing a duplicate request, resolves immediately when already
│   loaded; on failure keeps loaded=false so the next guard navigation
│   retries (never latches "everything off" for the session)
├── reload() — always re-fetches; used by completeAuthentication() after
│   both a password login and an OAuth sign-in (the authenticated
│   flag set can differ from the anonymous one) and by SSE-triggered
│   handlers; a stale response from a superseded fetch is discarded
├── clear() — wipes flags + loaded and invalidates any in-flight fetch;
│   called by AuthService.logout()
│
└── Bootstrap wiring (restoreSession → provideAppInitializer):
    ├── Rehydration path: completeAuthentication() after the
    │   refresh-token cookie exchange; reload() is awaited alongside
    │   fetchPermissions(), so the boot waits on
    │   flags too (the access token is in memory only, so a bootstrap
    │   never starts with one and has no other authenticated path)
    ├── Anonymous path: non-blocking load() so a public landing page
    │   can render `*nxsHasFeature` placeholders for public:true flags
    └── Neither the logout teardown (clear()) nor a failed rehydration
        (authService.clearSession() in the catch, which never reaches load()) leaves
        the store populated, and both land on /login, whose OAuth buttons
        are flag-gated — so LoginComponent.ngOnInit calls load() itself,
        the same "the consumer ensures its own data" contract the billing
        and feature-flag guards follow

FeatureFlagsModule client surface (features/feature-flags/)
│
├── FeatureFlagService — HttpClient.get('/api/v1/feature-flags');
│   same-origin, so nxs_anon_id goes with it with no credentials
│   flag; silent-error context token so a 5xx at
│   bootstrap doesn't toast at the user
│
├── featureFlagGuard(key, redirectTo = '/forbidden')
│   ├── Pipes through ensureAuthenticated() so an expired access token
│   │   gets refreshed before the flag check
│   ├── Awaits FeatureFlagsStore.load() before evaluating so a fast
│   │   first navigation after login cannot bounce an enabled route
│   │   to /forbidden off an empty flag dict
│   └── Server-side FeatureFlagGuard is the authoritative gate (404
│       anti-enumeration); this client-side guard is a UX optimization
│
├── HasFeatureDirective — *nxsHasFeature="'flag-key'"
│   ├── effect()-based; reacts to store signal updates without manual
│   │   change detection
│   ├── Optional nxsHasFeatureElse input renders a TemplateRef fallback
│   │   (zero-config "coming soon" placeholder)
│   └── Extends TemplateBranch (shared/directives/template-branch.ts), the
│       base shared with RequirePermissionsDirective and
│       HasEntitlementDirective: it owns the then/else view-container
│       bookkeeping (branch-change detection, clear + createEmbeddedView),
│       so each directive supplies only its predicate and else-template
│
└── FeatureEnabledPipe — { 'flag-key' | featureEnabled }
    ├── Declared pure: false because the value is sourced from the store
    │   signal, not from the pipe argument — a pure pipe with an
    │   unchanged key arg would return the memoised value even after the
    │   store updates
    └── Transform is a single property lookup, so the per-CD-cycle cost
        is trivial

SSE reactivity wiring (AuthService constructor)
│
├── notificationsService.sessionInvalidated$ → tokenService.forceLogout(currentReturnUrl(...)),
│   so /login gets the current page as returnUrl
├── notificationsService.permissionsUpdated$ → random wait 0-5 s (switchMap,
│   a newer event replaces a waiting one; skipped if the session ended)
│   → fetchPermissions(). No flag reload here: a
│   role change of the user ends the session, and a permission change of a
│   role does not change flags
├── notificationsService.featureFlagsUpdated$ → random wait 0-5 s (switchMap,
│   a newer event replaces a waiting one; skipped if the session ended)
│   → featureFlagsStore.reload() (admin toggle propagates to all connected
│   clients without a refresh, spread over 5 s)
└── notificationsService.entitlementsUpdated$ → entitlementsStore.reload(),
    but only when the mirror is already loaded — the entitlements store is
    lazy, so a session that never touched a gated surface has nothing stale

Entitlements client surface (features/billing/) — the third access axis
│
├── EntitlementsStore (providedIn: 'root')
│   ├── GET /api/v1/billing/entitlements → { planKey, capabilities, limits }
│   ├── Lazy: load() is triggered by the first consumer, not at bootstrap
│   │   (the read requires auth, and most sessions never gate on it)
│   ├── has(capability) / limit(key) are per-key computed signals; limit()
│   │   takes the shared EntitlementLimitKey union, not a free-form string
│   ├── First consumer of limit(): billing settings renders the plan's
│   │   concurrent-device allowance as limit('sessions') ??
│   │   MAX_CONCURRENT_SESSIONS — sourced from this mirror rather than from
│   │   PlanResponse.limits, which cannot express the Free fallback
│   └── clear() on login and on both logout branches, so one session's
│       mirror can never leak into the next
│
└── HasEntitlementDirective — *nxsHasEntitlement="'reports'"
    ├── Mirrors HasFeatureDirective's surface on the entitlement axis, with
    │   an optional nxsHasEntitlementElse TemplateRef (upgrade prompt)
    ├── Triggers the store's lazy load itself, so a gated surface needs no
    │   paired resolver, and fails closed while the mirror is unloaded
    └── Advisory only: EntitlementGuard on the server is the boundary, so a
        stale or tampered mirror grants nothing (same stance as the CASL
        mirror, §2.5)

Why the plan catalog is not a substitute for this read: it cannot express
one-time purchase grants, their expiry, the Free fallback, or the full
entitlements retained through the past_due grace window. A client deriving
capabilities from PlanResponse.entitlements disagrees with the server on all
four.
```

<a id="section-3-4"></a>

### 3.4 HTTP Interceptor Chain

```
HTTP Request
     │
     ▼
┌─────────────────────────────┐
│  errorInterceptor (1st)     │  ← @core/interceptors/
│  - Catches errors           │
│  - Shows MatSnackBar        │
│  - Skips 401 (handled by    │
│    jwt interceptor)         │
│  - On first 403 with        │
│    INSUFFICIENT_PERMISSIONS │
│    (session):               │
│    ├── GET /auth/permissions│
│    ├── AuthStore.setRules() │  → ability signal → effect()
│    ├── Retry request once   │  → directive updates UI
│    └── Show snackbar if     │
│        retry also 403       │
│  - RBAC_RETRY_CONTEXT token │  ← @core/context-tokens/
│    prevents retry loops     │
│  - Respects silent mode     │
│    (DISABLE_ERROR_NOTIFS)   │  ← @core/context-tokens/
└────────────┬────────────────┘
             │
             ▼
┌─────────────────────────────┐
│  jwtInterceptor (2nd)       │  ← @features/auth/interceptors/
│  - Adds Authorization       │
│    header (Bearer token)    │
│    from AuthStore signal    │
│  - Refresh token sent via   │
│    HttpOnly cookie (auto)   │
│  - On 401:                  │
│    ├── Refresh token        │
│    ├── Retry request        │
│    └── Logout on failure    │
│  - Excluded URLs:           │
│    /login, /register,       │
│    /refresh-token           │
│  - URL matching: strip      │
│    query params + endsWith  │
│  - shareReplay(1) prevents  │
│    concurrent refreshes     │
└────────────┬────────────────┘
             │
             ▼
┌─────────────────────────────┐
│  regionInterceptor (3rd)    │  ← @features/auth/interceptors/
│  - A `/api/` call of a      │
│    session whose region has │
│    an apiSubdomain goes to  │
│    <subdomain>.<SPA host>   │
│    with withCredentials     │
│  - Last, so the other two   │
│    see the relative URL     │
│    (MR-D11 of 12.8.2)        │
└────────────┬────────────────┘
             │
             ▼
         Response
```

Rules in the block above: [MR-D11](#mr-d11).

<a id="section-3-5"></a>

### 3.5 Authentication Flow (Client Side)

```
┌──────────────────────────────────────────────────────┐
│                    LOGIN FLOW                         │
│                                                      │
│  User submits form                                   │
│       │                                              │
│       ▼                                              │
│  AuthService.login(email, password)                  │
│       │                                              │
│       ▼                                              │
│  POST /api/v1/auth/login                             │
│  (server sets refresh_token HttpOnly cookie)         │
│       │                                              │
│       ▼                                              │
│  AuthStore.saveAuthResponse()                        │
│  ├── localStorage.setItem('auth_user', user)         │
│  └── patchState({ authResponse: response })          │
│       │    (response.tokens.access_token in signal)  │
│       │                                              │
│       ▼                                              │
│  AuthService.completeAuthentication()                │
│  ├── scheduleTokenRefresh(): parse JWT → exp claim,  │
│  │   delay = (exp * 1000) - Date.now() - 60_000,    │
│  │   floored to half the remaining life when <= 0,  │
│  │   timer(delay) → refreshTokens()                  │
│  ├── entitlementsStore.clear()                       │
│  ├── notificationsService.connect() (before the      │
│  │   loads, so a push during them is not lost)       │
│  └── await Promise.all:                              │
│      ├── featureFlagsStore.reload()                  │
│      └── fetchPermissions() → AuthStore.setRules()   │
│       │  (the OAuth exchange and the bootstrap       │
│       │   restore run the same call)                 │
│       ▼                                              │
│  Navigate to returnUrl (only when safeReturnUrl      │
│  resolves it on our origin), else '/', re-resolved  │
│  via root redirectTo → SidenavStateService           │
│  .defaultRoute() → first accessible nav link or      │
│  /profile fallback                                   │
└──────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────┐
│               TOKEN REFRESH FLOW                      │
│                                                      │
│  Timer fires OR 401 intercepted                      │
│       │                                              │
│       ▼                                              │
│  AuthService.refreshTokens()                         │
│  ├── Return cached observable if in-flight           │
│  └── POST /api/v1/auth/refresh-token                 │
│      (refresh_token sent via HttpOnly cookie)        │
│       │                                              │
│       ├── Success:                                   │
│       │   ├── Server sets new refresh_token cookie   │
│       │   ├── Save new access_token to signal        │
│       │   ├── Update auth_user in localStorage       │
│       │   ├── Reschedule next refresh                │
│       │   └── Retry failed request (if 401)          │
│       │                                              │
│       └── Failure:                                   │
│           ├── Clear session                          │
│           ├── Clear auth_user from localStorage      │
│           └── Navigate to /login?returnUrl=...       │
└──────────────────────────────────────────────────────┘
```

<a id="section-3-6"></a>

### 3.6 Guard Logic

```
Route Navigation
       │
       ▼
┌──────────────────┐
│    authGuard     │
│                  │
│  authenticated?──┼── No ──┐
│       │          │        ▼
│      Yes         │   persisted user? ── No ──→ /login?returnUrl
│       │          │        │  (no refresh: the cookie
│       │          │       Yes  cannot exist, 401 is certain)
│       │          │        │
│  token expired?──┼── Yes ─┴──→ refreshTokens()
│       │          │              ├── OK → proceed
│       │          │              └── Fail → /login
│      No          │
│       │          │
│    proceed       │
└──────────────────┘

┌──────────────────────┐
│  permissionGuard     │
│  (action, subject)   │
│  (authGuard first)   │
│         │            │
│  hasPermission?──────┼── No ──→ returns UrlTree(/forbidden)
│  (CASL ability.can() │
│   or admin bypass)   │
│        Yes           │
│         │            │
│      proceed         │
└──────────────────────┘


┌──────────────────┐
│   guestGuard     │
│                  │
│  authenticated?──┼── No ──→ proceed (allow access)
│       │          │
│      Yes         │
│       │          │
│  token expired?──┼── No ──→ returns UrlTree(/profile)
│       │          │
│      Yes         │
│       │          │
│  refreshTokens() │
│  ├── OK ────────►│ returns UrlTree(/profile)
│  └── Fail ──────►│ authService.clearSession() (full teardown) → proceed
└──────────────────┘
```

**A guard redirects by returning a `UrlTree`, never by calling `router.navigate()` (decision).**
Angular's route-guard guide is explicit: when a `CanActivate` needs to redirect, return a `UrlTree`
or `RedirectCommand` rather than `false` followed by programmatic navigation. Returning the tree
cancels the in-flight navigation and starts the redirect as one router cycle, and it carries the
destination on the `NavigationCancel` event, so a denial is distinguishable from a plain "stay
put". Every redirecting guard follows this: `ensureAuthenticated` returns the login tree from
`loginUrlTree()` on all three of its exits, and `guestGuard`, `permissionGuard`,
`adminPanelGuard`, `featureFlagGuard` and `billingAvailableGuard` return
`/profile`, `/forbidden`, `/` or their configured `redirectTo`. The guards are consequently pure functions of the store, and
their specs assert on the returned tree instead of on a Router spy.

`navigate-to-login.ts` exports both forms on purpose. `loginUrlTree(router, returnUrl)` is what
guards return; `navigateToLogin(router, returnUrl)` stays imperative for `AuthService.logout()` and
`TokenService.forceLogout()`, which run outside a navigation and therefore have no cycle to
redirect. Both build the same target, so the `returnUrl` encoding cannot drift between them.

`currentReturnUrl(router, location)` gives the return URL to every sign-out that is not a guard:
the stream push `session_invalidated`, the cross-tab logout, the idle timeout, a failed scheduled
refresh and the 401 of `jwtInterceptor`. Until the first navigation of a page load ends
(`router.navigated` is false), `router.url` is still `/`. The session restore runs in an app
initializer and opens the stream before that navigation starts, so a sign-out in that window
reads the address bar (`Location.path(true)`) instead. After the first navigation it reads
`router.url`. `client/e2e/auth/role-change-sign-out.spec.ts` holds the restore and the profile
chunk in turn and expects `/login?returnUrl=%2Fprofile` from both windows.

<a id="section-3-7"></a>

### 3.7 Page Reload Restoration Flow (Session Hydration)

When the user reloads the page, the app must detect the login state and restore the session:

```
┌──────────────────────────────────────────────────────┐
│           PAGE RELOAD RESTORATION                    │
│                                                      │
│  AppComponent initializes                            │
│  provideAppInitializer calls:                        │
│       │                                              │
│       ▼                                              │
│  restoreSession (features/auth/utils/):              │
│  ├── Load 'auth_user' from localStorage              │
│  │                                                   │
│  ├── If user found:                                  │
│  │   ├── Set AuthStore.authResponse.user             │
│  │   ├── Call POST /api/v1/auth/refresh-token        │
│  │   │   (refresh_token sent via HttpOnly cookie)    │
│  │   │                                               │
│  │   ├── On success:                                 │
│  │   │   ├── Save new access_token to signal         │
│  │   │   ├── Update user info in AuthStore           │
│  │   │   └── completeAuthentication(), the same      │
│  │   │       routine a sign-in runs:                 │
│  │   │       ├── featureFlagsStore.reload(), and     │
│  │   │       └── fetchPermissions()                  │
│  │   │           GET /permissions → setRules()       │
│  │   │                                               │
│  │   └── On failure:                                 │
│  │       ├── Clear auth_user from localStorage       │
│  │       └── AuthStore.authResponse = null           │
│  │                                                   │
│  └── If no user (not logged in):                     │
│      └── Skip token refresh; non-blocking flags load │
│                                                      │
│  fetchPermissions() — GET /permissions → setRules()  │
│  (on failure: snackbar; ability stays null → deny)   │
│                                                      │
│  Router now allows route activation with full auth   │
│  state restored (user, access token, permissions)    │
└──────────────────────────────────────────────────────┘
```

**Trade-off:** Refresh token lives in HttpOnly cookie (XSS-safe), but access token is in-memory only. On page reload, the user must wait for the `/refresh-token` endpoint to return before the routes activate. `provideAppInitializer` enforces this. If the refresh fails (e.g. token revoked, session expired), the app logs out and redirects to login.

---

<a id="section-4"></a>

## 4. Data Flow

<a id="section-4-1"></a>

### 4.1 User CRUD (Admin) with Infinite Scroll

```
UserListComponent                           Server
       │                                      │
       │  ngOnInit → UsersStore.load()       │
       │    ├─ UserService.getAllCursor({    │
       │    │    limit: 20,                  │
       │    │    sortBy, sortOrder           │
       │    │  })                            │
       ├─ GET /api/v1/users/cursor?limit=20 ►│
       │                                      │ JwtAuthGuard
       │                                      │ PermissionsGuard (users:list)
       │                                      │ UsersService.findCursorPaginated()
       │                                      │   └─ TypeORM query builder
       │                                      │      ├─ WHERE filters
       │                                      │      ├─ applyKeysetPagination
       │                                      │      │    (sortColumn, id) tuple
       │                                      │      ├─ ORDER BY sortBy sortOrder
       │                                      │      └─ getMany() (limit + 1)
       │◄─ CursorPaginatedResponseDto<User> ─┤
       │     { data: [...],                  │
       │       meta: { nextCursor,           │
       │               hasMore, limit } }    │
       │                                      │
       │  setAllEntities(response.data)      │
       │  cursor    = meta.nextCursor        │
       │  hasMore   = meta.hasMore           │
       │                                      │
       │  nxsInfiniteScroll sees sentinel    │
       │    └─ UsersStore.loadMore()         │
       ├─ GET /api/v1/users/cursor?cursor=… ►│
       │◄─ CursorPaginatedResponseDto<User> ─┤
       │  upsertEntities(response.data)      │
       │                                      │
       │  UserService.delete(id)             │
       ├──── DELETE /api/v1/users/:id ───────►│
       │                                      │ JwtAuthGuard
       │                                      │ PermissionsGuard (users:delete)
       │◄──── 200 OK ────────────────────────┤
       │  removeEntity(id)                   │
       │  totalUsers -= 1 (inline, no reload)│
       │                                      │
```

<a id="section-4-2"></a>

### 4.2 Profile Update

```
ProfileComponent                     Server
       │                               │
       │  AuthService.getProfile()     │
       ├──── GET /api/v1/auth/profile ►│
       │                               │ JwtAuthGuard
       │◄──── UserResponseDto ────────┤
       │                               │
       │  AuthService.updateProfile()  │
       ├── PATCH /api/v1/auth/profile ►│
       │                               │ JwtAuthGuard
       │◄──── UserResponseDto ────────┤
       │                               │
       │  AuthStore.updateCurrentUser  │
       │  (updates signal state)       │
       │                               │
```

A save that carried `password` does not stay on the page: the server has
revoked every session, so the component calls `cancelRefresh()` and
`clearSession()` (no `POST /auth/logout`, the token is dead) and opens
`/login?password_changed=1`, or `=email-pending` when the same submit started
an email change. The removal of `auth_user` signs out the other tabs, and the
login page shows a banner that says why.

One submit carries every edit on the form. When the address changed, the
confirmation dialog gates a single save that sends both requests through
`concat`, **initiate first**:

```
       │  POST /auth/profile/email/initiate ►│  verifies the step-up factor
       │◄──── enumeration-safe message ─────┤
       │                                     │
       │  PATCH /auth/profile ─────────────►│  rehashes password, revokes session
       │◄──── UserResponseDto ──────────────┤
```

The order is forced by the shared credential: a password update rehashes it and
kills the session, so an initiate that ran afterwards would be rejected as a
wrong password - and `forkJoin` would hit that race non-deterministically. The
`PATCH` is wrapped in `defer`, so a failed initiation never builds it; the
submit stops with nothing persisted and the form still dirty. An account that
steps up with a code cannot send both: the initiate spends the code, so the
form refuses a new password and a new email in one submit
(`auth.profile.errorPasswordBeforeEmail`) and sends nothing. The e-mail field
is reset to the stored address either way, because the new one is not live until
the emailed link is opened.

---

<a id="section-5"></a>

## 5. Theming Architecture

```
┌─────────────────────────────────────────────────────────┐
│                   Theme System                           │
│                                                          │
│  ThemeService                                            │
│  │                                                       │
│  ├── Init: read localStorage('preferred-theme')          │
│  │         OR detect system preference                   │
│  │                                                       │
│  ├── theme signal ──→ effect() ──→ <html data-theme="">  │
│  │                                                       │
│  └── toggleTheme() ──→ update signal + localStorage      │
│                                                          │
│  SCSS Themes                                             │
│  │                                                       │
│  └── themes/_theme.scss                                  │
│      :root { --app-*: light-dark(...); mat.theme(...) }  │
│      :root[data-theme='dark'] { color-scheme: dark }     │
│                                                          │
│  Components use M3 system tokens + app tokens:           │
│  color: var(--mat-sys-on-surface)                        │
│  background: var(--mat-sys-background)                   │
│  status: var(--app-success / --app-info / --app-warning)                        │
└─────────────────────────────────────────────────────────┘
```

---

<a id="section-6"></a>

## 6. SCSS Architecture

<!-- doc-inventory: tree root=client/src/styles complete=client/src/styles -->
```
src/styles/
├── (../styles.scss)       (entry point, imports all)
├── abstracts/
│   ├── _variables.scss    (spacing scale + semantic tokens, M3 type scale aliases, $width-* breakpoints)
│   ├── _functions.scss    (rem() conversion)
│   └── _mixins.scss       (reusable patterns)
├── base/
│   ├── _reset.scss        (CSS reset, focus ring, skip link)
│   └── _typography.scss   (font imports, Material Icons, M3 type scale on headings)
├── theme/
│   ├── _theme.scss        (one M3 theme, light and dark through light-dark() + app tokens)
│   └── _density.scss      (runtime density levels)
├── layout/
│   ├── _sidenav.scss      (sidenav width tokens and the app shell)
│   └── _spacer.scss       (.spacer, the flex filler of toolbars and card headers)
└── material/
    ├── _buttons.scss      (.app-btn-danger)
    ├── _cards.scss        (Material card overrides)
    ├── _chips.scss        (.app-chip-danger)
    ├── _dialogs.scss      (dialog overrides and panel classes)
    └── _select.scss       (.app-select-overlay)
```

`abstracts` emits no CSS. `material` holds the global overrides of Material components and the
`app-` variants of them; a style of one component stays in its component SCSS, and a mixin with
one user goes into that user. The radius, weight and z-index variables are aliases of the M3
shape scale (`--mat-sys-corner-*`) or a closed scale, and stylelint
(`declaration-property-value-disallowed-list`) refuses a literal of the three.

Each folder has an `index.scss` that forwards its partials. A component loads a partial through
`includePaths` (`@use 'abstracts/variables' as vars`), never through a relative path.
`npm run check:styles` (part of `npm run lint`) refuses a relative path, a global class with no use,
a global class without the `app-` prefix (except a short list with a reason), a `min-width` or
`max-width` media query (use `(width < vars.$width-small)`), a literal text size, and a `@use` whose
namespace is never read.

---

<a id="section-7"></a>

## 7. Testing Architecture

### Unit Tests (Vitest)
- Builder: `@angular/build:unit-test`
- Environment: jsdom
- Setup file: `src/test-setup.ts` (matchMedia polyfill)
- Pattern: `*.spec.ts` alongside source files
- Runner config: `client/vitest-base.config.mjs`, wired through the `test` target's `runnerConfig` option. It holds the Vitest options that the builder does not give. `testTimeout` is 15000. A TestBed spec pays the JIT compile cost of its component in its first test. Thus the slowest specs run 2.9 s to 3.6 s on an idle machine. They run 4.0 s to 6.2 s when the workers compete for the CPU. The default of 5000 ms made an intermittent failure on each file that lost the CPU race. `src/vitest-runner-config.spec.ts` asserts the effective value
- The builder runs the files with `isolate: false`, which agrees with the Karma and Jasmine model. Thus a spec that installs fake timers must restore them, and it must do this after a failure too. Without that step, the leak reaches each later file in the same worker

### E2E Tests (Playwright)
- Standard Playwright (not Angular schematic)
- Browser: Chromium
- **API testing**: Uses in-memory Express mock-server with per-worker isolation (not route interception)
- Worker-scoped fixture starts Express on a dynamic port through `listenOnUnblockedPort()` (`mock-server/src/utils/listen.ts`, shared with the mock-server specs). A test-scoped fixture resets the state through `resetState()`. The helper re-binds when the OS assigns a port on the WHATWG bad-port list, which Node's `fetch` refuses with `bad port` and Chromium with `ERR_UNSAFE_PORT`
- `page.route(/\/api\//)` intercepts API calls and rewrites URL to worker's mock-server port
- Modular fixture architecture in `e2e/fixtures/`:
  - `base.fixture.ts` holds `_mockServer` (MockServerApi) and `_workerMockServer` fixtures + re-exports all modules
  - `jwt.utils.ts` holds `createValidJwt()`
  - `mock-data.ts` holds `MockUser = UserResponse` (alias, single source of truth), `defaultUser`, factory re-exports (`createMockUser`, `createOAuthAccount`)
  - `helpers.ts` holds `loginViaApi()`, `loginViaUiKeepSse()`, `expectAuthRedirect()`, `expectForbiddenRedirect()` and `routeApiToMockServer()`. `loginViaApi()` signs in through `POST /auth/login` from the request context of the page (the refresh cookie goes to the context), writes the persisted user `auth_user` and opens `/profile` once; it does not fill the login form. `loginViaUiKeepSse()` fills the form. `base.fixture` applies the `/api` redirect and the SSE stub to the fixture page. A Playwright route applies to one page. Thus a test that opens a second tab must apply `routeApiToMockServer()` to that tab itself
  - `pending-requests.ts` records each `/api` request when the page sends it (`page.on('request')`), marks it when the route handler runs, and records each arrival at the mock server. `base.fixture` attaches `pending-api-requests.json` to a failed test: the `/api` requests with no response, `routeHandlerRan` (false = the driver did not give the request to the route handler, or a route of the test held it), `routeDelayMs`, `reachedMockServer`, and `documentStartedAfterRequest` (true = a request of an older document that a navigation cancelled; Playwright sends no `requestfailed` event for it)
- Tests organized by module: `e2e/auth/` and `e2e/users/`
- Workers: 4 (fully parallel, per-worker mock-server instances on dynamic ports)

### Mock Server (Development & E2E Testing)
- Location: `mock-server/` directory
- Express server with in-memory state management. The state, the SSE connections and the region belong to one instance (`mock-server/src/instance.ts`): `createApp({ instance: createMockInstance(region), clientUrl })` serves one region (an instance of a region with an `apiSubdomain` needs `clientUrl`, answers CORS for that origin only and refuses a request other than GET, HEAD or OPTIONS with another `Origin`, as the server, [MR-16](#mr-16)), and each request runs in the async context of its instance, so several regions can run in one process. `createApp()` serves the instance of the home region. A token carries the issuer `nexus-api@<region>`, and an instance refuses a token of another region
- API coverage: Auth (login, register, profile, refresh-token, verify-email, resend-verification, forgot-password, reset-password, OAuth), Users (CRUD, search), OAuth accounts
- Business logic parity. The mock copies the login lockout: 5 attempts give a lock of 15 minutes and HTTP 423 with a `Retry-After` header. The mock also copies the order of the checks, that is the lock is tested after the password, thus a wrong password on a locked account answers 401. The end of the window clears it, and a password reset clears it too.

  The mock copies the email verification check, which answers HTTP 403. A completed password reset sets the flag, as the server does.

  The mock bounds the mailed tokens as the server does. The verification token lives 24 hours and the reset token lives 30 minutes, from `VERIFICATION_TOKEN_EXPIRY_MS` and `RESET_TOKEN_EXPIRY_MS` in `shared/src/constants/auth.constants.ts`. An expired token gets the error key of the server. A reset against a deactivated account gets the unknown-token body, which reveals no account state.

  The mock copies the password validation on each endpoint, the length caps, the local common-password check (the same shared `localPasswordRefusal`, run first) and the breach blocklist. A seeded corpus value that is also on the common list, such as `Password1`, gets `passwordTooCommon`, as on the server; a test that needs `passwordBreached` seeds a value the common list does not hold. It copies the token invalidation after a password change. A password change on `PATCH /auth/profile` or on `PATCH /users/:id` also drops the reset tokens of the user and the pending-email token, through the shared `clearMailedProofs` helper, as the server nulls the same five columns. The confirmation of an email change, an administrator email move, a deactivation and a soft delete call the same helper.

  The mock copies the four refusals of a refresh token, each with the envelope of the server. An absent refresh cookie answers `errors.auth.refreshTokenRequired`. An unknown token answers `errors.auth.invalidRefreshToken`. A token of an unknown or removed user answers `errors.auth.userNotFound`, and a token of a deactivated user answers `errors.auth.userDeactivated`. On both, the mock ends the whole session (`endSessionOfToken`), as the server deletes every row of it. Thus a replay of the token is an unknown token, not a reuse signal.

  The mock copies the reuse detection of a refresh token. A rotated token goes into the `revokedRefreshTokens` map. A second use of it starts a full session purge, per the OAuth 2.0 BCP. The `rotatedTo` map links each rotated token to its successor. When that successor is still live (never used), at any age, the replay ends that one session only, as on the server, and its audit row carries the same `sessionId`, `replayAgeMs` and `sameIp` details (the age from `sessionLastActive`, the address from `sessionIps`). The `TOKEN_REUSE_DETECTED` row of the mock carries `sessionId` but no `tokenId`, because the mock keeps no row ids. The purge does not clear the refresh cookie, because the server does not clear it. The concurrent-rotation race cannot occur in the mock, although the server guards against it. The mock handler runs from the lookup to the rotation with no `await`
- Console logging: verification and reset URLs logged to stdout for development
- Seed data: 5 well-known users + 65 faker-generated users (reproducible via fixed seed 12345). Credentials: `admin@example.com / Password1` (admin), `user@example.com / Password1` (user)
- JWT tokens: Real structure (base64url, proper header/payload/mock-signature)
- Control API (`/__control/*`), for the management of the test state: a reset, a snapshot of the state, seed routes that add rows to the state, and clocks that move the state forward. `ControlApi` in `mock-server/src/control.types.ts` is the list of the routes; the e2e fixture must implement each one, so the compiler finds a missing route. A seed route adds or replaces rows by id, so a test can give a list more rows than one page holds without the flow that writes each row. The seeded lists are the users, the roles, the permissions, the resources, the feature flags, the notices and the audit rows. Every call of a control route in `client/e2e` goes through `controlCall` (`client/e2e/fixtures/helpers.ts`), which fails the test when the route refuses, so a seed that wrote nothing cannot pass as an empty list. `client/e2e/list-infinite-scroll.spec.ts` has one case for each list key (`ListUrlKey`) and seeds more rows than one page for it.

  `/__control/oauth-data` makes the `oauth_data` payload that a provider callback signs. Thus an E2E test can drive `POST /oauth/exchange`. `/__control/oauth-signup` makes the two values that the callback of an identity with no account sets: an `oauth_data` value whose exchange answers `residenceRequired`, and the `oauth_signup` profile that `POST /oauth/signup` reads. `/__control/invalidate-access-tokens` gives each live session of the user a new id (`rekeyUserSessions`), so every access token issued so far fails the session check whatever second it was issued in, and the refresh token keeps working. It writes no `tokenRevokedAt`: that stamp ends every session that started before it, the refresh tokens included. A role assign or unassign on `/roles/assign` ends every session of the user through `revokeUserSessions`, as `UserRoleChangedListener` does. The mock request log redacts the same query values as the server. `/__control/change-user-roles` changes the roles, pushes the `permissions_updated` SSE event and revokes no token. No API path does this, because a role assign ends the sessions; the route stands in for a permission change of a live session. `/__control/expire-token` moves a verification token or a reset token past its deadline, because those tokens live longer than a test run. `/__control/breached-passwords` adds values to the sample breach corpus the mock carries, because the mock must not reach the range API the server asks
- Hosted checkout page. `POST /billing/checkout`, `/purchase` and `/payment-method` return `/api/__mock-checkout/<sessionRef>` (`mock-server/src/routes/mock-checkout.ts`). Its "Pay" button settles the session through the helpers that `/__control/billing/activate-subscription` and `/__control/billing/complete-purchase` call, then redirects to the return URL of the server. Thus a checkout completes by hand on `ng serve` with the mock, and the client E2E billing tests pay through the page.
- Billing lab page. `/api/__mock-billing` (`mock-server/src/routes/mock-billing-lab.ts`) puts a user in a billing state (`helpers/billing-presets.helpers.ts`), records usage, adds credits, runs the renewal clock, sets the trial days of a paid plan, turns a provider on or off and resets the state, for the manual check of every billing mode on `ng serve`. The renewal clock and the provider switch live in `helpers/billing-clock.helpers.ts`, which `/__control/billing/advance-renewal` and `/provider-enabled` call too. The same file holds `sendRenewalNotice`, one pass of the renewal notice scan of the server on one subscription, behind `/__control/billing/renewal-notice`.
- Auth guards. `authGuard` requires a live session. `permissionGuard(action, subject)` composes the three layers of the server `@Authorize` decorator: the session check, the two-factor enrolment requirement, then a type-level `ability.can` check against the ability that `buildAbilityForUser` compiles (`mock-server/src/state.ts`). A denial answers 403 with `Insufficient permissions` and `errorKey: errors.general.insufficientPermissions`, the body of `PermissionsGuard`. The option `{ skipMfaEnrolmentGate: true }` mirrors `@SkipMfaEnrolmentGate()` and is set on the two profile writes, `PATCH /auth/profile` and `POST /auth/profile/email/initiate`. Every administration route carries the CASL tuple of its server counterpart, so a delegated non-super role reaches the same routes on both sides.

  `assertInstancePermission` is the second layer for a route whose server counterpart also runs `assertCan` on the record, because the route guard is type-level and ignores the MongoQuery condition of a grant. All 21 such routes use it: 6 in `users.middleware.ts`, 10 in `roles.middleware.ts` and 5 in `rbac.middleware.ts`. Three of the users routes (`PATCH`, `DELETE` and restore) and the two role-assignment routes reach it through `assertCanWriteUser`, which then refuses a non-super actor on a super target, as `assertNotSuperTarget` does on the server. The call goes where the server runs it, that is below the lookup that answers the 404 and above the service checks. So a body that fails validation stays a 422, and a system-role lock or a blocklist verdict stays below the 403.

  The seeded resource catalog carries the six subjects that the server registers, and a permission for each resource against each action, which is what `ResourceSyncService` writes at start-up. `manage` is a reserved CASL action name on both sides, so the 16 billing and feature-flag administration routes are reachable by a super role only.

  The seeded role grants match `rbac.seeder.ts`. The `admin` role holds every permission. The `user` role holds `update` on `profile`, plus `update` on `users` under `{ ownership: { userField: 'id' } }`, which is also its ceiling (`USER_ROLE_PERMISSION_CEILING`; `getResolvedPermissionsForUser` drops any other allow of the role, as the server does). That conditional row is the only ownership example the product seeds. The `/users/:id/edit` end-to-end tests seed their own conditional roles through `/__control/roles` and `/__control/role-permissions`.
- Error-envelope parity. `sendValidationError(res, location, messages)` (`mock-server/src/helpers/validation-error.helpers.ts`) mirrors a class-validator decorator on a server DTO. It reproduces what `ApiValidationPipe` and `GlobalExceptionFilter` emit, that is the message plus the same text in an `errors` array, with 422 for a body and 400 for a query (`validationStatus`).

  A refusal that mirrors an `ApiError` from a service goes through `sendError(res, key, message)`, which takes the status from `ERROR_STATUS`, and carries no `errors` array. `errorEnvelope` also forces the status of any body that names a key, and adds `WWW-Authenticate` to a 401 as the filter does.

  `errorEnvelope` (`mock-server/src/helpers/error-envelope.helpers.ts`) then gives every error answer the closed envelope of `GlobalExceptionFilter`. It sets `statusCode` from the status, adds `error` (the shared `httpStatusText`), `timestamp` and `path`, and keeps only `errors`, `errorKey`, `lockedUntil` and `retryAfter` of the other fields. The `/__control` routes are not wrapped. `routeNotFound` answers an unknown route with `Cannot <METHOD> <url>`, as Nest does. `unhandledError` answers bad JSON and a bad URI encoding with a 400, a body over the 100 kB limit with a 413, and any other thrown error with a 500 that carries no detail. `src/__tests__/error-envelope-parity.spec.ts` asserts this. The specs read an error answer through `readErrorBody` (`src/utils/error-body.ts`), which checks the three envelope fields and returns the rest for an exact comparison.

  The split is important, because `parseHttpErrorMessage` on the client reads `errors` to select a translated generic message over the raw validator text.

  `feature-flags.middleware.ts` keeps the rule checks in two stages, for the same reason. `rulesErrors` mirrors the DTO stage: the array checks and the `effect`, `type`, `payload` and unknown-property checks of each rule. It reports every failure with the path that the `ValidationPipe` gives (`rules.0.effect`). The pipe keeps only the leaf messages of a nested error, so a rule set with a bad entry reports only the entry, and a primitive entry reports `rules.each value in nested property rules must be either object or array` with no index. That flattening is in `nestedErrors` (`src/utils/validation.ts`), which the role permission routes use too; below the top level the pipe keeps the messages of a nested property after those of its entries (`items.0.conditions must be an object`). These failures go into the `errors` list with the other field failures, as a 422 above the flag lookup. `parseRules` mirrors the service stage: it calls the shared `parseFeatureFlagRulePayload`, the function that the server validator wraps, and answers the first rejected rule with the bare server message, as a 422 below the 404. `refuseUnknownRuleUser` mirrors the member write of the server transaction: a `user` rule id that is not in the mock users answers `errors.featureFlags.unknownRuleUser`, after the version check on `PATCH`; the mock keeps the members in the payload (persistence). `src/__tests__/feature-flag-validation-parity.spec.ts` asserts the DTO lists with the server output, and `src/__tests__/validation-error-envelope-parity.spec.ts` asserts the envelope
- Id-shape parity. Each seeded entity carries a UUID. `mockId()` (`src/utils/mock-id.ts`) makes it from a readable slug. It takes the SHA-256 hash of the slug and reshapes it into a UUID. Thus the id is stable across restarts and readable at the call site.

  `requireUuid(...names)` (`src/helpers/validation-error.helpers.ts`) mirrors `ParseUUIDPipe`. It is on the 28 routes and 30 parameters whose server counterparts carry the pipe. It runs after the auth guard and before the handler.

  Thus a malformed id from an unauthenticated caller is still a 401. A malformed id from an authenticated caller is a 400, before any lookup. The message is `Validation failed (uuid is expected)`, and it is a bare message with no `errors` array. That agrees with the default `exceptionFactory` of the pipe.

  Before this change the mock had no id-shape check, and it answered 404.

  A spec and a client E2E fixture address a seed row through `mockId('user-1')` or `mockId('role-editor')`. The client re-exports the function from `e2e/fixtures/ids.ts`. `src/__tests__/uuid-param-parity.spec.ts` asserts this
- Validation-order parity. The global `ValidationPipe` of the server runs before the handler. Thus a body that fails its DTO is a 422, and the existence of the addressed row does not change that.

  For that reason a mock handler runs its DTO-shape checks above the entity lookup. Those checks cover the type, the length, the enum and the range.

  A mock handler keeps each check that needs the row below the 404. Those checks are the uniqueness of a role name, which excludes the row itself, and the email-conflict 409. They also are the test of a `paid` invoice with an amount left that answers 409, the comparison against the remaining refundable total, and the permission-registry checks on the two grant routes. Each one is a service-level answer on the server too.

  The rule applies to the six handlers that take a body and an id parameter. They are `PATCH /users/:id`, `PATCH /roles/:id`, `PUT /roles/:id/permissions`, `POST /roles/:id/permissions`, `PATCH /rbac/resources/:id` and `POST /admin/billing/invoices/:id/refund`.

  The guard order does not change. `permissionGuard` or `authGuard`, and then `requireUuid`, still run first. Thus a caller with no authorization never learns whether a row exists. `src/__tests__/validation-order-parity.spec.ts` asserts this
- Address-format parity. `isValidEmail` (`src/utils/validation.ts`) calls `validator.isEmail` with the default options, which is what `@IsEmail()` calls on the server. A regular expression stood there until 2026-09-04 and accepted thirteen shapes that the server answers with 422, among them a local part over 64 characters, a hyphen-edged domain label, an empty label and a single-character last label.

  The implementation cannot live in `shared/`. The client Playwright fixture loads the mock in process, and a bare specifier inside `shared/src` has no `node_modules` to resolve from, the same constraint that keeps `temporal-polyfill` out of the shared time barrel for the mock. The contract is shared instead: `shared/src/test-fixtures/email-address-corpus.ts` holds twenty addresses with the verdict both backends must return, and `server/src/common/utils/email-format.spec.ts` and `mock-server/src/__tests__/email-format-parity.spec.ts` run the same corpus, so a validator.js release that moves a verdict fails a test instead of splitting the two backends
- Null-against-absent parity. The mock functions `validateMaxLength`, `validateMinLength` and `isValidEmail` (`src/utils/validation.ts`) take an `unknown` value. They treat a value that is not a string as a violation. Thus they mirror class-validator, and they do not throw on `null.length`.

  This is important, because a server DTO separates an omitted optional field from an explicit `null`. An optional field whose consumer reads the value, and does not apply a default, uses `@ValidateIf(propertyIsDefined)`, or `PartialType(..., { skipNullProperties: false })`. Three such consumers are a NOT NULL column, a bounds check and a call to a payment provider. Thus a `null` value is a 422, and the server does not pass it on.

  For that reason the `optional` flag of `stringErrors`, `trimmedStringErrors`, `stringArrayErrors`, `emailErrors`, `objectErrors`, `booleanErrors`, `intErrors`, `uuidErrors` and `oneOfErrors` in the mock is `'nullable' | 'definedOnly'` and not a boolean. It names the form that the mirrored DTO uses. `src/__tests__/explicit-null-rejection.spec.ts` asserts this
- Input-normalization parity. A server DTO that carries a trim `@Transform` normalizes the value before the validators see it, thus the mock must trim first too. The feature-flag `key` is trimmed at the create site and at the patch site of `mock-server/src/middleware/feature-flags.middleware.ts`, thus a padded key gives a 201 with the trimmed value, a padded duplicate gives a 409, and a whitespace-only key stays a 422. The environment list uses the shared `normalizeEnvironmentList` on the two sides. `src/__tests__/feature-flag-validation-parity.spec.ts` asserts both
- Audit-trail parity. A mutation that writes an audit entry on the server, in its write transaction, with `@LogAudit` or from its service after the write, also writes an entry in the mock. The entry has the same action name, the same target type and the same projected detail fields. Thus `/__control/state` shows what `audit_logs` holds.

  The billing administrator mutations go through the `auditAdminAction` helper in `billing.middleware.ts`. Those routes are `POST /admin/billing/subscriptions/:id/cancel`, `POST /admin/billing/invoices/:id/refund`, `POST /admin/billing/webhook-events/:id/replay` and `POST /admin/billing/usage`. As on the server, a usage replay of an idempotency key writes no audit row; each new record writes one, the free use of a subscriber included, because it stores a record with the subscription. The debit itself is `consumeCredits` (`mock-server/src/helpers/billing-metering.helpers.ts`), shared with the billing lab and the e2e control route `/__control/billing/consume-credits`. As on the server, the same key with another meter, quantity or `occurredAt` is refused with `errors.billing.usageKeyReused`.

  The mock keeps a webhook ledger (`billingWebhookEvents`) for the replay route. The mock receiver writes no row to it, thus only a test adds a row. The replay route answers as the server does: 404 for an unknown id, 409 `errors.billing.webhookEventNotReplayable` for a row that is not `dead_letter`, and 200 with `BILLING_WEBHOOK_EVENT_REPLAY` for a `dead_letter` row, which goes back to `received`. The request scenarios of `contracts/scenarios/billing-admin.json` assert this on the two sides.
  The mock webhook receivers run only the checks that the server runs before it calls the provider: a Paddle delivery with no `paddle-signature` header, and a YooKassa notification that is not `payment.succeeded` or `payment.canceled` or has no `object.id`, get 400 "Webhook verification failed". The request scenarios of `contracts/scenarios/billing.json` assert this on the two sides.

  The parity also covers each audit write that the server makes with a direct `logFireAndForget` call, and not with the decorator. `POST /auth/register` writes `USER_REGISTER_CONFLICT` on the `errors.users.emailExists` conflict in the two implementations, and not on the other 409 of the route (a refused country of residence). It writes that row on the register route only. It does not write it on the administrator create route, which shares the same validation helper. `src/__tests__/register-conflict-audit-parity.spec.ts` asserts this

  A denied authorization writes a `PERMISSION_CHECK_FAILURE` row on the two sides, from the two layers that refuse. The type-level layer is `PermissionsGuard` on the server and `requirePermission` in `mock-server/src/helpers/auth.helpers.ts`. Its row carries `details.required`, which lists the `<action>:<subject>` tuples of the route, and the caller ip. The instance layer is `assertCan` on the server and `assertInstancePermission` in the same helper file. Its row carries `details.instanceCheck`, `details.deniedAction` and `details.subject`, and no ip, because `assertCan` takes no context. Neither layer passes an `actorEmail`, thus the row holds `null` there on the two sides.

  The `targetType` of an instance row is the audited entity and not always the CASL subject. The rbac routes authorize the `Permission` subject while the server audits `Resource` or `Action`, so `assertInstancePermission` takes an optional `targetType` that defaults to the subject. The `targetId` reads off the record, thus a create route, whose record holds no id yet, writes `null` as the server does. An unauthenticated request writes no row, because the server reaches the audit call below `JwtAuthGuard`. `src/__tests__/permission-guard-parity.spec.ts` asserts the four cases

  A delete entry records the identifying field of the row that it removed. The row is gone after the delete, thus the `targetId` alone resolves to nothing. `USER_DELETE` records `targetEmail`, `ROLE_DELETE` and `ACTION_DELETE` record `name`, and `FEATURE_FLAG_DELETE` records `key`. The `ROLE_DELETE` and the `FEATURE_FLAG_DELETE` handlers build that entry from the row that they loaded before the delete, and the service writes it in the transaction of the delete. `src/__tests__/delete-audit-details-parity.spec.ts` asserts the three detail objects in the mock
- Pagination parity. Each cursor-paginated list endpoint takes the same `cursor`, `limit`, `sortBy` and `sortOrder` parameters. Each one answers the same `{ data, meta: { nextCursor, hasMore, limit } }` envelope. Those endpoints are the users list, the three billing lists, and the catalogs of the roles, the resources, the actions and the feature flags.

  `mock-server/src/helpers/pagination.helpers.ts` holds one implementation for all of them. `cursorPaginate` mirrors `applyKeysetPagination`: it reads one row past the page to decide `hasMore`, exactly as `take(limit + 1)` does on the server.

  `cursorQueryErrors` mirrors the DTOs under the global `ValidationPipe`, which uses `transform`, `whitelist` and `forbidNonWhitelisted`. A `page` or `limit` value that is not an integer, or that is out of range, is a 400 and not a silent clamp. An unknown query parameter is a 400. A `sortBy` value outside `shared/src/constants/sort-columns.constants.ts` is a 400.

  `src/__tests__/billing-pagination-parity.spec.ts` and `src/__tests__/users-pagination-parity.spec.ts` assert this.

- One list pattern. Every cursor list (users, feature flags, roles, resources, admin subscriptions, admin and user invoices, the audit log) is described by one definition in `shared/src/constants/list-query.constants.ts` (`USER_LIST_QUERY`, `FEATURE_FLAG_LIST_QUERY`, `ROLE_LIST_QUERY`, `RESOURCE_LIST_QUERY`, `SUBSCRIPTION_LIST_QUERY`, `INVOICE_LIST_QUERY`, `AUDIT_LOG_LIST_QUERY`). A definition (`ListQuerySpec` in `shared/src/types/list-query.types.ts`) holds the search fields (empty: the list has no `q`), the filters, the `params` (validated like a filter, applied by the service: the users `role` join and `includeDeleted`) and the `sort` whitelist (`ALLOWED_*_SORT_COLUMNS`). Each filter and param has a kind from `ListFilterValueMap`: `boolean`, `contains`, `uuidList`, `scopeIncludes`, `oneOf` (a column equal to one value of a closed list, the audit `action`), `isSet` and `inFuture`.

  The server builds the whole query DTO with `ListCursorQueryDto(spec)` (`server/src/common/dtos/list-query.dto.ts`): paging, `sortBy` limited to `spec.sort`, `q`, the filters, and the params on a subclass (class-validator reports own properties first, so the params come before `q`). A page is one call, `applyList(qb, { spec, columns }, query)` (`server/src/common/utils/apply-list-query.util.ts`): `applyListQuery` and then `applyKeysetPagination`, which is unchanged. The service adds the ability filter and the SQL of its `params` to `qb` first. The search is one OR group of `ILIKE` with escaped wildcards; each filter is an `andWhere`, so it can only narrow the rows and the keyset pages stay complete. `columns` (`ListColumns<typeof spec>`) holds the search, filter and sort columns and the id column, typed from the definition, so a new field or sort column does not compile until it has a column.

  The mock reads the same definition in `mock-server/src/helpers/list-query.helpers.ts`: `listQueryErrors(query, spec)` reproduces the class-validator messages and their order (paging with the sort whitelist, then the params, then `q`, then each filter in definition order), and `listPage(items, spec, query)` mirrors `applyList` (`filterByListQuery`, then `cursorPaginate`). `rejectInvalidCursor(res, query)` mirrors `decodeCursor`: each list route calls it after the validation check, and a cursor that does not decode is a 400 with `errorKey: errors.general.invalidCursor` (`src/__tests__/invalid-cursor-parity.spec.ts`). A new kind is one entry in `ListFilterValueMap` plus one handler in `FILTER_DECORATORS`, `FILTER_CONDITIONS`, the mock `FILTER_KINDS` and the URL parser `PARAM_PARSERS` (`shared/src/utils/list-query-param.ts`); each is a mapped type over the kinds, so a missing handler does not compile. `src/__tests__/list-filters-parity.spec.ts` and `src/__tests__/users-search-parity.spec.ts` assert the parity; `server/test/list-query.e2e-spec.ts` runs every list on real Postgres with `limit=1` paging.

  The client store composes `withList({ spec, urlKey, fallbackKey, fetcher })` (`client/src/app/shared/store/with-list.ts`): `withEntities`, `withCursorList` (unchanged keyset paging), `withListFilters` and `load()` / `loadMore()`. The page renders the filters with `nxs-list-filters` (`client/src/app/shared/forms/nxs-list-filters/`): the search applies after `LIST_SEARCH_DEBOUNCE_MS` (350 ms) of idle time, a select or a checkbox at once, and there is no Search or Reset button. A table sorts through `matSort` on its sortable columns. `listQueryParams` sends only the values that narrow the list.

- List state in the URL. The page component calls `bindListToUrl(store)` (`client/src/app/shared/store/bind-list-to-url.ts`) in its constructor. The URL is the source of truth for the filters and the sort; the cursor is never in it, so a link opens the first page.
  - Names: every param is `<urlKey>.<param>` (`flags.q`, `users.sortBy`). The key belongs to the list (one store), not to the route or the page, so a page that gets a second or a nested list keeps the params of the first; the keys are in `LIST_URL_KEYS` (`list-url-state.ts`) and a test asserts they are unique. The dot cannot occur in an app param (`returnUrl`, `oauth_error`, `_ptxn`, ...) or in a component input name, so `withComponentInputBinding()` and the app params cannot collide with a list param. The billing lists have the keys `subs` and `invoices` but no filter or sort UI, so they write nothing.
  - Read: each URL change is parsed with the definition (`readListUrl`); a value that the server would reject, an unknown param or a repeated param is dropped, and the URL is rewritten in its canonical form with `replaceUrl`. When the parsed state differs from the state last loaded, the binding writes it to the store and loads the first page, once. An empty URL means no filters, also after a tab switch.
  - Write: the filter bar and the table sort only navigate (`queryParamsHandling: 'merge'`, `null` for every param of the list that holds a default, and for unknown ones), so the path, the other params and the other lists are kept. A search pause replaces the history entry; a select, a checkbox or a sort pushes one, so Back undoes it. `nxs-list-filters` takes a `q` that changes from outside (Back), and never overwrites what the user types.
  - A guard sends the full URL as `returnUrl`, so the list params come back after a sign-in. `client/e2e/admin/list-url-state.spec.ts` covers reload, Back, a link with junk params, the column sort, a section switch through the sidenav and the sign-in round trip.

  The two sides emit and accept the token through one codec, `shared/src/utils/cursor.ts`, which holds `encodeCursor` and `parseCursor`. There is no copy in each workspace. `parseCursor` returns `null` for a malformed token, and each side decides what that means. The `common/utils/cursor.util.ts` wrapper on the server throws `ApiError(INVALID_CURSOR)`, a 400. The mock answers the same 400 through `rejectInvalidCursor`.

  The module needs Node, because it uses `Buffer`. The client never imports it. The client treats a cursor as an opaque string, and it only sends `meta.nextCursor` back.

  That codec serializes the sort value with `JSON.stringify`. Thus a timestamp survives the round trip to the millisecond only. For that reason, **each timestamp column that `sortBy` can name is a `timestamptz(3)` column.** A `timestamptz` column that `now()` fills stores microseconds. The cursor cannot name that precision. That made the tuple comparison drop rows on a `desc` sort, and repeat them on an `asc` sort.

  `test/instants-timestamptz.e2e-spec.ts` fails on a sortable timestamp column with more precision. `test/keyset-pagination-precision.e2e-spec.ts` pages a table that a burst insert filled, against a plain `ORDER BY` query.

  The mock was never affected. It holds `createdAt` as an ISO string, thus its cursor round trip is exact
- Create-user parity: `POST /auth/register` and the admin `POST /users` mirror one server DTO (`CreateUserDto`), so the mock runs both through one helper, `mock-server/src/helpers/user-create.helpers.ts`. The helper carries the two server stages as two functions, because the admin route runs its instance permission check between them. `validateCreateUserDto` is the `CreateUserDto` stage that the global pipe runs. Like class-validator, it collects every violation in one 422: the unknown properties first, then `email`, `name`, `password` and `locale` in DTO order, each field with its constraints in reverse decorator order. `validateCreateUserBody` runs the same stage for `RegisterDto`, which also accepts `captchaToken` and reports its errors before the inherited fields. `src/__tests__/create-user-validation-parity.spec.ts` pins the lists that the server pipe prints. `findCreateUserConflict` is the `UsersService.create` stage that runs below the ability check: the breach blocklist, then the email-conflict 409. `validateCreateUserBody` composes both for `POST /auth/register`, which is public and has no ability check to place between them. `buildMockUser` makes the row, and it takes `isEmailVerified` as its single parameter. A user who registers must verify the address, and the system trusts a user that an administrator makes. The conflict check reads `findUserByEmail(email) || findUserByPendingEmail(email)` from `src/state.ts`, matching the server's `[{ email }, { pendingEmail: email }]` in `AuthService.register` and `UsersService.create`: an address parked by an unconfirmed email change is taken on both paths. Asserted by `src/__tests__/create-user-pending-email-parity.spec.ts`
- Body validation parity: a mock route that mirrors a DTO collects every violation of the body in one 422, as the server `ValidationPipe` does, and never stops at the first one. The order is the class-validator order: the unknown properties first, then the fields in DTO order, each field with its constraints in reverse decorator order. A subclass reports its own fields before the inherited fields (`UpdateUserDto`: `isActive` and `unlockAccount`, then the `CreateUserDto` fields). `stepUpFactorsBodyErrors` (`mock-server/src/helpers/reauth.helpers.ts`) takes the errors of the own fields of the route and reports `currentPassword` and `code` after them, which is where the server reports the `StepUpFactorsDto` fields. A route with a step-up body mounts `requireStepUpBody` (`mock-server/src/helpers/validation-error.helpers.ts`) after its guards and `requireUuid`, so a body fault comes before each check of the handler (an unknown provider, the current session), as the global `ApiValidationPipe` runs before the handler on the server; no handler validates the step-up body itself. Asserted by the scenarios "an unknown provider with an unknown body field is a body fault" and "the current session with an unknown body field is a body fault". The field rules are list helpers in `mock-server/src/utils/validation.ts` (`stringErrors`, `fixedLengthStringErrors`, `matchesErrors`, `newPasswordErrors` (the rules of `IsNewPassword()`) and others). `stringErrors` takes `isStringOnTop` for a DTO that lists `@IsString()` above `@IsNotEmpty()`. Asserted by `src/__tests__/validation-error-list-parity.spec.ts` (the update, token, step-up and MFA routes) and `src/__tests__/create-user-validation-parity.spec.ts`
- No usage rating (since 2026-11-13). The mock rates no usage period, as the server: the renewal simulation behind `POST /__control/billing/advance-renewal` charges the plan price, and a cancellation writes no invoice. `GET /billing/usage` sums the debits of the calendar month (`unitsSpentThisMonth`). Asserted by `src/__tests__/billing-renewal-control.spec.ts` and `src/__tests__/billing-usage-summary.spec.ts`
- Usage-ingest parity (since 2026-11-13). The mock ingest takes the units from the credit balance through `consumeCredits` (`mock-server/src/helpers/billing-metering.helpers.ts`): the same meter catalog, clock skew check, replay rule, free use of a subscriber whose plan has the capability of the meter, and `errors.billing.insufficientCredits` as the server. It reads no metered window. The mock has no concurrent ingest, so it has no row lock. Asserted by `src/__tests__/billing-usage.spec.ts` and the shared scenario files.
- Launch: `cd mock-server && npm run start:dev` (port 3000, watch mode)

### Server Tests (Jest)
- Unit tests: `*.spec.ts` alongside source files
- E2E tests: separate Jest config
- Redis isolation. When a Redis URL is configured, from the environment or from `.env`, `test/global-setup.ts` pins the run to a dedicated logical database. That is `E2E_REDIS_DB`, with the default `15`, and it is never `0`; `readE2eRedisDb` reads it from the environment or from `.env`, with the precedence of `readRedisUrl`. The setup clears that database before the first test and after the last test. Thus a throttler counter, a cache entry and a queue key cannot leak between two runs. Without Redis the setup does nothing. CI runs the main e2e step without Redis, and then the `E2E – Redis-backed paths` step with it
- `npm test` runs the unit tests and `npm run test:e2e` runs the e2e tests. The test output gives the count of each suite.

  Without Redis, each e2e suite that calls `runWithRedis` skips its tests. CI runs those suites with Redis in a separate step.

  The RBAC coverage includes `permission.service.spec.ts`, `role.service.spec.ts`, `permissions.guard.spec.ts`, `resolve-conditions.spec.ts`, `casl-ability.factory.spec.ts` and `permission-condition.dto.spec.ts`

---

<a id="section-8"></a>

## 8. Tooling & Configuration

### Code Quality Tools

```
Root-level Configuration
├── .prettierrc                   # Shared Prettier config (single quotes, no trailing commas)
├── .editorconfig                 # Shared EditorConfig (indentation, line endings, charset)
├── eslint.base.config.mjs        # Shared ESLint rules:
│                                 #   - @typescript-eslint/explicit-function-return-type: off
│                                 #   - @typescript-eslint/explicit-module-boundary-types: off
│                                 #   - @typescript-eslint/no-explicit-any: warn
│                                 #   - @typescript-eslint/no-unused-vars: warn (ignore _* and rest)
│                                 #   - prefer-destructuring (declarations only), object-shorthand: error
│                                 #   - @stylistic/padding-line-between-statements and
│                                 #     @stylistic/lines-between-class-members: error. Prettier keeps
│                                 #     blank lines but never adds one. Each config that spreads the
│                                 #     base rules registers @stylistic. The server turns both off for
│                                 #     src/migrations/, which Prettier also skips.
├── eslint.base.config.d.mts      # Types of the base rules, for the server and mock-server
│                                 # eslint.config.ts and server/eslint.shared.config.ts
└── shared/                       # Shared types and constants for all 3 workspaces
    ├── tsconfig.json             # Solution config for the editor (no build step): references
    │                             # the two configs below, so each file gets its project
    ├── tsconfig.browser.json     # Every src/ file except the Node-only ones, types: [] - a
    │                             # Node import or a Node global is a compile error
    ├── tsconfig.node.json        # The Node-only files (utils/cursor, feature-flag-evaluator,
    │                             # request-scenarios, time), @types/node from server/node_modules
    └── src/
        ├── types/                # UserResponse (public), AdminUserResponse (privileged superset),
        │                         # OAuthAccountResponse, TokensResponse, AuthResponse,
        │                         # CursorPaginationMeta, CursorPaginatedResponse<T>, SortOrder
        │                         # RoleResponse (public), RoleAdminResponse (privileged superset),
        │                         # PermissionResponse, RolePermissionResponse,
        │                         # RoleWithPermissionsResponse, PermissionCondition,
        │                         # ResolvedPermission, UserPermissionsResponse
        │                         # WireType<T>, StructuralDiff<A, B>, _AssertNever<T> — compile-time contract utilities
        ├── constants/            # MIN_PASSWORD_LENGTH,
        │                         # MAX_PASSWORD_LENGTH (every password field),
        │                         # MAX_EMAIL_LENGTH, MAX_NAME_LENGTH (255, every email and name field),
        │                         # MAX_FAILED_ATTEMPTS,
        │                         # LOCKOUT_DURATION_MS, MAX_CONCURRENT_SESSIONS,
        │                         # pagination defaults, user sort columns, SYSTEM_ROLES, SystemRole
        │                         # ENTITLED/OPEN/CHANGEABLE_SUBSCRIPTION_STATUSES + isOpenStatus —
        │                         # the one definition of each status set, read by server and mock
        │                         # FEATURE_FLAG_RULE_TYPES / _RULE_EFFECTS / _ATTRIBUTE_FIELDS /
        │                         # _ATTRIBUTE_OPS / _PREVIEW_REASONS — as const arrays whose unions
        │                         # are derived with (typeof X)[number], so each feature-flag
        │                         # vocabulary has exactly one definition
        │                         # (PERMISSIONS + Permission removed — typed tuples in app-ability.ts)
        ├── test-fixtures/        # email-address-corpus.ts — the twenty addresses, with the verdict,
        │                         # that the server `@IsEmail()` spec and the mock format-parity spec
        │                         # both run. Test data only, imported by no production module
        └── (barrels)             # types/index.ts and constants/index.ts only — there is no
                                  # shared/src/index.ts. Both are on the ALLOWED_BARRELS list in
                                  # scripts/check-imports.mjs: they are the cross-workspace public
                                  # API, and nothing inside shared/ imports them, so neither can
                                  # close a dependency cycle. Import through them, never by deep
                                  # path — a symbol missing from a barrel is a barrel to fix, not
                                  # a deep import to write. utils/ and enums/ have no barrel and
                                  # are still imported by full path.

Workspace-level Extends
├── client/eslint.config.mjs      # Imports base + adds angular-eslint, unused-imports, import cycles.
│                                 # The cycle rule (eslint-plugin-import-x) needs
│                                 # settings['import-x/parsers'] to map .ts to
│                                 # @typescript-eslint/parser — without it the plugin cannot parse an
│                                 # imported .ts file under flat config, builds an empty graph and
│                                 # passes on everything, with no error.
│   └── tsconfig.json             # Includes "@app/shared/*": ["../shared/src/*"]
├── server/eslint.config.ts       # Imports base + adds @typescript-eslint/recommendedTypeChecked
│                                 # and import cycles, with the same import-x/parsers setting.
│                                 # Ignores **/*.entity.ts for the rule — TypeORM bidirectional
│                                 # relations need the class as a value inside a lazy arrow, so
│                                 # import type is unavailable and the cycle is inherent.
│   └── tsconfig.json             # Includes "@app/shared/*": ["../shared/src/*"]
│                                 # NestJS build compiles shared/ to dist/shared/
└── mock-server/eslint.config.ts  # Imports base + adds @typescript-eslint/recommended and
    │                             # import cycles (same settings; no entities here to exempt)
    ├── tsconfig.json             # Includes "@app/shared/*": ["../shared/src/*"]
    └── package.json              # Scripts use -r tsconfig-paths/register

None of the three reaches shared/src — ESLint only lints below its own config
directory — so scripts/check-imports.mjs remains the only cycle check that sees
the shared package, and the only one CI depends on for enforcement.

Husky + lint-staged
├── client/.husky/pre-commit      # Runs on all staged files:
│                                 #   - ESLint (client src + e2e + templates, server src + test
│                                 #     + scripts, root scripts, mock-server, shared); runs from the
│                                 #     root, so a config block with a relative pattern has basePath
│                                 #   - Stylelint (client SCSS)
│                                 #   - Prettier (all), after the linters, so a fix of a linter
│                                 #     is formatted
│                                 #   - scripts/check-lint-staged.mjs (CI) keeps these globs equal to
│                                 #     the lint and format gates, the ESLint rules equal, and
│                                 #     Prettier last in each entry
│                                 # ESLint never runs Prettier (no eslint-plugin-prettier);
│                                 # eslint-config-prettier turns off the conflicting rules.
└── client/.husky/commit-msg      # Enforces Conventional Commits via commitlint

Versioning
├── client/scripts/version.mjs    # Reads client/package.json + git short hash
│                                 # Writes client/src/environments/version.ts (gitignored)
│                                 # Runs via prestart, prebuild, pretest, postinstall
├── client/commitlint.config.mjs  # Extends @commitlint/config-conventional
│                                 #   + no-bare-at-mention: rejects a bare @name
│                                 #     in the subject/body (backtick identifiers)
├── client/scripts/at-mentions.mjs        # Single owner of the mention pattern:
│                                         #   findMentions / escapeMentions
├── client/scripts/changelog-escape-mentions.mjs  # postchangelog hook - escapes
│                                                 # mentions before the release commit
└── client/.versionrc.json        # commit-and-tag-version config:
                                  #   Bumps client + server + mock-server package.json
                                  #   Writes CHANGELOG.md at repo root
                                  #   postchangelog: changelog-escape-mentions.mjs
                                  #   Run via: cd client && npm run release
```

### Dependency graph

`server/scripts/dependency-graph.mjs` draws the import graph of the repository with
dependency-cruiser (a dev dependency of `server/`). The input is the list of `*.ts` files that git
tracks in `client/src`, `client/e2e`, `server/src`, `mock-server/src` and `shared/src`, without spec
and `.d.ts` files. Imports resolve through the path aliases of `client/tsconfig.json`, which hold
every alias of the three workspaces; type-only imports count. An import into `node_modules` is not
in the graph.

| Command (from `server/`) | Output |
|------|------|
| `npm run graph` | `architecture/dependency-graph.md` (committed): Mermaid views of the workspaces, of the module folders of the server, of the Nest modules of the server (one node for each `*.module.ts`), and of the modules of the client and the mock server |
| `npm run graph -- --html` | Also `architecture/html/` (gitignored): an interactive page for each view, and a page for each module with its files and the modules that it imports or that import it. Needs Graphviz `dot` on `PATH` or in `C:\Program Files\Graphviz\bin` |
| `npm run graph -- --focus <regex>` | Also `architecture/html/focus.html`: the files that match and their direct neighbours |
| `npm run graph:check` | Fails when a committed file (`dependency-graph.md`, `docker-graph.md`, `system-model.json`, `README.md` or `likec4/system.c4`) differs from what the tree gives, when the system model finds a fact with no class, or when a view of the overview is over its readability budget. CI runs it in `Repo - Checks` |
| `npm run graph:validate` | Runs `likec4 validate` on `architecture/likec4/` and fails on an error and on a warning. `-- --self-test` validates the output for a fixture model and two mutations that must fail. CI runs both in `Repo - Checks` |
| `npm run graph:site` | `architecture/site/` (gitignored): the interactive LikeC4 site of `architecture/likec4/` |

**Boundary of the data sources.** `npm run graph` and `graph:check` also fail when an entity of
the settings data source and an entity of the regional data source import each other as a value
(`server/scripts/data-source-boundary.mjs`). A TypeORM relation needs its target class as
a value, so a relation across the two sources cannot pass. An `import type` is allowed: it types a
projection that the code fills from the other source (`User.roles`). The source of an entity is
the `schema: SETTINGS_SCHEMA` of its `@Entity`; `database-roles.spec.ts` checks that it agrees
with `SETTINGS_ENTITIES`. The check fails when it finds no entity of one of the two sources, and
`dataSourceBoundarySelfTest()` runs before each graph run.

**Docker graph.** The same command writes `architecture/docker-graph.md` with
`server/scripts/docker-graph.mjs`. It reads only files of the repository, so a change of any of them
makes `graph:check` fail until the file is generated again:

| Input | What the file shows from it |
|------|------|
| `docker-compose.yml` | The production services, their networks and aliases, host ports, `depends_on` with its condition, volumes (external or created by compose), bind mounts of repository files, and a table of image, healthcheck, memory, capabilities and restart policy. The names that `CELL` changes are resolved for each region of `REGIONS`: the home region with `CELL` unset, each other region with `CELL=<region>` |
| The environment values of each service | An arrow to another service whose name is the value or the host of a URL value (`DB_HOST=db`, `REDIS_URL=redis://redis:6379`) |
| The nginx config that a Dockerfile copies (`client/nginx.conf`) | An arrow for each `location` whose `proxy_pass` reaches a service, and the third-party hosts of the CSP |
| The files that a service mounts (`monitoring/prometheus.yml`, `monitoring/grafana/provisioning/`, `monitoring/loki/`, `monitoring/fluent-bit/`) | The scrape targets, the datasources and the alert receivers |
| `REGION_INTEGRATIONS` and `REGIONS` (`shared/src/constants/data-region.constants.ts`) and the `const *_URL = 'https://...'` lines of `server/src` | The external services that the server calls, with their regions |
| `server/Dockerfile`, `client/Dockerfile`, the root `.dockerignore`, `server/docker-entrypoint.sh` | The build stages with their base images, the `COPY` inputs and `COPY --from` links, downloads at build time, the final user, the entrypoint steps, every instruction, and the patterns of the `.dockerignore` file that the builds read |
| `.github/workflows/deploy.yml` and the local workflows that it calls | The triggers, the jobs and their steps, the registry repositories and tags, and an outline of the SSH script (its conditions and the commands that change state) |
| `server/docker-compose.yml`, `server/.env.example`, `client/proxy.conf.mjs`, the `docker run` and image build steps of `.github/workflows/ci.yml` | The development processes and backing containers, the setting that points the server at each container, and the containers of each CI job |

Before it draws anything, `npm run graph` and `graph:check` run `dockerGraphSelfTest()`: planted
cases for the compose interpolation (`${VAR:-x}`, `${VAR-x}`, `${VAR:+x}`, `${VAR+x}`, nested forms,
an unknown variable kept as written) and for the port split. A wrong interpolation gives a plausible
but wrong cell name, which the comparison with the committed file cannot see. The self-test also
covers the Docker ignore matcher (`**`, a folder match, `!`) and the example paths that a
`.gitignore` pattern gives.

**Build context check.** Each image builds with the repository root as the context, and Docker
reads only `<Dockerfile>.dockerignore` or `<context>/.dockerignore`: an ignore file in a subfolder
does nothing. `dockerContextFailures()` makes `npm run graph` and `graph:check` fail on two cases: a
tracked `.dockerignore` that no build reads, and a pattern of a tracked `.gitignore` (the root file,
or a file in a folder that a Dockerfile copies with `COPY <folder>/`) whose example paths the
`.dockerignore` of the build does not exclude. A path that git ignores is a local artifact (a
build cache, a report, an env file or a key), so it must not reach an image through a local
`docker compose build`. A `.gitignore` that git does not track (the one that husky writes in
`client/.husky/_`) is not an input, so its folder is in `.dockerignore` by name.

The script imports `data-region.constants.ts` by its path: Node strips the types of a `.ts` file by
itself, but it cannot resolve the `@app/shared` alias or the extensionless imports of the barrel.
Nothing that names one host (an address, a domain, a neighbour service) is an input, so the file is
valid for each host and each cell. The reverse proxy of the host is not in the repository; the file
shows it only as the external network that the services join.

**System model.** The same command writes `architecture/system-model.json` with
`server/scripts/system-model.mjs`: one fact file of the whole topology, which a renderer reads. It
holds only facts that the script reads from the repository, no hand-written target design. It shows
what the code supports (every region, N nodes for each pool, the failover parts) and marks the
deployed part apart (`deployedNodes`).

| Key | Read from |
|------|------|
| `regions` | `REGIONS` and `writesSettings` of `shared/src/constants/data-region.constants.ts`; `deployedNodes` is the `serverNodes` of the row of `.github/deploy-pools.json`, or `null`. A pool row of a region that `REGIONS` does not hold fails the run |
| `pool` | The balancer policy and the dynamic upstream of `deploy/caddy/cell.caddy`; the `deploy.replicas` of `server` in `docker-compose.yml`; the failover parts of `deploy/ci/compose.yml` (the `DB_HOST` list and the `redis-sentinel://` URL) |
| `services` | Each service of `docker-compose.yml` with its `depends_on`, and a class from the closed map `SERVICE_CLASSES` (`app`, `data`, `mail`, `observability`) |
| `dataSources`, `replication` | The two sets of `entitySources()` of `data-source-boundary.mjs`; `PUBLISHED_TABLES` of `server/src/settings-replication.ts`, from the home region to each other region |
| `entities` | Each `*.entity.ts` (TypeScript compiler API): the table, the set, the module folder, and the links. A link comes from a `@ManyToOne` or `@OneToOne`, or from a `*Id` or `*Key` property through the closed map `ID_REFERENCES` (an entity, `external:<object>`, `polymorphic` or `none`). A relation and its join column (`user` and `userId`) give one link; a second column to the same entity (`updatedByUserId`) keeps its own. `crossesSources` marks a link between the two sets, which is a plain id or key column (`Subscription.planKey` to `Plan`) |
| `queues` | The `registerQueue` and `registerQueueAsync` calls of `server/src`, with a string literal or a string constant as the name; a call whose name the script cannot read fails the run |
| `routeFiles`, `serverModules`, `clientFeatures` | The route count of each file of `contracts/routes/`, the folders of `server/src/modules` and of `client/src/app/features` |

The route loader and `PUBLISHED_TABLES` are TypeScript with path aliases, so the script reads them
through the `ts-node` of `server/`. The run fails on a `*Id` or `*Key` property with no row in
`ID_REFERENCES`, on a row with no property, on a row whose `@ForeignKey` or relation names another
entity, on a service with no class and on a queue name that it cannot read, so the change that adds
such a fact also classifies it. A key column with another suffix is not seen: name a new reference
column `*Id` or `*Key`. `systemModelSelfTest()` runs before each graph run, with a case for each of
these refusals; a case that throws is reported as a failed case.

**System overview.** The same command writes `architecture/README.md` with
`server/scripts/system-overview.mjs`, which reads only the system model. GitHub opens this file
first when a person opens the folder. It holds Mermaid views:

- Topology: the browser, and for each region its balancer, its API pool (the deployed node count,
  else the `deploy.replicas` setting), a `Data` group (the regional database with its failover
  host, the settings database as primary or replica, Redis with its sentinel), the mail relay and
  the integrations. A thick edge from the home region to each other region is the settings
  replication. A region with no deploy pool is dashed.
- Capability map: the server modules with their entity count and their queues, the route count of
  each route file, and the client features.
- One entity view for each server module that has entities. An entity of another module has its
  module name in parentheses. A solid line is a relation, a dotted line is an id or key column;
  `(no FK)` marks a column with no foreign key constraint, `(cross-set)` a link between the two
  data sources. Links to provider objects, `none` and `polymorphic` links are not drawn.

A readability budget is a check in the writer (`BUDGET`): each view has at most 20 nodes and 25
edges (the invisible links that lay out a grid do not count), an entity view at most 15 entities,
and a label at most 3 lines of at most 32 characters. The pool is one node, so no edge can start
at a single node of a pool. A view
over the budget fails `graph` and `graph:check` with the view name and its counts: split the view.
`systemOverviewSelfTest()` runs before each graph run. Flowcharts set `wrappingWidth: 260` in their
front matter, because Mermaid breaks a label line at 200 px by default. The overview and the Docker
graph share the id and label helpers of `server/scripts/lib/mermaid.mjs`. `graph` and
`graph:check` fail when any generated file prints `undefined` or `NaN`, the mark of a missing value
in a template.

**LikeC4 model.** The same command writes `architecture/likec4/system.c4` with
`server/scripts/system-likec4.mjs`, which reads only the system model. `npm run graph:site` builds
from it an interactive site into the gitignored `architecture/site/`. A click on an element opens
its own view:

- `index` (Landscape): the browser, the application and the external systems.
- `containers`: the compose services, the balancer, their links and the external systems.
- `server`: the server modules, their links through the entities, and a `jobs` edge to Redis from
  each module that owns a queue. The queues are children of `redis` and show in its own view.
- One view for each server module: its entities with their table and data source. A solid line is
  a TypeORM relation (`relation`), a dashed line is an id or key column (`reference`).
- `regions` (deployment): the browser and each region, with the settings replication; a click on
  a region opens its view.
- One deployment view for each region: the balancer, the API pool, the `Data` zone, the mail
  relay, the SMTP provider and the integrations of that region.

The API pool holds one server instance with `multiple true`, which LikeC4 draws as a stack, and
the pool title carries the node count: two instances draw each edge twice. A region with no deploy
pool is muted, dashed and at 40 percent opacity. A deployment view rule cannot select by tag, and a
node style does not reach its children, so the writer puts this style on the region, on each node
and on each instance. Only the first `style` block of an element applies, so each element has one
block. `systemLikeC4SelfTest()` runs before each graph run.

`architecture/likec4/likec4.config.json` is a committed file, not a generated one. It gives the
project the name `architecture` and the title `Architecture`, so the browser tab shows
`Regions - Architecture` and not `default`. `.github/workflows/pages.yml` publishes the site at
<https://tauinbox.github.io/client-server-starter-app/architecture/>, a section of the documentation
site ([section 9](#section-9)).

`npm run graph:validate` (`server/scripts/likec4-validate.mjs`) fails on an exit code that is not
0 and on each logged warning (`WRN`) or error (`ERR`). `likec4 validate --max-warnings 0` alone is
not sufficient: an unsupported view rule logs a warning, has no effect and exits 0.

On a large module page Graphviz can stop with "trouble in init_rank"; the script then draws that
page again without folder boxes and prints a warning. dependency-cruiser 18 supports TypeScript
6.x and 7.1 or later, not 7.0; with an unsupported compiler it finds no module and reports no
error, so the script fails when it finds fewer than 300 source modules. A broken `@app/shared`
alias drops every edge into `shared/src` with no error too, so the script also fails when
`client/src`, `server/src` or `mock-server/src` has no import that resolves there.

An HTTP call from the client to the server is not an import, so the graph does not show it
(`contracts/routes.json` lists the routes). The planned multi-region topology is drawn by hand in
[section 12.9](#section-12-9).

Two module folders of the server can import each other (an entity relation such as `User` and
`Role`, an `@Authorize` decorator, a shared metrics service) while their Nest modules form no
cycle: `UsersApiModule` exists so that `AuthModule` can import `UsersModule`, and
`OAuthProviderFlagAttributesRegistrar` is wired in `CoreModule` to avoid a
`FeatureFlagsModule` to `AuthModule` cycle. The "Server Nest modules" view shows that graph, and
`no-restricted-syntax` refuses `forwardRef()`.

The JavaScript scripts are linted too: `npm run lint` (from `server/`) covers
`server/scripts/**/*.mjs`, and `npm run lint:scripts` lints the root `scripts/*.mjs` with the server
config (CI, `Repo - Checks`). The config turns off the type-aware rules for `*.js` and `*.mjs`
after the block that turns them on for every file, and gives those files the Node globals.

### ECMAScript level of each workspace

Rule: the `lib` of each workspace is the highest ECMAScript level that its runtime implements in full. Code uses the modern forms of that level (`.at(-1)`, `toSorted`, `Object.hasOwn`, `structuredClone`, Set methods, iterator helpers). Do not keep a lower level only because it was there before.

| Workspace | Runtime | `target` | `lib` |
|-----------|---------|----------|-------|
| `server/` | Node 24 (`.nvmrc`, `node:24-alpine`) | `ES2025` | `ES2025` |
| `mock-server/` | Node 24 | `ES2025` | `ES2025` |
| `client/` | The browsers of `client/.browserslistrc` | `ES2024` | `ES2025`, `dom` (specs add `esnext.disposable`) |
| `shared/` | The client compiles it too, so the client ceiling applies | `ES2024` | `ES2025`, `dom` |

- **Client browsers.** `client/.browserslistrc` lists Chrome and Edge 136, Firefox 134, Safari and iOS Safari 18.4. These are the first versions that implement ES2025 in full (iterator helpers, `Promise.try`, `RegExp.escape`, `Float16Array`, Set methods), from `@mdn/browser-compat-data`. Older browsers, old Safari included, are not supported (decided 2026-11-02). Angular adds no polyfill for library APIs, so the `lib` and the browser list must agree.
- **Client syntax level.** The client `target` is `ES2024`: the highest level whose syntax every supported browser parses. ES2024 syntax (the regex `v` flag) needs Chrome 112, Firefox 116, Safari 17. Two parts of ES2025 syntax are outside the list: RegExp modifiers `(?i:...)` need Safari 26, and import attributes `with { type: 'json' }` need Firefox 138 (`@mdn/browser-compat-data` 8.1.8). The Angular builder (esbuild) takes the output syntax from the browser list, not from `target`. In the client, `target` only sets which syntax TypeScript accepts.
- **Guards for ES2025 syntax.** TypeScript 6.0.3 accepts RegExp modifiers at any `target`, and esbuild copies the literal as it is, with no warning. Thus the client ESLint config (`no-restricted-syntax`) refuses a modifier group in a regex literal and in the string argument of `RegExp(...)`, and `npm run check:regex-modifiers` (from `server/`, CI job `Repo - Checks`) does the same for `shared/src`, because `npm run lint:shared` has no such selector. Import attributes need no guard: with `module` ES2022, TypeScript refuses them (TS2823).
- **Lint rules for the modern forms.** `eslint.base.config.mjs` refuses the old forms in all three workspaces: `prefer-object-has-own` (core) and, from `eslint-plugin-unicorn` (only these rules, no preset), `prefer-at`, `prefer-regexp-escape`, `prefer-promise-with-resolvers`, `prefer-iterator-helpers`, `prefer-structured-clone`, `prefer-string-replace-all` and `no-array-sort`. A `no-restricted-syntax` selector refuses the arrow form `new Promise((resolve) => (release = resolve))`, which `prefer-promise-with-resolvers` does not see. `no-array-sort` has no type information: it reports each `.sort()` with zero or one argument whose result is used, so a signal or a method must not be named `sort` (the list binding exposes `sortView`). `npm run lint:shared` (from `server/`, CI job `Repo - Checks`) runs the whole base rule set of `eslint.base.config.mjs` (these rules, the 3-parameter limit, the double-cast ban) over `shared/src` from the repository root with `server/eslint.shared.config.ts`, because ESLint ignores a file outside the directory it runs in. It has no type-aware and no import rules. The server lint also covers `server/scripts/` (decided 2026-11-03).
- **Error keys as strings.** `eslint.base.config.mjs` exports the selector `errorKeyLiteralSyntax`, which refuses a string literal that has the form of an error key (`'errors.<group>.<key>'`); code uses `ErrorKeys.*`. A test with a wrong key string passes on the fallback message and tests nothing. The server and the mock-server lint apply it to all their files, the client lint to `*.spec.ts` and `e2e/**` only, because `npm run check:i18n-keys` resolves each key literal in client production files. It is not in the default base rules, because `npm run lint:shared` reads `error-keys.ts`, which defines the keys as strings. A test that needs a key that `ErrorKeys` does not hold keeps the string with `eslint-disable-next-line` and the reason (decided 2026-11-07).
- **Destructuring and shorthand.** `eslint.base.config.mjs` sets `prefer-destructuring` for declarations only: `const x = obj.x` and `const a = arr[0]` are refused, and any integer index counts, so `const a = fn.mock.calls[0][1]` becomes `const [[, a]] = fn.mock.calls`. An assignment to an existing variable is not checked, because `({ x } = obj);` reads worse than `x = obj.x`. The autofix changes only the object form with the same name; the array form is changed by hand. `object-shorthand` (`always`) refuses `{ value: value }` and the long method form. Both rules reach `shared/src` through `npm run lint:shared` (decided 2026-11-04 and 2026-11-05).
- **Class fields.** A `target` of ES2022 or later turns on `useDefineForClassFields`. The server keeps the default, and the e2e suite on Postgres covers the TypeORM entities. The client sets it to `false`, as Angular requires.
- **When to check again.** On each Node, TypeScript or Angular major version, compare the levels with what the new runtime and the new TypeScript support.

---

<a id="section-9"></a>

## 9. CI/CD

### GitHub Actions Workflow (`.github/workflows/ci.yml`)

Triggers on push to `master` and pull requests targeting `master`. Uses concurrency groups (<code v-pre>ci-${{ github.ref }}</code>) with `cancel-in-progress: true` to save runner minutes on rapid pushes.

<!-- doc-inventory: block source=ci-jobs -->
```
push/PR to master
       │
       ├── Repo – Checks     (~1-2 min, no postgres)
       │   npm ci → audit:ci → lint → lint:shared → lint:scripts → typecheck:shared → format:check → typecheck → check:routes → check:route-policy → check:scenarios → check:accepted-risks → check:enums → check:controllers → check:permissions → check:i18n → check:error-status → check:race → check:regex-modifiers → check:session-sql → check:status-comments → check:jsdoc-placement → check:deploy-mounts → check:duplicate-functions → check:imports → graph:check → graph:validate → check:versions → check:unused-deps
       │
       ├── Server – Tests & Build   (~3-4 min, needs: repo-checks, with postgres, postgres-settings, mailpit, redis, redis-full)
       │   npm ci → test:cov → build → migrations:run → test:e2e (no Redis)
       │   → test:e2e of the runWithRedis suites except region-topology + email-delivery (REDIS_URL set, REDIS_FULL_URL for the 8 MB noeviction Redis, no skip allowed;
       │     two-node.e2e-spec.ts starts two dist/main.js processes in production mode on one Postgres and one Redis)
       │   Uploads: server-coverage artifact (7 days)
       │
       ├── Server – Region topology   (~6 min, needs: repo-checks, the same containers through .github/actions/start-server-e2e-services)
       │   npm ci → build → migrations:run → test:e2e of region-topology (REDIS_URL set, E2E_SETTINGS_PORT for the settings primary, no skip allowed)
       │
       ├── Pool – two nodes   (needs: repo-checks, Docker on the runner)
       │   npm ci → build the server image → start a pool of two nodes behind the balancer
       │   → e2e through the balancer → client address from the proxy network only
       │   → roll both nodes under load → Postgres failover under load → Redis failover under load → stop the pool
       │
       ├── Mock Server         (~1 min)
       │   npm ci → audit:ci → lint → format:check → typecheck → test
       │
       ├── Client              (~3-4 min)
       │   npm ci → audit:ci → lint → format:check → typecheck → test:cov → build
       │   Uploads: client-coverage artifact (7 days)
       │
       ├── Client E2E          (~4-5 min, needs: mock-server)
       │   npm ci (client + mock-server) → typecheck:e2e → install Playwright Chromium
       │   → test:e2e (pretest:e2e = npm run build; serve -s dist/client/browser)
       │   Uploads: playwright-report (always), test-results (on failure)
       │
       └── Docker Images       (~4 min)
           build server/Dockerfile → build client/Dockerfile (push: false, reads the Deploy GHA cache)
```

**Docker image gate (`Docker Images` job):** the other jobs build from the full checkout. The Dockerfiles copy only `server/`, `shared/` and `client/`, so a build input outside them is present in CI and absent in the image. The job builds both images the same way as the Deploy workflow and does not push them. Example (PR #958): `server/eslint.shared.config.ts` imported the root `eslint.base.config.mjs`, `nest build` compiled that file, and the first build that failed was the Deploy run after the merge.

**Dependency audit gate (`npm run audit:ci` in `Repo – Checks`, `Mock Server` and `Client`):** `scripts/audit-ci.mjs` runs `npm audit --json --omit=dev`. Thus it fails on a high or critical advisory in the production tree. An entry of `security/accepted-risks.json` can accept that advisory (see "Accepted dependency risks" below). The script reads a result as a report only when it has a `vulnerabilities` object and a `metadata.vulnerabilities.total` count, carries no `error` object, and does not pair a non-zero exit with a count of 0. `readAuditReport` in `scripts/accepted-risks.mjs` parses the output and applies these rules (`auditReportProblem`); the gate and the daily watch read `npm audit` output only through it. Any other result fails the gate, so an npm error is never read as "no advisory". The endpoint is a POST that `make-fetch-happen` never retries, so the script retries a 5xx itself, three times, and exits non-zero when it still cannot reach the endpoint. The gate is fail closed: an unreachable endpoint is a red build and never a silent pass. Each attempt carries `--fetch-timeout=30000`, because the default is 300 s and `npm audit` asks two endpoints, so a degraded one held a single attempt for 7 minutes on 2026-09-04 and the retry ladder outlived the 10 minute job budget. Every `npm ci` in the workflow carries `--no-audit`: the audit npm runs at the end of an install only prints its findings, and it printed three high while exiting 0, so it is a second registry round trip that gates nothing.

**Typecheck gate (`npm run typecheck`, all three workspaces):** `build` only typechecks what it compiles, which leaves gaps in every workspace. `server/tsconfig.build.json` excludes `test/`, `**/*spec.ts`, `**/testing/**` and `eslint*.config.ts` (the lint configs are not part of the runtime). The `ng build` command of the client covers the `app` project only, that is `src/main.ts` and its import graph. Thus nothing compiles `e2e/**` and `playwright.config.ts`, and Playwright transpiles the tests without a typecheck. `mock-server/` has no build step, so `typecheck` is its whole type gate. Each workspace compiles `shared/src` through its own config, with Node types on the server and the mock-server. Thus `npm run typecheck:shared` (from `server/`, CI job `Repo - Checks`) compiles `shared/tsconfig.browser.json` and `shared/tsconfig.node.json` too: the browser config is the gate that keeps a Node-only import out of a file that the client can import.

Each script points at the **real project configs**, never at a base config. `client/tsconfig.json` is a shared base, and it is not a compilable program by itself. The app project needs `types: []`. The specs need `lib: esnext.disposable`. `e2e/` needs `types: ["node"]` and ESNext modules.

A compile of the whole client tree under the base configuration looks correct wherever `mock-server/node_modules` exists. The e2e fixtures import mock-server sources, and the Express typings of those sources pull in `@types/node` by reference. Each other environment fails with `Cannot find module 'http'`. The `types: ["node"]` of `tsconfig.e2e.json` resolves from the client workspace itself, which declares `@types/node` as a direct dev dependency since 2026-11-06. Before that the package came only through commitlint, and `typecheck:e2e` failed with TS2688 when commitlint 21.2.4 dropped it.

That dependency is why the client gate is split. `typecheck` covers the app project and the spec project, and it is self-contained. `--listFiles` on the two programs returns zero files from `mock-server/` and zero files from `@types/node`. Thus it runs in the `Client` job, which installs the client workspace only. `typecheck:e2e` covers `tsconfig.e2e.json` (`e2e/**` + `playwright.config.ts`) and runs in `Client E2E`, after that job installs `mock-server/`. The `pretypecheck` hook exists because `src/environments/version.ts` is generated and gitignored.

**Caching strategy:**
- `actions/setup-node` with `cache: npm` and per-workspace `package-lock.json` paths. The jobs share one npm download cache
- Playwright Chromium binary cached separately via `actions/cache`, keyed on `client/package-lock.json`

**Repeated changed specs.** After the suite, `npm run test:e2e:changed` (`client/scripts/e2e-repeat-changed.mjs`) runs each spec file that differs from `origin/master` 10 times with `--retries=0`, on the same build. The suite runs a test once and CI retries once, so a spec that fails in a few percent of its runs passes it and can reach `master`. Only the changed spec files run, not Playwright `--only-changed`, which also selects every spec that imports a changed fixture. A browser response body is read with `recordApiCalls` (`e2e/fixtures/helpers.ts`) in a route, never with `(await page.waitForResponse(...)).json()`: Chromium can drop the body of a routed response first.

**Static E2E server.** Each `test:e2e*` script except `test:e2e:changed` builds the Angular app first, through a `pre` hook that runs `npm run build`. The Client E2E job has no separate build step for that reason. Then Playwright serves the built output with `serve -s`, which is a static SPA server, locally and in CI.

The local run does not use `ng serve`, because it causes intermittent failures. Each spec page registers `page.route(/\/api\//)`, and a page route makes Playwright intercept every request of the page (`Fetch.enable` with `urlPattern: "*"` in `playwright-core`). The Playwright driver in the test worker process must continue each request. Under `ng serve`, one full page load is several hundred unbundled module requests. In a full parallel run, some of them stalled for 4 s to 5 s, while a direct fetch of the same URL returned in less than 300 ms. A lazy route then rendered nothing. The measurement: one full run on `ng serve` had 20 stalls; two full runs on the build had 0.

`playwright.config.ts` selects `ng serve` only when `E2E_DEV_SERVER=1` is set, for a debugging session. Only that mode reuses a server that is already on the port, so a stale dev server cannot silently replace the build.

The `webServer` entry sets an explicit `timeout: 180_000` value for the `E2E_DEV_SERVER=1` mode. A cold `ng serve` can take more than the Playwright default of 60 s. The static server starts in seconds.

**Per-file test timeout for the axe suite:** `e2e/a11y.spec.ts` raises its own test timeout to 60 s through `test.describe.configure`. An axe scan is CPU-bound, and it runs at the same time as the other three workers. The measured per-step timings put the same work at approximately 9 s with `--workers=1`. They put it at 21 s to 30 s in a full parallel run. The heaviest page is the users list, and it came near the default of 30 s often enough to fail sometimes.

**Assertion timeout:** `playwright.config.ts` sets `expect: { timeout: 10_000 }`, which is the same value as `actionTimeout`. The Playwright default is 5 s. A full local run keeps the host CPU at 95% or more for 85% to 90% of the run (median 100%, 4 workers on a 4-core laptop). Twice, a page rendered its first view more than 5 s after the navigation, and the first assertion failed (the pricing page, the users list). The app is not the cause. With no throttle, that flow has no long task of 200 ms or more. Four full runs had no renderer stall of 1 s or more outside the axe scan. With `Emulation.setCPUThrottlingRate` at 8x, the same two tests failed 7 of 16 times on the same assertions at 5 s. At 10 s, no first assertion failed. 5 users-list runs then reached the 30 s test budget at a later step, but only the 8x throttle does that: the test takes 8 s to 11 s in a real full run. Do not add an explicit `{ timeout: 10_000 }` to an assertion. Give a longer value only when the step needs it.

The navigation waits in that file are not the cost. No navigation wait in it took more than 2.5 s across the measured runs. Since 2026-10-10 each test waits for page content with a web assertion, not for `networkidle`.

**External dependencies in CI:** The unit tests use mocked dependencies, and they need no `.env` file and no database. The client e2e tests use the in-process mock-server. The server e2e suites use the Postgres, Mailpit and Redis containers that `.github/actions/start-server-e2e-services` starts.

**Each CI job carries an explicit `timeout-minutes` value.** The job table of [CONTRIBUTING.md](https://github.com/tauinbox/client-server-starter-app/blob/master/CONTRIBUTING.md#cicd) gives the value of each job. A job with no such value takes the default of six hours. Thus a hang uses the runner for six hours before it fails. The Playwright browser install stalled in exactly that way, and a step-level bound was added after that.

Each value is several times the worst observed duration of its job on `master`, across the five most recent successful runs. `Repo - Checks` took 71 s, `Mock Server` 42 s, `Client` 111 s, `Server - Tests & Build` 163 s and `Client E2E` 251 s. Thus only a hang can reach a bound.

Two steps have their own bound, because a job-level bound only turns a stall into a very expensive red check.

`timeout-minutes: 5` on the browser install fails the known extract-zip stall in five minutes, and not at the job bound.

`timeout-minutes: 4` with `continue-on-error: true` covers `npx playwright install-deps chromium`. That step installs approximately 21 MB of font packages from `azure.archive.ubuntu.com` at each run. Nothing about apt is cacheable, and the browser cache covers `~/.cache/ms-playwright` only. Thus the duration of the step follows the throughput of the mirror, and not anything in this repository.

The step usually takes 11 s to 20 s, but a slow mirror can make it take several minutes, and a stall without a bound uses the full job budget and reports red with no test executed.

The step can fail, and that is acceptable. The `ubuntu-latest` image already has each shared library that chromium needs, and apt reports each one as "already the newest version". No spec compares pixels, thus the packages that the step adds change no assertion. If a future image truly drops a library, the browser cannot start, and `npm run test:e2e` reports that loudly.

### GitHub Actions Workflow (`.github/workflows/deploy.yml`)

Triggered by `workflow_dispatch` (manual trigger) or `workflow_run` completion event on `master` (i.e., after CI pipeline succeeds). Builds Docker images locally, scans them, pushes only after both scans pass, and deploys with health verification and automatic rollback.

**The `workflow_run` path has three gates, and not the CI conclusion alone.** The `branches: [master]` filter on the trigger matches the head branch of the *triggering run*. CI also runs on a `pull_request` event.

A fork has a branch with the name `master`. Thus a pull request from a fork makes a CI run that satisfies the filter.

Without another check, the deploy job then checks out `github.event.workflow_run.head_sha`, which is the commit of the fork. It builds that commit and ships it to production, with each secret in the `envs:` list of `deploy-pool.yml`. The repository is public and has no environment with a manual approval. Thus nothing else stopped that path. The `build-push` job therefore requires `workflow_run.event == 'push'`, `workflow_run.head_branch == 'master'` and `workflow_run.head_repository.full_name == github.repository` in addition to `conclusion == 'success'`. Manual `workflow_dispatch` remains unconditional, which also makes the gate fail-safe: if it ever rejects a legitimate run, a dispatch still deploys.

```
Manual dispatch OR push to master
       │
       ├── Build & scan images (build-push job)
       │   For server and client:
       │     docker build (load: true — local only, not pushed yet)
       │     → Trivy scan local image (CRITICAL, exit-code 1, .trivyignore.yaml)
       │   After BOTH scans pass:
       │     → push :latest AND :sha-<short-sha> to ghcr.io
       │
       ├── Read the deploy list (pools job: deploy-pools.yml)
       │   .github/deploy-pools.json -> home, others
       │   (each pool job reads serverNodes of its pool -> SERVER_NODES)
       │
       └── Deploy each pool (deploy-home, then deploy-others: deploy-pool.yml)
           0. Preseed the SSH client (.github/actions/preseed-ssh-client):
              derive the host fingerprint from VPS_HOST_KEY, then restore
              drone-ssh from the Actions cache, verify its pinned sha256 and
              install it into the ssh-action checkout so the action skips its
              own release download
           1. git_authed_retry pull --ff-only (authenticated, 3 attempts),
              then check docker-compose.yml and deploy/caddy out at the SHA
              whose images this run built; when deploy/caddy changed, reload
              the host Caddy (container `caddy`)
           1a. Load the env files of the pool (scripts/cell.sh env) when the host
               has cells/<region>, then refuse a host whose DATA_REGION is not
               the region of the pool
           2. Read .deployed-sha (previous successful SHA)
           3. Sync managed secrets → the two env files of the pool
              (scripts/sync-prod-env.sh)
           4. docker compose pull + scripts/pool.sh up: timeout 300 up -d of
              every service but server (bounded: compose waits without a limit
              on a depends_on target that stays in `health: starting`, and that
              wait can consume the whole SSH budget of a deploy),
              then a roll of the server nodes: one new node, healthy, then one
              stale node stops, until SERVER_NODES fresh nodes run (the stale
              node stops first when the memory caps of the host have no room
              for one more node and 2 or more nodes run)
           4a. Restart grafana when monitoring/grafana/provisioning changed
               since .deployed-sha: the directory is a bind mount and Grafana
               reads it at startup only, so up -d applies no edit to it
           4b. Restart prometheus when monitoring/prometheus.yml changed:
               a bind mount of one file keeps the old inode after git writes
               the file, so only a restart applies the new config.
           4c. Restart loki when monitoring/loki changed, and log-collector
               when monitoring/fluent-bit changed, for the same reason.
               npm run check:deploy-mounts (Repo - Checks) refuses a bind
               mount of a repository path with no such restart step
           5. scripts/pool.sh health: SERVER_NODES healthy nodes and every
              other container healthy, and the monitoring sees each node (a
              Prometheus target with up=1, a line in loki since the start);
              prometheus, grafana, loki and log-collector get one restart
           6. On success: write new SHA to .deployed-sha, prune dangling images.
              When only the monitoring stays unhealthy, the SHA is written and
              the job ends red ("app deployed, monitoring unhealthy")
           7. On failure: pull :sha-<prev-sha> from registry, retag as :latest,
              check out its compose file, pool.sh up + health. A rebuild of
              the SHA that the pool runs pulls :pre-rebuild instead
       │
       └── Orphan removed resources (orphan-resources job, every pool deployed; home pool)
           The runner reads RESOURCE_NAMES of the deployed commit, then the host runs
           scripts/cell.sh orphan-resources <home> <names> (psql in the db container):
           is_orphaned on each resource outside that list.
           A rolled-back deploy fails a job above, so this job does not run
```

**Watch of the monitoring between deploys.** Step 5 checks the monitoring at a deploy only. `.github/workflows/monitoring-watch.yml` runs on a cron of 15 min (GitHub started it 9.5 to 12.2 h apart, measured 2026-12-07 to 2026-12-09), logs in to the host with `MONITORING_SSH_KEY` (an `authorized_keys` line with `restrict,command=`, so the key runs one script) and runs `scripts/monitoring-check.sh`. For each cell of the host it checks Grafana `/api/health`, Prometheus `/-/healthy`, and the age of the last evaluation of each alert rule (at most 5 min, and as many rules as the provisioning), with retries for 3 min. A red run is the notice; GitHub mails it, so the notice needs neither Grafana nor the webhook. `docs/operations/alerting.md` gives the key setup. GitHub can disable a schedule with no signal, so the job `monitoring-watch-schedule` of `deploy.yml` fails the deploy run when the workflow is not `active` or its last scheduled run is older than 26 h (above the largest measured gap); no deploy job needs it.

**Security scanning:**
- Trivy scans all Docker images after build: the deploy for CRITICAL, the weekly rebuild for HIGH and CRITICAL
- Images are built locally (`load: true`) and scanned before the push. Thus a vulnerable image never reaches GHCR
- Each scan, and `scripts/auto-patch-cves.sh`, reads `.trivyignore.yaml`. That file is generated from `security/accepted-risks.json` and nothing else can suppress a finding (see "Accepted dependency risks")
- `exit-code: 1` causes workflow to fail if vulnerabilities are detected; no pool is deployed
- There is no external SaaS dependency, because Trivy is a GitHub-hosted tool

### Accepted dependency risks (`security/accepted-risks.json`)

Three gates check the dependencies: `npm run audit:ci` in CI (high and critical, production tree), the Trivy scan of the deploy (CRITICAL) and the Trivy scan of the weekly rebuild (HIGH and CRITICAL). Sometimes an advisory has no fixed release. A red gate then blocks every merge and every deploy, and it also hides the next advisory, because the gate is already red. One registry holds each accepted risk, and all three gates read it.

**Use an entry last.** First update the direct dependency. Then try a nested `override` to a released fixed version, then remove or replace the package. Then make the vulnerable code unreachable and add a test that keeps it so. Never override to an unreleased commit or a fork, never downgrade a major and never use `--force`. The rule text is in the dependency-risk rule of the repository.

**An entry** names one GHSA advisory with its CVE aliases, the package (an npm package name, because `audit-ci.mjs` passes it to `npm view`) and its exact installed version, the workspaces, the exact set of affected packages that `npm audit` reports, the reason that the code cannot be reached, a guard test (`file` + test title) and the dates `added` and `expires`. An entry lives at most 30 days.

**Where it applies:**
- `scripts/audit-ci.mjs` passes an advisory only when an entry of its workspace matches it, the set of affected packages is exactly the listed set, the installed version is the listed version, npm reports no non-major fix, the `latest` release of the package is still the listed version and the entry has not expired. An entry whose advisory no longer blocks the gate of a workspace fails that gate as unused. Thus an entry cannot outlive the problem or its fix.
- `.trivyignore.yaml` is generated from the registry (`npm run check:accepted-risks -- --write` in `server/`). Each entry gives Trivy one item per identifier, with the `purl` of the exact version and `expired_at`. A probe with a known lodash advisory showed that an item hides only its own identifier at its own version, and that an expired item hides nothing.

**`npm run check:accepted-risks`** (`scripts/check-accepted-risks.mjs`, CI job `Repo - Checks`, preceded by `--self-test`) validates the schema, the 30-day limit, the expiry and the guard test, and refuses a `.trivyignore.yaml` that differs from the generated one. It also refuses `scripts/audit-ci.mjs` or `scripts/security-watch.mjs` when the script does not call `readAuditReport` or parses `stdout` with `JSON.parse`. With `--base origin/master` it also refuses a pull request that adds or changes an entry and has no `accepted-risk` label. Only a maintainer can set a label, so no entry reaches `master` without that decision. The check reads the labels at run time, so a re-run of the job after the label is set passes.

**Daily watch.** `.github/workflows/security-watch.yml` runs `scripts/security-watch.mjs` on `master` every day at 05:17 UTC. It runs the registry check and the production gate of each workspace, and it lists the high and critical advisories of the dev trees, which no gate blocks. When `npm audit` gives no usable report (`readAuditReport`), the list says "could not read `npm audit`" and never "none". A failed gate opens one issue with the label `security-watch`, or updates the open one, and the run fails. When every gate passes again, the run closes the issue. Thus a new advisory, a fixed release or an expired entry shows within a day, also when nobody pushes.

**Spawning `npm`.** Both scripts start `npm` through `spawnNpm` of `scripts/accepted-risks.mjs`. On Windows, Node starts `npm.cmd` only through a shell, and a shell with an argument array prints `DEP0190` and splits an argument at its spaces. So on Windows `spawnNpm` gives the shell one string of constant arguments and validated package names; on Linux it uses no shell. `gh` and `node` always run with no shell, so the Markdown body of the watch issue stays one argument.

**The first entry (2026-11-17):** GHSA-fc5q-39xc-vjpf (CVE-2026-112366), ReDoS in `picomatch` 4.0.7 and earlier, with no fixed release. In the server production tree only TypeORM reaches it, through `tinyglobby`, and only for the glob strings of `entities` and `migrations`. `postgres.config.ts` now passes classes (`loadExportedClasses`), so neither the server nor the migration CLI calls the matcher; a probe on the real metadata builder counted 17 calls with the glob strings and 0 with the classes. `postgres.config.spec.ts` asserts that the config holds no string, and that it loads the same classes as the former glob strings. GitHub withdrew the advisory on 2026-11-18, `npm audit` stopped reporting it, and the entry was removed on 2026-11-19 (#1051); the list is empty. The class loading and its spec stay: they keep the matcher off the boot path.

**Third-party run-time downloads on the deploy path:**
- `appleboy/ssh-action` is a composite action. Its `entrypoint.sh` script downloads the `drone-ssh` worker binary from a GitHub release at each run. Then it executes that binary with the VPS SSH key, and with the full set of `envs:` secrets in its environment.

  A 503 answer on that URL fails the job before it connects to the host, with exit code 4. The rollback path has the same dependency
- `.github/actions/preseed-ssh-client` removes that dependency from the four sites, that is `deploy-pool`, the `orphan-resources` job of `deploy`, `rollback` and `rotate-keys`. It restores the binary from the Actions cache. It compares the binary against a pinned sha256 value. Then it installs the binary at `${GITHUB_ACTION_PATH}/drone-ssh-<version>-linux-amd64`, which is the path that `entrypoint.sh` tests before it decides to download.

  The composite action also exports `DRONE_SSH_VERSION`. Thus a future `@v1` release cannot move the action onto a different binary and restore the download silently
- Each SSH job carries its own `actions/checkout`, whose only purpose is to make the local composite action available. `deploy.yml` pins it to `github.event.workflow_run.head_sha` because it is `workflow_run`-triggered, and gives that commit to `deploy-pools.yml` and `deploy-pool.yml` as `ref`; the other three are dispatched or scheduled, so the default ref applies
- Each branch can read a cache that the default branch made. `deploy.yml` runs on most merges. Thus the shared key stays warm for the workflows that run rarely. A cache miss falls back to a download. That is the behavior from before the change, and it is never worse

**SSH host verification:**
- Every SSH session to the VPS verifies the host before authenticating. The four `appleboy/ssh-action` sites pass `fingerprint`. `drone-ssh` compares that value against `ssh.FingerprintSHA256(publicKey)` in `easyssh-proxy`. The `resolve` job of `rollback.yml` and the job of `monitoring-watch.yml` open a raw `ssh` client instead. Each writes a `known_hosts` file from the key line itself, pins `HostKeyAlgorithms` to the algorithm of that line and uses `StrictHostKeyChecking=yes`
- Without it, the client accepts the key of whichever host answers. A runner also starts each run with an empty `known_hosts` file. Thus the first-use trust gap opens again at each run. On the other side of that gap are the deploy key and the secrets that `deploy-pool.yml` forwards through `envs:`
- The single source is the `VPS_HOST_KEY` secret, holding one line in `ssh-keyscan` output format. `preseed-ssh-client` derives the `SHA256:...` fingerprint from it (`ssh-keygen -lf <file> | cut -d ' ' -f2`) and exposes it as an output, so the derivation exists once rather than at four call sites
- **An empty secret, or a secret with more than one key, fails the step.** `drone-ssh` falls back to `ssh.InsecureIgnoreHostKey()` on an empty fingerprint. The `fingerprint` input takes one value. Thus the two cases degrade to an unverified connection silently, instead of a failure
- **The secret must hold the ECDSA key, and that is not a preference.** The host offers three host keys: RSA, ECDSA and ed25519. It gives the key that the client negotiates.

  The `defaultHostKeyAlgos` list of `golang.org/x/crypto` puts `KeyAlgoECDSA256` above `KeyAlgoED25519`. Thus `drone-ssh` gets the ECDSA key. OpenSSH prefers ed25519.

  Thus an ed25519 secret passes a local test and fails each workflow. The error is `ssh: handshake failed: ssh: host key fingerprint mismatch`. That occurred on the first run of this change, in `Deploy` run `31772426056`.

  A key-type guard in the composite action now rejects a secret that is not ECDSA, and it gives that explanation. It does not let the client report the mismatch
- The `resolve` job of `rollback.yml` pins `HostKeyAlgorithms` to the algorithm that the line of the secret names. It does not depend on OpenSSH to reorder its preference to match `known_hosts`. Thus the two clients verify the same key by construction
- The key survives reboots and resizes; a host reinstall changes it and requires the secret to be re-taken from `/etc/ssh/ssh_host_ecdsa_key.pub` read on the host itself

**Deployment concurrency:**
- All VPS-facing workflows (`deploy`, `rebuild`, `rollback`, `rotate-keys`) share `concurrency: deploy-production`. That stops a race condition in which two workflows run `docker compose` on VPS simultaneously
- `deploy`, `rebuild` and `rotate-keys` use `cancel-in-progress: false`, so they queue behind whatever holds the group
- **`rollback` is the exception and uses `cancel-in-progress: true`**, so it preempts instead of queueing. With `false` there too, a wedged deploy also holds the rollback that must undo it, and a rollback dispatched during the outage waits until the outage ends.

  An operator who asks for a rollback asks for the deploy in progress to stop. The cancellation can leave the stack half-recreated. The `scripts/pool.sh up` command of the rollback repairs that state: it starts each service that is missing and replaces each server node whose image or configuration is not the current one

**Run-time bounds on the VPS jobs:**
- Each job that opens an SSH session to the VPS has a `timeout-minutes` value. The script jobs (`deploy-pool.yml`, which `deploy` and `rebuild` call, `rollback` and `rotate-keys`) use 25, and their `appleboy/ssh-action` step sets `command_timeout: 22m`: `scripts/pool.sh` replaces the server nodes one at a time, and each node can take up to 150 s to become healthy. The `resolve` job of `rollback` uses 5, because it reads one file only.

  The image-building jobs have no bound, and that is intentional. A rebuild with no cache legitimately takes much longer.

  The `ci.yml` jobs also have a bound, for the same reason but with much smaller values. Refer to the CI section above
- The bound is job-level on purpose. `appleboy/ssh-action` has its own `timeout` of 30 s for the connection, and its own `command_timeout` of 10 minutes. Neither one ends a session against a host that has stopped to schedule userspace. Thus you cannot depend on the SSH client to bound itself. The runner enforces a job-level limit instead
- 15 minutes is above the worst case of the deploy script. That worst case is two image pulls and then 120 s of health checks. Then the rollback branch pulls two more images and checks for another 120 s. A healthy job takes 24 s to 63 s

**Deployment safety:**
- Every build pushes two tags: `:latest` and `:sha-<7-char-commit-sha>`. A SHA tag is permanent, thus it permits an exact rollback to any past version
- `deploy` job tracks the last successful SHA in `.deployed-sha` on the VPS
- **The host fetch is authenticated.** The VPS clone talks to GitHub over HTTPS and the repository is public, so an unauthenticated fetch is possible. GitHub can answer an anonymous `POST /git-upload-pack` with 401 and `WWW-Authenticate: Basic` while `GET /info/refs` answers 200. Git handles that 401 by asking a credential helper and repeating the POST. A clone with no helper falls back to a prompt, and a deploy has no TTY, so the deploy stops on `fatal: could not read Username for 'https://github.com'` before it touches a container.

  `deploy-pool.yml` and `rollback.yml` each define `git_authed` and `git_authed_retry` in their SSH script. The first adds a credential helper that reads `GH_FETCH_TOKEN` from the environment at the moment git runs it, so the token never reaches the process table. The second wraps it in 3 attempts with a 5 s and then a 10 s pause, which covers a transient network failure but is not what fixes the 401. `GH_FETCH_TOKEN` carries the job's own `GITHUB_TOKEN`; each job that forwards it declares `permissions: contents: read`, so the forwarded token is read-only and expires with the job.
- **The compose file is pinned to the commit that the job deploys.** `git_authed_retry pull --ff-only` refreshes the repository on the host, and that command lands the tip of `master`. The images carry `github.event.workflow_run.head_sha`. Thus two merges that land close together let a deploy pair compose file N+1 with images N.

  For that reason `deploy-pool.yml` follows the pull with `git checkout "${DEPLOY_SHA}" -- docker-compose.yml`. The rollback path already uses the same form for its own target SHA. The file is left checked out at that commit, and the next run's existing `git checkout HEAD -- docker-compose.yml` cleanup restores it before pulling. An unresolvable SHA fails the script before any container is touched. Only the compose file is pinned: the rest of the tree (`scripts/sync-prod-env.sh`, the `monitoring/` bind mounts) still comes from the tip
- Health check polls `docker compose ps` for 120 seconds; exits 0 on first healthy container
- Auto-rollback on health check failure: pulls the previous SHA-tagged image from the registry (not local cache), retags as `:latest`, restarts services, verifies rollback health
- On first deploy (no `.deployed-sha`), failure brings services down gracefully with no rollback attempted

**Production secrets injection (`scripts/sync-prod-env.sh`):**
- Each production credential is a GitHub secret of the environment of its pool, and that is the single source of truth. While the deploy list has one pool, a repository secret serves it too, because GitHub falls back to it; with several pools `deploy-pools.yml` refuses that ([MR-D18](#mr-d18)). The deploy job exports them and runs `scripts/sync-prod-env.sh`. That script writes each one into the VPS file `server/.env`, and it writes `DB_PASSWORD` into the root `.env` file too; for a pool other than the home pool these are `cells/<region>/server/.env` and `cells/<region>/.env` (`scripts/cell.sh env`). It does this before `docker compose pull`. It writes each `$` of a value as `$$`, because Compose interpolates both files and would cut the value at an unescaped `$` (`--self-test`, run in the `Repo – Checks` CI job).

  The env files on disk are a derived artifact. Thus a rebuild of the VPS from nothing restores the credentials. It does not drop the authentication, the database access or the email.
- Managed keys: `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`, `DB_PASSWORD`, `GOOGLE_CLIENT_SECRET`, `FACEBOOK_CLIENT_SECRET`, `VK_CLIENT_SECRET`, `ADMIN_PASSWORD`, `SMTP_FROM`, `SMTP_DKIM_SELECTOR`, `SMTP_DKIM_PRIVATE_KEY`, `TURNSTILE_SITE_KEY/SECRET_KEY`; `MAIL_DOMAIN` (root `.env`) follows the domain of `SMTP_FROM`, and `SMTP_HOST/PORT/USER/PASS` are removed from `server/.env` because compose sets them. Each is written only when its secret is non-empty (a safe no-op otherwise). The config that is not a secret is written too, so no key of the two files is written by hand: the variables of the GitHub environment of the pool (`CLIENT_URL`, `DB_NAME` and `DB_USER` required, the script stops before any write when one is empty; `ADMIN_EMAIL` and the OAuth client IDs optional, an empty one removes its key), the production constants of the script (`REQUEST_LOG_LEVEL`, `DB_LOGGING`, `DB_SLOW_QUERY_THRESHOLD`, `JWT_ALGORITHM=RS256`, `JWT_EXPIRATION`, `JWT_REFRESH_EXPIRATION`) and the image names from the image owner. It removes the keys of `DEFAULT_KEYS`, whose value the server default or compose gives. `JWT_MIN_IAT` (`rotate-keys.yml`), `PROXY_SUBNET` (`pool.sh`), `CORS_ORIGINS` and the `SETTINGS_*` keys of a cell are never touched. `GRAFANA_ADMIN_PASSWORD` is injected separately via compose `${}` substitution (Grafana container env), not this script.
- `DB_PASSWORD` is mirrored into root `.env` and must equal the postgres volume's initialized password. Production email leaves through the `mail` relay of each cell (Postfix, straight to the MX of the recipient over port 25 of the host); the server signs with DKIM for the domain of `SMTP_FROM`.

### GitHub Actions Workflow (`.github/workflows/rotate-keys.yml`)

Manual `workflow_dispatch` workflow for safe, atomic JWT key rotation on the VPS. It needs no new deployment. It rotates the credentials in place and restarts the server container.

```
workflow_dispatch (inputs: invalidate_sessions = boolean, default false; region = text, default the home pool)
       │
       ├── Resolve the pool: the input `region`, else the home pool
       │   a region outside .github/deploy-pools.json fails the run
       │
       ├── Compute JWT_MIN_IAT
       │   if invalidate_sessions=true: JWT_MIN_IAT = current Unix timestamp
       │   if false: JWT_MIN_IAT = "" (existing sessions remain valid)
       │
       └── SSH to VPS (refuses a host of another region)
           1. Backup the server env file of the pool → .env.bak
           2. Build new .env atomically:
              grep -v strips JWT_SECRET/JWT_ALGORITHM/JWT_PRIVATE_KEY/JWT_PUBLIC_KEY/JWT_MIN_IAT
              printf appends JWT_ALGORITHM=RS256, new key pair, optional JWT_MIN_IAT
              written to .env.new first, then mv (atomic, same filesystem)
           3. docker compose restart server
           4. Health check: wget /api/health/ready every 5s (60s timeout)
           5. On success: rm .env.bak, exit 0
           6. On failure: mv .env.bak → .env, restart server, exit 1 (manual review)
```

**Key rotation procedure:**
1. Generate new RSA 2048 key pair locally with `openssl`
2. Update the GitHub secrets of the pool: `JWT_PRIVATE_KEY` (base64 private PEM), `JWT_PUBLIC_KEY` (base64 public PEM)
3. Start the workflow: open Actions, then Rotate JWT Keys, then Run workflow
4. Set `invalidate_sessions=true` to force all users to re-login (sets `JWT_MIN_IAT`)

**Security properties:**
- Atomic `.env` write: temp file + `mv` prevents partial writes corrupting the config
- Auto-rollback: original `.env.bak` restored on health check failure, limiting downtime
- Secrets injected only at rotation time (not every deploy), reducing exposure surface

### GitHub Actions Workflow (`.github/workflows/rollback.yml`)

Manual workflow for rolling back to any previously deployed version when a bad release passes health checks but is discovered to be broken in production.

```
workflow_dispatch (inputs: version = short commit SHA, optional)
       │
       ├── resolve job (GitHub Actions runner)
       │   if version provided: validate format
       │   if version empty: SSH to the home pool, read .prev-deployed-sha
       │   outputs: resolved version
       │
       ├── retag job (GitHub Actions runner)
       │   login to ghcr.io with GITHUB_TOKEN
       │   docker pull :sha-<version>
       │   docker tag + push :sha-<version> → :latest in registry
       │
       └── deploy job (SSH to the VPS of each pool of the deploy list)
           docker compose pull (gets the retagged :latest)
           scripts/pool.sh up (the other services, then a roll of the nodes)
           scripts/pool.sh health
           on success: rotate .deployed-sha → .prev-deployed-sha, write version to .deployed-sha
```

**Usage:**
- **One-click rollback.** Open GitHub Actions, then Rollback, then Run workflow. Leave the version field empty and click Run. Automatically rolls back to the version before the current one (reads `.prev-deployed-sha` from VPS).
- **Specific version rollback:** Enter a 7-char commit SHA in the version field. Find target SHAs with `git log --oneline` or the GitHub commit history. Only SHAs that passed CI on `master` will have `:sha-<value>` tags in the registry.
- **A rollback over a release that removed a controller.** The deploy of that release orphaned its resource, and the sync of the older build does not clear the flag. A super administrator restores the resource in `/admin/resources` after the rollback; until then its allows give nothing. An automatic rollback of a failed deploy needs no restore, because the orphan step did not run.

### GitHub Actions Workflow (`.github/workflows/rebuild.yml`)

Weekly scheduled rebuild to pick up OS security patches without code changes. Rebuilds images with `no-cache` (forcing fresh `apk upgrade`), scans, and deploys.

```
schedule: Sunday 03:00 UTC (+ workflow_dispatch for manual trigger)
       │
       ├── Snapshot current images (rebuild-push job)
       │   docker pull :latest → retag as :pre-rebuild → push
       │   (preserves rollback point before overwriting SHA tags)
       │
       ├── Build & scan images
       │   For server and client:
       │     docker build (no-cache, load: true)
       │     → Trivy scan local image (HIGH/CRITICAL)
       │   If a scan FAILS → scripts/auto-patch-cves.sh (see below), exit 1 (deploy blocked)
       │   After BOTH scans pass:
       │     → push :latest AND :sha-<HEAD-sha> to ghcr.io
       │
       └── Deploy each pool (deploy-pool.yml, as deploy.yml)
           on failure: the pool ran this SHA before → pull :pre-rebuild;
           it ran another one → pull :sha-<prev-sha>; retag :latest → restart
           → verify
```

**Key differences from deploy.yml:** Uses `no-cache` (slow, ~15 min, but guarantees fresh OS packages). It snapshots the current images as `:pre-rebuild` before it pushes. The SHA tag is the same as the tag of the running deployment. Without the snapshot, the old image is lost. Rollback pulls `:pre-rebuild` when the pool ran the rebuilt SHA; a pool on another SHA goes back to its own `:sha-` tag, because `:latest`, and thus `:pre-rebuild`, can hold a build that this pool refused.

**It deploys with the same `deploy-pool.yml` as `deploy.yml`**, so the two paths forward one list of secrets. A managed secret goes into its `envs:` list, its `env:` block and `scripts/sync-prod-env.sh`. A secret that is missing there is not a visible failure, because `sync-prod-env.sh` skips an empty value by design: when the two workflows held a copy of the list each, the four billing secrets were in one copy only until 2026-08-13.

**Auto-patcher (`scripts/auto-patch-cves.sh`):** invoked when a Trivy scan fails. For each affected image, the script extracts the vulnerable Alpine packages. It reads the name, the installed version and the fixed version. Then it tries to upgrade them through a `# CVE_PATCHES_START / # CVE_PATCHES_END` block, which `scripts/patch-dockerfile.py` writes into the Dockerfile. That block uses `apk add --no-cache --upgrade`, and it rewrites the exact-version pins in `/etc/apk/world`, thus a pinned package can move. It tries the **stable** repositories first and falls back to **edge** (main + community) only if stable is insufficient, rebuilding and re-scanning after each pass. On a success it opens a patch PR, or it updates the open one.

A CVE can stay unresolved. One example is a fix that conflicts with a pinned sibling package, such as `nginx-module-*`, which requires an exact `cmd:nginx` version. The script then captures the resolver conflict from `apk add --simulate <pkg>=<fixed>`. It opens a tracking issue with the label `auto-patch-blocked`, or it updates the open one. Either way it exits 1, so the deploy stays blocked until a human acts.

**An automated PR gets no CI run, and the two PR bodies say so.** The auto-patcher and `edge-patch-cleanup.yml` both open their pull request with `GITHUB_TOKEN`. GitHub does not start a workflow run for an event that this token raises. Thus `ci.yml` never runs on those branches, although the two change the Dockerfiles that build the production images.

A personal access token corrects that automatically. It also puts a repository-write token with a long life into a secret. Thus the project rejected that option.

Instead, the body of each PR starts with a necessary first action: close the pull request and open it again. A `reopened` event from a person does start a workflow. `ci.yml` sets no `types:` filter on its `pull_request` trigger, thus the default set applies. That set is `opened`, `synchronize` and `reopened`.

The two paths also rewrite the body of a PR that is already open, with `gh pr edit --body`. The two force-push to a branch with a fixed name. Without the rewrite, a PR that stays open from an earlier run keeps a body with no instruction.

**Base-image digest pinning:** `server/Dockerfile` and `client/Dockerfile` pin every base `FROM` to a `@sha256` digest (`node:24-alpine`, `nginx:1.31-alpine`) for reproducible builds. `.github/dependabot.yml` (docker ecosystem, `/server` + `/client`, weekly) maintains those digests via reviewed PRs; major `node`/`nginx` bumps are ignored. The weekly `no-cache` rebuild still refreshes OS packages within the pinned base.

### GitHub Actions Workflow (`.github/workflows/edge-patch-cleanup.yml`)

Quarterly automated check that removes the Dockerfile `CVE_PATCHES` blocks once the fixes are present in the base image.

```
schedule: 03:00 UTC on 1st of Jan/Apr/Jul/Oct (+ workflow_dispatch)
       │
       ├── Check for CVE_PATCHES_START/END markers in Dockerfiles
       │   if none found → exit early
       │
       ├── Remove marker blocks (sed)
       │   Build both images (no-cache) → Trivy scan
       │
       └── If both scans pass:
           Create branch chore/remove-cve-patches → commit → push → gh pr create
           If scans fail: "patches still needed", exit 0
```

**This path uses no registry credentials.** The job builds the two images with `load: true`, and it does this only so that Trivy can scan them locally. It pushes neither image. Thus the job holds no `packages:` grant, and it makes no `ghcr.io` login. The tags are local names. The base images come from Docker Hub through the `mirror.gcr.io` pull mirror, as in `deploy.yml` and `rebuild.yml` (see the next paragraph).

**Docker Hub pull mirror.** Each image build job sets `buildkitd-config-inline` on `docker/setup-buildx-action` so that BuildKit pulls `docker.io` images through `mirror.gcr.io`. An anonymous Docker Hub pull shares the rate limit of the runner IP with other users, and it failed the Deploy build with `429 Too Many Requests`. The mirror needs no credentials. Each `FROM` line pins its image by digest, thus the mirror cannot change the content. If the mirror does not hold an image, BuildKit pulls it from Docker Hub directly.

**CVE patch lifecycle.** Trivy can block the weekly rebuild or a deploy because of an OS CVE. The affected package goes into a `# CVE_PATCHES_START / # CVE_PATCHES_END` block in the Dockerfile, on the stable channel first and on edge as the fallback. In the weekly rebuild, the auto-patcher writes the block. The Deploy workflow does not call the auto-patcher: after a blocked deploy, a maintainer runs `scripts/patch-dockerfile.py` and opens a PR. Deploy builds from the GitHub Actions layer cache, so its `apk upgrade` layer can be older than the Alpine index; a changed block is a cache miss and reads the current index.

This quarterly workflow removes those blocks and scans again. A clean scan means that the base image now holds the fix. The workflow then makes a cleanup PR.

### GitHub Actions Workflow (`.github/workflows/pages.yml`)

Deploys the documentation site to GitHub Pages at <https://tauinbox.github.io/client-server-starter-app/>. VitePress builds it from the Markdown pages of `docs/`, and the interactive LikeC4 site ([section 8](#section-8), "LikeC4 model") is its section at `/architecture/`.

- **Trigger:** a push to `master` that changes `docs/**`, `architecture/likec4/**`, `server/package.json` (the `docs:build` and `graph:site` scripts), `server/package-lock.json` (the `vitepress` and `likec4` versions) or the workflow file, and `workflow_dispatch`. One `pages` concurrency group; a run in progress is not cancelled.
- **Steps:** `npm ci` in `server/`, then `npm run docs:build -- --base "/$REPO/"`, then `npm run graph:site -- --use-hash-history --base "/$REPO/architecture/"` and a copy of `architecture/site` into `docs/.vitepress/dist/architecture`. `REPO` comes from `github.event.repository.name` through `env:`. Then `actions/configure-pages` and `actions/upload-pages-artifact` of `docs/.vitepress/dist`. These steps are the `build` job.
- **Deploy:** the `deploy` job (`needs: build`) runs `actions/deploy-pages` in the environment `github-pages`. It reads the artifact after the `build` job ends. A deploy step in the job that uploads the artifact can read the artifact list before the upload shows in it. Then the step fails with "Fetching artifact metadata failed".
- **Packages:** VitePress is a dev dependency of `server/`, beside `likec4`. Node resolves no package from `docs/`. Thus `docs/.vitepress/config.mjs` imports each package by its path in `server/node_modules`. A Vite alias points the `vue` imports of the pages at `server/node_modules/vue`.
- **Diagrams:** `vitepress-plugin-mermaid` draws each `mermaid` code block as an SVG diagram in the browser. It accepts `mermaid` 10 or 11. The diagram containers have the class `vp-mermaid`. Mermaid also runs on each element of the class `mermaid` at page load, and it shows a syntax error there until the plugin draws. The labels are SVG text (`htmlLabels: false`), because the page style of a paragraph makes an HTML label taller than its box. The build fails when a page holds a Mermaid code block that is not drawn, or a container of the class `mermaid`.
- **Dead links:** VitePress fails the build on a link to a page that does not exist. The `Repo - Checks` job of `ci.yml` runs `npm run docs:build`, so a pull request finds a dead link before the merge. A link to the LikeC4 section is outside the VitePress router: it carries `target: '_self'`, and `ignoreDeadLinks` names the `/architecture/` prefix only.
- **Hash history:** Pages serves `404.html` with status 404 for a path that has no file. With hash history a deep link such as `#/view/region_ru/` loads `index.html` with status 200.
- **Permissions:** `contents: read`, and `pages: write` and `id-token: write`, which `actions/deploy-pages` needs. The workflow reads no secret. The site shows the same facts as the public repository.
- **Prerequisite:** the repository setting Pages, Source "GitHub Actions". `GITHUB_TOKEN` cannot enable Pages.

---

<a id="section-10"></a>

## 10. Database Patterns

### Transaction Wrapper Utility

The `withTransaction<T>(dataSource, operation)` utility in `server/src/common/utils/with-transaction.util.ts` wraps TypeORM's `dataSource.transaction()` for type-safe transactional operations:

```typescript
await withTransaction(this.dataSource, async (manager) => {
  // All operations use the transactional manager
  await manager.save(entity1);
  await manager.update(Entity2, { id }, { field: value });
  await manager.delete(Entity3, id);
  // Commits on success, rolls back on any thrown error
});
```

**Usage:**
- **User registration** makes the user and assigns the verification token in a single transaction
- **Password reset** updates the password, clears the reset token and does the refresh-token deletion (session invalidation) atomically. The update is keyed on the id and the token hash. When it matches no row, because a concurrent password change or email move cleared the token, the reset answers 422 and the transaction rolls back
- **OAuth sign-up** (`OAuthService.createOAuthUser`, after the country of residence is declared) makes the user and inserts the OAuth account and the default role
- **Token refresh** revokes the old token and makes a new token in one transaction, with the revoke conditional on the row still being unrevoked. The transaction alone does not stop the race. Under READ COMMITTED the two racers read the token as live. Thus the UPDATE identifies the loser, because it reports `affected = 0`. The server answers 401 to the loser, and it rolls the replacement back
- **Ending one session** (`DELETE /auth/sessions/:sessionId`) is one `DELETE` guarded by `EXISTS` on a live row of the session. Under READ COMMITTED the second of two racers waits on the row locks of the first, finds the rows gone and reports `affected = 0`, so it answers 404 and writes no audit row. Ending every other session counts the rows that its delete returns, not a read before it

### Database Indexes

Indexes added to improve query performance and prevent full-table scans. The "Migration" column names the migration of the frozen history that added the index. Since 2026-11-25 those files are gone: the regional baseline (`server/src/migrations/regional/1795600000000-regional-baseline.ts`) and the settings baseline create every index of this table ([MR-D9](#mr-d9)).

| Index | Columns | Type | Migration | Purpose |
|-------|---------|------|-----------|---------|
| `refresh_tokens.token` | `token` | B-tree | `1772100000000-add-indexes` | Fast lookup by hashed token during refresh |
| `refresh_tokens.user_id` | `user_id` | B-tree | `1772100000000-add-indexes` | Find all tokens per user (logout, session pruning) |
| `refresh_tokens.user_id_created_at` | `user_id, created_at DESC` | Partial, `WHERE revoked = false` | `1772100000000-add-indexes` | Efficient `pruneOldestTokens()`. It finds the oldest token that is not revoked, for each user |
| `refresh_tokens.session_id` | `session_id` | Partial, `WHERE revoked = false` | `1784300000000-add-refresh-token-session-id` | The session-liveness read that `JwtStrategy` makes on every authenticated request |

`refresh_tokens.user_agent` (`varchar(512)`, nullable, `1784800000000-add-refresh-token-user-agent`) holds the User-Agent of the device that started the session. It carries no index: the session list reads it through `user_id`, and no query filters on it. `ip_address` (`varchar(45)`), `country_code` (`varchar(2)`) and `city` (`varchar(128)`), all nullable (`1785200000000-add-refresh-token-ip-location`), hold the address of the sign-in or rotation that issued the row and the location `GeoIpService` resolved from it. They carry no index for the same reason.
| `user_roles.role_id` | `role_id` | B-tree | `1772100000000-add-indexes` | FK lookup during permission resolution |
| `role_permissions.role_id` | `role_id` | B-tree | `1772100000000-add-indexes` | FK lookup during permission resolution |
| `role_permissions.permission_id` | `permission_id` | B-tree | `1772100000000-add-indexes` | FK lookup during permission resolution |
| `users.email_verification_token` | `email_verification_token` | Partial, `WHERE NOT NULL` | `1772100000000-add-indexes` | Fast token lookup on `POST /verify-email` |
| `users.password_reset_token` | `password_reset_token` | Partial, `WHERE NOT NULL` | `1772100000000-add-indexes` | Fast token lookup on `POST /reset-password` |
| `users.deleted_at` | `deleted_at` | Partial, `WHERE deleted_at IS NOT NULL` | `1772600000000-add-partial-index-users-deleted-at` | Soft-delete filter on user list |
| `users.email` (trigram) | `email` | GIN `gin_trgm_ops` | `1772700000000-add-trigram-indexes` | Accelerates `ILIKE '%pattern%'` search on email |
| `users.name` (trigram, `idx_users_name_trgm`) | `name` | GIN `gin_trgm_ops` | `1792926122902-replace-user-names-with-name` (replaces the `firstName` and `lastName` indexes of `1772700000000-add-trigram-indexes`) | Accelerates `ILIKE '%pattern%'` search on the name |

---

<a id="section-11"></a>

## 11. Build & Deploy

<a id="section-11-1"></a>

### 11.1 Local Development

**Option 1: Full stack (NestJS server + PostgreSQL)**
```
Terminal 1: cd server && npm run start:dev    (port 3000, watch mode)
Terminal 2: cd client && npm start            (port 4200, proxy to 3000)
```

**Option 2: Mock server (no database required)**
```
Terminal 1: cd mock-server && npm run start:dev   (port 3000, in-memory data, watch mode)
Terminal 2: cd client && npm start                (port 4200, proxy to 3000)
```

<a id="section-11-2"></a>

### 11.2 Production Build
```
Server: cd server && npm run build           → dist/
Client: cd client && npm run build           → dist/client/
        (prebuild auto-runs scripts/version.mjs → generates src/environments/version.ts)
```

<a id="section-11-3"></a>

### 11.3 Database Setup
```
cd server
npm run build
npm run migrations:run      # Apply schema
npm run seed:run            # Seed sample data
```

Each seeder is idempotent. It matches a row by its natural key (`name` or `key`)
and only the missing ones are inserted, so `seed:run` can be re-run against a
seeded database without hitting a unique-constraint error.

**Using `migrations:gen` as a drift check.** Entity metadata is kept faithful to the
production schema (column types + lengths, defaults, UNIQUE constraints, and all FK
constraints. A billing FK uses `@ForeignKey` on the id columns rather than
relations), so `migrations:gen` against a freshly-migrated database is *almost* a no-op.
It cannot be a literal zero-output no-op: TypeORM decorators cannot express the `pg_trgm`
GIN indexes (`idx_users_*_trgm`). Indexes are therefore intentionally migration-managed
(not declared on entities). `user_roles` is the `UserRole` entity with its two keys as
`@ForeignKey` on the id columns, not a `@ManyToMany` join table, so its constraints are in
the metadata like the billing keys. When checking for drift, regenerate against a throwaway
migrated DB and expect **only** the `DROP INDEX` statements of the performance/partial/trigram
indexes. **Each other statement, that is a `CREATE TABLE`, an `ALTER TABLE`, a column change,
or a constraint or FK, shows a true drift between an entity and the schema, to investigate.
Never blind-commit a generated migration; it will propose dropping those baseline indexes.**

<a id="section-11-4"></a>

### 11.4 Docker (Production)

The generated `architecture/docker-graph.md` ([section 8](#section-8), "Docker graph") shows the whole layout: the
nine services (`redis`, `db`, `server`, `mail`, `client`, `prometheus`, `grafana`, `loki`,
`log-collector`), their connections, start
order, volumes, the build stages of each image, the delivery and the development and CI containers.
This section explains the decisions behind it.

**Services:**
- The Docker Hub images (`redis`, `db`, `prometheus`, `grafana`) keep their Docker Hub names. The deployment host configures `registry-mirrors: ["https://mirror.gcr.io"]` in its Docker daemon, so that a Docker Hub rate limit does not fail `docker compose pull`, and a mirror cache miss falls back to Docker Hub. The same `daemon.json` sets `json-file` with `max-size: 10m` and `max-file: 3`, because every container except the server (which logs through `fluentd`) uses the log options of the daemon (`docs/operations/deployment.md`, "Host Docker daemon"). The `Server – Tests & Build` job in `ci.yml` configures the same daemon mirror on the runner in its first step, and then starts `postgres:18-alpine`, `axllent/mailpit:v1.30.0` and two `redis:7.4-alpine` containers (`redis`, and `redis-full` with an 8 MB `maxmemory`) with `docker run`. It uses no `services:` block, because a service container starts before the first step and cannot use the mirror.
- The images of `server` and `client` come from `${SERVER_IMAGE}` and `${CLIENT_IMAGE}`, which the env file of the host sets (`.env.example` and `cells/.env.example` give `ghcr.io/<owner>/nexus-server:latest` and `nexus-client:latest`). `scripts/sync-prod-env.sh` writes secrets only, so these stay a step of the host setup. When they are not set, the default names `nexus-server:latest` and `nexus-client:latest` exist in no registry, and the deploy stops at `docker compose pull`, before it touches a container.
- `db` is postgres:18-alpine, with the external named volume `postgres_data_18`, healthcheck (`pg_isready`)
- `server` has a build with 4 stages: deps (production dependencies), builder (`shared/` and `server/` into `dist`), geoip (downloads the DB-IP Lite database; a failed download leaves it empty and the server shows no session location), then runner. It runs as the `node` user. It exposes no host port, because it declares `expose: ["3000"]` only. Its entrypoint runs the migrations, the administrator seed and the server start. Its healthcheck calls `GET /api/health/ready`.

  There are two endpoints. `/api/health/live` reports that the process runs, and it checks no dependency. `/api/health/ready` pings each of the two data sources, `database` (regional) and `settingsDatabase`, because each has its own pool. It also sends a Redis PING when `REDIS_URL` has a value; a production process does not start without it. It also checks SMTP when `SMTP_HOST` has a value.

  A Redis instance that is configured and unreachable **fails** the readiness check. The PING uses a timeout of 2 s. The throttler storage, the mail queue and the cache invalidation all depend on Redis.

  An SMTP failure degrades to a warning, and it never fails the readiness check.

  The service keeps the SMTP verify result for 5 minutes, behind an in-flight promise guard. Thus the healthcheck cadence of 30 s does not make an authenticated login at each probe. `transporter.verify()` opens a new connection and runs EHLO and AUTH, because the transport has no pool. Thus a recovery appears inside one TTL, and not at the next probe. A verify that does not finish in 3 s counts as a failure (`VERIFY_TIMEOUT_MS`), and the transport has connect and greeting timeouts of 3 s and a socket idle timeout of 10 s. Thus an SMTP host that cannot be reached does not hold the first `/ready` of a new container past the deploy health gate
- `client` has a build with 2 stages: Angular, then nginx:1.31-alpine. It runs as the `nginx` user. Its access log uses the `nexus_redacted` format (path without the query string, no `Referer`), because mailed links carry a one-time token in the query; `npm run check:nginx-log` enforces it in CI. The security headers, HSTS included, are set one time at `server` level with `add_header_inherit merge`; `npm run check:nginx-headers` enforces them on each block. It serves on port 8080. The host binding is `127.0.0.1:4200`, thus only the host can reach it. Caddy routes to it through the Docker DNS name `client:8080`.

  The image holds a reverse proxy, that is `upstream backend { server server:3000; }`. That proxy routes a `/api/` request to the server. The CSP `connect-src` names each allowed host; `npm run check:nginx-headers` refuses a bare scheme (such as `wss:`) or `*` there. The healthcheck runs `wget http://localhost:8080`.

  The service uses `depends_on` on the server with `service_started`, and not with `service_healthy`. The static SPA serves the pages whatever the health of the backend. Thus a backend outage gives API errors and not an empty frontend

**Postgres major upgrades.** A new Postgres major version cannot read a data directory that an older version wrote. Thus a major upgrade is never an in-place change of the tag.

The gated procedure has four steps. It dumps the live cluster with the client of the *target* version. It restores the dump into a NEW volume. It verifies that the row counts are equal, before the app starts. Then the image tag and the volume reference change together. The 16 to 18 upgrade used this procedure on 2026-06-01 and created `postgres_data_18`. Its one-off script was removed on 2026-11-18: it held the names of the PG16 stack and of the volume that is now live. `git log --all -- scripts/pg-upgrade-16-to-18.sh` finds it. `scripts/cell.sh backup` and `restore` already do the dump, the new volume and the row-count check for one cell.

The volume is `external`, thus Compose never recreates it and never clears it. The volume of the previous major version stays as an immediate rollback, until a person confirms the upgrade. Minor/patch upgrades within a major are safe in place. The `db` service intentionally exposes no host port.

**Client networking:** The server is reachable only inside the Docker networks (`http://server:3000`), not from a host port. The reverse proxy of the host joins the external `proxy` network and routes `/api/*` straight to the server and `/nexus/*` to the client (`client:8080`). Thus in production an API request does not pass through the nginx of the client; its `upstream backend` serves `/api/` only when the client port is opened directly, for example on `127.0.0.1:4200`.

**Client build flag:** `--base-href /nexus/`. Each absolute URL in the app must start with `/`. Without that, nginx resolves the URL against the base href.

**Server entrypoint** (`docker-entrypoint.sh`):
```
1. node run-boot-steps.js  → apply pending regional migrations, then the settings migrations on the home pool only (a pool with SETTINGS_PRIMARY_URL creates or completes its settings replica and runs the expand DDL of the settings migrations there instead), refuse a settings schema older than the build, run the contract DDL on the replica, publish the settings on the home pool if SETTINGS_REPLICATION_PASSWORD set, then create the admin user if ADMIN_EMAIL/ADMIN_PASSWORD set
2. exec node main          → start NestJS server
```

**Deploy workflow** (`.github/workflows/deploy.yml`): it starts on `workflow_dispatch`, or on `workflow_run` when the `CI` workflow of a push to `master` in this repository succeeds. It builds both images, scans each with Trivy before any push, pushes `sha-<hash>` and `latest` to `ghcr.io/<owner>/nexus-{server,client}`, then deploys each pool of `.github/deploy-pools.json` over SSH (`deploy-pool.yml`, the home pool first, [MR-D18](#mr-d18) of 12.8.2): compose file pinned to the built commit, the region of the host checked, `sync-prod-env.sh`, `docker compose pull`, `scripts/pool.sh up` and `health`, and a rollback to the commit in `.deployed-sha` when the loop fails. `architecture/docker-graph.md` has the generated outline of the SSH script.

<a id="section-12"></a>

## 12. Data residency: regional cells (design, 2026-11-13)

Status: **design. The split is not done.** The system becomes ready for it; a later decision
starts a Russian cell.

Built (2026-11-15): the identity of a cell (12.3). `DATA_REGIONS` in
`shared/src/constants/data-region.constants.ts`; `DATA_REGION` (required) and `PEER_REGIONS`
(JSON, default `{}`) validated in `config-validation.schema.ts`; the issuer `nexus-api@<region>`
in `jwt-module-options.factory.ts`; `GET /api/v1/config/region` in `core/region-registry/`
(`RegionConfigController`, with `RegionService` of `core/region/`); the mock is an `intl` cell with no peers until a test
sets them through `POST /__control/region-peers`. The deploy
of this change refuses each JWT with the old issuer once; a session survives, because the refresh
token is opaque and the client refreshes on the refusal.

Built (2026-11-15): the declared residence at registration (12.4). `COUNTRY_CODES`,
`isCountryCode` and `regionForCountry` in `data-region.constants.ts`; `users.residence_country`
(`varchar(2)`, nullable; in `UserResponse`);
`RegisterDto.residenceCountry` (required); `RegionService.assertServesCountry`, which
`AuthService.register` calls before any other check; the mock mirrors it in
`mock-server/src/helpers/region.helpers.ts`. The register form has a country select. Three
decisions differ from the text of 12.4: (a) the 409 carries no peer URL, because the error envelope
is closed; the client takes the URL from `GET /config/region`, the one list of peers that a cell
trusts, and makes a link only of an `https` URL. (b) The preset comes from the region of the
browser language (`de-AT` gives `AT`) and not from the IP country; a language with no region
presets nothing. (c) An existing user, and a user that an administrator creates, keeps NULL until
the prompt at the next sign-in; no backfill invents a country.

Built (2026-11-15): the OAuth interstitial (12.4). The callback of an identity that no
account holds creates nothing: the provider profile waits in the signed `oauth_signup` cookie
(10 minutes, single use), the exchange answers `{ residenceRequired: true }`, and the callback page
asks the country (`nxs-oauth-residence`). `POST /auth/oauth/signup` checks the region of the
country first, as the registration does, and a refused country creates nothing and spends nothing;
then `OAuthService.createOAuthUser` creates the account with `residence_country` and the route
signs it in. The mock does the same (`POST /__control/oauth-signup` stands in for the provider
round trip). Flow and refusals: [section 2.4](#section-2-4), "A provider identity that no account holds".

Built (2026-11-16): the prompt for an account with no country (12.4).
`UserResponse.residenceCountry` (`CountryCode | null`) tells the client. `ensureAuthenticated`, the
step of every client guard of a signed-in page, sends such a session to `/residence?returnUrl=...`
before the guard answers (`residenceRedirect`); the page itself, the pages with no guard (legal,
mailed links, the OAuth callback) and sign-out stay open. Staff is not sent there:
`AuthStore.mustDeclareResidence` is false for an account whose ability grants one of
`ADMIN_PANEL_CHECKS` (`features/auth/casl/admin-panel-checks.ts`, the same list that
`canAccessAdminPanel` reads), because an administrator works in every region whatever the country
of the administrator (decision of 2026-11-18, [section 12.6](#section-12-6)). Such an account keeps no country. `POST /auth/profile/residence`
(`ResidenceDeclarationDto`, signed in, no `@Authorize`, so a role with no profile grant can answer)
checks the region first, as the registration does, then writes the column if it is still empty:
`UsersService.declareResidence` keys the UPDATE on the value its caller read (`IS NULL` here), so
of two concurrent declarations one wins and the other gets 409
`errors.auth.residenceAlreadyDeclared`. The write and its `USER_UPDATE` audit row
(`{ changedFields: ['residenceCountry'], source: 'self' }`) are one transaction.

The owner changes a declared country with `PATCH /auth/profile/residence` (`ChangeResidenceDto`)
from `ResidenceCardComponent` on `/profile`. The design puts security first (decided 2026-11-16):
a first declaration grants nothing (only countries of this region are accepted), so it needs no
proof and existing users get no friction; a change replaces a legal record, so it is an edit of the
own profile (`@Authorize(['update', 'Profile'])`, the two-factor enrolment gate kept) with a
mandatory step-up (operation `residence_change`: password, code, or a provider proof bound to that
operation, with the shared step-up budget). The region is checked before the step-up, so a refused
country spends no factor. The write is keyed on the country that the step-up read: a concurrent
change gets 409 `errors.auth.residenceConflict`. The owner gets a notice with both countries, the
time and the IP address, as for a password change. The same country writes, sends and audits
nothing. Thus a stolen access token can at most declare a wrong country of this region for an
account that had none, and the owner corrects it with a factor that the token does not carry. A
change to another region stays refused until the move between cells (12.6) exists. No
administrator route sets or changes the country.

Decisions (decided 2026-11-16): only the client gates, because the server routes do not refuse an
account with no country (an API caller can skip the prompt; the declaration is a statement of the
user in either case); after a refused country the account stays on the page to choose another
country or to sign out, because no move between cells exists yet. A browser that persisted a user
before the field reads `undefined`, not `null`, and is not gated until the refresh at bootstrap
replaces the user.

Built (2026-11-16): the billing country from the residence (12.4). `billingGeo`
(`shared/src/utils/billing-rules.ts`) gives the country and the currency of
`users.residence_country`, and falls back to `geoFromLocale` only for an account with no country.
`BillingUserService` and the mock (`ensureCustomer`) use it when they create the customer and when
they report the region of a user with no customer. Decisions (decided 2026-11-16): the stored
`billing_customers.country` is not synchronised when the residence changes, and no migration
rewrites old rows, because production has no real user yet and a change inside one cell never
changes the default provider (every country that a cell accepts maps to the provider of that cell).
The legal jurisdiction of a signed-in user still follows the effective provider, so it follows the
residence in the automatic region and the provider of the payment after a manual override.

Built (2026-11-16): the egress list and its boot check (12.5). Since 2026-11-26 the
`integrations` and `smtpProviderRegions` of each entry of `REGIONS` in `data-region.constants.ts`
(before: the maps `REGION_INTEGRATIONS` and `SMTP_PROVIDER_REGIONS`); `config-validation.schema.ts`
(`refuseEgressOutsideRegion`) maps each integration to the env keys that switch it on
(`INTEGRATION_ENV_KEYS`, typed over every integration) and aborts the boot when any one of them
is set in a region outside the list; one message names every refused integration. Any one key
counts, not the pair that makes a provider usable, so a stray key refuses the boot too. SMTP has
no fixed region: the operator declares the region of the provider in `SMTP_REGION`, which is
required when `SMTP_HOST` is set. Decisions (2026-11-16): Google and Facebook OAuth do not
run in `ru`; a `ru` cell accepts only an SMTP provider in Russia (152-FZ Art. 18 p. 5). Since
2026-12-02 an `intl` cell accepts only a provider in `intl` (principle of 2026-11-18: the
application does not depend on the reachability of the Russian zone). Each cell sends through the
`mail` relay of its own compose project, so `docker-compose.yml` sets `SMTP_REGION` to the region
of the cell. The mock reads none of these variables.

Built (2026-11-16): the static links to the peers on the sign-in page (12.4).
`RegionConfigService.peerLinks()` gives each peer of `GET /config/region` in the order of
`DATA_REGIONS`, and only an `https` URL, the same rule as the peer link after a refused
registration. `LoginComponent` shows the line "Account in another region?" with one link for each
peer under the register line, and shows nothing when the cell has no peers or the config does not
load. The links are static: sign-in sends no request to another cell, and an email that this cell
does not hold gets the usual `errors.auth.invalidCredentials`. The mock keeps the peers in its
state (`regionPeers`, empty after each reset); `POST /__control/region-peers` replaces them and
refuses what the boot check of the server refuses (an unknown region, the own region, a URL that
is not `https`). A peer also changes the residence refusal of the mock from
`residenceRegionNotServed` to `residenceOtherRegion`, as on the server.

Removed (2026-11-29): `PEER_REGIONS`, the peer links of the sign-in page and of a refused
declaration, `peers` of `GET /config/region` and `POST /__control/region-peers`. The region choice
of the sign-in and the routing of a registration by the registry replace the links, and the
registry decides between the two refusal keys ([MR-D12](#mr-d12)).

Built (2026-11-16): two cells on one host and the move (12.6a), with no second cell in
production. One `docker-compose.yml` runs each cell; the variable `CELL` derives every name, and the
intl cell runs with `CELL` unset and keeps its names. `scripts/cell.sh` runs, backs up and restores
one cell. The operator runbook is in `docs/operations/data-regions.md`. Proven on a local Docker host
on 2026-11-16: an intl and a ru cell ran side by side (each answered its own region, the ru server
could not resolve an intl container, each proxy alias resolved to one address); a ru backup taken
with the writes stopped was restored after the cell and all of its volumes were removed, the 26 row
counts matched, and the restored user and upload were present; and a deploy from the compose file of
`master` to this one recreated only `server`, `client` and `grafana`, which stayed on
`shared-network` under their bare names. Not proven: a restore on a separate host (the first move is
that test).

The restore ends the sessions of the dump (2026-11-20). A revoked session is a deleted refresh row,
so a dump taken before the revoke brings it back. After the row-count check, `cmd_restore` deletes
every `refresh_tokens` row and clears the pending password-reset and email-change links of `users`
in one statement (`scripts/restore-end-sessions.sql`; the server e2e
`cell-restore-end-sessions.e2e-spec.ts` runs the same file on copies of the two tables in a schema
of its own), then writes `JWT_MIN_IAT=<restore time>` into the server env file of the cell.
The delete is the durable part: `rotate-keys.yml` removes `JWT_MIN_IAT` when `invalidate_sessions`
is false. `JWT_MIN_IAT` refuses the purpose tokens minted before the restore, whose single-use
ledger was in the old Redis. Every user signs in again after a move or a recovery. Spent recovery
codes come back, and the script cannot know which ones were spent; the runbook warns. Drill on a
local Docker host: sign in, back up, sign out; a restore with the previous script answered the
refresh with the revoked cookie with 200; a restore with this script answered 401
`errors.auth.invalidRefreshToken`, the access token of the backup answered 401
`errors.auth.tokenInvalidatedRotation`, and a new sign-in and its refresh answered 200.

Decisions (2026-11-16): (a) no ru cell on the production host until its RAM grows:
the host has 961 MB and the memory limits of the intl cell alone add up to about 1.4 GB. (b) The
intl cell keeps the project name `nexus` and not `nexus-intl`: the volumes `nexus_mail_spool`,
`nexus_grafana_data` and `nexus_prometheus_data` carry the project name, so a rename starts empty
volumes, and `--remove-orphans` does not remove the containers of the old project, which keep port
4200. Two decisions follow from probes: each cell has its own proxy network, and the proxy routes by
the aliases only, because Compose registers the bare service name on every network of a service and
a container on two networks resolves a name that both hold to one of them (the first network in a
probe, which Docker does not guarantee); and `scripts/cell.sh` checks the env file, because
`COMPOSE_PROJECT_NAME` in an env file overrides the `name:` of the compose file and an env file with
a wrong `CELL` composes another cell.
Not built: the second cell and the user move (12.6).

<a id="section-12-1"></a>

### 12.1 Requirement

152-FZ Art. 18 p. 5 does not allow the recording and the storage of the personal data of Russian
citizens, collected through the Internet, in a database outside Russia. Personal data here is the
email and the names of the user, the IP address and the user agent of each session and audit row,
the billing customer and the invoices. The production host today is outside Russia.

<a id="section-12-2"></a>

### 12.2 Decision: one cell for each jurisdiction, never one application with two databases

**Partly replaced on 2026-11-18 ([section 12.6](#section-12-6), invariants of 12.8).** Still valid: no process reads
the personal data of another region, and the `ru` region keeps every read and write of its
personal data in Russia ([MR-01](#mr-01), [MR-05](#mr-05)). Replaced: "one full deployment per jurisdiction" and
"cells share nothing" become one application with one settings database that holds no personal
data ([MR-03](#mr-03)), a settings replica in each region ([MR-04](#mr-04)) and one public staff token key ([MR-13](#mr-13));
no secret is shared ([MR-14](#mr-14)). Where this section and 12.8 differ, 12.8 wins.

A **cell** is a full deployment in one jurisdiction: the server, PostgreSQL, Redis, the mail
queue, the logs, the metrics and the backups. Each cell runs the same build. A cell holds only the
users of its region.

Rejected: one application that connects to a Russian database and a foreign database. The
application then reads Russian personal data on a host outside Russia. Art. 18 p. 5 does not allow
the "извлечение" of that data with a database outside Russia, and a transfer to a foreign person
needs a separate prior notice to Roskomnadzor, which the authority can restrict or prohibit
(152-FZ Art. 12 p. 3 and p. 7, read 2026-11-13). The definition of a cross-border transfer
(Art. 3 point 11) does not name remote access to a server abroad, so the design does not depend on
that reading: the `ru` cell keeps every read and write in Russia.
It also puts both data sets behind one process, so one defect leaks both. Rejected also: a global
user directory (email to cell). It is a database of Russian emails outside Russia.

Cells share nothing at run time: no database, no Redis, no queue, no log or metric store with
personal data, no JWT key. A cell can fail, be restored or be moved without the other.

<a id="section-12-3"></a>

### 12.3 Identity of a cell

Built state. `PEER_REGIONS` was removed on 2026-11-29: the region constants of the code
hold the API host of each region ([MR-12](#mr-12), [MR-D11](#mr-d11)), and the settings registry holds whether a region
takes new accounts ([MR-D12](#mr-d12)).

- `DATA_REGION` (env, required, validated at boot) names the region of the cell. The values are
  a closed list `DATA_REGIONS` in `shared/src/constants` (`intl`, `ru`), so a third region is one
  entry. Today production is `intl`.
- The JWT issuer carries the region (`nexus-api@<region>`), and each cell has its own keys. A token
  of one cell is refused by another cell for two independent reasons.
- Cookies stay host-only (no `domain` attribute today), thus a cell never reads the cookie of
  another cell.
- `GET /api/v1/config/region` answers `{ region, publicRegions }` for the client. One client
  build serves every cell. `publicRegions` comes from the settings registry ([MR-D12](#mr-d12) of 12.8).

<a id="section-12-4"></a>

### 12.4 The region of a user

- The user declares the country of residence at registration (a select, preset from the region of
  the browser language). The server stores it on the user (`users.residence_country`, ISO 3166-1
  alpha-2) and maps it to a region (`regionForCountry`, shared). Citizenship cannot be verified;
  a declaration is the auditable record.
- A registration whose region is not the region of the cell is refused with 409:
  `errors.auth.residenceOtherRegion` while the registry lists that region as public,
  `errors.auth.residenceRegionNotServed` while it does not (`RegionRegistryService.assertServesCountry`,
  [MR-D12](#mr-d12)). The page shows the text of the key and no link. This also implements "no Russian
  sign-up until a Russian pool opens". The mock answers the same two keys from its
  `regionRegistry` state.
- The client sends a registration to the API host of the region of the declared country while
  `publicRegions` lists that region (`RegionConfigService.registrationRegion`); the pool of
  that region accepts its own countries. Else, and when the read of `GET /config/region` fails,
  the registration goes to the home pool, which answers one of the two keys above. The country
  form of an OAuth signup reads the region the same way; when it is not the region of the round
  trip, the callback page starts the provider round trip again on the API host of that region,
  because the `oauth_signup` cookie is host-only. The OAuth intent carries the provider and the
  declared country across that restart, and the second form shows the country already.
- An OAuth first sign-in creates no account until the user declares the country on an interstitial
  page; the provider profile is held in the short-lived OAuth state only.
- The billing country comes from the declared residence, not from the locale
  (`billingGeo` in `shared/src/utils/billing-rules.ts`; the locale stays only for
  an account with no country). Thus the provider follows the
  data region: a `ru` cell uses YooKassa, an `intl` cell uses Paddle.
- Sign-in has no cross-cell lookup. An unknown email answers the usual enumeration-safe
  `errors.auth.invalidCredentials`; the region choice below takes the place of the static links
  to the peers, which were removed with `PEER_REGIONS` on 2026-11-29.
- The region choice (built 2026-11-29): a flow with no session that names an account
  (the sign-in, the resend of the verification mail, the OAuth sign-in and the forgot-password
  request) goes to the pool of the region that `/login` or `/forgot-password` shows as chosen. The
  choice shows only while the registry has more than one public region, read from the home API.
  The preset is the region that this browser chose last (`sign_in_region` in `localStorage`; a
  registration writes the region of the new account), else the region of the country of the
  browser languages, else the home region; each counts only while it is public. The choice sets
  the region of the sign-in (`AuthStore.setSignInRegion`), so `regionInterceptor` sends the calls
  of the page to the host of that region. The submit and provider buttons stay disabled while the
  registry loads, so no request goes home before the preset. With one public region, as in
  production today, nothing shows and every flow goes home.
- Existing users keep `residence_country` NULL (no Russian user existed in production on
  2026-11-13, and a backfill cannot know the country); a user with no value is asked once at the
  next sign-in, before any other page. Staff (an account that can open the
  admin panel) is not asked. An administrator creates a user
  with no country too, and no administrator route sets or changes it.

<a id="section-12-5"></a>

### 12.5 What leaves a cell (egress)

Each region lists the integrations that receive personal data and may run there, in shared code
(the `integrations` of its entry of `REGIONS`; `integrationRegions` gives the regions of one
integration). The config validation refuses to start a cell whose env enables an integration that
its region does not list:

| Integration | Personal data sent | `intl` | `ru` |
|------|------|------|------|
| Paddle | email, name, country | yes | no |
| YooKassa | email (receipt) | no | yes |
| Cloudflare Turnstile | IP address | yes | no (a captcha provider in Russia, or no captcha) |
| SMTP provider (`SMTP_REGION`) | email | the `mail` relay of the pool, or another provider in `intl` | a provider in Russia |
| Google, Facebook OAuth | the user starts it | yes | no (decided 2026-11-16) |
| VK OAuth | the user starts it | yes | yes |
| Pwned Passwords | a 5-character hash prefix, not personal data | yes | yes (not in the list) |

The captcha is a provider interface, so a cell selects one by env (done 2026-11-16): `CAPTCHA_PROVIDER`
takes a value of `CAPTCHA_PROVIDERS` or is empty (no captcha), `CaptchaService` holds the one
`CaptchaVerifier` it selects, and the config validation requires the keys of the selected provider
and refuses the keys of any other, so half a key pair cannot switch the captcha off silently. Each
provider is also an entry of `REGION_INTEGRATIONS` and of the `integrations` of each region where
it may run. A `ru` cell has no captcha until a provider in
Russia is added; it is protected by the rate limiter only.

<a id="section-12-6"></a>

### 12.6 Operation

- Each cell has its own `docker-compose.yml` values, secrets, backups and Grafana. A dashboard
  across cells may read only metrics with no personal data label.
  `server/test/metric-labels-no-personal-data.e2e-spec.ts` refuses a label name that is a personal
  identifier (user, id, email, ip, session, customer, account and similar words) and a label value
  that is an email, an IPv4 address or a UUID, after requests that put such values in a path.
- **One application over regional node pools (decided 2026-11-18; replaces "each cell has its
  own administrators, no admin view aggregates users of two cells" and the one-deployment-per-cell
  layout of [section 12.6a](#section-12-6a)).** One build, one deploy, one address for users, one settings database
  with no personal data, and for each region its own personal-data database and node pool. The
  rules of this design are the invariants of [section 12.8](#section-12-8), and only that section states them;
  this paragraph and the code cite
  them by ID. Stage 1 (decided 2026-11-19) does the split in the code only: production keeps one
  `intl` pool and one Postgres on the current host, and CI proves the code on a topology built from
  `DATA_REGIONS`. The pool in Russia opens later, by a separate decision; until then a Russian
  registration is refused as today.
- A move of one user between cells is an export of the records of that user as one JSON bundle
  and an import in the other cell. The ids are UUIDs, thus an import cannot collide. The same
  export answers the access right of the subject (152-FZ Art. 14). It is designed now and built
  when the first move is needed.

<a id="section-12-6a"></a>

### 12.6a Two cells on one host first, a fast move later (decided 2026-11-13)

Built state, replaced as a plan on 2026-11-18: the next region is a pool of the one application
([section 12.6](#section-12-6), stage 1), not a second cell. `scripts/cell.sh` stays the backup, restore
and move tool of one regional database.

At the start both cells run on one server. Each cell is still a separate deployment, so a move is a
copy of one cell and a DNS change, not a split of shared parts:

- One Docker Compose project for each cell (`nexus` for intl, which keeps its name from before
  cells; `nexus-ru`), with its own network, its
  own PostgreSQL and Redis containers, named volumes with the region in the name (the intl cell
  keeps its existing volume names), its own env file
  and secrets, and its own `DATA_REGION`. No container, volume, network or secret is shared. Only
  the reverse proxy of the host is shared, and it routes by domain (one domain for each cell) to
  the region aliases of the cell, on the proxy network of that cell.
- Nothing in a cell names the host: no absolute host path, no host IP in the config; each value
  comes from the env file of the cell.
- Each cell has a backup and a restore script that work on that cell only (`pg_dump` of its
  database and the files of its volumes), and the restore is tested on a fresh host. Each deploy
  installs the daily backup job of the cell (`scripts/cell.sh backup-schedule`): it keeps the newest
  7 backups on the host and alerts on a failed run, and a store outside the host, in the country of
  the cell, pulls each backup.
- The move runbook: stop the writes of the cell, dump, restore on the new host, start the cell,
  check row counts before traffic, switch DNS, keep the old volumes until the check passes. It is
  the procedure of the PostgreSQL major upgrade of this project, applied to one cell.
- **Legal limit.** While the shared host is outside Russia, the `ru` cell may run for preparation
  and tests, with no real Russian user: 152-FZ Art. 18 p. 5 is met only when the `ru` cell runs in
  Russia.

<a id="section-12-7"></a>

### 12.7 Readiness now, with no second cell

`DATA_REGION`, the region in the JWT issuer, the region config route, the declared
residence and its registration check, the egress list with its boot check, the captcha provider
interface, the billing country from the residence, the region choice of the sign-in page, and the
compose layout, the backup, the restore and the move of one cell (12.6a).
Production runs as `intl` with only the home region public,
so a Russian registration is refused until the `ru` region is opened.

<a id="section-12-8"></a>

### 12.8 Invariants of the multi-region design

Each rule of the design of [section 12.6](#section-12-6) has an ID. Code comments and docs cite a rule by its ID and do
not restate it.

**Terms.**
- *Region*: one entry of `DATA_REGIONS`. *Pool*: the server nodes, the personal-data database,
  Redis and the logs of one region, in its country.
- *Home region*: the region whose pool holds the settings primary (`intl`).
- *Settings*: roles, permissions, resources, actions, flag definitions (not `user` rules), plans,
  products, the public status of each region, staff accounts.
- *Staff account*: an account in the settings database with a pseudonymous login, for each person
  who needs a permission above the `user` ceiling (the operator, administrators, support).
- *Regional account*: an account in the personal-data database of one region.
- *Admin session*: a short session of one staff account in one pool, opened by the passkey that
  the staff member registered in that region.

<a id="section-12-8-1"></a>

#### 12.8.1 Invariants

| ID | Invariant |
|----|-----------|
| <a id="mr-01"></a>MR-01 | The personal data of a region (database, backups, Redis, uploads, logs, traces, mail queues, error reports) is stored and processed only in the country of that region. |
| <a id="mr-02"></a>MR-02 | The traffic of a region is decrypted only in its country, and no CDN terminates API traffic. |
| <a id="mr-03"></a>MR-03 | The settings database holds no personal data; no audit row is written there. |
| <a id="mr-04"></a>MR-04 | The settings reach a region only through a logical publication of the settings tables, over TLS, with a read-only role. No physical replica of a cluster that holds personal data. |
| <a id="mr-05"></a>MR-05 | No server reads or writes the personal-data database of another region, and no server calls the pool of another region for a user request. |
| <a id="mr-06"></a>MR-06 | No staff credential secret (password hash, TOTP secret, its key) leaves the home pool. |
| <a id="mr-10"></a>MR-10 | A region treats the settings as untrusted for access: no settings edit gives a regional account a permission above the `user` ceiling or a role with `isSuper`. |
| <a id="mr-11"></a>MR-11 | An elevated permission works in a region only for a staff account with an admin session of that region and the clearances that the region requires. |
| <a id="mr-12"></a>MR-12 | The identity of a region (countries, integrations, admin requirements, API host) is code; the settings hold only its public status. |
| <a id="mr-13"></a>MR-13 | Tokens: a user token is signed by its region and refused elsewhere; a staff token is signed only by the home pool and carries the audience of one region; a staff token alone opens only the admin session start. |
| <a id="mr-14"></a>MR-14 | No secret is shared between regions: JWT keys, `MFA_ENCRYPTION_KEY`, provider keys, database roles, break-glass credentials. |
| <a id="mr-15"></a>MR-15 | A WebAuthn ceremony of a region is bound to that region and to the SPA origin. |
| <a id="mr-16"></a>MR-16 | A request other than GET or HEAD to an API host that is not the SPA origin (every non-home host, and the home host after it leaves the SPA origin, [MR-32](#mr-32)) is accepted only with the SPA origin; a GET or HEAD route changes no state, except the OAuth start and callback, which the signed single-use state cookie protects. A request with no `Origin` and no cookie is not a browser session and passes, so a provider webhook reaches the pool of its region; a cookie with no `Origin` is refused. Reason (research of 2026-11-27): the Fetch standard appends `Origin` to every request other than GET or HEAD (HTTP-network-or-cache fetch, step 12, and "append a request `Origin` header"), with the value `null` in some cases, but Firefox 1 to 69 and Edge 12 to 78 sent none on a POST (MDN browser-compat-data, `http.headers.Origin`). The browser support list of the client already excludes them, but the guard does not rely on it. Rejected: a refusal of every request with no `Origin` and a list of webhook routes (a forgotten route loses the webhooks of a provider, and a client that is not a browser sets any `Origin` it likes, so the list adds no protection). |
| <a id="mr-17"></a>MR-17 | Each entry point from outside the SPA that opens a flow with no session (mailed link, OAuth) carries its region, and the SPA accepts only a region of the code. A payment return opens a signed-in page and uses the region of the session. |
| <a id="mr-20"></a>MR-20 | A settings change takes effect in every region through the settings change log, the home region included; no write path can skip the log. |
| <a id="mr-21"></a>MR-21 | A region keeps serving its users when the settings primary or another region is down. |
| <a id="mr-22"></a>MR-22 | Settings are written only on the home pool: migrations, resource sync, admin edits. A pool refuses to start on a settings schema older than its build. |
| <a id="mr-23"></a>MR-23 | The number of regions has no limit, and no code step assumes a count. |
| <a id="mr-24"></a>MR-24 | A pool scales out: any number of identical nodes behind the load balancer of its region, with no sticky sessions. A node keeps no state that another node needs; shared state is in the regional Postgres or Redis. A feature that stores files stores them in object storage in the country of the region, never on the disk of a node. |
| <a id="mr-25"></a>MR-25 | A scheduled or boot job that writes shared data runs once per pool, with one code path with or without Redis. A boot step that a node needs before it serves (the migrations and the admin seed of the image entrypoint, the resource sync) waits for the step of another node and does not skip it. |
| <a id="mr-26"></a>MR-26 | The infrastructure of a pool carries many nodes: the load balancer does not buffer the SSE stream and keeps it open longer than the heartbeat, the database connections of all nodes fit the Postgres limit, Postgres and Redis of the pool have a replica and a failover inside the country, and the monitoring of the pool scrapes each node as its own target and alerts when a node is lost, and the logs of every node go to one log store of the pool, in its country ([MR-01](#mr-01)). |
| <a id="mr-27"></a>MR-27 | During a rolling deploy two builds share the Redis and the databases of a pool, so each format that one build writes and another build reads changes by expand then contract, as the schema does ([MR-22](#mr-22)). A queue job and the stored payload of a webhook delivery carry a format number, and a node that does not know the number leaves the job or the row for a newer node and spends no attempt. A cache entry of a new shape takes a new key. The key of a single-use ledger, a failed-attempt counter or a rate limit keeps its name while two builds run. |
| <a id="mr-33"></a>MR-33 | No other service shares the origin of the SPA or of an API host. |
| <a id="mr-30"></a>MR-30 | With one region the application works as today, and the existing e2e suites pass unchanged. Stage 1 adds no infrastructure. |
| <a id="mr-31"></a>MR-31 | The two data sources use two database roles, each limited to its own schema, in production and in every test setup. |
| <a id="mr-32"></a>MR-32 | The SPA is delivered by a host that only CI deploys and that no pool controls, before a second region opens; that host is also the one availability dependency of every region, so it has a CDN in front. |

<a id="section-12-8-2"></a>

#### 12.8.2 Decisions

| ID | Decision |
|----|----------|
| <a id="mr-d1"></a>MR-D1 | The single-use ledger and the failed-attempt counters fail closed: a write that Redis refuses or cannot take refuses the claim or bars the subject (one `catch` covers both cases). The throttler storage logs, keeps a block that Redis still holds (a read is not refused) and counts the hit in a `MemoryThrottlerStorage` of the instance (an unreachable Redis gets one retry, `maxRetriesPerRequest: 1`: the default of 20 kept each request waiting about 74 s with ioredis 6, executed 2026-12-04): a throw there answered every throttled route with an internal error (executed 2026-11-19), and no limit would hand whoever filled Redis an unthrottled API. A blocked call records no hit and a key keeps the newest `limit + 1` hits, so a blocked caller cannot fill Redis; the hit is one `#!lua` script, which Redis refuses whole above `maxmemory` (executed 2026-11-19: without the shebang a first `ZREMRANGEBYSCORE` let the later writes through). A job schedule that cannot be written at boot is logged at error and the boot goes on. The cache keeps its own behaviour (a failed write is not stored). The version counter deletes the entries of the current version when Redis refuses its `INCR`: a full Redis accepts a `DEL`, and a failed `DEL` is logged at error. |
| <a id="mr-d2"></a>MR-D2 | A pool applies each settings change log entry once. The 5 s poll takes `runOncePerPool` (a node that finds the lock taken skips); a settings write, after its commit, takes `runSerializedInPool` on the same key and waits (at most `POOL_LOCK_WAIT_MS`, 10 s, then the request fails), so the request answers only after its own entries are applied. The holder reads the applied version of the pool from the regional database, applies each newer entry and writes the new version in the same transaction, all on the connection of the lock, so waiters that hold the other connections cannot starve it. The log and its epoch are settings rows: the apply reads them through the settings data source, one statement at a time (built 2026-11-25), so it holds no settings connection while it waits, and a waiter holds no settings connection (`writeSettings` releases it before it waits for the apply). A listener deletes the regional rows of a missing settings row in two reads and a delete (`deleteOrphanRows`): the regional ids first, then the settings rows, because a settings write commits its new row before the regional rows that name it ([MR-D8](#mr-d8)), so each regional row that the first read sees names a committed settings row. The scope of the apply is the scope of the cache store: with Redis the pool; with the memory store (local runs and the CI e2e without Redis) each process applies every entry and keeps its applied version in memory. A trigger takes the log lock before its `nextval`, and a settings write of a service takes it first, so the versions commit in their order. An apply that fails (Redis refuses) does not advance the applied version, because the version is written in the same transaction; the next poll repeats it, and a repeat sends at most a duplicate SSE frame, which the reload jitter of the client absorbs. The same holds for a node that dies during the apply: its transaction rolls back, the next node applies the entry again, the cache drop and the row delete repeat harmlessly, and the pushes that the dead node already sent go out once more. A node keeps no settings state of its own (each settings cache of a pool is in its Redis), so an apply once per pool misses no node. A log entry of `plans` or `billing_products` raises a global entitlement version (`EntitlementService.invalidateCatalog`), so a catalog change of a seeder reaches cached users within one poll and not after their 60 s TTL. |
| <a id="mr-d3"></a>MR-D3 | A job that writes shared data takes a transaction advisory lock and skips when another node holds it (`runOncePerPool`); a boot step that a node needs before it serves takes a transaction advisory lock and waits (`runSerializedInPool`: the migrations and admin seed of `runBootSteps`, the resource sync). Each lock is held on one connection while the job runs on its own connections. Changed on 2026-11-23 from a session lock for the boot steps: one mechanism, and a pooler in transaction mode keeps it. The resource sync waits and does not skip, because a node that skips serves with an empty resource registry. |
| <a id="mr-d4"></a>MR-D4 | A production node refuses to start without `REDIS_URL`; the check runs in `main.ts`, not in the config schema, because the CI server e2e boots test apps in production mode without Redis. |
| <a id="mr-d5"></a>MR-D5 | Production Redis runs with `maxmemory` below its container cap and `maxmemory-policy noeviction`; no eviction policy, because it would evict single-use ledger keys silently and BullMQ requires `noeviction`. `docker-compose.yml` sets `--maxmemory 72mb` (75 % of `mem_limit: 96m`); the readiness probe exports `redis_memory_used_ratio`, and Grafana alerts above 0.8 for 5 minutes (`nexus-redis-memory-high`). |
| <a id="mr-d7"></a>MR-D7 | A settings write and its audit row cannot share a transaction after the split: the settings row is in the settings database, and the audit row (actor email, IP address) is in the regional database of the serving pool. The pool commits the audit row first, as `pending`, then runs the settings write, so no settings change exists without an audit row. Each change log entry of the write carries the id of that row (`audit_id`, set with `set_config('nexus.audit_id', ...)` in the write transaction; corrected 2026-11-24: the id of the row, not the request id, which a seeder or a job does not have). After the commit the row becomes `applied`; a refusal deletes it, a fault marks it `not_applied`; a pool that does not write settings refuses before the row ([MR-22](#mr-22)), so it leaves none; a row that a stopped pool left `pending` for 10 minutes is settled from the log (`applied` when an entry carries its id, else `not_applied`). The row committed first is built from the record read before the transaction, and the row of the locked record replaces it after the commit; a stop between the two keeps the first. Built 2026-11-24 in one pool (`writeSettings`, `SettingsWriteSettleService`, migration `add-settings-audit-outcome`; proof `server/test/settings-write-audit.e2e-spec.ts`). Rejected: the settings write first (a stop between the two steps leaves an unaudited change); the audit row in the settings database (personal data). |
| <a id="mr-d6"></a>MR-D6 | The operator sets the node count of a pool in its deploy config; no autoscaler. The code assumes no count ([MR-24](#mr-24), [MR-25](#mr-25)), so an autoscaler (an orchestrator or a cloud instance group) can come later with no change of the application. |
| <a id="mr-d8"></a>MR-D8 | A unit of work that writes both data sources runs in `inBothSources` (`server/src/data-sources.ts`). It takes the regional connection first and the settings connection second, on every path, so two requests cannot hold the two pools in opposite orders. `commitFirst` names the side of the row that the other side points at: a new settings row commits before the regional rows that name it (`writeSettings`: else the apply of the change log can delete the new member rows of a `user` rule as orphans between the two commits); a locked settings row stays locked until the regional rows that name it commit (a role assign or unassign: the role lock covers the commit of the membership row). Inside a transaction no read takes a second connection of the same pool: the settings pool is a fifth of `DB_POOL_MAX`, two connections by default, so two requests that each hold one and wait for a second block each other until the connection timeout. Proof: `server/test/settings-pool-of-one.e2e-spec.ts` runs every settings write and read path on a settings pool of one connection; a repository read inside the transaction fails there with "timeout exceeded when trying to connect" (executed 2026-11-25 on `resolveGrantItems`). When the settings commit applies and the regional commit then fails, `inBothSources` throws `SettingsCommittedError`, and `writeSettings` records the audit row as `applied` and applies the change log before it rethrows. The RBAC entities and the feature flags move in one slice (decided 2026-11-25), because a role rename or delete rewrites the flag rules in the transaction of the role write. Rejected: two nested `DataSource.transaction` calls (the inner one always commits first, so the role lock would end before the membership commit); one shared connection for both sources (impossible after the split). |
| <a id="mr-d9"></a>MR-D9 | Two migration sets from 2026-11-25: `migrations/settings/` (the settings tables; table `settings_migrations`; the home pool only) and `migrations/regional/` (every other table; table `migrations`; every pool); `server/src/migrations/` holds no file. Each set starts with a baseline (`1795600000000-settings-baseline.ts`, `1795600000000-regional-baseline.ts`) that builds the schema and the seeded rows of the 92 migrations of the frozen history of one database (11 of them changed tables of both sets), whose files are gone (built 2026-11-25). The baselines come from `pg_dump` of a database that the whole history migrated: the `pg_dump --schema-only` of a database from the two baselines equals that of the history, and the seeded rows are equal except their timestamps. `server/test/migration-baseline.e2e-spec.ts` keeps the proof: a SHA-256 of each part of the catalog of the history (each table, the rows of each table, the enums, the functions, the sequences, the other object kinds; `server/test/schema-catalog.ts`) against the catalog that the two baselines build. A database that the history migrated was moved by the boot steps, not by hand (decided 2026-11-25): when `migrations` held all 92 names, the boot steps recorded the regional baseline, and on the home pool the settings baseline, with no run. That path was removed on 2026-11-26 (decided: no dump of the history is kept; production was read first and holds both baseline rows and the `settings` schema), so a database of the history with no baseline row is not supported. The 92 rows stay, because TypeORM skips a row with no migration class, so a rollback to a build before the baselines still starts (probe 2026-11-25: 92 throwing classes ran 0 migrations on a moved database). Production was read before the change: 92 rows, the same names in the same order, no `settings_migrations` table yet (the recorder creates it). The boot steps run the regional set, then the settings set on the home pool, then on every pool `assertSettingsSchemaCurrent` (`server/src/migration-sets.ts`): each settings migration of the build must be in `settings_migrations`, so a pool on an older settings schema does not start. The version of the settings schema is the set of applied settings migrations, not a constant that a person raises; the table is a settings table, so the replica of a region holds it too, and the check only reads. A newer settings schema is accepted (expand then contract). Each seeder starts with `assertSettingsWriter()`. Enforced: `npm run check:migration-sets` (a file at the top of `migrations/`, a set with no baseline or with a file older than it, a table of the other set, a seeder with no guard; `--self-test`). Proof: `server/test/settings-schema.e2e-spec.ts` (a non-home pool refuses a missing settings migration and runs none; the home pool applies it; the other pool then starts), `server/test/seeders-idempotency.e2e-spec.ts` (a non-home pool seeds nothing), `server/test/migration-baseline.e2e-spec.ts` (the catalog of the history; a new database migrates into the two schemas, once). Rejected: squash the history in the same change as the split (two risky steps on the live database at once); a settings schema constant raised by hand (it drifts from the migrations); a replace of the 92 rows by hand on production before the merge (an older container that restarts after it replays the history on the live schema, and a merge before it makes the new build run the baselines over the live schema); a delete of the 92 rows by the boot steps (a rollback would replay the history); a committed copy of the whole catalog as the CI reference (the digest names the same part on a difference and is 44 lines). |
| <a id="mr-d10"></a>MR-D10 | Each data source logs in with its own LOGIN role (built 2026-11-25): `app_regional` reads and writes only the rows of the tables and sequences of the regional schema, `app_settings` only those of the `settings` schema (`server/src/database-roles.ts`). Neither role owns an object, runs DDL or reads a migrations table. The settings tables, the change log and its trigger function are in the `settings` schema (`MoveSettingsToSchema1795700000000`; the function has its own search path, because a trigger runs with the search path of the writer). The migrations, the seeders and the role step keep the administrator login (`DB_USER`); the boot steps create the `settings` schema before the migrations, then create or update both roles with `DB_REGIONAL_PASSWORD` and `DB_SETTINGS_PASSWORD`, their privileges and their default privileges after them. The entrypoint starts `main` without `DB_PASSWORD`. Proof: `server/test/database-roles.e2e-spec.ts` (a read and a join of the other schema, a read of a migrations table, DDL: each refused), `server/test/migration-baseline.e2e-spec.ts` (a new database gets the regional tables in the regional schema and the settings tables in `settings`). Rejected: NOLOGIN roles that the administrator login enters with `-c role=` (a probe of 2026-11-25 shows the isolation works, but the session stays the superuser, so `SET ROLE` takes the rights back and the server still holds the superuser password); one LOGIN role for both sources (a join of the two schemas works until the physical split); `synchronize` on a schema of its own in a shared database (the settings entities name their schema, so `synchronize` changed the shared settings tables and dropped 6 indexes in a local run: refused by the server ESLint `no-restricted-syntax`). |
| <a id="mr-d11"></a>MR-D11 | The API host of a region is the first label `apiSubdomain` of its entry in `REGIONS` in front of the host of the SPA (`ru-api` gives `ru-api.<SPA host>`), with the protocol and the port of the SPA; `null` keeps the API on the origin of the SPA (the home region in stage 1). The CSP of `client/nginx.conf` allows `https://<apiSubdomain>.$host` in `connect-src` (the nginx variable, so the file holds no domain), and `check:regions` refuses a missing one. Reason: the repository holds no production domain (it is in the secrets), and one client build serves every region; the label is code, so an edit of the settings database cannot move the traffic of a region. The SPA host is the WebAuthn RP ID ([MR-15](#mr-15)), so the API hosts are its subdomains and stay in its site. Thus each API host gets its `SameSite=strict` refresh cookie. Client e2e: the SPA runs on `nexus.localhost` and each region host on `<apiSubdomain>.nexus.localhost`, which a host resolver rule of the browser maps to the mock instance of the region; under `localhost` itself the two hosts are two sites and the browser drops the cookie (executed 2026-11-26). Rejected: the full host in the code (puts the production domain in the repository); a build variable and an nginx template (a value outside the code that no compiler checks). |
| <a id="mr-d12"></a>MR-D12 | The public status of a region (it takes new accounts) is the only setting of a region: one row of `settings.region_registry` for each region, `region` and `public` (built 2026-11-27). A region with no row is not public; the home region is public in the code, and `PUT /admin/regions/:region` refuses it (`errors.regions.cannotCloseHome`), so a settings write cannot close every region. The write is a super administrator route (`update:Region`, no grant seeded, as the flag admin of v1) with a regional audit row `REGION_STATUS_UPDATE` ([MR-D7](#mr-d7)); a repeat of the current status writes nothing and no row. `GET /config/region` gives `publicRegions` in the order of `DATA_REGIONS`, read from the settings source with no cache, and the client routes a registration to the host of the region of the country only when that region is public (built 2026-11-27, `RegionConfigService.registrationRegion`); otherwise the home pool answers, as today. The same status decides the refusal of a resident of another region by a pool: `errors.auth.residenceOtherRegion` while that region is public, else `errors.auth.residenceRegionNotServed`. `RegionRegistryService.assertServesCountry` makes this decision (built 2026-11-29); it replaced `PEER_REGIONS`. Reason: the pool of a region opens later than its code, and a client that routes a country to a host with no pool gives a network error in place of the refusal of today. Rejected: the status in `REGIONS` (a deploy for each opening, and the record of this entry placed it in the settings); a table that only a migration writes (a deploy too, for no gain over the code). |
| <a id="mr-d13"></a>MR-D13 | The boot steps publish and replicate the settings (built 2026-11-30, `server/src/settings-replication.ts`). The home pool, when `SETTINGS_REPLICATION_PASSWORD` is set, creates the role `app_replication` (REPLICATION, SELECT on the published tables) and the publication `app_settings` of a closed list of tables (`PUBLISHED_TABLES`), so a new table does not leave the home pool by accident; CI fails while the list and the schema differ. It refuses when the regional database is on the same Postgres server (compared by `system_identifier`), so stage 1, with one server, publishes nothing. A replication role reads the changes of every table of its Postgres server, the personal data included. Another pool, when `SETTINGS_PRIMARY_URL` is set, builds the schema with the settings migrations of its build, empties it and subscribes it; it does so only in an empty schema, because a pool that points at the primary by mistake would empty the primary. A failed subscription leaves an empty schema again. Each start waits until every table is copied, because the tables are copied one by one; a complete replica needs no connection to the primary, so a node also starts while the primary is down. A table that the primary publishes later is added by a refresh; a table that it does not publish stops the start. The settings role of a replica only reads. The statement with the password runs with the statement log of the session off, and its error carries only the message of the database. Rejected: the publication in a migration, because its role needs a secret and stage 1 must not publish. Also rejected: `FOR TABLES IN SCHEMA`, because a new table would leave the home pool with no review. Also rejected: a replica in a database of the server of the primary, because its replication role would read every table of that server. The DDL of a later settings migration on an existing replica: [MR-D14](#mr-d14). The copy of a replica again after a restore of the primary: [MR-D15](#mr-d15). It also refuses a server with no WAL limit for a slot ([MR-D16](#mr-d16)) |
| <a id="mr-d14"></a>MR-D14 | A settings migration names its DDL and its rows apart (built 2026-11-30, `server/src/settings-migration.ts`). The primary runs `expand`, `rows` and `contract` in one transaction, which also writes the name of the migration. A replica runs `expand` (adds, loosens) before the primary and `contract` (removes, tightens) after it, and never `rows`: the subscription carries them, and a row that the replica wrote itself collides with it. The deploy of a release runs `run-expand-settings.js` on each pool with a replica, then the home pool, then the other pools. The boot steps of a pool with a replica run the missing `expand` DDL before the check of the settings schema, so a deploy in another order heals at that boot, and the `contract` DDL after it: the name of the migration is on the replica only together with its rows, so a tightened column finds them. `settings_replica_ddl`, a table of a replica only, holds what ran there, because `settings_migrations` comes from the primary. `npm run check:migration-sets` refuses a statement in the wrong part. Probes of 2026-11-30 on two Postgres 18 servers: a row stopped the apply when only the primary had dropped a NOT NULL column (so `expand` drops the NOT NULL first), when the replica lacked a newly published table (the rows of the other tables stopped too), and when only the replica had a constraint; a column with `DEFAULT gen_random_uuid()` had another value on each side. A settings migration that a replica ran is not reverted: a new migration goes forward. Rejected: the same `up` on the replica with its rows undone, because it fires on live rows. Also rejected: DDL sent through a replicated table that a trigger executes, because a write on the primary would run any DDL in each region. Also rejected: a contract before the primary, and a boot that waits for the primary. A node must also start while the primary is down |
| <a id="mr-d15"></a>MR-D15 | After a restore of the settings primary each pool with a replica copies it again with a step of its own (built 2026-11-30, `server/src/settings-replication.ts`, `resyncSettingsReplica`; `npm run settings:resync`). A restored primary has no slot of a replica. Probe on two Postgres 18 servers: the worker failed every 5 s, the tables stayed in the state `r`, so a boot of the pool passed, and the replica kept the row that the restore removed; `apply_error_count` of `pg_stat_subscription_stats` does not count that failure. The step creates the new subscription disabled, with the slot name of the old one, so a primary that still has the slot refuses it with nothing changed, and it refuses a primary that does not publish each table. Then one transaction drops the old subscription, empties the replica, revokes SELECT from the settings role and enables the new one; the boot steps grant SELECT after the copy. Reason for the revoke: the tables are copied one by one, and a mutation without it deleted the membership row of a live role, because the new epoch came before the roles. The transaction sets `deadlock_timeout` to 1 minute: a join of a node takes the tables in another order than TRUNCATE, and without it the deadlock stopped the step (executed). Availability: the pool refuses what needs the settings for the time of the copy; a primary that stops in that time keeps it so until it returns and a node boots. A long transaction on the primary delays the slot, before the replica is emptied. Rejected: a boot that detects the restore (a node must also start while the primary is down, and the application does not connect to the primary); a stop of the nodes (no mechanism enforces it); a copy with the nodes reading (a flag without its rules is on for everyone) |
| <a id="mr-d16"></a>MR-D16 | The lag of the settings of a pool is the age of a heartbeat, and its limit is 60 s (built 2026-11-30). Every 10 s the home pool writes `heartbeat_at` into the one row of `settings_change_epoch` (`SettingsHeartbeatService`), which has no change log trigger; each node of each pool reports its age in its own settings database (`settings_heartbeat_age_seconds`), so the home pool runs the same path with no replica. The Grafana rule "Settings out of date" fires above 60 s for 2 minutes, with the last state kept while there is no series (a copy of the replica takes SELECT from the settings role). The alert does not stop the pool: [MR-21](#mr-21) accepts the staleness. The age compares the clocks of two Postgres servers. Probe on two Postgres 18 servers: with a row that the replica could not apply, and with no slot on the primary, `pg_stat_subscription` gave no process and no time, `apply_error_count` grew in the first case and stayed at 9 in the second, and the age of the heartbeat grew in both. The home pool also refuses to publish from a server whose `max_slot_wal_keep_size` is -1 (the default), because the slot of a pool that is down keeps the WAL without a limit: 216, 440 and 664 MB after three writes in the probe, with `wal_status` still `reserved`. With a limit the primary drops the WAL of that slot (the same probe with 256 MB: `lost`), the subscription never continues, the age shows it, and the pool runs `settings:resync` after its slot is dropped. Rejected: `pg_stat_subscription` (no value for a failed subscription); a lag of the WAL position on the primary (the application of another pool does not connect to the primary, and the home pool cannot see whether a replica applies); a published table of its own (one more table for one value) |
| <a id="mr-d17"></a>MR-D17 | A pool records each change of the plans and products from the rows, and not from the settings change log (built 2026-12-01, `CatalogWatchService`). Every 10 s one node of each pool reads the two tables in one statement and compares them with `billing_catalog_snapshot` of its regional database. For each difference it writes one audit row `BILLING_CATALOG_CHANGE` with the operation and the changed values before and after, in the transaction that stores the new snapshot, so a change gives one row and a failed write is repeated. `created_at` and `updated_at` do not count, and neither does a column that only one side has (a migration). The first run of a pool only stores the snapshot. `billing_catalog_change_age_seconds` is the age of the last such row, read from the database; the Grafana rule "Billing catalog changed" fires below 900 s. Reason: an accepted breach of the settings database holds the settings role, which can delete log rows (the retention uses that right). Probe of 2026-12-01: in one transaction of `app_settings` a plan changed and its log entry was deleted; the head of the log stayed at 35039. Rejected: a listener of the change log (the probe); no right to delete for the settings role (the owner of the tables can still do it, and a change of the epoch hides the entry as well); a counter (a change that a pool sees before the first scrape of a node gives no increase). Each run that ends writes `taken_at`, and the rule "Billing catalog watch stopped" fires when its age (`billing_catalog_watch_age_seconds`) is above 60 s for 2 minutes; without it, a settings side that makes the read fail also silences the alert. The read of the settings has a limit of 5 s. Blast radius: a watch that fails logs an error, changes nothing and stops no request. A release that changes the catalog (a seeder), the SQL of an operator and a restore also fire the alert |
| <a id="mr-d18"></a>MR-D18 | The deploy list is `.github/deploy-pools.json`, a list of pools (`region` and `serverNodes`; the node count since 2026-12-05, [MR-D6](#mr-d6)), and each pool is a GitHub environment with the name of its region (built 2026-12-01). `deploy-pool.yml` deploys one build to one pool; `deploy.yml` and `rebuild.yml` call it for the home pool, then for the others. When the home pool fails, the others are not touched: their new build refuses settings older than itself. When another pool fails, it rolls back alone, the rest continue, and the run ends red, so `orphan-resources` does not run. `rollback.yml` gives every pool one build; `rotate-keys.yml` rotates one pool. `check:regions` refuses an entry that is no region of the code, a repeat, and a first entry that is not the home region; a region of the code with no pool is allowed (`ru` today). GitHub gives a job the repository secret when its environment lacks one of that name, so a forgotten secret would be shared by two pools with no error: `deploy-pools.yml` refuses a list of several pools while a repository secret other than `CI_JWT_SECRET` and `CI_SECRET_DIGEST_KEY` exists, and refuses a value that two pools hold under any name: a job in the environment of each pool writes an HMAC of each value with `CI_SECRET_DIGEST_KEY`, and a job with no environment compares them (`scripts/check-pool-secrets.mjs`, built 2026-12-02). The key is a repository secret because the digests are artifacts of a public repository, and a per-run key would reach the next job through `env:` or `run:`, which the public log prints. With one pool the repository secrets stay valid. Before the secrets reach its env files, the script of a pool compares the `DATA_REGION` that the host composes with the region of the pool. The env files of a pool other than the home pool are in `cells/<region>`; each SSH script loads them with `scripts/cell.sh env` (built 2026-12-01: before it, a deploy wrote the secrets of such a pool into the files of the home layout, which its containers do not read, and a key rotation reported success with the old keys), and `check:regions` refuses a script that composes without it. The host of such a pool has no `server/.env`, so a deploy of the home pool that reaches it is refused. Rejected: a matrix with `max-parallel: 1` (the second pool starts after a failed home pool); the list in the settings database (CI would need access to it); the region names as a closed input list in the workflows (a second list) |
| <a id="mr-d19"></a>MR-D19 | The nodes follow a failover of Postgres and of Redis in the application, with no proxy in front of either. Postgres: `DB_HOST` and `SETTINGS_DB_HOST` take a list `host[:port],...`; `src/postgres-hosts.ts` gives TypeORM a `pg` module whose pool connects to the first host that accepts writes, as libpq does with `target_session_attrs=read-write` (pg has no host list), resolves each host name with one lookup at a time, and the connection budget counts each host. Redis: `REDIS_URL` takes the form `redis-sentinel://[[user]:password@]host[:port],...[/db]?name=<master>` (`parseRedisSentinelUrl` of `common/utils/parse-redis-connection.ts`); each ioredis client (throttler storage, health check, notifications bus, BullMQ) and the cache client of `@keyv/redis` ask the sentinels for the master. One variable keeps every check that Redis is set unchanged. The credentials and the database are those of the Redis nodes; the sentinels take no credentials, so they are reachable only on the network of the pool, as Redis is today. A sentinel monitors the address of the master, and a replica follows the address of its master, not a container name: when a container stops, each lookup of its name waits seconds for the DNS of Docker, the sentinel enters TILT mode and the replica blocks, and no failover happens (probe of 2026-12-06). Rejected: HAProxy with Patroni and etcd in front of Postgres (three or four more containers on a host of 4 GB; a list of one host works behind a proxy or a managed endpoint too). The failover manager (Patroni or Sentinel) fences the old primary. |

<a id="section-12-9"></a>

### 12.9 Target topology (diagrams, 2026-11-20)

These diagrams show the plan of [section 12.6](#section-12-6) and [section 12.8](#section-12-8). They are drawn by hand from the
invariants, and each element names its invariant ID. When a row of 12.8 changes, change the
diagram in the same edit. The built code is drawn by `npm run graph` ([section 8](#section-8), "Dependency
graph"); these diagrams show the target that the code does not show yet. The same command refuses
an entity import across the boundary between the two data sources ([section 8](#section-8), "Boundary of the
data sources").

**Now (production, one `intl` cell).** One host outside Russia, one origin, one Postgres that holds
the settings and the personal data together.

```mermaid
flowchart LR
  browser(["Browser"])
  subgraph host["Production host, intl cell"]
    proxy["proxy: TLS"]
    client["client: nginx, SPA, /api to server"]
    server["server: one process"]
    pg[("PostgreSQL: one schema, settings and personal data")]
    redis[("Redis")]
  end
  ext["Paddle, Turnstile, SMTP, OAuth providers"]
  browser -->|HTTPS| proxy --> client --> server
  server --> pg
  server --> redis
  server -->|"egress list (12.5)"| ext
```

**Stage 1 (the split in the code only).** The same host and the same Postgres. Two
schemas, two database roles and two TypeORM data sources ([MR-30](#mr-30), [MR-31](#mr-31)). The settings change log
already drives the caches of the home pool ([MR-20](#mr-20)), so one code path serves one region and many.

```mermaid
flowchart LR
  browser(["Browser"])
  subgraph host["Production host, intl pool"]
    proxy["proxy: TLS"]
    client["client: nginx, SPA"]
    server["server"]
    subgraph pg["PostgreSQL: one instance"]
      settings[("schema settings: roles, permissions, flags, plans, products, change log")]
      regional[("schema regional: users, sessions, audit, billing, user_roles")]
    end
    redis[("Redis")]
  end
  browser -->|HTTPS| proxy --> client --> server
  server -->|"data source settings, its own role (MR-31)"| settings
  server -->|"data source regional, its own role (MR-31)"| regional
  settings -.->|"triggers write the change log (MR-20)"| settings
  server -->|"applies the change log to its caches (MR-20)"| redis
```

Rules in the block above: [MR-31](#mr-31), [MR-20](#mr-20).

**Target (any number of regions).** One SPA, one settings database, and one pool for each region
in its country. The diagram shows the home region `intl` and one more region; each further region
is one more copy of the right block ([MR-23](#mr-23)).

```mermaid
flowchart TB
  browser(["Browser of a user of region R"])
  subgraph spa["SPA host (MR-32)"]
    cdn["CDN: static files only, deployed by CI only (MR-02, MR-32)"]
  end
  browser -->|"loads the SPA"| cdn
  browser -->|"API base from the region constants (MR-12, MR-17)"| lbIntl
  browser -->|"API base from the region constants (MR-12, MR-17)"| lbRu

  subgraph intl["intl: home region"]
    lbIntl["Load balancer: TLS in the country (MR-02), no sticky sessions"]
    nodesIntl["Server nodes x N (MR-24)"]
    pgIntl[("Personal data intl, replica and failover (MR-01, MR-26)")]
    redisIntl[("Redis intl")]
    settingsPrimary[("Settings primary: no personal data (MR-03), staff credentials stay here (MR-06)")]
    lbIntl --> nodesIntl
    nodesIntl --> pgIntl
    nodesIntl --> redisIntl
    nodesIntl -->|"writes settings: home pool only (MR-22); applies the change log (MR-20)"| settingsPrimary
  end

  subgraph ru["ru: in Russia"]
    lbRu["Load balancer: TLS in Russia (MR-02)"]
    nodesRu["Server nodes x N (MR-24), Origin guard (MR-16)"]
    pgRu[("Personal data ru (MR-01, MR-26)")]
    redisRu[("Redis ru")]
    settingsReplica[("Settings replica: read only (MR-04, MR-21)")]
    lbRu --> nodesRu
    nodesRu --> pgRu
    nodesRu --> redisRu
    nodesRu -->|"reads settings, applies the change log (MR-20)"| settingsReplica
  end

  settingsPrimary -->|"logical publication, TLS, read-only role (MR-04)"| settingsReplica
  nodesRu -.-x|"MR-05: no access to another region"| pgIntl
```

Rules in the block above: [MR-32](#mr-32), [MR-02](#mr-02), [MR-12](#mr-12), [MR-17](#mr-17), [MR-24](#mr-24), [MR-01](#mr-01), [MR-26](#mr-26), [MR-03](#mr-03), [MR-06](#mr-06), [MR-22](#mr-22), [MR-20](#mr-20), [MR-16](#mr-16), [MR-04](#mr-04), [MR-21](#mr-21), [MR-05](#mr-05).

The crossed line stands for every pair of regions: no node reaches the personal data of another
region, in either direction ([MR-05](#mr-05)).

**Inside one pool: the scale-out ([MR-24](#mr-24) to [MR-27](#mr-27)).** Each pool of the target diagram has this
shape. Any number of identical nodes run behind the load balancer; a node keeps no state that
another node needs.

```mermaid
flowchart TB
  client(["Browser"])
  lb["Load balancer: round robin, no sticky sessions (MR-24); health GET /api/health/ready; no SSE buffering, idle timeout above the 30 s heartbeat; blocks /metrics; trust proxy"]
  client --> lb
  subgraph nodes["Nodes x N (MR-24)"]
    n1["Node 1: one build, stateless; HTTP, SSE, queue workers"]
    n2["Node 2"]
    nN["Node N"]
  end
  lb --> n1
  lb --> n2
  lb --> nN
  subgraph redis["Redis of the pool (MR-26)"]
    redisHa["Replica and Sentinel, or a managed Redis in the country; noeviction (MR-D5)"]
    shared[("Single-use ledgers, attempt counters, rate limits, cache versions: shared by every node; REDIS_URL required in production (main.ts refuses to start without it)")]
    bus[("Notifications bus: an SSE event of one node reaches the clients of every node")]
    queues[("BullMQ queues: mail, billing webhooks, billing renewals; a job carries a format number for rolling deploys (MR-27)")]
  end
  nodes --> shared
  nodes --> bus
  nodes --> queues
  pooler["PgBouncer, transaction mode, when the nodes times DB_POOL_MAX exceed the connection budget"]
  nodes --> pooler
  subgraph pg["Postgres (MR-01)"]
    primary[("Primary, in the country of the region")]
    replica[("Streaming replica, failover inside the country (MR-26)")]
    primary -->|"physical replication"| replica
  end
  pooler --> primary
  nodes -->|"boot steps and resource sync: one node at a time, advisory transaction lock (MR-25)"| primary
  nodes -->|"scheduled jobs: once per pool, advisory transaction lock (MR-25)"| primary
  storage[("Object storage in the country, for a future file feature; never the disk of a node (MR-24)")]
  nodes -.-> storage
  prom["Prometheus: one target for each node by service discovery; alert when a node is lost (MR-26)"]
  prom -.->|"scrape /metrics"| nodes
  logs[("Log store of the pool, in the country: the logs of every node (MR-01, MR-26)")]
  nodes -.->|"log collector"| logs
```

Rules in the block above: [MR-24](#mr-24), [MR-26](#mr-26), [MR-D5](#mr-d5), [MR-27](#mr-27), [MR-01](#mr-01), [MR-25](#mr-25).

The operator sets the node count N; there is no autoscaler ([MR-D6](#mr-d6)).

A rolling deploy runs two builds on one Redis and one database, so every stored format changes by
expand then contract ([MR-22](#mr-22), [MR-27](#mr-27)). Until a pool scales out, each pool has one Postgres and one Redis.

Tokens and staff access across regions ([MR-11](#mr-11), [MR-13](#mr-13), [MR-15](#mr-15)): a user token is signed by the pool
of its region and refused elsewhere; a staff token is signed only by the home pool, carries the
audience of one region, and opens only the start of an admin session, which the regional passkey
completes.

**A settings change reaches every region ([MR-20](#mr-20)).** The primary never calls a region, so the cost
of a change does not grow with the number of regions.

```mermaid
sequenceDiagram
  autonumber
  actor Admin as Staff member
  participant Home as Home pool (intl)
  participant SP as Settings primary
  participant Rep as Settings replica (each region)
  participant Pool as Pool of the region
  Admin->>Home: Edit a role (admin session of intl, MR-11)
  Home->>SP: UPDATE role_permissions
  SP->>SP: Trigger writes the change log entry (MR-20)
  SP-->>Rep: Logical replication over TLS (MR-04)
  Pool->>Rep: Read change log entries after the last applied version
  Pool->>Pool: Drop caches of settings, delete user_roles of a deleted role, push SSE
  Note over Pool: Lag limit with an alert. A missing or a higher version makes the pool rebase (MR-20).
```

Rules in the block above: [MR-11](#mr-11), [MR-20](#mr-20), [MR-04](#mr-04).
