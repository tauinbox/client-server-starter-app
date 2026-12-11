# Server

A NestJS 12 REST API. It has JWT authentication, PostgreSQL through TypeORM, and Swagger
documentation.

## Getting Started

```bash
npm install
cp .env.example .env      # Configure database and JWT settings
docker compose up -d       # Start backing services (Postgres + Redis + Mailpit)
npm run build
npm run migrations:run     # Apply database schema
npm run seed:run           # Optional: seed sample data
npm run start:dev          # Dev server at http://localhost:3000
```

`server/docker-compose.yml` is the local **dev** stack. It holds Postgres on `:5432`, Redis on
`:6379`, and Mailpit with SMTP on `:1025` and a UI on `:8025`. `redis-full` on `:6380` is a Redis
with an 8 MB `maxmemory` and `noeviction` for one e2e suite only (`REDIS_FULL_URL`).
`postgres-settings` on `:5433` is a Postgres with `wal_level=logical`, also for one e2e suite only
(`E2E_SETTINGS_PORT`).

That file is different from the `docker-compose.yml` file in the root of the repository. The root
file is the **production** deployment, and you must not run it locally.

Redis and Mailpit are optional for local development. Set `REDIS_URL` to enable the queue and the
cache. A production process (`ENVIRONMENT=production`) refuses to start without `REDIS_URL`. Set `SMTP_HOST`
and `SMTP_PORT` to capture mail in Mailpit. Refer to [Email](#email-mailmodule).

**An alternative for development.** Use the mock-server. It needs no database:

```bash
cd mock-server
npm install
npm run start:dev          # Starts in-memory Express API on port 3000 (watch mode)
```

## Commands

| Task | Command |
|------|---------|
| Dev server | `npm run start:dev` (port 3000, watch mode) |
| Production start | `npm run start:prod` |
| Build | `npm run build` |
| Typecheck | `npm run typecheck` runs `tsc --noEmit` over the full `tsconfig.json`. Thus it covers `test/`, `*.spec.ts`, each `testing/` directory and the `eslint*.config.ts` files. `tsconfig.build.json` excludes those files from `npm run build` |
| Lint | `npm run lint` covers `src/`, `test/` and `scripts/` |
| Lint fix | `npm run lint:fix` |
| Lint `shared/` | `npm run lint:shared` runs the base rules of `eslint.base.config.mjs` over `shared/src/` from the repository root, with `eslint.shared.config.ts` |
| Typecheck `shared/` | `npm run typecheck:shared` compiles `shared/tsconfig.browser.json` (every `shared/src` file with `types: []`, so a Node import fails) and `shared/tsconfig.node.json` (the four Node-only files, with `@types/node` from `server/node_modules`) |
| Format check | `npm run format:check` covers `src/`, `test/`, `scripts/` and the root configuration files. It also covers `shared/src/` and the root-level `*.mjs` configuration files |
| Format | `npm run format` uses the same scope and writes the corrections |
| Unit tests | `npm test`. It starts Jest with `--experimental-vm-modules`, because Jest can `require()` the ESM-only NestJS 12 packages only with that flag. Do not start `jest` directly |
| Single test | `npm test -- --testPathPatterns=<pattern>` |
| Test watch | `npm run test:watch` |
| Test coverage | `npm run test:cov` (`pretest:cov` deletes `coverage/` first, so the report holds only the current sources) |
| E2E tests | `npm run test:e2e` |
| Run migrations | `npm run migrations:run` (build first). It creates the settings schema, runs the regional set, then the settings set when `DATA_REGION` is the home region, then refuses a settings schema older than the build. A database of the old history with no baseline row is not supported |
| Generate migration | `npm run migrations:gen -- ./src/migrations/<settings\|regional>/<kebab-name>` (build first). Each set starts with its baseline (`1795600000000-<set>-baseline.ts`), which is applied history: never edit it. A migration of settings tables goes into `settings/`, every other one into `regional/` |
| Expand a settings replica | `npm run migrations:expand-settings` (build first). It runs the `expand` DDL of the settings migrations on the replica of this pool; a database with no replica needs nothing |
| Copy a settings replica again | `npm run settings:resync` (build first). Only after a restore of the settings primary, on each pool with a replica |
| Orphan removed resources | `bash scripts/cell.sh orphan-resources <home region> <names>` (from the repository root, on the host). It orphans each resource outside the comma-separated `RESOURCE_NAMES`. A deploy runs it last, on the home pool only, after every pool runs the build |
| Revert migration | `npm run migrations:revert` (regional set) or `npm run migrations:revert:settings` (settings set) (build first) |
| Run seeders | `npm run seed:run` (build first). The seeders write settings rows, so they run on the settings database (`settings-data-source.ts`) and refuse to run when `DATA_REGION` is not the home region |
| Check the migration sets | `npm run check:migration-sets` fails on a file at the top of `src/migrations/`, on a set with no baseline or with a migration older than it, on a migration in `settings/` that names a regional table, on a migration in `regional/` that names a settings table, on a settings migration that does not extend `SettingsMigration` or holds a statement in the wrong part (`expand`, `rows`, `contract`), and on a seeder that does not call `assertSettingsWriter()`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Validate the controller layout | `npm run check:controllers` fails when a module keeps a controller outside its `controllers/` folder, when a sub-feature folder holds more than one controller, when a controller registers `ClassSerializerInterceptor` (`CoreModule` registers it for every route), or when a test app mounts a production controller without `CoreModule` and without `RESPONSE_SERIALIZER`. CI applies it in the `Repo - Checks` job |
| Find read-then-write races | `npm run check:race` scans each service and listener method under `src/modules`. It fails on a read (`findOne*`, `exists*`, or a method of the same file that makes one), then a delete (`delete`, `remove`, `softDelete`, `softRemove`) that reads no `affected`, has no `where`, and takes no pessimistic lock in the method or in a method of the same file that it calls. It fails on an entity loaded by `find*` without a pessimistic lock and then given to `save`, in the method or through a parameter of a method of the same file: `save` writes back every column of the loaded copy, so write the changed columns with a keyed update (`keyedUpdate` in `src/common/utils/keyed-update.util.ts`). It also fails on a read check that refuses a duplicate (`*_EXISTS`, `ALREADY_*`) before a `save` or `insert`, when no unique violation is mapped to the same key. It fails on an instance check (`assertCan`, `assertCanWrite`, `assertCanRole`, `assertCanUpdate`, `assertCanWiden`, `assertNotSuperTarget`) that runs before the transaction of the write and not again inside it, on the row read `FOR UPDATE`; inside means in a callback of `transaction` or `withTransaction`, or of a method of the same file that runs one, or in a function that such a callback calls or receives. It fails on an entity loaded by `find*` without a pessimistic lock, a read of one of its columns, and then an `update` keyed only on the id that writes that column, in the method or through a parameter of a method of the same file: put the read value in the `where` of the update and decide from `affected`. A method with `// race-checked: <reason>` on the line above it is skipped. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find RegExp modifiers in shared code | `npm run check:regex-modifiers` (`scripts/check-regex-modifiers.ts`) scans `shared/src`. It fails on a modifier group such as `(?i:...)` in a regex literal or in the string argument of `RegExp(...)`. The client compiles `shared/src`, and Safari before 26 cannot parse a modifier. The client ESLint config refuses the same pattern in `client/`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find session SQL | `npm run check:session-sql` (`scripts/check-session-sql.ts`) scans the production files of `src/`. It fails on SQL that keeps state on the server connection: a session `SET`, `RESET` or `DISCARD`, a `set_config` that is not local, a session advisory lock, `LISTEN`, an SQL prepared statement, a temporary table without `ON COMMIT DROP`, a cursor `WITH HOLD`, and a `pg` query config with a `name`. A pooler in transaction mode gives that connection to another client after the commit. `SET LOCAL`, `set_config(..., true)` and `pg_advisory_xact_lock` stay allowed. A statement that runs only on the administrator login is listed in `ADMIN_LOGIN_STATEMENTS` with its file and its reason, and an entry whose statement is gone fails the check. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find a function that two workspaces define | `npm run check:duplicate-functions` (`scripts/check-duplicate-functions.ts`) scans `server/src`, `mock-server/src` and `client/src`. It fails on a top-level function name that two workspaces define, on a named function whose body two workspaces repeat (the own parameters and locals of the function are renamed first), and on an entry of its `KEPT` list that no workspace repeats any more. A pure function that two workspaces need goes into `shared/src/utils/`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find HTTP statuses in comments | `npm run check:status-comments` (`scripts/check-status-comments.mjs` at the repository root) scans `server/src`, `mock-server/src` and `shared/src`. It fails on a comment that names an HTTP status, because the status of an error key lives in `ERROR_STATUS` only: a comment names the key or describes the answer in words. Spec files, `__tests__`, `eslint-disable` lines and the transport-layer files of its `TRANSPORT_FILES` list are skipped. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find a JSDoc block above a statement | `npm run check:jsdoc-placement` (`scripts/check-jsdoc-placement.ts`) scans the production files of `server/src`, `mock-server/src`, `shared/src` and `client/src`. It fails on a JSDoc block inside a function body that stands above a statement, an expression or the end of a block: JSDoc documents a declaration, and an implementation note is a `//` comment. A declaration in a body keeps its JSDoc: a store method, a member of a class that a function returns, a local function, constant, type or enum. ESLint `@stylistic/multiline-comment-style` refuses a plain block comment of two or more lines; a one-line marker inside an expression (`/* @vite-ignore */`) stays. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check that the deploy applies mounted configs | `npm run check:deploy-mounts` (`scripts/check-deploy-mounts.mjs` at the repository root) reads `docker-compose.yml` and `.github/workflows/deploy-pool.yml`. It fails on a bind mount `./<path>` of a service with no deploy block that restarts the service when `git diff` shows a change under the path: `up -d` does not recreate a container for a changed mounted file, and a mount of one file keeps the old content after git writes the file. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check the doc inventories | `npm run check:doc-inventory` (`scripts/check-doc-inventory.mjs` at the repository root) compares each doc block under a `<!-- doc-inventory: ... -->` marker with the repository: the trees of the READMEs, the environment table below and the module lists. A server module, a client feature, a workflow or a variable that a doc does not list fails it, and so does a listed one that does not exist. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check that no doc fact is lost | `npm run check:doc-preservation -- --base origin/master` (`scripts/check-doc-preservation.mjs` at the repository root) fails when a sentence of a public doc of the merge base is in no public doc of the tree. A rewritten sentence needs an entry with its new text in `scripts/doc-preservation-ledger.json`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check the style of new doc text | `npm run check:doc-style -- --base origin/master` (`scripts/check-doc-style.mjs` at the repository root) reads each sentence of a public doc that the merge base does not hold. It fails on more than 25 words, a contraction or a word of its unapproved list. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Validate i18n keys | `npm run check:i18n` verifies that each `ErrorKeys` value exists in each client i18n JSON file. CI applies it in the `Repo - Checks` job. Thus a new error key with no translation fails the build |
| Generate CASL subjects | `npm run generate:subjects` scans the `@RegisterResource` decorators and writes `shared/src/generated/casl-subjects.ts`. Run it when you add a new resource |
| Report grants against the grant-scope rule | `npm run check:grant-scope` is read-only. Refer to the description below the table |
| Audit role-permission conditions | `npm run check:role-conditions` finds each `role_permissions.conditions.custom` row that holds an operator or a field that the SQL translator (`apply-ability.util.ts`) cannot handle. Run it against a staging dump before you deploy a change to the translator |
| Audit dependencies | `npm run audit:ci` runs `npm audit --json --omit=dev` through `scripts/audit-ci.mjs`. This is the same gate that CI applies. Refer to the description below the table |
| Check the accepted dependency risks | `npm run check:accepted-risks` (`scripts/check-accepted-risks.mjs` at the repository root) validates `security/accepted-risks.json` and compares `.trivyignore.yaml` with it. It also checks that `scripts/audit-ci.mjs` and `scripts/security-watch.mjs` read `npm audit` output through `readAuditReport`. `-- --write` writes `.trivyignore.yaml`. `-- --base origin/master` also refuses a pull request that adds or changes an entry and has no `accepted-risk` label. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |

**`npm run check:grant-scope`.** The grant-scope rule applies to a write only. The server never
validates a row that is already in `role_permissions` again, because a retro-validation of a live
grant removes permissions in production silently.

This report closes that gap. It lists two groups. The first group holds each grant whose stored
condition the resolver vetoes, which is inert today. The second group holds each grant that its
author, from the `PERMISSION_ASSIGN` audit trail, could not authorize today. The report runs those
grants through the true `grantRefusalOf` function. It builds the ability of each author
with `buildAbility` (`src/modules/auth/casl/build-ability.ts`), the same function that
`CaslAbilityFactory` calls.

The attribution depends on the audit trail, which the system prunes after
`AUDIT_LOG_RETENTION_DAYS`. The report also evaluates the abilities as they are now. Thus a verdict
is evidence to review and not proof. The command exits with 1 when it finds something.

**`npm run audit:ci`.** The command fails on a high or critical advisory. A moderate finding passes.
An advisory with no fixed release passes only through an entry of `security/accepted-risks.json` for
this workspace, and only while the entry matches the report exactly and has not expired.

Run it before each push. An advisory comes from the dependency tree, thus the command can fail with
no change in the source.

The wrapper retries a maximum of 3 times, 15 s apart. It retries **only** when the advisory endpoint
of the registry gives an error. A true finding still fails on the first attempt. Each attempt carries
`--fetch-timeout=30000`, thus a degraded endpoint costs about 30 s and not the 300 s default. The
command still exits with 1 when it cannot reach the endpoint at all.

## Environment Configuration

Copy `.env.example` to `.env`, and then configure it:

<!-- doc-inventory: table source=server-env -->
| Variable | Default | Description |
|----------|---------|-------------|
| `APPLICATION_PORT` | `3000` | HTTP listen port |
| `ENVIRONMENT` | `production` | Environment name. The value `local` enables the automatic schema sync and a permissive CORS policy. Each other value makes the session cookies `Secure`, thus the deployment must use HTTPS. The server uses `production` when the variable is not set; `.env.example` sets `local` |
| `SWAGGER_ENABLED` | - | Set it to `true` to enable the Swagger UI in staging or in production. It is always on in `local` and `development` |
| `DB_HOST` | `localhost` | PostgreSQL host, or a list `host[:port],...` of a primary and its standbys. With a list, each pool connects to the first host that accepts writes, as libpq does with `target_session_attrs=read-write`, and moves to the next host after a refused connection or a standby (`src/postgres-hosts.ts`). Promoting a standby and stopping the old primary is the work of the failover manager. The CI job `Pool – two nodes` runs the drill (`deploy/ci/postgres-failover.sh`) |
| `DB_PORT` | `5432` | PostgreSQL port, and the port of each entry of a `DB_HOST` list that names none |
| `DB_NAME` | `my-db` | Database name |
| `DB_USER` | `postgres` | The administrator login of the database. Only the boot steps use it: the migrations, the seeders and the roles below |
| `DB_PASSWORD` | `password` | The password of `DB_USER`. The container entrypoint starts the server without it |
| `DB_REGIONAL_PASSWORD` | `regional-password` | Necessary. The password of the login role `app_regional` of the regional data source, which reads and writes only the regional schema. The boot steps (and `npm run migrations:run`) create the role and set the password |
| `DB_SETTINGS_PASSWORD` | `settings-password` | Necessary. The password of the login role `app_settings` of the settings data source, which reads and writes only the `settings` schema |
| `SETTINGS_DB_HOST`, `SETTINGS_DB_PORT`, `SETTINGS_DB_NAME`, `SETTINGS_DB_USER`, `SETTINGS_DB_PASSWORD` | - | Optional. The database of the settings data source and its administrator login (`settingsConnection` of `src/postgres.config.ts`). Each key that is not set takes the `DB_*` value, so with none of them both data sources use one database in two schemas, as production does. `npm run db:create-settings` creates the database of `SETTINGS_DB_NAME` for a test run; the CI server job runs the e2e on such a database |
| `SETTINGS_REPLICATION_PASSWORD` | - | Optional, the home pool only (`src/settings-replication.ts`). The boot steps create the role `app_replication` with this password and the publication `app_settings`. They refuse it while the regional database is on the same Postgres server, because a replication role can read every change of its server through a logical slot, and while the server has no limit in `max_slot_wal_keep_size`, because the slot of a pool that is down would fill its disk. The entrypoint starts the server without it |
| `SETTINGS_PRIMARY_URL` | - | Optional, a pool of another region only. The boot steps create a read-only replica of the settings in the database of `SETTINGS_DB_*`, which subscribes to this `postgresql://` URL, and wait until it is complete. The settings schema must be empty before the first start. Outside `ENVIRONMENT=local` the URL must set `sslmode=verify-full`. The entrypoint starts the server without it |
| `DB_SCHEMA` | `public` | The schema of the regional tables. The settings tables are in the `settings` schema |
| `DB_LOGGING` | `["warn","error","slow"]` | TypeORM logging levels. The value `"slow"` logs a query that takes more than `DB_SLOW_QUERY_THRESHOLD` |
| `DB_SLOW_QUERY_THRESHOLD` | `200` | Slow query threshold in milliseconds |
| `DB_LOGGER` | - | TypeORM logger type, for example `advanced-console` or `file`. A value replaces the default logger |
| `REQUEST_LOG_LEVEL` | `all` | Request logging level. `all` logs each request. `warn` logs a 4xx and a 5xx. `error` logs a 5xx. The logged URL never carries the value of a `code`, `state` or `token` query parameter |
| `DATA_REGION` | `intl` | Necessary. The data region of this deployment (a cell): `intl` or `ru` (`DATA_REGIONS`). Another value aborts the boot. The JWT issuer is `nexus-api@<region>`, so a cell refuses a token of another cell. A set key of an integration outside its regions in `REGION_INTEGRATIONS` also aborts the boot (Paddle, Turnstile, Google and Facebook OAuth: `intl`; YooKassa: `ru`; VK: both). `docker-compose.yml` sets it from `CELL` (`intl` when `CELL` is not set), and that value wins over the env file |
| `JWT_ALGORITHM` | `HS256` | Signing algorithm: `HS256` (symmetric) or `RS256` (asymmetric). The server uses `HS256` when the variable is not set; `.env.example` sets `RS256`, the recommended value |
| `JWT_SECRET` | - | Symmetric secret, a minimum of 32 characters, that is the 256-bit key size RFC 7518 makes necessary for HS256. It is necessary when `JWT_ALGORITHM=HS256` |
| `JWT_PRIVATE_KEY` | - | RSA private key PEM in base64. It is necessary when `JWT_ALGORITHM=RS256` |
| `JWT_PUBLIC_KEY` | - | RSA public key PEM in base64. It is necessary when `JWT_ALGORITHM=RS256` |
| `JWT_MIN_IAT` | - | A Unix timestamp. The server rejects a token that it issued before this value. Use it during key rotation. `scripts/cell.sh restore` sets it to the restore time |
| `JWT_EXPIRATION` | `3600` | Access token lifetime in seconds, that is 1 h. The minimum is `120`, because the client refreshes 60 s before the expiry |
| `JWT_REFRESH_EXPIRATION` | `604800` | Refresh token lifetime in seconds, that is 7 days |
| `SESSION_ABSOLUTE_MAX_MS` | `2592000000` | Absolute lifetime of one session in milliseconds, that is 30 days. A refresh keeps the session id and does not extend this bound, thus it is the only limit on a device that refreshes on schedule. A refresh at or past it answers 401 `errors.auth.sessionExpired` and deletes every row of the session. Use `0` to disable the cap. A non-zero value below `JWT_REFRESH_EXPIRATION * 1000` aborts the boot, and the default rises to that window when the window is longer |
| `GOOGLE_CLIENT_ID` | - | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | - | Google OAuth client secret |
| `FACEBOOK_CLIENT_ID` | - | Facebook OAuth client ID |
| `FACEBOOK_CLIENT_SECRET` | - | Facebook OAuth client secret |
| `VK_CLIENT_ID` | - | VK OAuth client ID |
| `VK_CLIENT_SECRET` | - | VK OAuth client secret |
| `CLIENT_URL` | - | Necessary: a missing or malformed value aborts the boot. The local value is `http://localhost:4200`. Client URL for the OAuth callback redirects, the links in the mail and the billing return pages; on a pool whose region has an API host of its own, also the one `Origin` accepted on a request other than GET, HEAD or OPTIONS (the pool refuses to start without it) |
| `MFA_ENCRYPTION_KEY` | - | Base64 of 32 random bytes. It encrypts the two-factor secret column with AES-256-GCM, because a code check needs the original secret back and thus a hash is the wrong tool. While the value is empty, two-factor enrolment answers HTTP 501 and the rest of the application is unchanged. A value that decodes to any other length stops the boot |
| `MFA_REQUIRED_FOR_ADMINS` | `false` | Set to `true` to make two-factor authentication mandatory for every account that holds a super role. Such an account signs in and reaches its profile as before, but no route behind an authorization check answers it until the enrolment is complete. The requirement stays off while `MFA_ENCRYPTION_KEY` is empty, because enrolment is unavailable in that state |
| `ADMIN_EMAIL` | - | Email address of the initial administrator. The server makes the account at startup when it does not exist. It skips this step when the value is empty |
| `ADMIN_PASSWORD` | - | Password of the initial administrator |
| `ADMIN_NAME` | `Admin` | Full name of the initial administrator |
| `SMTP_HOST` | - | SMTP server host. When it is empty, the server writes each email to the console |
| `SMTP_REGION` | - | The data region of the SMTP provider: `intl` or `ru`. Necessary when `SMTP_HOST` is set, because the host name does not tell it. Each cell accepts only a provider of its own region (`smtpProviderRegions` of `REGIONS`); another value aborts the boot. `docker-compose.yml` sets it to the region of the cell, whose `mail` relay sends |
| `SMTP_PORT` | `587` | SMTP server port |
| `SMTP_SECURE` | - | The value `true` forces implicit TLS. When it is empty, the server uses STARTTLS on port 587 and implicit TLS on port 465. TLS is always necessary |
| `SMTP_USER` | - | SMTP username |
| `SMTP_PASS` | - | SMTP password |
| `SMTP_FROM` | `noreply@example.com` | Sender email address |
| `SMTP_DKIM_SELECTOR`, `SMTP_DKIM_PRIVATE_KEY` | - | The DKIM selector and the base64 of the PEM private key. Set both or neither. With both, the server signs each message for the domain of `SMTP_FROM`. A key that does not parse aborts the boot |
| `REDIS_URL` | - | Redis connection URL. Necessary in production: `main.ts` refuses to start a production process without it (`assertProductionRedis`), because each node keeps its single-use ledgers, attempt counters, rate limits, cache versions and SSE registry in Redis. Optional in the other environments, where the server keeps that state in the memory of the process. The form `redis-sentinel://[[user]:password@]host[:port],...[/db]?name=<master>` names sentinels (port 26379 by default) and the master group: each Redis client of the server asks them for the master and follows a failover (`src/common/utils/parse-redis-connection.ts`). The credentials and the database are those of the Redis nodes; the sentinels take none. A sentinel monitors the address of the master and a replica follows the address of its master, not a container name: the lookup of a stopped container blocks both, and no failover happens. The CI job `Pool – two nodes` runs the drill (`deploy/ci/redis-failover.sh`) |
| `E2E_REDIS_DB` | `15` | For a test only. `npm run test:e2e` uses this logical Redis database, and it clears the database before each run. The value must not be `0`. Refer to [E2E Tests](#e2e-tests-jest) |
| `REDIS_FULL_URL` | - | For a test only. `test/redis-full.e2e-spec.ts` fills this Redis to its `maxmemory` and clears it with `FLUSHALL`, so it must be a Redis of its own (`redis-full` of `server/docker-compose.yml`, `redis://localhost:6380`). The suite skips without it |
| `E2E_SETTINGS_PORT` | - | For a test only. The port of the Postgres server of the settings primary of `test/region-topology.e2e-spec.ts` on `DB_HOST` (`postgres-settings` of `server/docker-compose.yml`, `5433`). The server of the replicas connects to it by the container name `postgres-settings`. The suite skips without it, and without `SMTP_HOST` |
| `AUDIT_LOG_RETENTION_DAYS` | `90` | Days to keep an audit log entry before the nightly deletion |
| `CAPTCHA_PROVIDER` | - | The CAPTCHA vendor of this cell for `/register`, `/forgot-password` and `/resend-verification`: `turnstile`, or empty for no CAPTCHA. The boot is refused when a key of the selected vendor is empty, and when a key of a vendor that is not selected is set. Turnstile receives the IP of the caller, thus it runs only in an `intl` cell. Refer to [Enabling CAPTCHA in production](#enabling-captcha-in-production) |
| `TURNSTILE_SITE_KEY` | - | Cloudflare Turnstile site key, which is public. Necessary when `CAPTCHA_PROVIDER` is `turnstile`. Get a true pair at `dash.cloudflare.com`, then Turnstile, then Add site; it is free. The test keys (`1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`) operate for local development and for CI. They are public and give no protection in production |
| `TURNSTILE_SECRET_KEY` | - | Cloudflare Turnstile secret key for the `siteverify` calls of the server. Necessary when `CAPTCHA_PROVIDER` is `turnstile` |
| `PWNED_PASSWORDS_RANGE_URL` | `https://api.pwnedpasswords.com/range` | Range endpoint of the breached-password blocklist. Every path that SETS a password asks it, sending only the first five hex characters of the SHA-1 of the candidate. Point it at a self-hosted mirror when outbound access to the default host is closed. The check fails open, so an unreachable endpoint accepts the password and increments `password_breach_lookups_total{outcome="unavailable"}` |
| `DB_POOL_MAX` | `10` | Maximum number of PostgreSQL connections of one node, at least `2`. `splitPoolMax` (`src/data-sources.ts`) divides it between the regional pool and the settings pool: the settings pool takes a fifth, at least 1, so the sum does not grow |
| `DB_POOL_IDLE_TIMEOUT` | `30000` | Milliseconds before the pool closes an idle connection |
| `DB_POOL_CONNECTION_TIMEOUT` | `5000` | Milliseconds to wait for a connection before an error |
| `SERVER_NODES` | `1` | The server nodes of the pool, the same value on each node; `docker-compose.yml` sets `deploy.replicas` from it. In production the deploy writes it into the root `.env` of the pool from `serverNodes` of `.github/deploy-pools.json`. The boot steps refuse to start when `(SERVER_NODES + 1) * DB_POOL_MAX + 5` exceeds the connections that a database server allows (`assertConnectionBudget`, `src/connection-budget.ts`); the `+ 1` is the extra node of a rolling deploy. The gauge `server_nodes_expected` reports it, and the alert "Server node lost" compares it with the nodes that answer |
| `CORS_ORIGINS` | - | Permitted origins, separated by commas, for example `https://app.example.com,https://admin.example.com`. Production rejects the value `*`. A pool whose region has an `apiSubdomain` permits the origin of `CLIENT_URL` only and refuses to start when this variable is set |
| `TRUSTED_PROXIES` | - (local), `loopback,<PROXY_SUBNET>` (docker-compose) | The Express `trust proxy` setting. It is necessary behind a reverse proxy, thus `req.ip` gives the true client. Refer to [Deployment behind a reverse proxy](#deployment-behind-a-reverse-proxy). It accepts `loopback`, `linklocal`, `uniquelocal`, a list of IPs and CIDRs separated by commas, a hop count such as `1`, or `true`. The application has no built-in default, thus an empty value disables the setting. The `docker-compose.yml` file of the repository sets `loopback` and the subnets of the proxy network of the cell (`PROXY_SUBNET`, which `scripts/pool.sh` reads from the network), thus a container on another network cannot choose the client address. To change it, export `TRUSTED_PROXIES` in the shell |
| `PADDLE_API_KEY` | - | Paddle server API key. Use it with `PADDLE_WEBHOOK_SECRET`. The two values are necessary before Paddle counts as configured |
| `PADDLE_WEBHOOK_SECRET` | - | Paddle webhook HMAC secret for the signature verification |
| `PADDLE_ENVIRONMENT` | `sandbox` | Paddle environment: `sandbox` or `production`. The server API client and Paddle.js in the browser use the same value |
| `PADDLE_CLIENT_TOKEN` | - | Public client-side token of Paddle.js (`test_...` for sandbox, `live_...` for production). `GET /api/v1/billing/paddle-config` gives it to the browser. Without it no Paddle payment can complete |
| `YOOKASSA_SHOP_ID` | - | YooKassa shop ID. Use it with `YOOKASSA_SECRET_KEY`. YooKassa counts as configured only when the two values and `REDIS_URL` are set, because the renewal queue needs Redis. With the keys and no `REDIS_URL`, the server logs a warning and refuses new YooKassa checkouts |
| `YOOKASSA_SECRET_KEY` | - | YooKassa secret key |
| `YOOKASSA_VAT_CODE` | `1` | VAT code on each 54-FZ receipt line. The range is 1 to 6, and the value depends on the tax regime. The value `1` means "no VAT" |
| `BILLING_PROVIDER_TIMEOUT_MS` | `20000` | Deadline of one provider API call. Neither SDK sets a transport timeout. Without this deadline, a stalled socket blocks the sequential renewal scan and holds a webhook delivery open with no end. The deadline bounds our call and not the request of the provider. Maximum `120000`, because the lease of a plan change is sized from it |
| `GEOIP_DB_PATH` | - (local), `/app/server/geoip/dbip-city-lite.mmdb` (Docker image) | Path of the DB-IP Lite city database (MMDB) that resolves the location of a session from its IP address. Without it, the session list shows the address with no location. Refer to "Active sessions" |
| `BILLING_WEBHOOK_IP_ALLOWLIST` | - (local), provider egress ranges (docker-compose) | IPs and CIDRs that can call `/billing/webhooks/*`, separated by commas. Each other source gets a `403` before any webhook processing. An empty value disables the check. A malformed entry stops the startup. Behind a reverse proxy the check needs `TRUSTED_PROXIES`. Refer to [Billing webhook source-IP allowlist](#billing-webhook-source-ip-allowlist) |
| `BILLING_WEBHOOK_RETENTION_DAYS` | `90` | The age, from `received_at`, at which the daily sweep deletes a settled webhook delivery from the idempotency ledger. The sweep never deletes a `received` row or a `dead_letter` row. The sweep is a queue job, thus it runs only with `REDIS_URL` set |
| `BILLING_WEBHOOK_PAYLOAD_RETENTION_DAYS` | `7` | The age at which the sweep clears the stored event of a settled delivery, before it deletes the row. The system never replays a `processed` row, thus it keeps the payload for this time for triage only. Set this value below `BILLING_WEBHOOK_RETENTION_DAYS`. If not, the sweep deletes the row before it clears the payload |

## Architecture

### Module Structure

<!-- doc-inventory: tree root=server/src complete=server/src/modules -->
```
src/
├── common/
│   ├── dtos/               # CursorPaginationQueryDto, CursorPaginatedResponseDto<T>,
│   │                       #   EntityCursorQueryDto
│   ├── utils/              # escapeLikePattern, hashToken, withTransaction,
│   │                       #   extractAuditContext, cursor encode/decode,
│   │                       #   applyKeysetPagination, issueMailedToken,
│   │                       #   cache-version-counter, failed-attempt-counter,
│   │                       #   single-use-token-ledger, redis-client,
│   │                       #   money-column.transformer
│   └── validators/         # is-safe-mongo-query, permission-condition-shape,
│                           #   property-is-defined
└── modules/
    ├── core/               # Dynamic root module: config, cache, database, filters,
    │                       #   health, metrics, schedule
    ├── auth/               # Authentication, OAuth, RBAC: roles, permissions, resource
    │                       #   catalog, CASL ability factory, guards
    ├── audit/              # Audit log service, decorator, interceptor, entity
    ├── mail/               # Email delivery
    ├── notifications/      # SSE push hub and the stored notices of each user
    ├── feature-flags/      # Flag entities, resolver, admin API, guard, middleware
    ├── billing/            # Subscriptions, invoices, providers, rating, renewals,
    │                       #   webhooks, credits, one-time purchases
    ├── entitlements/       # EntitlementService and EntitlementGuard, a peer of auth
    │                       #   and billing
    └── users/              # User CRUD
```

The controllers of a module are in `<module>/controllers/`. A sub-feature folder with its own
service or module (`auth/captcha/`, `billing/webhooks/`, `core/health/`, `core/metrics/`) and the
one-controller `notifications/` module keep their single controller beside the service.
`npm run check:controllers` enforces this layout.

The subsections below give the detail of each directory.

#### common

`common/dtos/` holds the cursor pagination DTOs. Each list endpoint uses them.

`common/utils/` holds the shared utilities. They are `escapeLikePattern`, `hashToken`,
`withTransaction`, `extractAuditContext`, the cursor encoder and decoder, and
`applyKeysetPagination`. It also holds `issue-mailed-token.util.ts`, `cache-version-counter.ts`,
`failed-attempt-counter.ts`, `single-use-token-ledger.ts`, `redis-client.ts` and
`money-column.transformer.ts`.

`issue-mailed-token.util.ts` issues every one-time token that is sent by mail: email verification,
password reset and email change. The token is 32 random bytes. The database keeps only its hash.

`redis-client.ts` gives the raw Redis client behind the cache, or null for the in-memory fallback.
The version counter, the attempt counter and the single-use ledger use it. It also holds the
warning that these classes write when Redis fails. The warning is written once in 30 seconds.

`single-use-token-ledger.ts` records that a short-lived bearer credential was spent, so a second
presentation of the same value is refused. With Redis the claim is one conditional write,
`SET NX PX`, whose reply says whether this caller won the key. Thus two simultaneous presentations
cannot both proceed. The raw Redis client is used for the same reason the version counter uses it:
Keyv gives no conditional write. Without Redis one process owns the ledger, and the claims in flight
are also reserved synchronously, because the read and the write are two awaits. A ledger that cannot
record the claim fails closed: the claim is refused. A full Redis under `noeviction` refuses writes,
and accepting the claim then would reopen every spent value.
There are three consumers. `POST /auth/oauth/exchange` claims the `jti` of the `oauth_data` cookie,
and `POST /auth/oauth/signup` the `jti` of the `oauth_signup` cookie under `oauth-signup:spent:`,
after the region check of the country, so a refused country leaves the cookie unspent.
`AuthService.isValidReauthProof` claims the `jti` of a `reauth_proof` under the prefix
`reauth-proof:spent:`, so one provider round trip authorises one sensitive change. That claim runs
after every other check on the proof, thus a proof offered for the wrong operation is refused and
stays unspent. A proof that carries no `jti` cannot be recorded, thus it is refused.

`common/validators/` holds `is-safe-mongo-query` and `permission-condition-shape`. It also holds
`property-is-defined.ts`.

`property-is-defined.ts` supplies the `@ValidateIf` condition. That condition replaces
`@IsOptional()` on an optional field whose consumer reads the value instead of a default. Three
examples of such a consumer are a NOT NULL column, a bounds check and a provider call. Thus an
explicit `null` is a 422 and the server does not pass it on. A DTO that `PartialType` builds passes
`{ skipNullProperties: false }` for the same reason.

#### core

`config/` uses `@nestjs/config` and loads `.env`. `config-validation.schema.ts` holds the Joi
validation for the bootstrap. It coerces the types and applies the defaults. A malformed variable, or
a missing necessary variable, stops the startup. Each default is a named constant, and a reader of a
variable has no fallback of its own: it calls `getOrThrow()`. The server ESLint refuses a literal
default in the schema and a `get('KEY') ??`, `get('KEY') ||` or `get('KEY', fallback)` in
`src/`.

`cache/` uses `@nestjs/cache-manager`. `redis-cache.store.ts` registers the `@keyv/redis` adapter
under the `stores` option, which is plural. The provider factory ignores a singular `store` option
silently, and the cache then degrades to an in-memory cache in each process.

The cache falls back to memory when `REDIS_URL` is empty. A connection timeout of 1 s stops an
unreachable Redis from holding a request, and the server then serves the data with no cache.

`database/` holds the TypeORM and PostgreSQL configuration.

`filters/` holds `GlobalExceptionFilter`. It gives a standard error response and maps a DB error.

`interceptors/response-serializer.provider.ts` holds `RESPONSE_SERIALIZER`, a global
`ClassSerializerInterceptor`. It removes the `@Exclude()` fields and applies the
`@SerializeOptions` groups of the controller on each route, and on each SSE event. A controller does
not register its own serializer. A test that mounts a controller without `CoreModule` adds
`RESPONSE_SERIALIZER` to its providers.

`logger-options.ts` holds `buildLoggerOptions(ENVIRONMENT)`, the `nestjs-pino` configuration. The
Nest `Logger` gives each argument after the message to pino as a printf value, and pino drops a
value with no placeholder. Thus `logger.error('msg', err)` wrote no cause and no stack. A
`hooks.logMethod` hook moves the first `Error` after the message into the `err` field.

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
[Alerting](../docs/operations/alerting.md).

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
a value that the caller sent. `test/metric-labels-no-personal-data.e2e-spec.ts` refuses a label that
holds a user id, an email or an IP address.

`password_breach_lookups_total{outcome="unavailable"}` needs an alert. The breached-password check
fails open, so a blocklist that stops answering is silent in every other signal: registrations keep
succeeding and no error rate moves. That counter is the only place the gap shows.

`audit_write_failures_total{action}` counts the audit rows that a fire-and-forget write lost (a
self-service action, a refusal, a billing administrator route). The action took effect without
its row. Each `AuditAction` value starts at 0, and the Grafana rule "Audit rows lost" alerts on any
increase in 15 minutes. A shutdown waits for the open fire-and-forget writes and the runs of the
scheduled jobs, for at most 5 s in all (`ShutdownWaitService` of `core/shutdown-wait.service.ts`),
and logs at error the count of tasks that did not end, because the counter stops with the process.

`schedule/` uses `@nestjs/schedule` for the cron jobs. Each node of a pool fires each cron job, and
`runOncePerPool` (`common/utils/pool-lock.util.ts`) lets one node run it: the node that gets the
Postgres advisory lock of the job runs it, and the others skip that fire. Each `@Cron` and
`@Interval` method runs its body through `ShutdownWaitService.run`, so a shutdown waits for a run
that started, and a fire after the shutdown starts does not run. Nest closes the data sources after
that wait; the Redis bus publisher closes then too, so a push of the run still reaches the other
nodes.

#### auth

`controllers/` holds `AuthController`, which includes `GET /permissions`. It also holds
`OAuthController` and `RbacController`.

`services/` holds `AuthService`, `OAuthService`, `TokenGeneratorService`, `RefreshTokenService`,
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
each resource outside `RESOURCE_NAMES` (`auth/constants/resource-names.ts`), the closed list of the
names that `@RegisterResource` accepts. A new controller adds its name there, and a removed one
removes it; the compiler and `npm run check:permissions` refuse a difference.

`utils/auth-cookies.ts` holds `AuthCookies`, the one owner of the auth cookies: the `Secure`
decision, the refresh cookie (`SameSite=strict`) and its lifetime, and the short-lived cookies
(`SameSite=lax`) that the OAuth flows write: `oauth_data`, the link and re-authentication intents
and the re-authentication proof. The auth controllers, the OAuth provider guard and the OAuth
exception filter use it. It calls `common/utils/host-cookie.ts`. In the auth module, only the OAuth state store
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

`SessionIssuerService.issueSession(user, client)` is the single place where a sign-in becomes a session. It
generates the tokens, persists the refresh token, and then prunes the sessions to the resolved
allowance. `AuthService.login` delegates to it and holds no session logic, and every sign-in reaches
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
change. The other handlers of that event keep the default suppression.

`entities/` holds `RefreshToken`, `OAuthAccount`, `Resource` and `Action`.

`enums/` holds `OAuthProvider`.

`dto/` holds `LoginDto`, `RegisterDto`, `UpdateProfileDto`, `VerifyEmailDto`, `ForgotPasswordDto` and
`ResetPasswordDto`.

#### audit

`audit.service.ts` holds `AuditService`. It records the security-sensitive actions of `AuditAction` in the `audit_logs`
table. `log()` truncates `actorEmail`, `targetId`, `targetType`, `ipAddress` and `requestId` to
`AUDIT_FIELD_MAX_LENGTH` (255) before the insert. The columns are unbounded `varchar`, and some of
the values reach the row without a DTO: `POST /auth/login` takes no body DTO (`LocalStrategy`
applies the address cap first, and this truncation is the second layer), and `req.ip` is resolved
from a proxy header. The mock `logAudit` applies the same truncation.

`audit-api.module.ts` holds `AuditApiModule`, the read API of the log: `AuditLogListService`
(`applyList` over `AUDIT_LOG_LIST_QUERY`) and `controllers/audit-logs-admin.controller.ts`
(`GET /admin/audit-logs`, resource `audit`, `search:AuditLog`). It is a module of its own because
the controller needs `AuthModule` for `@Authorize`, and `AuthModule` writes its rows through the
global `AuditModule`: a separate module keeps both edges one-way. `created_at` is `timestamptz(3)`, the precision of a keyset cursor.

`../../common/utils/audit-context.util.ts` holds `extractAuditContext(req)`. It reads `req.ip` and
`req.requestId`, which is the value `RequestIdMiddleware` validated. It never reads the raw
`x-request-id` header, so the audit row, the response header and the log line always agree.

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

#### mail

`mail.service.ts` sends the email messages for the verification and the password reset.

#### roles

`controllers/` holds `RolesController`. It has the CRUD operations, the permission operations and the
user assignment at `/api/v1/roles`.

`services/` holds `RoleService`, `PermissionService` and `PolicyEvaluatorService`.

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

#### notifications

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

`notifications.listener.ts` holds the `@OnEvent()` handlers. They react to `UserDeleted`,
`UserCreated`, `UserUpdated`, `UserRestored`, `RolePermissionsChanged` and `SettingsChanged`,
and each one pushes a message. `SettingsChanged` is a batch of the settings change log
(`core/settings-change-log/`): a change of a `roles` row sends `user_list_stale` to the clients
that may search users, and a change of `resources`, `permissions` or `actions` sends
`permissions_updated` to every connected user, because a holder of a grant on a resource can be
in any role. `RolePermissionsChanged` comes from the RBAC listener of the same batch, with the
holders of each changed role.

**Settings change log.** Triggers on the 9 settings tables write `settings_change_log` for each
change, whatever wrote it. A settings write of a service takes the log lock first
(`lockSettingsLog`) and, after its commit, waits for `SettingsChangeLogService.applyPending`, so
the request answers after the caches of the pool are dropped. A poll every 5 s applies the
entries of seeders and direct SQL writes. With Redis one node of the pool applies each entry;
with the memory cache each process applies every entry. `docs/design/architecture.md` section 12.8
(MR-20, MR-D2) has the design.

`user-notifications.service.ts` owns the table `user_notifications`: `notify(userId, content)`
stores a notice, pushes `notification_created` and sends the mail through
`MailService.sendUserNotice`; `list`, `unreadCount` and `markRead` filter on the user of the
token. `BillingNoticesListener` in the billing module is its caller (`docs/design/billing-design.md`
section 25).

`notifications.controller.ts` holds `GET /`, `GET /unread-count`, `POST /:id/read` and
`GET /stream`. For the stream, the `@Sse()` decorator returns
`NotificationsService.openStream()`: the events of the connection, merged with a heartbeat each
30 s. The stream opens with one heartbeat frame, thus the client knows at once that it is live
and can reload the state that it missed while it was not connected. Each heartbeat also checks the session of the stream (`RefreshTokenService.hasLiveSession`).
When the session has ended, the stream sends `session_invalidated` as the last frame and ends.

#### feature-flags

`feature-flags.module.ts` registers `TypeOrmModule.forFeature([FeatureFlag, FeatureFlagRule])`. It
registers no middleware.

`entities/` holds `FeatureFlag` and `FeatureFlagRule` with a cascade, plus their entity-contract
files.

`services/feature-flag.service.ts` holds the CRUD operations. A PATCH with `If-Match` gives a 412 on
an optimistic-lock conflict (RFC 9110 §13.1.1); the controller sends the `ETag` of the version. The key check sits above the version comparison, because the version
goes into the `UPDATE ... WHERE` clause. Thus a request that is stale and duplicate-keyed gives
`errors.featureFlags.keyExists`. `create` and `update` accept an optional `rules` array. When it is
present, the flag row and the full rule set are written in one transaction, so a failed rule write
also rolls back the flag write. The service validates each rule payload after the lookup (the 404 of
`findOne`, or the 409 of a taken key) and before the transaction opens. The shape of a rule is
validated above that point, by the `ValidationPipe` on the `rules` field of `CreateFeatureFlagDto`.
A request without `rules` keeps the stored rules.

`services/feature-flag-resolver.service.ts` does the evaluation. It caches the flag list only, not a
result for each user. A flag change deletes the list and increments an in-process generation, so a
load that started before the change does not write its rows to the cache.

`services/attribute-registry.service.ts` is the extensibility seam. Another module calls
`registerAttribute(key, resolver)` from its `onModuleInit` method.

`controllers/feature-flags-admin.controller.ts` holds 8 administrator endpoints below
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

`controllers/feature-flags.controller.ts` holds `GET /feature-flags` with `@OptionalAuth()`. An
authenticated caller gets each flag that resolves true plus each public flag, and the server omits a
disabled non-public flag. An anonymous caller gets the public flags only.

`constants/feature-flag-metadata.constants.ts` holds `FEATURE_FLAG_KEY`. It lives here and not in the
decorator, thus the guard and the decorator do not import each other. Refer to the barrel and cycle
rules in `CONTRIBUTING.md`, "Import hygiene and barrels".

`decorators/require-feature.decorator.ts` holds the `@RequireFeature('key')` convenience decorator.
RBAC stays the true gate.

`guards/feature-flag.guard.ts` returns 404 against enumeration when the named flag is disabled for
the caller.

`utils/anon-id-cookie.ts` reads and writes the `nxs_anon_id` cookie. Only `GET /feature-flags`
uses it: for an anonymous caller, and for a signed-in caller while a live rule has
`bucketBy: 'device'`. The cookie uses `SameSite=Lax`, `Secure` in each
environment other than `local`, a life of 1 year and `httpOnly=true`. Outside `local` its name is
`__Host-nxs_anon_id`, and the read ignores a bare `nxs_anon_id`, because a sibling host can plant
that name to pick the rollout bucket of a visitor. The read also ignores a value that is not a UUID
(`ANON_ID_PATTERN`), because each value the server issues is a UUID.

`listeners/feature-flag-changed.listener.ts` reacts to `SettingsChangedEvent`, a batch of the
settings change log that changed `feature_flags` or `feature_flag_rules`, whatever wrote it (the
admin routes, a role rename or delete that rewrote role rules, a seeder, SQL). It resets the whole
cache, so it does not need to know which flag changed, and calls `pushToAll` over SSE, through a
coalescing window of 500 ms. It does not handle
`UserRoleChangedEvent`: a role change ends the sessions of the user, and the next sign-in loads the
flags.

`utils/validate-rule-payload.util.ts` wraps the shared `parseFeatureFlagRulePayload`
(`shared/src/utils/feature-flag-rule-payload.ts`) and throws its message as a 422. That function
validates the payload of each rule type separately, and the mock server calls it too, so both reject
with the same text. It rejects a custom attribute key that the registry does not hold. The value check itself is the shared
`attributeValueError`, which the mock server and the admin rule editor also call, thus the client
blocks a save that this file would reject. That shared function reads `toTimestamp` from
`shared/src/utils/feature-flag-timestamp.ts` and not from the evaluator, because the evaluator opens
with `node:crypto` and the client bundles the validator.

#### billing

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
  (`docs/design/billing-design.md` section 23).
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
  a re-bind that was created before the removal saves no card (section 24 of the billing design).
- `GET region` and `PUT region` read and write the `auto`, `ru` or `world` override. The write has an
  active-subscription guard, as in section 19 of the billing design. Both responses carry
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

The reserve and release primitives are in `utils/refund-reservation.util.ts`. The self-service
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

**Events (`events/billing.events.ts`).** The events are `SubscriptionActivated`,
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
verify, and the answer is a 400.

`PaddleProvider` is the true Paddle client:

- `verifyAndParseWebhook` uses `webhooks.unmarshal` for the HMAC verification, and it makes a
  `NormalizedEvent` object. A subscription event and a one-time transaction carry the paid `items[].price.id`
  values as `providerPriceIds`. The reducer finds the plan or the product from them, never from the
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
remainder. It refunds the old plan and charges the new plan, as in section 17.4 of the billing
design. The amounts come from `prorationAmounts` in `shared/src/utils/billing-rules.ts`, which the
mock server also calls.

**Renewals.** `RenewalService` is the renewal loop of the self-managed (YooKassa) provider. Section 8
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
claims the row through `subscriptions.renewal_notice_for` (`docs/design/billing-design.md` section 25).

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
  before the charge, that is `change-charge:`, as `utils/charge-keys.util.ts` says. The `renewal:` and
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

#### entitlements

`EntitlementsModule` is a PEER of auth and of billing. It is not a subdirectory of either one,
because the two import it.

`entitlements.module.ts` imports only
`TypeOrmModule.forFeature([Customer, CustomerGrant, Plan, Subscription])`. It has no edge to auth.
Thus `AuthModule -> EntitlementsModule` and `BillingModule -> EntitlementsModule` are both one-way,
and the existing `BillingModule -> AuthModule` edge stays acyclic. There is no `forwardRef`.

`BillingModule` re-exports the module. Thus a consumer that imports `BillingModule` continues to
resolve the service and the guard with no change.

The module reads four row types from `billing/entities/`. That is a schema dependency and not a
behavioral one.

`entitlement.service.ts` supplies `capabilitiesFor(userId)`. A subscription with the status active,
trialing or past_due in the grace window gives `plan.entitlements` (`entitledSubscription`, which
`MeteringService` also reads, with the id of the subscription). Else a credit balance above 0 gives the pay-as-you-go plan `usage`,
which has every capability. Else the result is the Free entitlements. The result is the union with
the active `CustomerGrant` rows, that is the grants that are not revoked and not expired, from a paid
one-time sku purchase. A delta that moves the balance across 0 emits `CreditBalanceCrossedEvent`,
which invalidates the cache of that user.

The per-user cache key carries the `CacheVersionCounter` value of that user
(`common/utils/cache-version-counter.ts`), which `invalidateUser` increments on a subscription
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

`EntitlementChangedListener` is NOT here. It stays in `billing/listeners/`, because it binds events
that billing owns and pushes through `NotificationsService`.

#### users

`controllers/` holds `UsersController`. It has the CRUD operations and the search. Each endpoint uses
`@Authorize([action, 'User'])`.

`services/` holds `UsersService`.

`entities/` holds the `User` entity and the `UserRole` entity (`user_roles`, one row for each role that a user holds). `User.roles` is not a relation: `utils/user-roles.ts` reads the membership rows, then the roles, in two queries with no join, because the roles are settings and the memberships are personal data.

`dto/` holds `CreateUserDto`, `UpdateUserDto` and `UserResponseDto`. `UserResponseDto` is the public
form, and its `roles` field is a `RoleResponse[]` array. `AdminUserResponseDto` extends
`UserResponseDto`. It adds `lockedUntil`, and its `roles` field is a `RoleAdminResponseDto[]` array.

### Request Pipeline

```
Request -> Global Middleware (Compression, CookieParser, CORS)
        -> Module Middleware
        -> Guards (JwtAuthGuard, RolesGuard)
        -> Interceptors (global ClassSerializer with @SerializeOptions, custom)
        -> Pipes (ApiValidationPipe: body 422, query and path 400; custom)
        -> Controller Handler
        -> Interceptors (response phase)
        -> Response
```

On an exception, `GlobalExceptionFilter` catches each error. It returns a standard error response
with a timestamp, the path and a message for the user. It maps a TypeORM error by its PG error code.
A body-parser 4xx with `expose` set, such as the 413 for a body over 100 kB, keeps its status and
message. An unknown error becomes a generic 500.

### Authentication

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
of the same device holds. `AuthService.logoutSession` deletes every row of one session, which is what
`POST /auth/logout` calls. `AuthService.revokeAllUserSessions` deletes every row of the account and
stamps `tokenRevokedAt`; it belongs to the password change and to the other account-wide paths. It is
the only owner of that pair: the session-revocation and role-change listeners call it.
`AuthService.endPresentedSession` deletes the session of the refresh cookie that a sign-in request
carries, whatever account owns it, because the browser replaces that cookie. `POST /auth/login` and
the second-factor routes call it before the new session is issued, so the session limit does not
evict another device. `POST /auth/oauth/exchange` issues the provider sign-in session for the same
reason: the provider callback is a cross-site redirect that carries no `sameSite: strict` cookie, so
a session issued there would be counted before the replaced one ends.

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

The state is `FailedAttemptCounter` (`common/utils/failed-attempt-counter.ts`), not a column. With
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

Every reader of `contracts/routes/` (`check:routes`, `check:route-policy`, `check:scenarios`, the
`check-auth-coverage` e2e suite and the mock `contract.spec.ts`) uses the one loader
`shared/src/utils/route-contracts.ts`. It validates each entry against one schema before it
returns: an unknown key, a wrong type, a duplicate route, or a `writes` permission that no `access`
checks stops every reader with the same message. Before this loader, an `expectedStatus` written as
the string `"401"` passed every check and dropped the route from `check-auth-coverage` without a
failure.

**Request scenarios** (`contracts/scenarios/`) state the result of one request: the actor, the state
before the request, the status, the `errorKey` and the audit rows it writes (the action, or the
action with its reason and target). The e2e suite
`test/scenarios.e2e-spec.ts` runs them against the real server and database, and
`mock-server/src/__tests__/scenarios.spec.ts` runs the same files against the mock server. Thus a
difference between the two servers fails one of the two runs. `npm run check:scenarios` fails when a
POST, PUT, PATCH or DELETE route has no scenario with a status below 400. The routes in its
`PENDING_ROUTES` list have no scenario yet. Since 2026-10-30 the list is empty: each such route has a
success scenario. A listed route that gets a scenario must leave the list.
CI runs the check with `-- --base origin/master`, which refuses a listed route that is not pending
on `master`, so the list can only get shorter. The check also refuses a sign-in route (password,
refresh, provider exchange, code, recovery code) with no scenario for one of the account states
(deactivated, soft-deleted, revoked, locked, not verified, no password), and a refused sign-in whose
audit reason is not in `SIGN_IN_REFUSAL_REASONS`. `test/sign-in-state-matrix.e2e-spec.ts` runs the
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
`common/validators/permission-condition-shape.validator.ts`. Thus the server rejects a partly
malformed condition with a 422 at authoring time.

**Instance-level enforcement.** The service behind each single-entity endpoint loads the target
record and runs `assertCan(ability, { action, subject: subject(<Subject>, entity) })` of
`AccessRefusalService` BEFORE it returns or changes
the record. The controller only passes `@CurrentAbility()`; the service method takes it as a
required `AbilityOrSystem` (`docs/design/architecture.md` §2.5).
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

`AccessRefusalService.assertNotSuperTarget` (`modules/audit/access-refusal.service.ts`) runs after `assertCan` in
`UsersService.update`, `remove` and `restore` (through `UsersService.assertCanWrite`) and in
`RoleService.assignRoleToUser` and `removeRoleFromUser`. It refuses an actor without `manage all`
when the target holds a super role: 403 with `errors.users.superTargetForbidden`, a
`PERMISSION_CHECK_FAILURE` row with `details.superTarget === true`, and the `instance` denial
metric. A role change adds nothing to a super account, but `UserRoleChangedListener` ends every
session of the target, so the role routes need the rule too. `UsersController.update` calls it
before the credential step-up, so a refused request spends no code of the caller.

Each denial writes a `PERMISSION_CHECK_FAILURE` audit row. The row has `details.instanceCheck === true`
and `actorId` set to the refused caller. Each service method that takes an `ability` parameter also
takes the actor for this purpose. Each denial also increases
`rbac_permission_denied_total{level="instance"}`.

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
audit row carries `reason: 'session_absolute_lifetime_exceeded'`. `deleteBySessionId` then removes
every row of that session, the revoked ancestors included, thus a later replay of the same cookie is
an unknown token and not a reuse signal.

The check sits **after** the reuse detector, so a replayed token is still reported as a possible
compromise, and **before** the `JWT_MIN_IAT` branch. The value `0` disables the cap. A non-zero value
below `JWT_REFRESH_EXPIRATION * 1000` aborts the boot, because it would end a session sooner than the
refresh window promises.

The `JWT_MIN_IAT` branch ends the session the same way. A refresh token created before that value
answers 401 with `errors.auth.sessionInvalidated`, and `deleteBySessionId` removes the session. A
second presentation of the same cookie is therefore an unknown token, and it does not purge the
sessions that the user started after the key rotation.

The refusal of a deactivated account (401, `errors.auth.userDeactivated`) also removes the session
with `deleteBySessionId`. A deactivation deletes the refresh tokens, so this branch sees a row only
when that revocation failed. A replay is then an unknown token, and it does not purge the other
sessions of the account.

The column is real and not derived. `MIN(created_at)` of a session looks sufficient, because a
rotation revokes an ancestor instead of deleting it, but `removeExpiredTokens` deletes each row,
revoked or not, once it is past its own expiry. The oldest row of a long session is therefore gone well
before a 30-day cap would read it.

**Reuse detection** follows the OAuth 2.0 BCP and RFC 6819. When `refreshTokens()` sees a token where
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
one. Five sites mail the account address: `AuthController.updateProfile` (self-service password
change), `UsersController.update` (administrator password change), `AuthService.resetPassword` (a
completed reset), `OAuthService.linkOAuthToUser` (a linked provider) and `OAuthController.unlinkOAuth`
(an unlinked provider). Each send is fire-and-forget with a logged `.catch`, thus a mail outage never
turns a password change into a 500.

The address always comes from the account row, never from the request. `unlinkProvider` returns the
address and the locale that it read under the row lock, and the controller sends after that
transaction commits. Thus a rejected unlink sends no message.

The notices carry no action link. The recipient can be the victim of the change, and a clickable
control in a message that reaches a mailbox of the attacker is a new credential-bearing surface. The
body names the change, the UTC time and the IP address, and it says to reset the password and to
review the connected accounts. OWASP ASVS 5.0 requirement 6.3.7 asks for this notification.

`mock-server/` prints the same three notices to stdout beside the audit calls that it already makes.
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
redirects to `/login?oauth_error=no_email`.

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
`oauth_error=oauth_cancelled`. An `oauth_link` intent that this flow claimed makes the target
`/profile` instead of `/login`. Thus a link attempt that started on the profile page ends there. The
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

A provider that nobody configured still returns 404. The validated `CLIENT_URL` value comes from one
provider (`auth/providers/client-url.provider.ts`), which the controller and the filter share.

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

The server makes an OAuth user with `isEmailVerified=true` only when the provider asserts that the
address is verified. If not, the server sends a verification email at the signup, which is the flow
of a local registration. A later OAuth login does not change the flag, unless the provider vouches
for that same address.

An administrator email change through `PATCH /api/v1/users/:id` sets `isEmailVerified` to false. It
issues a new hashed token and sends a verification email. It also revokes each session of the target,
through `UserSessionRevocationRequiredEvent`, which the code awaits as it awaits an administrator
password change. A person moves an address to recover an account, thus the access token and the
refresh tokens of the previous holder must die with it. A resubmitted address that does not change
revokes nothing. A deactivation (`isActive` set to false) revokes each session through the same
event. The refresh flow refuses a session that started before `tokenRevokedAt`, thus a later
re-activation does not make the refresh tokens of the previous holder valid again.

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

**Password reset.** The forgot-password and reset-password flow uses a token that expires in 30
minutes. The reset invalidates each session, clears the lockout, and sets `isEmailVerified = true`.
The server mails the token only to `user.email`. The same transaction clears the `pendingEmail*`
fields, thus a reset cannot confirm a change to another address that is in progress.

**CAPTCHA soft trigger.** `CaptchaRequiredGuard` gates `/register`, `/forgot-password` and
`/resend-verification` with the challenge of the provider that `CAPTCHA_PROVIDER` selects (Cloudflare
Turnstile is the only one). These are the three unauthenticated routes that mail an address that the
caller names. The challenge activates only when `X-RateLimit-Remaining` is 1 or less for the IP of
the caller. `CaptchaService` holds one `CaptchaVerifier` (`TurnstileVerifier`), or none.

The CAPTCHA is **disabled by default**, because `CAPTCHA_PROVIDER` is empty. To activate
it in production you need a free Cloudflare account. The full steps are in
[Enabling CAPTCHA in production](#enabling-captcha-in-production).

The test keys (`1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`) operate for
local development and for CI. They are **public and give no protection in production**.

### Email (MailModule)

- The module uses `nodemailer`. It sends the verification message, the password reset message and the
  email-change messages.
- The module uses an **SMTP transport** when the `SMTP_HOST` variable has a value.

  It enforces STARTTLS on port 587 **when the credentials are configured**, through `requireTLS`.
  Thus a downgrade stops the delivery and does not leak the credentials.

  It uses implicit TLS on port 465, and also when `SMTP_SECURE=true`. It sets
  `minVersion: TLSv1.2` and keeps the certificate validation on.

  A local sink with no authentication is the exception. Mailpit is such a sink: it has no credentials
  and no STARTTLS. Thus plaintext delivery in development still operates.
- The module uses a **console transport** when `SMTP_HOST` has no value. It logs a URL that a person
  can click.
- An email link uses the `CLIENT_URL` variable. The two forms are
  `${clientUrl}/verify-email?token=xxx` and `${clientUrl}/reset-password?token=xxx`.
- **Delivery is asynchronous** when `REDIS_URL` has a value. The service renders the message and then
  puts it on the BullMQ queue `mail`. `MailProcessor` delivers it with 3 attempts and an exponential
  backoff.

  Without `REDIS_URL`, `MailService` delivers the message inline in the request, with no retry.

  The queue is transparent to a caller, because `MailService.sendXxx(...)` does not change.

  Mail is best-effort on the two paths. A failed enqueue, for example during a Redis outage, and a
  failed inline delivery are logged and never reach the caller.
- **Delivery test.** `test/email-delivery.e2e-spec.ts` starts the full app. It verifies the sequence
  of a register, an email, a verify and a login against a Mailpit sink. It reads the message through
  the REST API of Mailpit.

  CI runs a `mailpit` service with `SMTP_HOST` and `SMTP_PORT` set. The test is gated on `DB_HOST`
  **and** `SMTP_HOST`, from the environment or from `.env`. Thus it skips while no sink is
  configured, and it does not wait out the delivery timeout.

#### Transport options

| Mode | When | Config |
|------|------|--------|
| Console | `SMTP_HOST` is empty | None. The server logs the links to its console |
| Local Mailpit | To test a true send locally | `SMTP_HOST=localhost`, `SMTP_PORT=1025`, with no user and no password |
| Own relay | Production (`docker-compose.yml`) | The `mail` service. Compose sets `SMTP_HOST=mail` and `SMTP_PORT=587`; the secrets give `SMTP_FROM` and the DKIM pair |
| Gmail SMTP | A deployment without the compose relay. It is free, with a limit of approximately 500 messages each day | `smtp.gmail.com:587` with an App Password |

**Local testing with Mailpit.** Capture the outgoing email in a local inbox, and send nothing
outside:

```sh
cd server
docker compose up -d mailpit   # or `docker compose up -d` for the whole dev stack
```

Set `SMTP_HOST=localhost` and `SMTP_PORT=1025` in `server/.env`. Leave `SMTP_USER` and `SMTP_PASS`
empty. Restart the dev server. Then start a flow, that is a register, a forgot-password or an email
change. Read the message at http://localhost:8025.

**Production with the own relay.** `docker-compose.yml` runs a `mail` service (Postfix,
`boky/postfix`) in each cell. It delivers straight to the MX of each recipient over port 25 of the
host, it accepts only the sender domain `MAIL_DOMAIN`, and it holds no key: the server signs each
message with DKIM. Compose sets `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`
and `SMTP_REGION` of the server, and these values win over `server/.env`. To set it up:

1. Choose a sender subdomain, for example `notify.<your domain>`, and set the `SMTP_FROM` secret of
   the pool to an address of it. `scripts/sync-prod-env.sh` writes its domain as `MAIL_DOMAIN` into
   the root `.env`, which compose reads.
2. Make a key pair (`openssl genrsa -out dkim.pem 2048`). Set the `SMTP_DKIM_SELECTOR` secret to a
   selector and the `SMTP_DKIM_PRIVATE_KEY` secret to `base64 -w0 dkim.pem`. Publish the public key
   as TXT `<selector>._domainkey.<subdomain>` = `v=DKIM1; k=rsa; p=<base64 of the public key>`.
3. Add for the subdomain: TXT `v=spf1 ip4:<IP of the host> -all`, an A record with the IP of the
   host, the PTR of that IP set to the subdomain, and TXT `_dmarc.<subdomain>` = `v=DMARC1; p=none`.
   Many providers block port 25 out by default: get it opened, and check it from the host with
   `nc -vz -w 5 <an MX of a mail provider> 25`. A move to another host changes the SPF and the PTR
   too (`docs/operations/data-regions.md`, "Move a cell to another host").
4. Deploy, register a test account, and check that the message reaches the inbox. A bounce is in
   the log of the relay (`docker compose logs mail`, `status=bounced`).

To rotate the key, publish a new selector, change both secrets and deploy; remove the old record
after the deploy.

**Production with Gmail SMTP.** For a deployment without the compose relay. This needs no paid
provider:

1. Enable 2-Step Verification on the Google account.
2. Make an **App Password**. Open the Google Account, then Security, then App passwords. The result
   is a token of 16 characters, and it is not the login password.
3. Put these values in the `server/.env` file of the deployment:
   ```
   SMTP_HOST=smtp.gmail.com
   SMTP_PORT=587
   SMTP_USER=your-account@gmail.com
   SMTP_PASS=<16-char app password>
   SMTP_FROM=your-account@gmail.com
   ```
4. Restart the server container, thus it reads `server/.env` again.

> Gmail rewrites the `From` header to the authenticated account. Thus `SMTP_FROM` **must** be equal
> to `SMTP_USER`. If not, a message looks spoofed and a filter removes it. The free sending limit of
> Gmail is approximately 500 recipients each day.

> **On a VPS that CI deploys:** `SMTP_FROM` and the DKIM pair are GitHub secrets of the pool, as
> each other production secret. `scripts/sync-prod-env.sh` writes them into the VPS file `server/.env` at each
> deploy. Thus the next deploy overwrites a manual edit of a secret-managed key. Refer to
> ["Production credentials and secrets"](../docs/operations/deployment.md#production-credentials-and-secrets) in
> the deployment page. That section has the full inventory, the caution about `DB_PASSWORD`, and the checklist to
> provision a VPS from nothing.

#### Localization

Each transactional email comes from a shared branded Handlebars layout
(`mail/email.template.ts`). The copy for each locale is in `mail/mail-content.ts`.

The server sends each message in the stored `users.locale` value of the recipient. The languages are
EN and RU, and the default is `en`. The registration captures the locale through an optional `locale`
field. A user can edit it from the client profile.

### Database

TypeORM migrations manage the core tables.

Each timestamp column that a keyset `sortBy` value can name is a `timestamptz(3)` column. The cursor
encodes the sort value with millisecond precision. Thus a column with more precision names a point
before the row that gave it, and pages then drop or repeat rows silently.
`test/instants-timestamptz.e2e-spec.ts` enforces this rule.

| Table | Description |
|-------|-------------|
| `users` | UUID PK. `email` is unique. The functional unique index `UQ_users_email_lower` on `lower(email)` stops two accounts that differ only by case. The row holds the name and the bcrypt password, which is nullable for a user with OAuth only. It holds `isActive`, `isEmailVerified` and `locale`, the email language, with the default `en`. It holds `failedLoginAttempts` and `lockedUntil`. It holds the verification and reset token fields. `deleted_at TIMESTAMPTZ NULL` is the soft delete. The roles of the row are the `user_roles` rows (`UserRole`), read in a second query, not through a relation |
| `oauth_accounts` | UUID PK. `provider` and `provider_id` are unique together, and so are `user_id` and `provider`. The FK to `users` uses CASCADE and has an index |
| `refresh_tokens` | UUID PK. `token` is a unique SHA-256 hash, and `@Exclude` keeps it off the wire. The FK to `users` uses CASCADE. The row also holds `expires_at` and `revoked` |
| `roles` | UUID PK, unique `name`, description, `isSystem` flag, `isSuper` flag |
| `resources` | UUID PK, unique `name`, unique `subject`, `displayName`, description, `isSystem` flag. CASL cannot resolve an ambiguous subject, and `check:permissions` enforces both uniqueness rules in CI. The `is_orphaned` boolean becomes true in the last step of the deploy that removes the controller. The permissions of such a resource then give nothing, and a deny rule continues to apply until a person restores it. `action_names text[]` and `conditional_action_names text[]` hold what `@RegisterResource` declares, and the startup sync rewrites them. `allowed_action_names text[]` is the admin narrowing of `action_names`, and `null` offers every declared action |
| `actions` | UUID PK, unique `name`. The startup sync creates a row for each declared action |
| `permissions` | UUID PK. `resource_id` and `action_id` are unique together, and the two are FKs to `resources` and `actions` |
| `role_permissions` | FK to `roles` and FK to `permissions`, plus an optional jsonb `conditions` column |
| `user_roles` | Join table of `user_id` and `role_id`, with a composite PK |
| `audit_logs` | UUID PK, `action` (enum), nullable `actorId`, nullable `actorEmail`, nullable `targetId`, nullable `targetType`, jsonb `details`, `ipAddress`, `requestId`, `createdAt` (`timestamptz(3)`) |

The billing tables are below. They are the foundation of the subscriptions, and the database always
keeps money in minor units.

The money and quantity columns that can overflow are `bigint` columns. They are
`billing_invoices.amount_minor`, `billing_invoices.refunded_minor`,
`billing_credit_balances.balance_units`, `billing_credit_ledger.delta` and
`billing_usage_records.quantity`.

`moneyColumnTransformer` (`common/utils/money-column.transformer.ts`) decodes such a column into a
`Money` BigInt value object. `@MoneyToNumber()` serializes it to a `number` on the wire. A pure
counter stays an `integer` column.

Each billing calculation goes through `Money`. There is no floating-point arithmetic. A conversion
between minor units and the decimal string of a provider takes its scale from the currency, through
`minorUnitScale()` (`shared/src/utils/money.ts`). It never uses a hardcoded 2. Thus the code handles
a currency with zero decimals and a currency with three decimals correctly.

| Table | Description |
|-------|-------------|
| `plans` | UUID PK, unique `key`, `name`, `billing_mode` (`fixed` or `usage`), `interval`, `entitlements text[]` with a GIN index, `limits jsonb`, `trial_days`, `active`, `prices jsonb`. The `limits` column has the type of the closed `EntitlementLimits` map, and its keys come from the shared `EntitlementLimitKey` union, which currently holds `sessions`. The seeder writes Pro 10 and Business 25, and it leaves the value null on Free and on usage. The `prices` column holds `{ currency, amountMinor, providerPriceId? }` for each provider. Paddle needs `providerPriceId`, and the seeder does not write it (refer to the Paddle price ids note under Billing) |
| `billing_customers` | UUID PK, `user_id` (unique FK to `users`, CASCADE), `provider`, `provider_override` (the manual region override), `provider_customer_id`, `country`, `currency`, `default_payment_method_id` (FK to `billing_payment_methods`, SET NULL), `trial_used_at` (nullable, the first move of a subscription to `trialing`; one trial for each customer) |
| `billing_payment_methods` | UUID PK, `customer_id` (FK, CASCADE), `provider`, `provider_method_ref`, `brand`, `last4`, `is_default`. A partial unique index on `customer_id WHERE is_default` permits a maximum of one default for each customer |
| `subscriptions` | UUID PK, `customer_id` (FK, CASCADE), `plan_key`, `provider`, `billing_mode`, `status`. Also `lifecycle_owner` (`provider` or `self`), the bounds of the current period, `billing_anchor_at`, `cancel_at_period_end`, `trial_end`, `provider_subscription_id` and `payment_method_id` (FK, SET NULL). `billing_anchor_at` is nullable. It is the billing day that each self-managed boundary returns to, thus a February clamp cannot move a month-end customer backwards. A provider-managed row keeps it NULL |
| `billing_invoices` | UUID PK, `customer_id` (FK, RESTRICT), `subscription_id` (FK, SET NULL), `provider`. The FK to the customer uses RESTRICT, because a financial record must survive the deletion of a customer. Also `provider_event_id` (unique, for the webhook idempotency), `provider_invoice_ref`, `amount_minor`, `refunded_minor`, `currency`, `status` and `billing_mode`. Also `kind` (`subscription` or `one_time`) and `product_id` (FK to `billing_products`, SET NULL), which a one-time purchase uses. Also the period bounds, `paid_at` and `receipt_ref` (54-FZ). `refunded_minor` holds the cumulative refunded units. A refund is full when `refunded_minor` is equal to `amount_minor`, and partial when it is less. `@Exclude` keeps it off the wire |
| `billing_products` | UUID PK, unique `key`, `name`, description, `type` (`sku`, `credits` or `custom`), `prices jsonb`, `grant jsonb`, `active`. A fixed price holds `{ currency, amountMinor?, paddlePriceId? }` for each provider. A custom price holds `{ currency, minAmountMinor, maxAmountMinor }`. The grant holds `{ credits }` or `{ entitlement, durationDays? }`, and it is null for a custom product |
| `billing_customer_grants` | UUID PK, `customer_id` (FK, CASCADE, indexed), `entitlement`, `source_invoice_id` (FK to `billing_invoices`, CASCADE, for the idempotency and the refund revocation), `expires_at`, `revoked_at` |
| `billing_credit_balances` | `customer_id` PK (FK, CASCADE), `balance_units`, `updated_at`. The balance can become negative after a refund clawback, which blocks usage until the customer adds credits |
| `billing_credit_ledger` | UUID PK, `customer_id` (FK, RESTRICT, indexed), `delta`, `reason` (`purchase`, `usage` or `refund`), `ref_invoice_id` (FK to `billing_invoices`, SET NULL). The FK to the customer uses RESTRICT, because an audit journal must survive the deletion of a customer. The table is an append-only journal of each change of the balance |
| `billing_consents` | UUID PK, `user_id` (FK to `users`, RESTRICT), `kind` (`terms`), `jurisdiction` (`ru` or `intl`), `document_version`, `accepted_at`. The tuple `(user_id, kind, jurisdiction, document_version)` is unique, thus a version that a user accepts again adds no row. The FK uses RESTRICT, because the row is the proof of the consent. The table is append-only |
| `billing_usage_records` | UUID PK, `customer_id` (FK, CASCADE), `subscription_id` (FK, CASCADE, indexed), `meter_key`, `quantity`, `occurred_at`, `idempotency_key`, `recorded_at`. The pair `(customer_id, idempotency_key)` is unique, and its index also serves the cascade lookup on `customer_id` |
| `billing_webhook_events` | UUID PK, `provider`, `provider_event_id`, `type`, nullable jsonb `payload`, `status` (`received`, `processed` or `dead_letter`, indexed with `received_at` for the reconciliation sweep), `attempts`, `last_error`, `received_at`, `processed_at`. The `payload` column holds the verified `NormalizedEvent` object, which the reconciliation sweep replays. The system keeps no form of the raw delivery body. The unique pair `(provider, provider_event_id)` makes a replay of a `processed` row a no-op, while the sweep reprocesses a stuck `received` row. A delivery that fails the sweep `WEBHOOK_MAX_REPLAY_ATTEMPTS` times becomes `dead_letter`. Such a row stops the churn and alerts one time. A person can still replay it with `POST /admin/billing/webhook-events/:id/replay`, or with a redelivery from the provider. The daily retention sweep bounds a settled row: it drops the payload, and then it deletes the row. A `received` row and a `dead_letter` row are exempt |

Each migration command and each seed command operates on the compiled JS in `dist/`. Always run
`npm run build` first.

Each seeder in `src/seeders/` is idempotent. The seeders cover RBAC, the feature flags, and the
billing plans and products. Each one finds a row by its natural key, that is `name` or `key`, and
inserts only what is missing. Thus `npm run seed:run` is safe against a database that already has the
data.

A seeder does not touch a row that an administrator edited. A seeder writes the rules of a feature
flag only beside a flag that it just made. Thus it does not restore a rule that a person deleted.

The RBAC seeder gives the `admin` role every permission, and it gives the `user` role two grants:
`update` on `profile`, plus `update` on `users` under `{ ownership: { userField: 'id' } }`. That
last row is the only conditional grant the product seeds, and `mock-server/src/seed.ts` mirrors it,
so an end-to-end test can reach an ownership-scoped rule. These two grants are also the ceiling of
the `user` role (`USER_ROLE_PERMISSION_CEILING`): the role routes refuse another allow for it with
`errors.roles.grantOutsideUserRole`, and the ability ignores one that the database holds.

## Deployment behind a reverse proxy

The app can run behind nginx, Caddy, a Kubernetes ingress or Cloudflare. The TCP peer of each request
is then the proxy, and not the true client.

With no configuration, `req.ip` is the IP of the proxy for each request. That silently breaks three
things:

- `@nestjs/throttler`. Each request counts under one IP. Thus either each request uses the same
  quota, which is a global lockout, or the quota does nothing.
- The `login-long-window` throttler. That throttler protects against a brute-force account lockout.
- The IP record of `AuditService`. An audit log then shows the IP of the proxy and not the IP of the
  true client.

Set `TRUSTED_PROXIES`. Then Express trusts the `X-Forwarded-For` header from your proxy, and only
from your proxy. Examples:

| Deployment | Recommended value |
|------------|-------------------|
| nginx or Caddy on the same host | `loopback` |
| Caddy in a container on the proxy network of the cell (the `docker-compose.yml` of the repository) | Leave it unset: the compose default is `loopback` and the subnets of the proxy network (`PROXY_SUBNET`, which `scripts/pool.sh` reads from the network) |
| A sidecar proxy in Kubernetes | `loopback,uniquelocal` |
| Two hops, for example a CDN, then nginx, then the app | `2` |
| Cloudflare with no private-range proxy in front of it | The published CIDR list of Cloudflare, separated by commas |

Do **not** set `TRUSTED_PROXIES=true` unless you are sure that nothing untrusted can reach the app
directly. That value makes Express trust `X-Forwarded-For` from each source. A client can then spoof
its IP.

Refer to the Express [trust proxy docs](https://expressjs.com/en/guide/behind-proxies.html) for the
full syntax.

## Rate limiting

`CoreModule` configures the rate limiting through `@nestjs/throttler`. Two throttlers run in
parallel:

| Throttler | Window | Limit | Notes |
|-----------|--------|-------|-------|
| `default` (unnamed) | 60 s | 120 requests for each IP | A soft ceiling for the whole SPA. A `@Throttle({ default: { ttl, limit } })` decorator on a route replaces it on a sensitive endpoint |
| `login-long-window` | 15 min (`LOCKOUT_DURATION_MS`) | 4 999 (`MAX_FAILED_ATTEMPTS * 1000`) | It does nothing at the global level. `/auth/login`, the two two-factor challenge routes, the seven step-up routes that take `CHALLENGE_THROTTLE` and `POST /auth/mfa/enable`, the password branch of `PATCH /auth/profile` the credential branch of `PATCH /users/:id` and `POST /users/:id/mfa/reset` tighten it to `MAX_FAILED_ATTEMPTS - 1`. Thus one IP cannot collect enough failed attempts to trip the account-lockout protection (SEC-6). It counts a **failed** attempt only: `LoginThrottlerGuard` refunds the increment when the response finishes below 400. Thus a shared NAT egress cannot lock out its own users with a successful login |

A route that verifies a secret beside fields that verify none marks the secret with
`@CountFailuresOnlyWhenBody('<field>')` (`modules/core/failure-counter.decorator.ts`). A request
without that field then skips the `login-long-window` counter and keeps every other limit.
`PATCH /auth/profile` needs this: it answers a password change and a display-name change through one
handler, and a name change must never spend the budget that guards the password.

A step-up route (a `StepUpFactorsDto` or `MfaSetupDto` body) uses `@StepUpRoute(dto, throttle?)`
(`modules/auth/decorators/step-up-route.decorator.ts`). It applies the throttle (`CHALLENGE_THROTTLE`
by default), `@CountFailuresOnlyWhenBody` with the secret fields of the DTO, and an optional
`@ApiBody`, so the throttle cannot come without the body rule. `npm run check:route-policy` refuses
a handler with such a body and no `@StepUpRoute`.

`buildThrottlerOptions(REDIS_URL)` (`modules/core/throttler-options.ts`) builds the two throttlers.
With `REDIS_URL` set, the throttler uses `RedisThrottlerStorage`, thus each instance shares the
counters. Without it, the throttler uses `MemoryThrottlerStorage`, which serves one instance only.

`MemoryThrottlerStorage` exists because the refund above needs a `decrement` method.
`@nestjs/throttler` does not put that method on its `ThrottlerStorage` contract, and its own
`ThrottlerStorageService` implements `increment` and nothing else. The project storage does not
extend that class: since 6.6 the class keeps the hits in a private list and computes the counter
from it on each `increment`, so a refund made outside the class is lost. `MemoryThrottlerStorage`
uses the sliding window of `RedisThrottlerStorage` instead: one timestamp for each hit, and
`decrement` removes the newest one. A timer removes idle keys once a minute.

A call inside a block records no hit, and each key keeps only the newest `limit + 1` hits, which is
all the limit decision reads. Without this, a blocked caller added one hit per request for the whole
window, so one address could fill Redis. This is also the rule of the storage of the library. In
Redis one Lua script reads the block, records the hit, trims the set and sets the block. The script
has a `#!lua` shebang, so Redis above `maxmemory` refuses the whole script: without it, a first write
that frees memory (`ZREMRANGEBYSCORE`) lets the later writes through. A refused script falls back to
the memory storage as above. A caller who keeps sending requests through a block now gets a fresh
window when the block ends, because the block length equals the window (`blockDuration` defaults to
`ttl`) and no hit of the block period is kept.

The two project storages implement `DecrementableThrottlerStorage`. `LoginThrottlerGuard` is typed
against that interface. Thus a storage with no refund is a compile error, and not a refund that
nobody applies.

Both storages return `timeToExpire` and `timeToBlockExpire` in seconds (`msToSeconds`).
`ThrottlerGuard` writes them unchanged into `X-RateLimit-Reset` and `Retry-After`, and the client
shows the `Retry-After` value as seconds in the 429 message.

The billing webhook receivers, that is `POST /billing/webhooks/paddle` and
`POST /billing/webhooks/yookassa`, carry `@SkipThrottle()`.

A payment provider delivers from a small set of egress IPs. Thus each webhook of a provider shares one
bucket for that IP, and a legitimate batch of renewals gets a 429.

The signature verification of Paddle and the API re-fetch of YooKassa enforce the authenticity. The
ingestion is idempotent. Thus the throttle adds no protection on these routes. With the throttle off,
the source-IP allowlist below bounds the unauthenticated traffic to them.

### Billing webhook source-IP allowlist

`WebhookIpAllowlistGuard` rejects a request to `/billing/webhooks/*` with a `403` unless the client IP
matches `BILLING_WEBHOOK_IP_ALLOWLIST`. That variable holds IPs and CIDRs, separated by commas, and
it supports IPv6.

The check runs before any webhook processing. In particular it runs before the outbound payment
re-fetch of YooKassa. Without the check, an arbitrary host on the internet can start that re-fetch at
will. A YooKassa notification has no signature by design. For Paddle, which has an HMAC, the
allowlist is defense in depth.

- An empty or unset value disables the check. Thus local development and the e2e suites run open.
- `docker-compose.yml` sets the production default to the egress ranges of the providers. Those
  ranges are at
  [Paddle: respond to webhooks](https://developer.paddle.com/webhooks/about/respond-to-webhooks/) for
  live and sandbox, and at [YooKassa: webhooks](https://yookassa.ru/developers/using-api/webhooks). A
  person verified the two pages on 2026-07-05. The two providers recommend an allowlist.
- **Update procedure.** If a provider starts to get a rejection, read the two pages again and update
  the default in `docker-compose.yml`. The guard logs each rejection as a warning with the source IP.
  To disable the check for a short time with no edit of the file, export
  `BILLING_WEBHOOK_IP_ALLOWLIST` as empty.
- A malformed entry stops the startup, and this is intentional. A deploy that cannot enforce the list
  must fail loudly. It must not fall open or drop a webhook silently.
- The guard reads `req.ip`. Thus behind a reverse proxy you must configure `TRUSTED_PROXIES`. Refer to
  [Deployment behind a reverse proxy](#deployment-behind-a-reverse-proxy). The guard ignores a
  spoofed `X-Forwarded-For` header from an untrusted peer.

These routes currently replace the default limit:

| Endpoint | Window | Limit | Why |
|----------|--------|-------|-----|
| `POST /auth/register` | 1 h | 5 | To control a flood of new accounts. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/login` | 1 min | 3 (default) plus `login-long-window` | To protect against a brute force of the credentials, and to protect the lockout |
| `POST /auth/refresh-token` | 1 min | 5 | It is bound to a true session, thus abuse means a stolen cookie |
| `POST /auth/profile/email/initiate` | 1 h | 3 | The cost of a confirmation email, and enumeration mitigation |
| `POST /auth/profile/email/confirm` | 1 min | 10 | Defense in depth against a token brute force. The token entropy already makes that infeasible |
| `POST /auth/verify-email` | 1 min | 10 | The same |
| `POST /auth/resend-verification` | 1 min | 3 | The cost of an email, and the stored token is replaced on each accepted call. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/forgot-password` | 5 min | 2 | The cost of an email, and enumeration mitigation. The CAPTCHA soft trigger starts near the limit |
| `POST /auth/reset-password` | 1 min | 10 | Defense in depth against a token brute force |
| `POST /auth/oauth/exchange` | 1 min | 10 | It is bound to a state token, and the payload id it carries is spendable once. The limit bounds the attempts around both |
| `POST /auth/oauth/signup` | 1 min | 10 | The same handoff family: the `oauth_signup` cookie is spendable once. The limit bounds the country attempts of one cookie |
| `POST /auth/mfa/verify` | 1 min | 5 plus `login-long-window` | Six digits is a million guesses, and an unthrottled route walks that in minutes. Both keys are per address, so this route also carries a per-account counter of refused codes |
| `POST /auth/mfa/recovery` | 1 min | 5 plus `login-long-window` | The same, against the recovery codes |
| `POST /auth/mfa/setup` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` | It verifies the step-up secret of an authenticated caller. A stolen access token must not buy unlimited guesses |
| `POST /auth/mfa/enable` | 1 min | 5 plus `login-long-window` | It verifies a code from the pending secret |
| `POST /auth/mfa/disable` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies a password or a code, and it turns the second factor off |
| `POST /auth/mfa/recovery-codes` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies a password or a code, and it replaces the recovery set |
| `POST /auth/oauth/link-init` | 1 min | 5 plus `login-long-window`, on a body that carries `currentPassword` or `code` | It verifies the step-up secret before it mints the link intent. An account with neither a password nor an authenticator takes a provider round trip instead, and spends none of that budget |
| `PATCH /auth/profile` | 15 min | `login-long-window` only, on a body that carries `password` | The step-up on the password branch verifies a secret. A name or locale edit keeps the application-wide ceiling |
| `PATCH /users/:id` | 15 min | `login-long-window` only, on a body that carries `currentPassword` or `code` | A password or email change verifies a step-up secret of the caller. An edit that presents no secret keeps the application-wide ceiling, so an administrator is not limited to five edits a minute |
| `POST /users/:id/mfa/reset` | 15 min | `login-long-window` only, on a body that carries `currentPassword` or `code` | A request with a step-up secret of the caller counts when it is refused. A caller with no password sends a `reauth_proof` cookie and no secret, and that request does not count. The route clears the two-factor enrolment of another user and ends the sessions of that user |

A rejected request gets the standard `429` answer with
`{ statusCode, message, error, timestamp, path }`.

## Enabling CAPTCHA in production

The CAPTCHA on `/register`, `/forgot-password` and `/resend-verification` is **disabled by default**.
After a deploy, only the rate limiter protects the three endpoints. The limits are 5 requests each
hour for the register route, 2 requests each 5 minutes for the forgot-password route, and 3 requests
each minute for the resend-verification route, for each IP.

Do these steps to enable a Cloudflare Turnstile soft-trigger challenge. The challenge then activates
when an IP comes near the rate limit.

1. **Get the keys from Cloudflare.** This is free and takes approximately 2 minutes.
   - Sign in at https://dash.cloudflare.com. Each plan works, and the Free plan is sufficient.
   - Open **Turnstile**, then **Add site**.
   - Enter your production domain. Only that domain can use the site key. Thus a person cannot embed
     your key on another site.
   - Set the Widget Mode to **Managed**. Cloudflare then selects an interactive challenge or an
     invisible challenge from the risk score. This mode is the recommended one.
   - Save the site, and copy the **Site Key** and the **Secret Key**.

2. **Set the keys.** `docker-compose.yml` sets `CAPTCHA_PROVIDER=turnstile` for the production
   cell, and the boot is refused while one of the two keys is empty. For a deployment that does not
   use that file, also set `CAPTCHA_PROVIDER=turnstile` in `server/.env`. Select one of the two
   methods.

   **The recommended method, which survives a rebuild.** Add the two values as GitHub repository
   secrets: `TURNSTILE_SITE_KEY` for the public site key, and `TURNSTILE_SECRET_KEY` for the
   sensitive secret key.

   At the next `deploy.yml` or `rebuild.yml` run, `scripts/sync-prod-env.sh` writes the two into the
   VPS file `server/.env` automatically. They join the same managed list as `SMTP_*`, `JWT_*` and
   `DB_PASSWORD`. Refer to the section "Production credentials and secrets" in `docs/operations/deployment.md`.
   A rebuild of the VPS from nothing restores them with each other managed secret.

   **A quick local edit.** The next deploy overwrites this when the GitHub secret has a value.
   ```bash
   ssh user@your-vps
   cd /path/to/project
   nano server/.env
   # Add or replace:
   #   TURNSTILE_SITE_KEY=0x4AAAAAAA...      your real Site Key
   #   TURNSTILE_SECRET_KEY=0x4AAAAAAA...    your real Secret Key
   chmod 600 server/.env
   ```

3. **Apply the change.**
   - **For the GitHub-secrets method:** start a deploy. Push to master, or run `deploy.yml` with
     `workflow_dispatch`. The sync script writes the keys, and then the deploy replaces the server
     nodes, which read them.
   - **For the local-edit method:** replace the server nodes one at a time:
     ```bash
     bash scripts/pool.sh roll
     ```

   The client needs no new build in the two cases. It reads the public site key at run time from
   `GET /api/v1/auth/captcha-config`.

4. **Verify the result.**
   ```bash
   curl https://your-domain/api/v1/auth/captcha-config
   # gives {"enabled":true,"provider":"turnstile","siteKey":"0x4AAAAAAA..."}
   ```
   Then open `/register` in a browser and submit the form 4 times in sequence. Use a different email
   address each time, or expect a 409 for an address that exists. The widget must appear at the 4th
   attempt. After you solve it, the registration completes.

5. **Disable the CAPTCHA for a short time.** Do this, for example, when Cloudflare has an outage and
   the `Turnstile siteverify request failed` message fills the log.

   Each verification attempt is abandoned after 2.5 s, thus an unresponsive Cloudflare costs a fast
   422 and does not hold a request handler open. The gate stays fail closed through an outage: the
   two routes refuse every caller whose rate-limit budget is nearly spent, until you do this step.

   The boot is refused when `CAPTCHA_PROVIDER` is empty and a `TURNSTILE_*` key is set, and when
   `CAPTCHA_PROVIDER` is `turnstile` and a key is empty. Thus change the two together. For an
   immediate correction on the VPS, comment the keys out and start the server with an empty
   provider:
   ```bash
   sed -i 's/^TURNSTILE_/# TURNSTILE_/' server/.env
   CAPTCHA_PROVIDER= bash scripts/pool.sh roll
   ```
   The next deploy selects `turnstile` again, because that is the default of `CAPTCHA_PROVIDER` in
   `docker-compose.yml`, and writes the keys again from the GitHub secrets. To keep the CAPTCHA disabled across deploys,
   clear the two `TURNSTILE_*` secrets, remove the keys from `server/.env` (the sync script skips an
   empty value, thus it does not clear the file), and set `CAPTCHA_PROVIDER: ''` in
   `docker-compose.yml`. To enable the CAPTCHA again, revert these changes.

### Content-Security-Policy requirements

The Turnstile script and the challenge widget load from `https://challenges.cloudflare.com`.

The CSP of the client **must** permit that host in `script-src`, for
`api.js?render=explicit`, and in `frame-src`, for the embedded challenge iframe.

Without the two directives, the backend continues to answer `CAPTCHA_REQUIRED` while the browser
blocks the widget silently. The user then sees only the error "Please complete the CAPTCHA challenge
to continue", and there is no widget to solve.

The `client/nginx.conf` file of the project already has the two directives in its single
`add_header Content-Security-Policy` rule.

You can put a different reverse proxy or CDN in front of the client, for example Caddy, Cloudflare or
CloudFront. You can also customize the nginx configuration. In those conditions, make sure that the
CSP that the server sends holds these two lines:

```
script-src 'self' https://challenges.cloudflare.com
frame-src https://challenges.cloudflare.com
```

To check this quickly from any environment:
```bash
curl -sI https://your-domain/ | grep -i content-security-policy
```

### Test keys against production keys

| Key pair | Behaviour | Use case |
|----------|-----------|----------|
| `1x00000000000000000000AA` / `1x0000000000000000000000000000000AA` | It always passes. It is public, thus each person can make a token | Local development, unit tests and CI. **Never production** |
| `2x00000000000000000000AB` / `2x0000000000000000000000000000000AA` | It always blocks. It is useful to test the failure path | A negative-path test |
| A true Site Key and Secret Key from your dashboard | A true challenge that machine learning drives | Production |

The test keys are **public**, thus a bot can also use them. They give no protection against abuse.

A production deploy that keeps a test value in `TURNSTILE_*` is the same as a deploy with no CAPTCHA.
It is worse in one way: the user sees a widget that does nothing useful.

### An alternative to a dependency on Cloudflare

The throttler alone gives reasonable protection against a brute force from one IP. Its limits are 5
requests each hour on the register route, and 2 requests each 5 minutes on the forgot-password route.

If you see spam in `audit_logs` although the throttler runs, you have three options:

- Add another provider, for example hCaptcha. A provider is one value in `CAPTCHA_PROVIDERS`
  (`shared/src/constants/auth.constants.ts`), one `CaptchaVerifier` class beside
  `turnstile.verifier.ts`, its env keys in `CAPTCHA_PROVIDER_ENV_KEYS`, its name in
  `REGION_INTEGRATIONS` and in the `integrations` of each region of `REGIONS` where it may run,
  and its widget script in the client `CaptchaService.loadScript()`. The
  hCaptcha protocol is the same as Turnstile: a form-encoded `secret` and `response` request, and a
  JSON `{ success: boolean }` answer. hCaptcha also needs an account.
- Host a proof-of-work challenge yourself, with no CAPTCHA. mCaptcha and Friendly Captcha are two
  such tools. This adds a container to `docker-compose.yml`, and it needs no external account.
- Add a honeypot field and a minimum form-fill time as a first line. This operates immediately and
  needs no third party. A more capable bot gets past it.

## Observability

### Prometheus metrics

`MetricsModule` (`src/modules/core/metrics/metrics.module.ts`) exposes `GET /metrics`. That route is
outside the `/api` prefix.

The route carries no bearer token, because it is `@Public()`. `InternalNetworkGuard`
(`src/modules/core/metrics/internal-network.guard.ts`) gates it instead. The server answers only a
request whose `req.ip` value is a loopback, private or unique-local address. Each other source gets a
`403`.

`req.ip` obeys the `trust proxy` setting (`TRUSTED_PROXIES`). Thus a spoofed `X-Forwarded-For` header
from an untrusted peer cannot get past the guard.

These are the counters and the histograms:

| Metric | Type | Labels | Description |
|--------|------|--------|-------------|
| `http_requests_total` | counter | `method`, `route`, `status_code` | Each answer, recorded by `HttpMetricsMiddleware` when its connection closes, with the status that the client got. A refusal of a guard (`401`, `403`, `429`), of a middleware or of the exception filter counts; a path with no route counts as `route="unmatched"`; a client that closed before the answer counts as `499`; a server-sent event stream counts once. Health probes and `/metrics` scrapes are not counted (`isObservabilityPoll`) |
| `http_request_duration_seconds` | histogram | `method`, `route`, `status_code` | The latency of each answer, in seconds. A server-sent event stream records no duration, because the life of a connection is not a latency. The highest bucket is 5 s |
| `http_server_errors_total` | counter | - | Each answer with a status of 500 or above. It has no label, so the series is 0 from startup and `increase()` sees the first server error, which a new route and status series of `http_requests_total` does not show |
| `auth_events_total` | counter | `event`, one of `login_success`, `login_failure`, `token_refresh_success`, `token_refresh_failure`, `token_reuse_detected`, `logout`, `register` | The authentication events. Every refused sign-in records `login_failure`: a wrong password, a locked account, an unverified address and a refused provider sign-in. Every refused refresh records `token_refresh_failure`, except a reuse, which records `token_reuse_detected` |
| `rbac_permission_denied_total` | counter | `action`, `subject`, `level`, one of `guard` or `instance` | The RBAC and ABAC denials. `level=guard` is a rejection from the `@Authorize` decorator. `level=instance` is an `ability.can(action, entity)` rejection after the server loaded the record |
| `sse_connections_active` | gauge | - | The SSE notification streams that are open now on this node; the dashboard shows the sum of the nodes |
| `server_nodes_expected` | gauge | - | `SERVER_NODES`, the nodes that the pool must run. Every node reports the same value, and the alert "Server node lost" compares its max with the count of the nodes that answer |
| `mail_queue_jobs` | gauge | `state`, one of `waiting`, `active`, `delayed`, `failed` | The BullMQ mail queue by job state. `waiting` and `active` are the backlog, `delayed` holds a retry that waits for its backoff, and `failed` holds the last jobs (up to 50, `removeOnFail`) that failed every attempt. There is no `completed` state: the jobs set `removeOnComplete`. The metric stays absent when no queue is configured, that is when `REDIS_URL` is empty and `MailService` sends the mail in the process |
| `mail_jobs_processed_total` | counter | `outcome`, one of `completed`, `retried` or `failed` | The mail jobs that the queue worker processed. BullMQ emits a failure for each failed attempt: an attempt that it retries counts as `retried`, and only a mail that failed its last attempt (not delivered) counts as `failed` |
| `db_pool_connections` | gauge | `pool`, one of `regional`, `settings`; `state`, one of `total`, `idle`, `waiting` | The size of each PostgreSQL connection pool, by state. The metric reads the pg pool of the two `DataSource` objects (the default regional one and `settings`), which divide `DB_POOL_MAX`. It reads the counters after one `setImmediate`, so the query that a query gauge of the same scrape starts has its connection and is not counted as waiting; that query lowers `idle` by one while it runs. A `waiting` value above 0 for a long time means that the pool is exhausted and the requests are in a queue |
| `cache_requests_total` | counter | `cache`, one of `permissions`, `roles`, `resources`, `feature_flags_all`, `entitlements`; and `outcome`, one of `hit` or `miss` | The lookups in each Redis-backed cache, by logical cache and by outcome. The hit ratio of a cache is `hit / (hit + miss)`. A ratio that stays low means that the invalidation is faster than the hits |
| `dependency_up` | gauge | `dependency`, one of `smtp` or `redis` | The health of an external dependency, as `/health/ready` last observed it. `1` is healthy, and `0` is degraded or down. A series appears only after its indicator runs. Thus a deployment with no SMTP configuration never emits `dependency="smtp"`. This is the only machine-readable signal for a degradation that readiness intentionally reports as up. Refer to [Alerting](../docs/operations/alerting.md) |
| `redis_memory_used_ratio` | gauge | `dependency`, always `redis` | `used_memory / maxmemory` of Redis, as `/health/ready` last read it from `INFO memory`. The series is absent until the first probe and while Redis has no `maxmemory`. At `1` Redis refuses writes (`noeviction`); Grafana alerts above `0.8` for 5 minutes |
| `settings_heartbeat_age_seconds` | gauge | - | The age of the heartbeat of the settings primary in the settings database of this pool, read at each scrape. The home pool writes the heartbeat every 10 seconds. The series is absent while the settings cannot be read. Grafana alerts above `60` for 2 minutes |
| `billing_catalog_change_age_seconds` | gauge | - | The age of the last `BILLING_CATALOG_CHANGE` audit row of this pool, read at each scrape. Every 10 seconds one node of the pool records the changes of the plans and products (`CatalogWatchService`). The series is absent until the first change. Grafana alerts below `900` |
| `billing_catalog_watch_age_seconds` | gauge | - | The age of the last run of that watch that ended, read from `billing_catalog_snapshot` at each scrape. Grafana alerts above `60` for 2 minutes |
| `billing_webhook_dead_letter_events` | gauge | - | The billing webhook deliveries of this pool in `dead_letter`, counted from `billing_webhook_events` at each scrape. The reconciliation sweep puts a delivery there after it failed every replay; its provider event had no effect until an admin requeues it. Grafana alerts above `0` |

| `nodejs_heap_size_limit_bytes` | gauge | - | The V8 heap ceiling (`heap_size_limit`). Node sets it from the container `mem_limit`. A used heap that reaches it stops the process with "JavaScript heap out of memory". Compare `nodejs_heap_size_used_bytes` with this value, not with `nodejs_heap_size_total_bytes`: that is the committed heap, which V8 keeps 80-90 % full by design |
| `cgroup_memory_bytes` | gauge | `kind`, one of `working_set` or `limit` | The memory of the cgroup of the process, read from `/sys/fs/cgroup` at each scrape (cgroup v2, else cgroup v1). `working_set` is the usage (`memory.current`) without the inactive file cache (`inactive_file`), the value that the kernel compares with `limit` (`memory.max`) before an OOM kill. `limit` is absent when the cgroup has no limit, and both are absent outside a container. `process_resident_memory_bytes` can be higher than `working_set`, because it also counts the shared pages of the node binary, which are not charged to the container |

Each counter with a closed label set starts every series at 0 when the app starts, because a series
that appears at 1 has no earlier sample and `increase()` reads 0 for its first event.
`test/metric-series-at-startup.e2e-spec.ts` boots the app and fails on a counter with no series,
unless `OPEN_LABEL_COUNTERS` lists it with its reason (today `http_requests_total`, whose first 5xx
`http_server_errors_total` carries).

`prom-client` also supplies the default Node.js process metrics. Those cover the heap, the GC, the
event-loop lag and the file descriptors. The event-loop lag statistics (`nodejs_eventloop_lag_p99_seconds`
and the others from `monitorEventLoopDelay`) record the whole interval of a timer, which
`EVENT_LOOP_RESOLUTION_MS` (`runtime.gauges.ts`) sets to 10 ms. An idle process reports about 10 ms,
so the dashboard subtracts 10 ms from each statistic. `test/grafana-metric-names.e2e-spec.ts` fails
when a dashboard or alert query names a metric that the server does not register, or reads an
event-loop statistic without that subtraction.

### Scrape configuration

The `monitoring/prometheus.yml` file of the project finds the targets through DNS: each address of
the name `server` (one for each node of the pool) is a target on port 3000, at the `/metrics` path.
Prometheus reads the addresses again every 15 seconds, so a rolling deploy changes the targets
without a restart. A change to the file itself needs a restart of Prometheus: the deploy does it
when `git diff` shows the file changed, because a bind mount of one file keeps the old content. The scrape interval is 15 seconds, inside the Docker Compose network. A
self-hosted Prometheus instance must add an equivalent scrape job with one target for each node.

### Permission-denied alert recipes

`rbac_permission_denied_total` is the best single signal for unexpected RBAC behavior. It shows a
misconfigured role, a brute-force probe of the administrator routes, a front-end defect that calls an
endpoint that the user cannot use, and a regression that adds a new check before a person updates the
seed data.

Put the rules below in a Prometheus rules file, for example `monitoring/rbac-rules.yml`. Load that
file with `rule_files:` in `prometheus.yml`. Each threshold is a starting point. Tune it against your
own baseline traffic before you page a person on it.

```yaml
groups:
  - name: rbac
    rules:
      # 1. Burst: more than 10 denials/min averaged over a 5-min window.
      # Usually points at a deploy that broke a role, or a runaway script.
      - alert: RbacDenialBurst
        expr: sum(rate(rbac_permission_denied_total[5m])) * 60 > 10
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "RBAC denials averaging above 10/min over 5 min"
          description: |
            Per-subject breakdown:
              sum by (subject, action) (rate(rbac_permission_denied_total[5m]))

      # 2. Concentrated abuse: one subject takes more than 70 % of denials.
      # Typical when a single role / UI screen is denied repeatedly.
      - alert: RbacDenialHotSubject
        expr: |
          (
            max(sum by (subject) (rate(rbac_permission_denied_total[10m])))
            /
            sum(rate(rbac_permission_denied_total[10m]))
          ) > 0.7
          and
          sum(rate(rbac_permission_denied_total[10m])) > 0.05
        for: 10m
        labels:
          severity: warning
        annotations:
          summary: "Single subject accounts for more than 70 % of RBAC denials"

      # 3. Instance-level denial spike - usually an ownership-check bug or
      # a tampered client cache. Guards block typed access; instance checks
      # block "you do not own this row", so a sudden rise often means the UI
      # is showing rows that must not be visible.
      - alert: RbacInstanceDenialSpike
        expr: sum(rate(rbac_permission_denied_total{level="instance"}[5m])) * 60 > 5
        for: 5m
        labels:
          severity: warning
        annotations:
          summary: "Instance-level RBAC denials above 5/min over 5 min"

      # 4. Sustained background noise - under steady load these counters
      # must sit near zero for an authenticated user. A long-running
      # trickle is usually a broken UI that hides nothing client-side.
      - alert: RbacDenialChronic
        expr: sum(rate(rbac_permission_denied_total[30m])) * 60 > 2
        for: 30m
        labels:
          severity: info
        annotations:
          summary: "RBAC denials above 2/min for 30 min (likely a UI bug, not abuse)"
```

For a deployment with low traffic, replace `rate(...)` with
`increase(rbac_permission_denied_total[1h]) > N`. Thus the noise of a ratio against a small base does
not hide the alert.

### Grafana dashboard

A starter dashboard is at
[`monitoring/grafana/dashboards/rbac.json`](../monitoring/grafana/dashboards/rbac.json). It shows the
breakdown of the permission denials. Grafana does not load it automatically, because it is not in
`provisioning/`.

To import it, open **Grafana**, then **Dashboards**, then **New**, then **Import**. Select the
Prometheus datasource of the Docker stack, which has the UID `prometheus`.

The panels are:

- Denials each minute, overall, over a 5-minute window. It is a single stat.
- Denials each second by level, that is `guard` against `instance`. It is a time series.
- Denials each minute by level. It is a bar gauge.
- The top pairs of subject and action over 5 minutes. It is a bar gauge.
- The distribution of the denials by subject over 1 hour. It is a pie chart.
- The cumulative denials by pair of subject and action over 24 hours. It is a table.

The provisioned **App Metrics** dashboard is at
`monitoring/grafana/provisioning/dashboards/nexus.json`. It covers the other metrics, that is the
HTTP traffic, the authentication events, the p95 latencies, the SSE streams and the Node.js runtime.

It also has an RBAC and Reliability section. That section shows the permission denials by level and
by action and subject, the process memory (the container working set against its limit, the RSS and
the used heap), the token-reuse-detected alarm, the uptime, and the active handles and requests.

It has a Mail Queue section, with the BullMQ depth by state and the counts of the failed and
completed jobs over 1 hour. It has a Database section, with the connection-pool size by state and an
alarm for the waiting connections.

Use the dedicated RBAC dashboard (`monitoring/grafana/dashboards/rbac.json`) beside it for a deeper security
investigation.

## Docker

The `Dockerfile` has more than one stage, for a production build.

**Build stages:**
1. **deps** installs the production `node_modules` only, with `npm ci --omit=dev`.
2. **builder** installs each dependency and compiles the TypeScript with `nest build`. The build
   includes `shared/`.
3. **runner** copies `dist/` and the production `node_modules`. It runs `docker-entrypoint.sh`.

**`docker-entrypoint.sh`** runs at the start of the container:
```sh
node dist/server/src/run-boot-steps.js   # Apply pending migrations of both sets, check the settings schema, then create the admin user if ADMIN_EMAIL set
exec node dist/server/src/main           # Start NestJS
```

`src/run-boot-steps.ts` first checks the connection budget (`assertConnectionBudget`,
`src/connection-budget.ts`; see `SERVER_NODES`), then runs the boot steps under a Postgres advisory
lock (`runSerializedInPool`, `src/common/utils/pool-lock.util.ts`). The migration step (`runMigrationSets`,
`src/migration-sets.ts`) first creates the `settings` schema. It then runs the regional set, then
the settings set, but only on the pool of the
home region (`DATA_REGION`). Then every pool checks that each settings migration of its build is in
`settings_migrations`; when one is missing, the step fails and the node does not start, because the
home pool must deploy first. `npm run migrations:run` runs the same migration step with no admin
seed.

The data sources of the migration step (`withMigrationSources`) log in with a `lock_timeout` of 3 s
(`MIGRATION_LOCK_TIMEOUT_MS`). A migration statement that waits for a lock longer, for example
behind the daily `pg_dump`, fails with `55P03`, so the queries of the nodes that serve do not queue
behind it. Its migration set rolls back; a set or a step before it stays applied. The boot steps
then run again, 20 attempts in all, 15 s apart (`BOOT_STEPS_LOCK_RETRY`); past that the node does
not start. `migrations:run`,
`migrations:expand-settings` and the resync fail at once: run them again.

A pool with a replica of the settings (`SETTINGS_PRIMARY_URL`) runs no settings migration, because
the rows come from the primary, but it runs the DDL of each one (`SettingsMigration`,
`src/settings-migration.ts`): `expand` before the check, `contract` after it. A release with a
settings migration deploys in this order:

1. `node dist/server/src/run-expand-settings.js` (`npm run migrations:expand-settings`) of the new
   build on each pool with a replica, while the nodes of the previous build serve.
2. The home pool.
3. The other pools.

In another order the replica refuses a row of the new schema, and its settings stay old until the
boot steps of its pool run.

Every deploy ends with `scripts/cell.sh orphan-resources` on the home pool, after every pool runs
the new build. The runner reads `RESOURCE_NAMES` of the deployed commit and passes them to the host. A deploy that fails or rolls back does not run it.

**After a restore of the settings primary.** The restored primary has no replication slot, so the
subscription of each replica fails every 5 s (`replication slot "app_settings_<region>" does not
exist`), and its pool keeps the settings that it had before the restore, the removed grants included.
A boot of the pool does not notice it; the alert "Settings out of date" does, after about 3 minutes.
Do these steps:

1. Restore the primary into a new database, and run `scripts/restore-renew-settings-epoch.sql` on it
   (`scripts/cell.sh restore` does both).
2. Start the home pool. Its boot steps migrate the settings, and create the replication role and the
   publication again.
3. On each pool with a replica, run `node dist/server/src/run-resync-settings.js`
   (`npm run settings:resync`) with the environment of the boot steps. The nodes keep running.

The step first creates the new subscription and its slot. Until then a failure changes nothing, and a
primary that still has the slot is refused: it was not restored, or the slot is of an earlier run. A
`app_settings_<region>_next` that cannot be dropped, because its slot is gone, is detached by hand
(`ALTER SUBSCRIPTION ... SET (slot_name = NONE)`). Then one transaction empties the replica, replaces
the old subscription and takes the rows from the role of the settings, because the tables are copied
one by one. Until each table is copied, a request that reads the settings fails; a pool never sees a
part of them. A step that stops in the copy (its limit is 60 s) is finished by the next boot of a node
of the pool. Then each pool sees the new epoch, drops its caches of the settings and deletes the
regional rows of the settings that the restore removed.

**After a long stop of a pool.** The primary drops the WAL of a slot that passes
`max_slot_wal_keep_size` (`wal_status` is `lost` in `pg_replication_slots`), and the subscription
never continues. Drop the slot on the primary with `pg_drop_replication_slot`, then do step 3.

When several nodes of a pool
start at the same time, they run the steps one at a time: a node that starts second waits, then
finds no pending migration and an existing administrator. It does not skip the steps, because a
node must not serve on an old schema.

The administrator seeder (`src/seed-admin.ts`) reads `ADMIN_EMAIL`, `ADMIN_PASSWORD` and
`ADMIN_NAME` from the environment. It is idempotent: it skips the work
when the user exists, and when `ADMIN_EMAIL` has no value.

**The seeder must never fail on a weak password, and `seed-admin.spec.ts` pins that.** The
entrypoint runs the boot steps under `set -e`, so any non-zero exit aborts the entrypoint and the
API never starts. It checks the
breached-password blocklist and the local common-password check on the branch that creates the
user, and a listed `ADMIN_PASSWORD` (or one that contains the admin name, email or the product
name) produces a WARNING in the deploy log, not a refusal. Trading the whole API for a weak seed password
is not a trade worth making, and it caused a production outage on 2026-09-02.

The `docker-compose.yml` file in the root of the repository is the **production** stack. It holds the
db, redis, server, client and monitoring services, and the deploy puts it on the VPS. Do not use it
locally.

For local development, run the API on the host with `npm run start:dev`. Run it against the dev
backing services in `server/docker-compose.yml`.

---

## API

The Swagger documentation is at http://localhost:3000/swagger. It is on by default in `local` and in
`development`. To enable it in another environment, set `SWAGGER_ENABLED=true`.

The base URL is `/api/v1`.

### Config (`/api/v1/config`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/region` | None | `{ region, publicRegions }`: `DATA_REGION` of this pool and the public regions of the settings registry (`core/region-registry/`, `RegionConfigController`) |

### Auth (`/api/v1/auth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/register` | None | Register a user and send a verification email. A taken address answers 409 and writes a `USER_REGISTER_CONFLICT` audit row. The existence of an account is intentionally discoverable here, thus the mitigation is detection. Refer to the "Account enumeration" row in the security section of the project spec |
| POST | `/login` | None | Log in. It returns a JWT and a refresh token |
| POST | `/refresh-token` | None | Refresh the access token |
| POST | `/logout` | Bearer | End the session of this device |
| GET | `/profile` | Bearer | Get the current user |
| PATCH | `/profile` | Bearer | Update your own profile: the name and the password. A password change needs a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one (a code does not replace it, as ASVS 6.2.3 asks), a `code` for an account with OAuth only that carries an authenticator, and a `reauth_proof` cookie minted for `password_set` for an account with OAuth only and no authenticator. The change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio, thus a reset link or a confirmation link mailed before it is dead |
| POST | `/profile/email/initiate` | Bearer | Step 1 of the self-service email change, with a limit of 3 calls each hour. It needs `update:Profile`, as `PATCH /profile` does, and skips the two-factor enrolment gate. It requires a fresh proof of identity with whatever factor the account holds: `currentPassword` for an account that has one, a `code` for an account that carries an authenticator, and a `reauth_proof` cookie from a provider round trip for an account that has neither. It stores `pendingEmail` and `pendingEmailToken` with an expiry of 1 h. It sends a confirmation link to the new address, and a masked alert with no link to the old address. The response is enumeration-safe |
| POST | `/profile/email/confirm` | None | Step 2. It confirms the new address with the token, applies the change atomically, revokes each refresh token, and notifies the old address |
| GET | `/permissions` | Bearer | Get the resolved permissions of the current user |
| POST | `/verify-email` | None | Verify an email address with a token. A completed verification writes an `EMAIL_VERIFIED` audit row |
| POST | `/resend-verification` | None | Send the verification email again, with a limit of 3 calls each minute. A deactivated account gets no token and no mail, and reads the same enumeration-safe answer |
| POST | `/forgot-password` | None | Request a password reset email, with a limit of 2 calls each 5 minutes. A CAPTCHA token is necessary near the rate limit |
| POST | `/reset-password` | None | Reset the password with a token |
| GET | `/captcha-config` | None | The public CAPTCHA configuration: the provider, the site key and the enabled flag |

### OAuth (`/api/v1/auth/oauth`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/:provider` | None | Start an OAuth login. The providers are google, facebook and vk |
| GET | `/:provider/callback` | None | The callback of the OAuth provider. It redirects to the client |
| GET | `/accounts` | Bearer | List the linked OAuth accounts |
| DELETE | `/accounts/:provider` | Bearer | Unlink an OAuth provider |

### Roles (`/api/v1/roles`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/` | `roles:create` | Create a role |
| GET | `/` | `roles:read` | List each role with its permissions |
| GET | `/:id` | `roles:read` | Get a role by ID |
| PATCH | `/:id` | `roles:update` | Update a role |
| DELETE | `/:id` | `roles:delete` | Delete a role |
| GET | `/permissions` | `roles:read` | List each available permission |
| GET | `/:id/permissions` | `roles:read` | Get the permissions of one role |
| PUT | `/:id/permissions` | `roles:update` | Replace the full permission set of a role |
| POST | `/:id/permissions` | `roles:update` | Assign permissions to a role |
| DELETE | `/:id/permissions/:permissionId` | `roles:update` | Remove a permission from a role. It answers 404 when the role does not hold the permission |
| POST | `/assign/:userId` | `roles:assign` | Assign a role to a user. It answers 404 when the user is unknown or soft-deleted |
| DELETE | `/assign/:userId/:roleId` | `roles:assign` | Remove a role from a user. It answers 404 when the user is unknown or soft-deleted, or does not hold the role |

### RBAC (`/api/v1/rbac`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/resources` | `permissions:read` | List each resource, ordered by name |
| PATCH | `/resources/:id` | `permissions:update` | Update the display data and the offered actions of a resource. An action that the code does not check answers 422 `errors.resources.actionNotDeclared` |
| POST | `/resources/:id/restore` | `permissions:update` | Restore an orphaned resource. It answers 409 `errors.resources.cannotRestore` when no `@RegisterResource` controller exists |

### Notifications (`/api/v1/notifications`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/` | Bearer | The caller's stored notices, newest first (`USER_NOTIFICATION_LIST_QUERY`, cursor paginated) |
| GET | `/unread-count` | Bearer | `{ unread }`, the number of the caller's unread notices |
| POST | `/:id/read` | Bearer | Mark one notice of the caller as read (204); a notice of another user answers 404 `errors.notifications.notFound` |
| GET | `/stream` | Bearer | The SSE stream. It pushes `session_invalidated`, `permissions_updated`, `user_crud_events`, `user_list_stale`, `feature_flags_updated` and `notification_created`. `user_crud_events` goes only to a client whose `users:search` covers the changed user; `user_list_stale` (a role rename or delete) goes to each client that may search users. One user can hold at most 10 open streams; the next one gets 429 |

### Audit log (`/api/v1/admin/audit-logs`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/` | `search:AuditLog` | The audit log of the region of the pool, newest first, cursor paginated (`AUDIT_LOG_LIST_QUERY`). Filters: `q` (actor email, target ID, IP or request ID), `action` (one value of `AuditAction`; any other value is a 400). The seed grants it to no role. `settingsOutcome` is not sent |

### Feature Flags (`/api/v1`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| GET | `/feature-flags` | Optional | The evaluated flags of the caller. An authenticated caller gets each flag that resolves `true` plus each `public` flag, and the server omits a disabled non-public flag. An anonymous caller gets the flags with `public: true`. It returns `{ flags: Record<string, boolean>, evaluatedAt: string }`. An anonymous call sets the `nxs_anon_id` cookie only when a live public flag has a percentage rule and the caller holds no valid one. A signed-in call sets it only when a live flag has a percentage rule with `bucketBy: 'device'` and the caller holds no valid one |
| GET | `/admin/feature-flags/cursor` | `search:FeatureFlag` | List the flags with their rules, cursor paginated. Filters: `q` (key or description), `enabled`, `public`, `environment` (one of `APP_ENVIRONMENTS`; a flag with no environments applies in every one) |
| GET | `/admin/feature-flags/:id` | `read:FeatureFlag` | Get a flag by ID |
| POST | `/admin/feature-flags` | `create:FeatureFlag` | Create a flag. An optional `rules` array is written in the same transaction. The audit action is `FEATURE_FLAG_CREATE` |
| PATCH | `/admin/feature-flags/:id` | `update:FeatureFlag` | Update a flag. The key is immutable: a body with `key` gives HTTP 422. An optional `rules` array replaces the full rule set in the same transaction as the flag fields, with one version increase; without `rules` the stored rules stay. It **requires the `If-Match: "<version>"` header** (RFC 9110 grammar: `*`, a list, weak tags; GET, POST and PATCH send the `ETag`). A mismatch gives HTTP 412 with `errorKey: errors.featureFlags.versionConflict` and writes no rule. A missing header gives HTTP 428 with `errors.featureFlags.ifMatchRequired`. A value outside the grammar (for example a bare `1` or `1abc`) gives HTTP 400 `errors.featureFlags.ifMatchInvalid` |
| DELETE | `/admin/feature-flags/:id` | `delete:FeatureFlag` | Delete a flag with a cascade. The audit action is `FEATURE_FLAG_DELETE` |
| POST | `/admin/feature-flags/:id/preview` | `read:FeatureFlag` | Evaluate the flag against a synthetic context and write nothing. The body can carry an unsaved `rules`, `enabled` and `environments` set, which the server evaluates in place of the stored flag. A supplied rule set goes through the validator of the `rules` field of a save, thus it gets the same 422. The `reason` field is one of `disabled`, `env-mismatch`, `excluded`, `included-by-rule`, `no-rules-default-on` and `not-included`. `excluded` says that an exclude rule matched. `not-included` says that include rules exist and that no rule matched |

**Caching.** `featureflags:all:v<n>` holds the full set of flags and rules, with a TTL of 300 s.
`<n>` is a version counter (`CacheVersionCounter`, Redis `INCR`), and an invalidation increments
it. When Redis refuses the `INCR` (full under `noeviction`), the invalidation deletes the entry of
the current version instead. A reload reads the version before the database, so a load that an invalidation overlaps, in
this instance or in another one, writes under the old version, which no reader reads again. A
reload is single-flight per version: two concurrent misses share one load from the database.

The system does not cache an evaluated result. Each check evaluates the cached flag list against the
user as the database holds it now. Thus a change of email or roles applies on the next check. An
evaluation costs less than two Redis round trips (0.05 ms for 10 flags, 0.7 ms for 200).

**Real-time updates.** `FeatureFlagChangedListener` broadcasts `{ type: 'feature_flags_updated' }`
over SSE at each change of a flag. It also sends the event to one user when the roles of that user
change.

The system invalidates the cache at each change. It coalesces the broadcast in a window of 500 ms.
Thus a burst of changes causes one refetch on the client, and not one refetch for each change.
Several saves in quick succession are such a burst; one save emits one event. Each client waits a
random 0 to 5 s before it refetches, thus the refetches of all clients do not arrive at the same time.

The server keeps no per-user cache, so a user event invalidates nothing. A role change of a user
sends no flag event, because it ends the sessions of that user.

Role rules store role names. `RoleService` emits `RoleRenamedEvent` and `RoleDeletedEvent` inside the
transaction that renames or deletes the role. `RoleRulesListener` rewrites the rules in that
transaction, so a failed rewrite rolls the role write back and fails the request. Each changed flag
gets a new version; the rewritten rows reach the flag cache through the settings change log after
the commit. The
cross-module communication uses `EventEmitter2` and never `forwardRef`. A `no-restricted-syntax`
ESLint rule rejects a `forwardRef()` call in `src/`.

**Anonymous bucketing.** `FeatureFlagResolverService.evaluateAnonymous` issues a new
`nxs_anon_id` only when the caller holds no valid one and a public flag that is enabled in the
current environment has a percentage rule (`anonymousEvaluationNeedsAnonId` in
`shared/src/utils/feature-flag-evaluator.ts`). The controller then writes the cookie. No other
route sets it, because no other route reads it. `evaluateSignedIn` does the same for a signed-in
caller when a live flag, public or not, has a percentage rule with `bucketBy: 'device'`
(`signedInEvaluationNeedsAnonId`). That map depends on the browser, so it does not use the per-user
cache. The cookie uses `SameSite=Lax`, `Secure` in each
environment other than `local`, a `maxAge` of 1 year, and `httpOnly: true`. A value that is not a
UUID is treated as absent. The server does not clear a cookie that it no longer needs: a clear
would re-bucket a rollout each time its flag goes off and on again, and the cookie expires within
one year.

The value of the cookie seeds the hash of the percentage bucket. Thus a 10 % rollout of a public flag
converges on the same 10 % of anonymous browsers across reloads.

> **An anonymous percentage rollout is deterministic but the client can control it. It is not a
> security boundary.** The bucket key of an anonymous caller is the `nxs_anon_id` cookie. It is
> `httpOnly`, but the user controls the browser, so a client can delete the cookie until it lands in
> a targeted bucket.
>
> This is acceptable by design. An anonymous caller sees only a flag with `public: true`. A sensitive
> feature must require authentication and a percentage rule with `bucketBy: 'user'` (the default).
> The bucketing then keys on the `userId` value, which is immutable and which the client cannot
> control.
>
> A rule with `bucketBy: 'device'` keys on the cookie for a signed-in caller too. It keeps the bucket
> of a guest across sign-in, and the user can change the bucket: clear the cookie, or sign out, until
> the bucket fits. Two browsers of one user can have two different buckets. For this reason the
> `@RequireFeature` guard evaluates without the cookie, and a `device` rule never opens a
> server-gated route. The server stores no link between the cookie and the `userId`.
>
> Never use an anonymous or a `device` percentage rollout for access control or for data isolation.
> Use it as a mechanism for gradual exposure only. If a future flag needs an anonymous rollout that resists this
> attack, sign the `nxs_anon_id` value with an HMAC and a server secret. A client can then not forge a
> bucket.

**The `@RequireFeature('key')` decorator** is a convenience:
```ts
@Get('/beta')
@RequireFeature('new-dashboard')
@Authorize(['read', 'Dashboard'])  // RBAC remains the real gate
getBetaDashboard() { ... }
```
`FeatureFlagGuard` returns HTTP 404 against enumeration when the flag is disabled for the caller.
**Never use it as the only authorization gate.**

**To extend the attribute registry** for a target that is not bound to a user, such as a tenant, an
organization, a region or a subscription tier:
```ts
@Injectable()
export class TenantModule implements OnModuleInit {
  constructor(
    private readonly registry: AttributeRegistryService,
    private readonly tenants: TenantLookupService
  ) {}
  onModuleInit() {
    this.registry.registerAttribute('tenantId', (user) =>
      user ? this.tenants.tenantIdForUser(user.userId) : null
    );
  }
}
```
An administrator UI can then write a rule such as
`{ field: 'custom', customKey: 'tenantId', op: 'in', value: ['acme', 'globex'] }`. The validator at
write time rejects a `customKey` value that nobody registered.
`GET /admin/feature-flags/attribute-keys` reports the registered set, thus the new key appears in the
rule editor of the client with no change there. That route reports the keys only. It never reports a
resolved value, because a resolver can carry personal data.

> **A resolver runs on every evaluation.** Keep it cheap and synchronous. A service that checks a flag
> outside an HTTP request (`isEnabledForUserId`) passes `req` as null. Thus a rule on a value that
> comes from the request never matches there, and a server gate and the flag list can disagree for
> one user.

**Audit trail.** Each mutating administrator endpoint writes to `audit_logs` under one of the
`FEATURE_FLAG_*` enum values. Those are `FEATURE_FLAG_CREATE`, `FEATURE_FLAG_UPDATE`,
and `FEATURE_FLAG_DELETE`. A create or an update that carries `rules` adds
`ruleCount` to its details. `FEATURE_FLAG_TOGGLE` and `FEATURE_FLAG_RULES_REPLACE` stay in the enum for the historical rows of
the removed `POST /:id/toggle` and `PUT /:id/rules` routes.

The `details` JSONB column holds `key`, `changedFields`, `ruleCount` or `enabled`, and the action
decides which one. `changedFields` names only the fields whose stored value changed, so a resubmit
of the edit form writes an empty list. It never holds the raw rule payload. Thus the segmentation strategy, which is
administrator-only data, never reaches the audit log.

**To add a new flag from a feature module.** The flag site needs no code above
`@RequireFeature('key')` on the handler. The configuration is entirely at run time. Make the flag
through the administrator UI or API. Attach the rules if you want a partial rollout. Then verify the
result with `GET /api/v1/feature-flags` as the target caller.

The `key` of a flag is a string of lowercase letters, digits and hyphens that starts and ends with a
letter or a digit (`FEATURE_FLAG_KEY_PATTERN`). Every flag uses this rule. Give it the same
name as the gate. Thus a later reader can go from the code to the configuration with a grep.

### Users (`/api/v1/users`)

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | `/` | `users:create` | Create a user |
| GET | `/cursor` | `users:search` | List the users with cursor (keyset) pagination. `includeDeleted=true` adds the soft-deleted rows |
| GET | `/search/cursor` | `users:search` | Search the users with cursor pagination. The filters are `q` (a substring across the id, email and name), `email`, `name`, `role` (an exact role name), `ids` (a comma-separated list of at most 100 user ids), `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword` and `isLocked` (`lockedUntil` later than now). `includeDeleted=true` adds the soft-deleted rows. A string filter has a cap of 255 characters. The boolean filters accept `true` or `false` only, and each other value is a 400 |
| GET | `/:id` | `users:read` | Get a user by ID |
| GET | `/:id/permissions` | `users:read` | Get the effective permissions of a user: the roles, the resolved permissions and the packed CASL rules |
| PATCH | `/:id` | `users:update` | Update a user: the email, the name, the password, `isActive` to deactivate or reactivate, and `unlockAccount`. `isActive` and `unlockAccount` on the caller's own record answer 403 `errors.users.moderationSelf`, before the step-up. `password` and a changed `email` on the caller's own record answer 403 `errors.users.credentialSelf`, before the step-up; the profile flows change them. A password change, a real email move and a deactivation each revoke each session of the target. A real email move also writes a second audit row, `USER_EMAIL_CHANGE_COMPLETE` with `details: { oldEmail, newEmail, source: 'admin' }`, because the `USER_UPDATE` row records field names only. The server mails the previous address that the account moved, with the new address masked, because this path recovers an account whose old address an attacker can hold. A password change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio on the target, and a real email move or a deactivation clears the same five fields |
| DELETE | `/:id` | `users:delete` | Soft-delete a user. It sets `deleted_at` and revokes each active session |
| POST | `/:id/restore` | `users:delete` | Restore a soft-deleted user. It clears `deleted_at` and sets `isActive=true` |

**Cursor pagination query parameters** for `/cursor` and `/search/cursor`:
- `cursor` is the opaque token from the previous response. Omit it for the first page.
- `limit` has the default 20 and the maximum 100.
- `sortBy` has the default `createdAt`.
- `sortOrder` has the default `desc`.

**The response format of a cursor-paginated endpoint:**
```json
{
  "data": [UserResponseDto, ...],
  "meta": {
    "nextCursor": "eyJzb3J0VmFsdW...",
    "hasMore": true,
    "limit": 20
  }
}
```

Each list endpoint of this API uses cursor pagination. Offset pagination does not exist in this
repository.

## Testing

### Unit Tests (Jest)

- A test file is a `*.spec.ts` file beside its source file.
- The environment is Node.
- **Test mocks.** A partial mock uses the type of the real object, that is
  `jest.Mocked<Pick<T, ...>>`. Where the real type is impractically large, the mock uses a scoped
  `// @ts-expect-error` comment. Four such types are `ExecutionContext`, `EntityManager`,
  `DataSource` and `Repository<T>`.

  A `no-restricted-syntax` ESLint rule bans an `as unknown as T` double cast.

  The `no-console` ESLint rule applies to `src/`, except the spec files and the steps that run
  outside Nest (`run-*.ts`, `seed-admin.ts`). Runtime code uses the logger.

  The reusable fakes for a context, a configuration and an Express object are in
  `src/common/testing/`. A test that needs a real `ConfigService` builds it with
  `isolatedConfig(values)` from the same folder: the plain constructor falls back to `process.env`
  for a key that the test did not give, so the result changes with the shell or the CI job env.
  ESLint refuses `new ConfigService(` in `*.spec.ts` and `test/`. The billing service specs share their repository and provider stubs
  through `src/modules/billing/testing/`. The production build excludes each `testing/` directory.

```bash
npm test                   # Run all
npm run test:watch         # Watch mode
npm run test:cov           # Coverage report
npm test -- --testPathPatterns=auth   # Run specific tests
```

### E2E Tests (Jest)

The configuration is separate, in `test/jest-e2e.json`.

```bash
npm run test:e2e
```

**Database settings.** The run needs Postgres. It takes each `DB_*` value from the environment first,
and from `.env` for each value that the environment does not give.

Thus `npm run test:e2e` operates with no export at all, and the explicit values of CI still win.

For that reason a partial export, for example `DB_HOST=localhost` alone, no longer leaves the
credentials behind. That condition used to appear as the message `client password must be a string`
from deep inside the driver.

`global-setup.ts` opens one connection before the workers fork. Thus a database that is unreachable
or unmigrated is reported one time, by name, and not one time for each suite.

**Billing suites on the real database.** Jest runs the suites in parallel workers on one database.
`RenewalService.runDueRenewals` charges every due self-managed subscription in the table, thus a
scan in one suite charged a row that another suite had seeded. Each suite that writes a
self-managed (`lifecycleOwner: 'self'`) subscription or runs the scan calls `holdBillingDbLock()`
from `test/billing-db-lock.ts` in its `beforeAll`, with `BILLING_DB_LOCK_TIMEOUT_MS` as the hook
timeout, and releases it in `afterAll`. The lock is a Postgres advisory lock on an administrator
connection of its own, thus those suites run one at a time and each other suite stays parallel. A
new suite of that kind must take the lock too.

**Suites on a container that every work tree shares.** `region-topology.e2e-spec.ts` (the settings
primary on port 5433) and `redis-full.e2e-spec.ts` (the full Redis on port 6380) each hold a lock
in the database `postgres` for their whole run (`holdSharedContainerLock` of
`test/shared-container-lock.ts`), so the same suite started in a second work tree waits. Every
session advisory lock of the e2e suites goes through `holdAdvisoryLock` of `test/advisory-lock.ts`,
which keeps the connection out of the pool: the pool closes an idle connection, and its lock, after
10 s. A new lock takes a new key in `ADVISORY_LOCK_KEYS`.

**Mail settings.** The run resolves `SMTP_HOST`, `SMTP_PORT` and `MAILPIT_URL` in the same way.
`test/email-delivery.e2e-spec.ts` and `test/region-topology.e2e-spec.ts` run only when `SMTP_HOST` has
a value. The two suites share one Mailpit (`test/mailpit.ts`): each one selects its mail by an address
of its own, and deletes no message.

To exercise the delivery path locally, point that variable at a local Mailpit instance, that is
`SMTP_HOST=localhost` and `SMTP_PORT=1025`, in `.env`. To skip these tests, leave the variable empty.

**Rate-limit counters.** A suite that logs in more than a few times pins the throttler to an
in-memory store for each application (`test/private-throttler.ts`).

Without Redis, which is how the main CI e2e run works, each application already gets its own store. A local run with
Redis shares one store across each worker. The `/auth/login` limit of 3 calls each minute for each IP
is then spent by whichever suite arrives first.

The helper installs `MemoryThrottlerStorage`, and not the storage of the library. Thus a pinned suite
keeps the refund of a successful login. A suite that asserts on the rate limiting keeps the true
storage.

**Redis isolation.** When a Redis URL is configured, from the environment or from `.env`, the run
uses a dedicated logical database. That is `E2E_REDIS_DB`, with the default `15`. The run reads it, as
it reads `REDIS_URL`, from the environment or from `.env`; a value in the environment wins, also an empty
one. The region topology suite also uses and clears one database below that index for each data region
(`region-topology.ts`, `poolRedisUrl`). Thus two runs at the same time on one Redis need values that
differ by more than the number of data regions. The run clears that database before the first test and
after the last test.

Without that isolation, a throttler counter from one run outlives it, because the window of the login
throttler is `LOCKOUT_DURATION_MS`. A later run then gets a `429` where it expects a `401`.

The run rejects database `0` as a target, because that database holds the development cache and the
queues.

To exercise the in-memory throttler instead, run with `REDIS_URL=` empty. The main CI e2e run does
this. A second CI step, `E2E – Redis-backed paths`, starts `redis:7.4-alpine`, the image of
production, and runs with `REDIS_URL` set. It runs each suite that uses `runWithRedis`, and
`email-delivery`, whose mail then goes through the BullMQ queue. It does not run
`region-topology`, which runs in a CI job of its own (see below). The step fails when one of its tests
skips, because a skip there means that the suites did not see Redis. The step also sets
`REDIS_FULL_URL` to a second Redis with an 8 MB `maxmemory` and `noeviction`, which
`redis-full.e2e-spec.ts` fills to show how the server answers when Redis refuses writes. Locally,
start `redis-full` of `server/docker-compose.yml` and set `REDIS_FULL_URL=redis://localhost:6380`.
The CI job `Server – Region topology` runs `region-topology.e2e-spec.ts` beside `Server – Tests &
Build`, because it is the longest server suite (about 4 minutes). It sets `REDIS_URL` and
`E2E_SETTINGS_PORT`, a second Postgres with `wal_level=logical` that is the settings primary of the
suite, and fails when a test skips. Both jobs start their containers with the local action
`.github/actions/start-server-e2e-services`. Two topologies cannot share one settings primary,
because the replication slot of a replica has the name of its region. Locally, start
`postgres-settings` and set `E2E_SETTINGS_PORT=5433`.

## Shared Module

The server imports the common types and constants from the root `shared/` directory. It uses the
`@app/shared/*` path alias, which maps to `../shared/src/*` in `tsconfig.json`.

The import covers:

- **Types.** `UserResponse` is the public form. `AdminUserResponse` is the administrator superset,
  with `lockedUntil` and `roles: RoleAdminResponse[]`. The other types are `OAuthAccountResponse`,
  `TokensResponse`, `AuthResponse`, `CursorPaginationMeta`, `CursorPaginatedResponse<T>` and
  `SortOrder`.

  `RoleResponse` is the public form, with no `isSystem` and no `isSuper`. `RoleAdminResponse` is the
  administrator superset. The other role types are `PermissionResponse`, `RolePermissionResponse`,
  `RoleWithPermissionsResponse`, `PermissionCondition`, `PermissionEffect`, `ResolvedPermission`,
  `UserPermissionsResponse` and `UserEffectivePermissionsResponse`.

  The RBAC types are `ResourceResponse` and `ActionResponse`.
- **Constants.** They are `MIN_PASSWORD_LENGTH`,
  `MAX_PASSWORD_LENGTH`,
  `MAX_FAILED_ATTEMPTS`, `LOCKOUT_DURATION_MS`, `MAX_CONCURRENT_SESSIONS`,
  `MAX_PAGE_SIZE`, `DEFAULT_CURSOR_PAGE_SIZE`, the user sort columns, `SYSTEM_ROLES` and
  `SystemRole`.

  The password DTOs read these length constants, thus `@MinLength` and `@MaxLength` cannot drift
  away from the client form rules. Every field that sets a password uses one decorator,
  `IsNewPassword()` (`src/common/validators/is-new-password.ts`), so every route gives the same 400
  list for the same value. Every password field, one that sets a password and one that
  verifies it, caps at `MAX_PASSWORD_LENGTH`, which is 128 characters. The byte count does not
  matter: `src/common/utils/password-hash.ts` pre-hashes the value with HMAC-SHA-256 before bcrypt,
  so bcrypt always reads a 44-character input. `users.password_hash_version` records the format; only
  version 2 matches, and a migration removed each version 1 password (bcrypt over the raw value).

  Note that `PERMISSIONS` and `Permission` are gone. The code uses a typed `[Actions, Subjects]`
  tuple instead.
- **Utils.** `@app/shared/utils/time` is the single import site. It re-exports `Temporal` from the
  `temporal-polyfill` package (1.x, ESM only, loaded through `require(esm)`). From 1.x the polyfill
  defers to the native Temporal API when the runtime has it.

  `@app/shared/utils/money` holds `Money`. That is a BigInt value object over integer minor units.
  Its `toNumber()` method has an overflow guard for the JSON wire. There is no floating-point
  arithmetic.

  `@app/shared/utils/cursor` holds `encodeCursor` and `parseCursor`. That is the token codec of the
  keyset pagination, and the mock server shares it. `common/utils/cursor.util.ts` wraps `parseCursor`
  and raises a `BadRequestException` on a malformed token.

The NestJS build compiles the shared files into `dist/shared/`, beside `dist/server/`. Thus a
migration script and a seed script use a path such as `dist/server/src/...`, which reflects the
nested output structure.

## Versioning

`commit-and-tag-version` keeps the version of this package equal to the version of `client/` and
`mock-server/`. To make a release, run `npm run release` from `client/`. That command increases the
version in `server/package.json` automatically.

## Tech Stack

| Technology | Version |
|------------|---------|
| NestJS | 12.1.2 |
| TypeORM | 1.1.4 |
| PostgreSQL | through `pg` 8.23.1 |
| Passport | 0.7.0 |
| bcrypt | 6.0.0 |
| class-validator | 0.15.1 |
| @nestjs/swagger | 12.0.2 |
| @nestjs/schedule | 12.0.2 |
| cache-manager | 7.2.9 |
| @keyv/redis | 5.1.6 |
| ioredis | 6.1.1 |
| TypeScript | 6.0.3 |
| Jest | 30.5.2 |
| ESLint | 10.15.0 |
| Prettier | 3.9.10 |
