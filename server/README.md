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
npm run seed:run           # Optional: seed RBAC, feature flag and billing data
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
and `SMTP_PORT` to capture mail in Mailpit. Refer to [Email](../docs/server/email.md).

**An alternative for development.** Use the mock-server. It needs no database:

```bash
cd mock-server
npm install
npm run start:dev          # Starts in-memory Express API on port 3000
                           # (watch mode)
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
| Check the migration sets | `npm run check:migration-sets` fails on a file at the top of `server/src/migrations/`, on a set with no baseline or with a migration older than it, on a migration in `settings/` that names a regional table, on a migration in `regional/` that names a settings table, on a settings migration that does not extend `SettingsMigration` or holds a statement in the wrong part (`expand`, `rows`, `contract`), and on a seeder that does not call `assertSettingsWriter()`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Validate the controller layout | `npm run check:controllers` fails when a module keeps a controller outside its `controllers/` folder, when a sub-feature folder holds more than one controller, when a controller registers `ClassSerializerInterceptor` (`CoreModule` registers it for every route), or when a test app mounts a production controller without `CoreModule` and without `RESPONSE_SERIALIZER`. CI applies it in the `Repo - Checks` job |
| Find read-then-write races | `npm run check:race` scans each service and listener method under `server/src/modules`. It fails on a read (`findOne*`, `exists*`, or a method of the same file that makes one), then a delete (`delete`, `remove`, `softDelete`, `softRemove`) that reads no `affected`, has no `where`, and takes no pessimistic lock in the method or in a method of the same file that it calls. It fails on an entity loaded by `find*` without a pessimistic lock and then given to `save`, in the method or through a parameter of a method of the same file: `save` writes back every column of the loaded copy, so write the changed columns with a keyed update (`keyedUpdate` in `server/src/common/utils/keyed-update.util.ts`). It also fails on a read check that refuses a duplicate (`*_EXISTS`, `ALREADY_*`) before a `save` or `insert`, when no unique violation is mapped to the same key. It fails on an instance check (`assertCan`, `assertCanWrite`, `assertCanRole`, `assertCanUpdate`, `assertCanWiden`, `assertNotSuperTarget`) that runs before the transaction of the write and not again inside it, on the row read `FOR UPDATE`; inside means in a callback of `transaction` or `withTransaction`, or of a method of the same file that runs one, or in a function that such a callback calls or receives. It fails on an entity loaded by `find*` without a pessimistic lock, a read of one of its columns, and then an `update` keyed only on the id that writes that column, in the method or through a parameter of a method of the same file: put the read value in the `where` of the update and decide from `affected`. A method with `// race-checked: <reason>` on the line above it is skipped. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find RegExp modifiers in shared code | `npm run check:regex-modifiers` (`server/scripts/check-regex-modifiers.ts`) scans `shared/src`. It fails on a modifier group such as `(?i:...)` in a regex literal or in the string argument of `RegExp(...)`. The client compiles `shared/src`, and Safari before 26 cannot parse a modifier. The client ESLint config refuses the same pattern in `client/`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find session SQL | `npm run check:session-sql` (`server/scripts/check-session-sql.ts`) scans the production files of `src/`. It fails on SQL that keeps state on the server connection: a session `SET`, `RESET` or `DISCARD`, a `set_config` that is not local, a session advisory lock, `LISTEN`, an SQL prepared statement, a temporary table without `ON COMMIT DROP`, a cursor `WITH HOLD`, and a `pg` query config with a `name`. A pooler in transaction mode gives that connection to another client after the commit. `SET LOCAL`, `set_config(..., true)` and `pg_advisory_xact_lock` stay allowed. A statement that runs only on the administrator login is listed in `ADMIN_LOGIN_STATEMENTS` with its file and its reason, and an entry whose statement is gone fails the check. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find a function that two workspaces define | `npm run check:duplicate-functions` (`server/scripts/check-duplicate-functions.ts`) scans `server/src`, `mock-server/src` and `client/src`. It fails on a top-level function name that two workspaces define, on a named function whose body two workspaces repeat (the own parameters and locals of the function are renamed first), and on an entry of its `KEPT` list that no workspace repeats any more. A pure function that two workspaces need goes into `shared/src/utils/`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find HTTP statuses in comments | `npm run check:status-comments` (`scripts/check-status-comments.mjs` at the repository root) scans `server/src`, `mock-server/src` and `shared/src`. It fails on a comment that names an HTTP status, because the status of an error key lives in `ERROR_STATUS` only: a comment names the key or describes the answer in words. Spec files, `__tests__`, `eslint-disable` lines and the transport-layer files of its `TRANSPORT_FILES` list are skipped. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Find a JSDoc block above a statement | `npm run check:jsdoc-placement` (`server/scripts/check-jsdoc-placement.ts`) scans the production files of `server/src`, `mock-server/src`, `shared/src` and `client/src`. It fails on a JSDoc block inside a function body that stands above a statement, an expression or the end of a block: JSDoc documents a declaration, and an implementation note is a `//` comment. A declaration in a body keeps its JSDoc: a store method, a member of a class that a function returns, a local function, constant, type or enum. ESLint `@stylistic/multiline-comment-style` refuses a plain block comment of two or more lines; a one-line marker inside an expression (`/* @vite-ignore */`) stays. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check that the deploy applies mounted configs | `npm run check:deploy-mounts` (`scripts/check-deploy-mounts.mjs` at the repository root) reads `docker-compose.yml` and `.github/workflows/deploy-pool.yml`. It fails on a bind mount `./<path>` of a service with no deploy block that restarts the service when `git diff` shows a change under the path: `up -d` does not recreate a container for a changed mounted file, and a mount of one file keeps the old content after git writes the file. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check the doc inventories | `npm run check:doc-inventory` (`scripts/check-doc-inventory.mjs` at the repository root) compares each doc block under a `<!-- doc-inventory: ... -->` marker with the repository: the trees of the READMEs, the environment table below and the module lists. A server module, a client feature, a workflow or a variable that a doc does not list fails it, and so does a listed one that does not exist. A class of `client/src/app/shared` that the client tree does not name fails it too. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check that no doc fact is lost | `npm run check:doc-preservation -- --base origin/master` (`scripts/check-doc-preservation.mjs` at the repository root) fails when a sentence of a public doc of the merge base is in no public doc of the tree. A lost fence makes the checks read prose as code. Thus the check also fails on a diagram line outside a code block and on a bold lead (`**Text.**`) inside one. A rewritten sentence needs an entry with its new text in `scripts/doc-preservation-ledger.json`. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
| Check the style of new doc text | `npm run check:doc-style -- --base origin/master` (`scripts/check-doc-style.mjs` at the repository root) reads each sentence of a public doc that the merge base does not hold. A code block of a base doc with a lost fence counts too. A sentence that changes only the text of a code span is not new. It fails on more than 25 words, a contraction or a word of its unapproved list. `--self-test` runs planted cases. CI applies both in the `Repo - Checks` job |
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
with `buildAbility` (`server/src/modules/auth/casl/build-ability.ts`), the same function that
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
| `DB_HOST` | `localhost` | PostgreSQL host, or a list `host[:port],...` of a primary and its standbys. With a list, each pool connects to the first host that accepts writes, as libpq does with `target_session_attrs=read-write`, and moves to the next host after a refused connection or a standby (`server/src/postgres-hosts.ts`). Promoting a standby and stopping the old primary is the work of the failover manager. The CI job `Pool – two nodes` runs the drill (`deploy/ci/postgres-failover.sh`) |
| `DB_PORT` | `5432` | PostgreSQL port, and the port of each entry of a `DB_HOST` list that names none |
| `DB_NAME` | `my-db` | Database name |
| `DB_USER` | `postgres` | The administrator login of the database. The boot steps use it for the migrations, the roles below and the initial administrator. The migration commands and `npm run seed:run` use it too. The server does not use it |
| `DB_PASSWORD` | `password` | The password of `DB_USER`. The container entrypoint starts the server without it |
| `DB_REGIONAL_PASSWORD` | `regional-password` | Necessary. The password of the login role `app_regional` of the regional data source, which reads and writes only the regional schema. The boot steps (and `npm run migrations:run`) create the role and set the password |
| `DB_SETTINGS_PASSWORD` | `settings-password` | Necessary. The password of the login role `app_settings` of the settings data source, which reads and writes only the `settings` schema |
| `SETTINGS_DB_HOST`, `SETTINGS_DB_PORT`, `SETTINGS_DB_NAME`, `SETTINGS_DB_USER`, `SETTINGS_DB_PASSWORD` | - | Optional. The database of the settings data source and its administrator login (`settingsConnection` of `server/src/postgres.config.ts`). Each key that is not set takes the `DB_*` value, so with none of them both data sources use one database in two schemas, as production does. `npm run db:create-settings` creates the database of `SETTINGS_DB_NAME` for a test run; the CI server job runs the e2e on such a database |
| `SETTINGS_REPLICATION_PASSWORD` | - | Optional, the home pool only (`server/src/settings-replication.ts`). The boot steps create the role `app_replication` with this password and the publication `app_settings`. They refuse it while the regional database is on the same Postgres server, because a replication role can read every change of its server through a logical slot, and while the server has no limit in `max_slot_wal_keep_size`, because the slot of a pool that is down would fill its disk. The entrypoint starts the server without it |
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
| `ADMIN_EMAIL` | - | Email address of the initial administrator. The [boot steps](../docs/operations/server-boot.md) of the container make the account when it does not exist. They skip this step when the value is empty. `npm run start:dev` does not run them |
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
| `REDIS_URL` | - | Redis connection URL. Necessary in production: `main.ts` refuses to start a production process without it (`assertProductionRedis`), because each node keeps its single-use ledgers, attempt counters, rate limits, cache versions and SSE registry in Redis. Optional in the other environments, where the server keeps that state in the memory of the process. The form `redis-sentinel://[[user]:password@]host[:port],...[/db]?name=<master>` names sentinels (port 26379 by default) and the master group: each Redis client of the server asks them for the master and follows a failover (`server/src/common/utils/parse-redis-connection.ts`). The credentials and the database are those of the Redis nodes; the sentinels take none. A sentinel monitors the address of the master and a replica follows the address of its master, not a container name: the lookup of a stopped container blocks both, and no failover happens. The CI job `Pool – two nodes` runs the drill (`deploy/ci/redis-failover.sh`) |
| `E2E_DB_NAME` | `DB_NAME` with `_e2e` after it | For a test only. `npm run test:e2e` creates and migrates this database, and leaves its rows there. The value must not be the value of `DB_NAME`. Refer to [E2E Tests](../docs/server/testing.md#e2e-tests-jest) |
| `E2E_REDIS_DB` | `15` | For a test only. `npm run test:e2e` uses this logical Redis database, and it clears the database before each run. The value must not be `0`. Refer to [E2E Tests](../docs/server/testing.md#e2e-tests-jest) |
| `REDIS_FULL_URL` | - | For a test only. `server/test/redis-full.e2e-spec.ts` fills this Redis to its `maxmemory` and clears it with `FLUSHALL`, so it must be a Redis of its own (`redis-full` of `server/docker-compose.yml`, `redis://localhost:6380`). The suite skips without it |
| `E2E_SETTINGS_PORT` | - | For a test only. The port of the Postgres server of the settings primary of `server/test/region-topology.e2e-spec.ts` on `DB_HOST` (`postgres-settings` of `server/docker-compose.yml`, `5433`). The server of the replicas connects to it by the container name `postgres-settings`. The suite skips without it, and without `SMTP_HOST` |
| `AUDIT_LOG_RETENTION_DAYS` | `90` | Days to keep an audit log entry before the nightly deletion |
| `ERROR_TRACKING_RETENTION_DAYS` | `30` | Days to keep an error tracking event before the nightly deletion |
| `APP_RELEASE` | - | The commit of the server image. The `COMMIT_HASH` build argument of `server/Dockerfile` sets it. The error log stores it with each event |
| `CLIENT_SOURCE_MAPS_DIR` | - (local), `/app/server/client-maps` (Docker image) | The folder of the hidden source maps of the client production build. The error log maps the frames of a browser report to the TypeScript source with them. Without it, the client frames stay as the browser sent them |
| `CAPTCHA_PROVIDER` | - | The CAPTCHA vendor of this cell for `/register`, `/forgot-password` and `/resend-verification`: `turnstile`, or empty for no CAPTCHA. The boot is refused when a key of the selected vendor is empty, and when a key of a vendor that is not selected is set. Turnstile receives the IP of the caller, thus it runs only in an `intl` cell. Refer to [Enabling CAPTCHA in production](../docs/operations/captcha.md) |
| `TURNSTILE_SITE_KEY` | - | Cloudflare Turnstile site key, which is public. Necessary when `CAPTCHA_PROVIDER` is `turnstile`. Get a true pair at `dash.cloudflare.com`, then Turnstile, then Add site; it is free. The test keys (`1x00000000000000000000AA` and `1x0000000000000000000000000000000AA`) operate for local development and for CI. They are public and give no protection in production |
| `TURNSTILE_SECRET_KEY` | - | Cloudflare Turnstile secret key for the `siteverify` calls of the server. Necessary when `CAPTCHA_PROVIDER` is `turnstile` |
| `PWNED_PASSWORDS_RANGE_URL` | `https://api.pwnedpasswords.com/range` | Range endpoint of the breached-password blocklist. Every path that SETS a password asks it, sending only the first five hex characters of the SHA-1 of the candidate. Point it at a self-hosted mirror when outbound access to the default host is closed. The check fails open, so an unreachable endpoint accepts the password and increments `password_breach_lookups_total{outcome="unavailable"}` |
| `DB_POOL_MAX` | `10` | Maximum number of PostgreSQL connections of one node, at least `2`. `splitPoolMax` (`server/src/data-sources.ts`) divides it between the regional pool and the settings pool: the settings pool takes a fifth, at least 1, so the sum does not grow |
| `DB_POOL_IDLE_TIMEOUT` | `30000` | Milliseconds before the pool closes an idle connection |
| `DB_POOL_CONNECTION_TIMEOUT` | `5000` | Milliseconds to wait for a connection before an error |
| `SERVER_NODES` | `1` | The server nodes of the pool, the same value on each node; `docker-compose.yml` sets `deploy.replicas` from it. In production the deploy writes it into the root `.env` of the pool from `serverNodes` of `.github/deploy-pools.json`. The boot steps refuse to start when `(SERVER_NODES + 1) * DB_POOL_MAX + 5` exceeds the connections that a database server allows (`assertConnectionBudget`, `server/src/connection-budget.ts`); the `+ 1` is the extra node of a rolling deploy. The gauge `server_nodes_expected` reports it, and the alert "Server node lost" compares it with the nodes that answer |
| `CORS_ORIGINS` | - | Permitted origins, separated by commas, for example `https://app.example.com,https://admin.example.com`. Production rejects the value `*`. A pool whose region has an `apiSubdomain` permits the origin of `CLIENT_URL` only and refuses to start when this variable is set |
| `TRUSTED_PROXIES` | - (local), `loopback,<PROXY_SUBNET>` (docker-compose) | The Express `trust proxy` setting. It is necessary behind a reverse proxy, thus `req.ip` gives the true client. Refer to [Deployment behind a reverse proxy](../docs/server/rate-limiting.md#deployment-behind-a-reverse-proxy). It accepts `loopback`, `linklocal`, `uniquelocal`, a list of IPs and CIDRs separated by commas, a hop count such as `1`, or `true`. The application has no built-in default, thus an empty value disables the setting. The `docker-compose.yml` file of the repository sets `loopback` and the subnets of the proxy network of the cell (`PROXY_SUBNET`, which `scripts/pool.sh` reads from the network), thus a container on another network cannot choose the client address. To change it, export `TRUSTED_PROXIES` in the shell |
| `PADDLE_API_KEY` | - | Paddle server API key. Use it with `PADDLE_WEBHOOK_SECRET`. The two values are necessary before Paddle counts as configured |
| `PADDLE_WEBHOOK_SECRET` | - | Paddle webhook HMAC secret for the signature verification |
| `PADDLE_ENVIRONMENT` | `sandbox` | Paddle environment: `sandbox` or `production`. The server API client and Paddle.js in the browser use the same value |
| `PADDLE_CLIENT_TOKEN` | - | Public client-side token of Paddle.js (`test_...` for sandbox, `live_...` for production). `GET /api/v1/billing/paddle-config` gives it to the browser. Without it no Paddle payment can complete |
| `YOOKASSA_SHOP_ID` | - | YooKassa shop ID. Use it with `YOOKASSA_SECRET_KEY`. YooKassa counts as configured only when the two values and `REDIS_URL` are set, because the renewal queue needs Redis. With the keys and no `REDIS_URL`, the server logs a warning and refuses new YooKassa checkouts |
| `YOOKASSA_SECRET_KEY` | - | YooKassa secret key |
| `YOOKASSA_VAT_CODE` | `1` | VAT code on each 54-FZ receipt line. The range is 1 to 6, and the value depends on the tax regime. The value `1` means "no VAT" |
| `BILLING_PROVIDER_TIMEOUT_MS` | `20000` | Deadline of one provider API call. Neither SDK sets a transport timeout. Without this deadline, a stalled socket blocks the sequential renewal scan and holds a webhook delivery open with no end. The deadline bounds our call and not the request of the provider. Maximum `120000`, because the lease of a plan change is sized from it |
| `GEOIP_DB_PATH` | - (local), `/app/server/geoip/dbip-city-lite.mmdb` (Docker image) | Path of the DB-IP Lite city database (MMDB) that resolves the location of a session from its IP address. Without it, the session list shows the address with no location. Refer to "Active sessions" in [Server authentication](../docs/server/authentication.md) |
| `BILLING_WEBHOOK_IP_ALLOWLIST` | - (local), provider egress ranges (docker-compose) | IPs and CIDRs that can call `/billing/webhooks/*`, separated by commas. Each other source gets a `403` before any webhook processing. An empty value disables the check. A malformed entry stops the startup. Behind a reverse proxy the check needs `TRUSTED_PROXIES`. Refer to [Billing webhook source-IP allowlist](../docs/server/rate-limiting.md#billing-webhook-source-ip-allowlist) |
| `BILLING_WEBHOOK_RETENTION_DAYS` | `90` | The age, from `received_at`, at which the daily sweep deletes a settled webhook delivery from the idempotency ledger. The sweep never deletes a `received` row or a `dead_letter` row. The sweep is a queue job, thus it runs only with `REDIS_URL` set |
| `BILLING_WEBHOOK_PAYLOAD_RETENTION_DAYS` | `7` | The age at which the sweep clears the stored event of a settled delivery, before it deletes the row. The system never replays a `processed` row, thus it keeps the payload for this time for triage only. Set this value below `BILLING_WEBHOOK_RETENTION_DAYS`. If not, the sweep deletes the row before it clears the payload |

## Architecture

### Module Structure

<!-- doc-inventory: tree root=server/src complete=server/src/modules -->
```
src/
├── common/
│   ├── dtos/               # CursorPaginationQueryDto,
│   │                       #   CursorPaginatedResponseDto<T>,
│   │                       #   ListCursorQueryDto, RoleCursorQueryDto,
│   │                       #   ResourceCursorQueryDto,
│   │                       #   FeatureFlagCursorQueryDto
│   ├── utils/              # escapeLikePattern, hashToken, withTransaction,
│   │                       #   extractAuditContext, cursor encode/decode,
│   │                       #   applyKeysetPagination, issueMailedToken,
│   │                       #   cache-version-counter, failed-attempt-counter,
│   │                       #   single-use-token-ledger, redis-client,
│   │                       #   money-column.transformer
│   └── validators/         # is-safe-mongo-query, permission-condition-shape,
│                           #   property-is-defined
└── modules/
    ├── core/               # Dynamic root module: config, cache, database,
    │                       #   filters, health, metrics, schedule
    ├── auth/               # Authentication, OAuth, RBAC: roles, permissions,
    │                       #   resource catalog, CASL ability factory, guards
    ├── audit/              # Audit log service, decorator, interceptor, entity
    ├── error-tracking/     # Error capture, issues and events, retention
    ├── mail/               # Email delivery
    ├── notifications/      # SSE push hub and the stored notices of each user
    ├── feature-flags/      # Flag entities, resolver, admin API, guard,
    │                       #   middleware
    ├── billing/            # Subscriptions, invoices, providers, rating,
    │                       #   renewals, webhooks, credits, one-time purchases
    ├── entitlements/       # EntitlementService and EntitlementGuard, a peer of
    │                       #   auth and billing
    └── users/              # User CRUD
```

The controllers of a module are in `server/src/modules/<module>/controllers/`. A sub-feature folder with its own
service or module (`server/src/modules/auth/captcha/`, `server/src/modules/billing/webhooks/`, `server/src/modules/core/health/`, `server/src/modules/core/metrics/`) and the
one-controller `notifications/` module keep their single controller beside the service.
`npm run check:controllers` enforces this layout.

The detail of each directory is in [Server modules](../docs/server/modules.md).

## Documentation

The detail of the server is in pages of the documentation site:

- [Server modules](../docs/server/modules.md): each directory of `src/`.
- [Server authentication](../docs/server/authentication.md): the strategies, tokens, sessions, OAuth, two-factor sign-in and the credential flows.
- [Email](../docs/server/email.md): `MailModule`, its transports and localization.
- [Database](../docs/server/database.md): the data sources, migrations and seeders.
- [Reverse proxy and rate limiting](../docs/server/rate-limiting.md): `TRUSTED_PROXIES`, the throttler and the billing webhook allowlist.
- [Server internals](../docs/server/internals.md): the request pipeline, the shared module and the tech stack.
- [Server tests](../docs/server/testing.md): the unit and e2e suites.
- [API documentation](../docs/api.md): the endpoints.
- [Server container and boot steps](../docs/operations/server-boot.md), [Enabling CAPTCHA in production](../docs/operations/captcha.md) and [Observability](../docs/operations/observability.md).
- The release process is in [`CONTRIBUTING.md`, "Versioning"](../CONTRIBUTING.md#versioning).
