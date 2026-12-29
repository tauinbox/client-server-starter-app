# Fullstack Starter App

**[📖 Documentation](https://tauinbox.github.io/client-server-starter-app/)** ·
[Architecture views](https://tauinbox.github.io/client-server-starter-app/architecture/) ·
[API](https://tauinbox.github.io/client-server-starter-app/api) ·
[Getting started](#getting-started) ·
[Changelog](CHANGELOG.md) ·
[Contributing](CONTRIBUTING.md)

A full-stack TypeScript SaaS platform that is deployed to production. It has an **Angular 22**
client and a **NestJS 12** server, and it uses PostgreSQL through TypeORM and Redis. It has
authentication with OAuth and two-factor sign-in, role- and attribute-based access control,
subscription billing (YooKassa, Paddle) with credits and webhooks, feature flags, an audit log,
real-time notifications over SSE, and data residency by region: each region keeps the personal data
of its users in its own database (today Russia and an international region). In code, a region is a
member of the `DataRegion` union and an entry of `REGIONS`
(`shared/src/constants/data-region.constants.ts`); step 1 of "Start a new region" in
[Data-region cells](docs/operations/data-regions.md) lists the other places that a new region needs, and the
steps after it open the region. Each change passes the CI jobs of `.github/workflows/ci.yml` before
it goes into `master`.

## Tech Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Frontend | Angular | 22.3.4 |
| UI Library | Angular Material + CDK | 22.3.4 |
| Backend | NestJS | 12.7.6 |
| Database | PostgreSQL (TypeORM) | 1.1.4 |
| Language | TypeScript | 6.0.3 |
| Auth | JWT + HttpOnly-cookie refresh tokens + OAuth (Passport) | - |
| Client Tests | Vitest (unit), Playwright (e2e) | 5.1.2 / 1.66.1 |
| Server Tests | Jest (unit + e2e) | 30.5.2 |

## Documentation map

The [documentation site](https://tauinbox.github.io/client-server-starter-app/) is built from
`docs/`. Each page is also readable on GitHub. Its
[system design section](https://tauinbox.github.io/client-server-starter-app/architecture/) has the
interactive architecture views. They show the landscape, the containers, the server modules with
their entities, and each data region with its pool. One more view shows the job queues. CI publishes the site on each change of `docs/` or of
the model in `master`.

| Subject | Page |
|---------|------|
| Features | [Feature map](docs/features/index.md), [Authentication](docs/features/authentication.md), [Access control and CASL permission conditions](docs/features/access-control.md), [User management](docs/features/users.md), [Audit log](docs/features/audit-log.md), [Error tracking](docs/features/error-tracking.md), [Feature flags](docs/features/feature-flags.md), [Notifications](docs/features/notifications.md), [Billing](docs/features/billing.md), [Interface](docs/features/interface.md), [Legal documents](docs/features/legal.md) |
| API | [API documentation and the endpoint table](docs/api.md) |
| Operations | [Docker deployment and the deploy pipeline](docs/operations/deployment.md), [Data-region cells](docs/operations/data-regions.md), [Alerting](docs/operations/alerting.md) |
| Design | [System design](docs/design/architecture.md), [Project specification](docs/design/project-spec.md), [Billing design](docs/design/billing-design.md), [ASVS auth coverage](docs/design/asvs-auth-coverage.md) |
| Development | [Contributing: code quality, git hooks, testing, CI/CD and versioning](CONTRIBUTING.md) |
| Security | [Security policy and security measures](SECURITY.md) |

The design of each part is in its own document, so this file does not repeat it:

- The client (components, routes, state, interceptors, guards): the pages [Client structure](docs/client/structure.md) and [State Management](docs/client/state.md).
- The server (modules, request pipeline, authentication, RBAC): [`server/README.md`, "Module Structure"](server/README.md#module-structure), and the pages [Server modules](docs/server/modules.md), [Server internals](docs/server/internals.md) and [Server authentication](docs/server/authentication.md).
- The database tables: [Database](docs/server/database.md). The billing tables are in the same section.

The command table of each workspace is in its README: [`server/README.md`, "Commands"](server/README.md#commands),
[`client/README.md`, "Commands"](client/README.md#commands) and [`mock-server/README.md`](mock-server/README.md).

## Project Structure

<!-- doc-inventory: tree root=. complete=server/src/modules,client/src/app/features,.github/workflows -->
```
fullstack-starter-app/
├── .github/workflows/      # CI/CD pipeline (GitHub Actions)
│   ├── ci.yml              # Lint, test, build on push/PR to master
│   ├── deploy*.yml         # Deploy of each regional pool after a green CI on
│   │                       # master
│   ├── rollback.yml        # Manual rollback to an earlier version
│   ├── rebuild.yml         # Weekly rebuild and push of the images
│   ├── rotate-keys.yml     # Manual JWT key rotation
│   ├── security-watch.yml  # Daily dependency advisory scan on master
│   ├── monitoring-watch.yml # Check of Grafana and Prometheus on the host (cron
│   │                        # every 15 min)
│   ├── edge-patch-cleanup.yml # Quarterly check and cleanup of the CVE patches
│   └── pages.yml           # Deploy of the documentation site, with the LikeC4
│                           # site under /architecture/
├── CONTRIBUTING.md         # Code quality, git hooks, testing, CI/CD and
│                           # versioning
├── SECURITY.md             # Vulnerability reporting and the security measures
├── docs/                   # Pages of the documentation site (VitePress, npm
│   │                       # run docs:build in server/)
│   ├── features/           # One page for each feature
│   ├── operations/         # Docker deployment, data-region cells, alerting
│   ├── design/             # Architecture, project specification, billing
│   │                       # design, ASVS coverage
│   └── api.md              # API documentation and the endpoint table
├── shared/                 # Shared types and constants (no build step)
│   ├── tsconfig.json       # Minimal config for IDE support
│   └── src/
│       ├── types/          # UserResponse, AdminUserResponse, AuthResponse,
│       │                   # CursorPaginatedResponse<T>, RoleResponse (public)
│       │                   # / RoleAdminResponse (with isSystem/isSuper),
│       │                   # PermissionResponse, UserPermissionsResponse, etc.
│       ├── constants/      # MIN/MAX_PASSWORD_LENGTH, cursor page size,
│       │                   # SYSTEM_ROLES, MAX_CONCURRENT_SESSIONS,
│       │                   # MAX_EMAIL_LENGTH, MAX_NAME_LENGTH,
│       │                   # ENTITLED/OPEN/CHANGEABLE_SUBSCRIPTION_STATUSES
│       │                   # (one definition each), etc.
│       ├── utils/          # feature-flag-evaluator (needs node:crypto, server
│       │                   # + mock only), feature-flag-attribute-value +
│       │                   # feature-flag-timestamp (also imported by the
│       │                   # client, thus free of node built-ins),
│       │                   # mongo-query-safety, time (Temporal barrel), money
│       │                   # (BigInt value object)
│       └── test-fixtures/  # email-address-corpus - the address verdicts the
│                           # server and the mock must agree on (test data,
│                           # imported by no production module)
├── client/                 # Angular 22 SPA
│   ├── src/app/
│   │   ├── core/           # Header, theme, storage, error interceptor, 404
│   │   ├── features/
│   │   │   ├── auth/       # Login, register, profile, verify-email,
│   │   │   │               # forgot/reset-password, guards, JWT interceptor
│   │   │   ├── users/      # User list (with inline filters), detail, edit
│   │   │   ├── admin/      # Admin panel shell, role/resource management
│   │   │   │               # dialogs, RolesStore, ResourcesStore
│   │   │   ├── billing/    # Pricing, checkout, plan change, credits, usage,
│   │   │   │               # billing settings
│   │   │   ├── feature-flags/ # Feature flag administration
│   │   │   ├── legal/      # Legal documents
│   │   │   └── notifications/ # Notices page, unread count of the header bell
│   │   └── shared/         # Shared components, directives, forms, pipes,
│   │                       # services, stores
│   ├── src/styles/         # SCSS architecture (themes, utilities, components)
│   └── e2e/                # Playwright E2E tests (uses mock-server)
├── server/                 # NestJS 12 API
│   ├── src/modules/
│   │   ├── core/           # Config, caching, database, scheduling, health,
│   │   │                   # metrics, regions
│   │   ├── auth/           # JWT + refresh token auth, lockout, verification,
│   │   │                   # reset, MFA, OAuth, CAPTCHA; RBAC:
│   │   │                   # Role/Permission/RolePermission entities,
│   │   │                   # RolesController, PermissionsGuard (CASL)
│   │   ├── audit/          # Audit log, access-refusal records, retention
│   │   │                   # cleanup
│   │   ├── error-tracking/ # Error capture, issues and events, retention
│   │   │                   # cleanup
│   │   ├── billing/        # Plans, subscriptions, invoices, credits, renewals,
│   │   │                   # Paddle/YooKassa webhooks
│   │   ├── entitlements/   # Plan entitlements: EntitlementService,
│   │   │                   # EntitlementGuard, @RequireEntitlement
│   │   ├── feature-flags/  # Feature flags and their evaluation
│   │   ├── mail/           # Email delivery (nodemailer, console/SMTP
│   │   │                   # transports)
│   │   ├── users/          # User CRUD
│   │   └── notifications/  # SSE push: NotificationsService,
│   │                       # NotificationsListener, NotificationsController;
│   │                       # stored notices: UserNotificationsService,
│   │                       # SecurityNoticesListener, UserNotification entity
│   ├── src/common/
│   │   ├── dtos/           # CursorPaginationQueryDto,
│   │   │                   # CursorPaginatedResponseDto<T>,
│   │   │                   # ListCursorQueryDto, RoleCursorQueryDto,
│   │   │                   # ResourceCursorQueryDto,
│   │   │                   # FeatureFlagCursorQueryDto
│   │   └── utils/          # escapeLikePattern, hashToken, withTransaction,
│   │                       # extractAuditContext, cursor encode/decode,
│   │                       # applyKeysetPagination
│   ├── src/migrations/     # TypeORM migrations
│   └── src/seeders/        # Database seeders
└── mock-server/            # In-memory Express server for dev/testing
    └── src/
        ├── index.ts        # Server entry point
        ├── app.ts          # Express app factory (createApp)
        ├── instance.ts     # One mock server of one region: store, SSE
        │                   # connections, region
        ├── state.ts        # In-memory state management
        ├── seed.ts         # Faker-based seed data (70 users)
        ├── factories.ts    # createMockUser, createOAuthAccount
        ├── jwt.utils.ts    # JWT generation/validation
        ├── middleware/     # Route handlers (auth, users, roles, MFA, sessions,
        │                   # OAuth, billing, feature flags, notifications,
        │                   # regions) + guards
        ├── routes/         # Config, health and mock billing checkout pages
        ├── sse-hub.ts      # SSE connection registry and push helpers
        ├── helpers/        # Auth helper utilities + requireUuid param guard
        ├── utils/          # mockId (slug -> stable UUID), cursor, period,
        │                   # listen, validation (class-validator mirrors)
        └── control.routes.ts # Test control API (reset, seed,
                              # invalidate-access-tokens, change-user-roles)
```

Each seed entity has a UUID id. `mockId()` (`mock-server/src/utils/mock-id.ts`) makes the id from a readable slug,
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

`mock-server/src/utils/validation.ts` mirrors the individual class-validator constraints. The mirrors are
`unknownPropertyErrors`, `stringErrors`, `trimmedStringErrors`, `stringArrayErrors`, `emailErrors`,
`objectErrors`, `booleanErrors`, `intErrors`, `uuidErrors`, `iso8601Errors` and `oneOfErrors`. Take `stringErrors` for a field with no
`@Transform(trim)`, because a trim here accepts a value that the server rejects on length. Set the
`notEmpty` rule for a field with `@IsNotEmpty()`. That constraint counts only `''`, null and
undefined as empty. Thus a number fails `@IsString()` alone, and a whitespace-only value fails only
after a `@Transform(trim)` makes it empty. They use
the message text and the order of the true validator. A value that fails more than one constraint
gives more than one message, thus a handler must collect them and must not answer with the first
failure. `emailErrors` mirrors `@Transform(normalizeEmail) @IsMailAddress() @MaxLength(MAX_EMAIL_LENGTH)`, so an
absent, null or non-string address gives two messages, and a malformed string gives one. The
format itself comes from `validator.isEmail` with the default options, the function `@IsMailAddress()`
calls, because a regular expression here accepted thirteen shapes that the server answers with 422. The shared `hasUnmailableCharacter`
then refuses an address that the mailer cannot send to. That order puts the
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
[Docker environment variables](docs/operations/deployment.md#docker-environment-variables) and
[Production credentials and secrets](docs/operations/deployment.md#production-credentials-and-secrets).

### 3. Set up the database

```bash
cd server
npm run build
npm run migrations:run
npm run seed:run            # Optional: seed RBAC, feature flag and billing data
```

`seed:run` is idempotent. Each seeder inserts only the rows that are missing. Thus a second run
against a database that already has the data does nothing. It does not give a unique-constraint
error.

`seed:run` does not create an administrator. The boot steps of the server container create the
administrator from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. `npm run start:dev` does not run these steps.
To create the administrator on your computer, set the two variables in `server/.env`. Then run
`node dist/server/src/run-boot-steps.js` from `server/`, after the build.
See [Server container and boot steps](docs/operations/server-boot.md).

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
