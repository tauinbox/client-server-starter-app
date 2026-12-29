# Server tests

The server has two Jest test suites: unit tests and end-to-end tests.

## Unit Tests (Jest)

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
  `server/src/common/testing/`. A test that needs a real `ConfigService` builds it with
  `isolatedConfig(values)` from the same folder: the plain constructor falls back to `process.env`
  for a key that the test did not give, so the result changes with the shell or the CI job env.
  ESLint refuses `new ConfigService(` in `*.spec.ts` and `test/`. The billing service specs share their repository and provider stubs
  through `server/src/modules/billing/testing/`. The production build excludes each `testing/` directory.

```bash
npm test                   # Run all
npm run test:watch         # Watch mode
npm run test:cov           # Coverage report
npm test -- --testPathPatterns=auth   # Run specific tests
```

## E2E Tests (Jest)

The configuration is separate, in `server/test/jest-e2e.json`.

```bash
npm run test:e2e
```

**Database settings.** The run needs Postgres. It takes each `DB_*` value from the environment first,
and from `.env` for each value that the environment does not give.

Thus `npm run test:e2e` operates with no export at all, and the explicit values of CI still win.

For that reason a partial export, for example `DB_HOST=localhost` alone, no longer leaves the
credentials behind. That condition used to appear as the message `client password must be a string`
from deep inside the driver.

**A database of its own.** The tests leave rows behind, so a run never uses a database of `.env`:

- When the environment gives no `DB_NAME`, the run uses `E2E_DB_NAME`. Without that value, it uses the
  `DB_NAME` of `.env` with `_e2e` after it, for example `my-db_e2e`.
- `global-setup.ts` creates that database when it is absent, and applies the pending migrations of the
  last build. Run `npm run build` first after you add a migration.
- The settings stay in the same database. The run ignores each `SETTINGS_*` value of `.env`.
- When the environment gives `DB_NAME`, as CI does, the caller creates and migrates the database.
  Only the CI step for the role isolation gives none, and thus tests the setup itself.
- The run stops with an error when a given name is the name of a database of `.env`.

`global-setup.ts` opens one connection before the workers fork. Thus a database that is unreachable
or unmigrated is reported one time, by name, and not one time for each suite.

**Billing suites on the real database.** Jest runs the suites in parallel workers on one database.
`RenewalService.runDueRenewals` charges every due self-managed subscription in the table, thus a
scan in one suite charged a row that another suite had seeded. Each suite that writes a
self-managed (`lifecycleOwner: 'self'`) subscription or runs the scan calls `holdBillingDbLock()`
from `server/test/billing-db-lock.ts` in its `beforeAll`, with `BILLING_DB_LOCK_TIMEOUT_MS` as the hook
timeout, and releases it in `afterAll`. The lock is a Postgres advisory lock on an administrator
connection of its own, thus those suites run one at a time and each other suite stays parallel. A
new suite of that kind must take the lock too.

**Suites on a container that every work tree shares.** `region-topology.e2e-spec.ts` (the settings
primary on port 5433) and `redis-full.e2e-spec.ts` (the full Redis on port 6380) each hold a lock
in the database `postgres` for their whole run (`holdSharedContainerLock` of
`server/test/shared-container-lock.ts`), so the same suite started in a second work tree waits. Every
session advisory lock of the e2e suites goes through `holdAdvisoryLock` of `server/test/advisory-lock.ts`,
which keeps the connection out of the pool: the pool closes an idle connection, and its lock, after
10 s. A new lock takes a new key in `ADVISORY_LOCK_KEYS`.

**Mail settings.** The run resolves `SMTP_HOST`, `SMTP_PORT` and `MAILPIT_URL` in the same way.
`server/test/email-delivery.e2e-spec.ts` and `server/test/region-topology.e2e-spec.ts` run only when `SMTP_HOST` has
a value. The two suites share one Mailpit (`server/test/mailpit.ts`): each one selects its mail by an address
of its own, and deletes no message.

To exercise the delivery path locally, point that variable at a local Mailpit instance, that is
`SMTP_HOST=localhost` and `SMTP_PORT=1025`, in `.env`. To skip these tests, leave the variable empty.

**Rate-limit counters.** A suite that logs in more than a few times pins the throttler to an
in-memory store for each application (`server/test/private-throttler.ts`).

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

**Skips and CI runs.** The mail suite skips until `SMTP_HOST` points at a sink, the Redis suites skip
without `REDIS_URL`, and the full-Redis suite skips without `REDIS_FULL_URL`. The main CI run has
Postgres and a mail sink and no Redis, so the Redis suites skip there. The CI job `Pool – two nodes`
runs `two-node.e2e-spec.ts` through Caddy against two compose nodes, with the log collector and Loki
of the pool. The same job then stops the Postgres primary under load and promotes a streaming
replica, and each request after the failover must answer 200 (`deploy/ci/postgres-failover.sh`).
The nodes reach Redis through a sentinel; the job stops Redis under load, the sentinel promotes a
replica, and the nodes must answer 200, run their rate limit scripts and subscribe to the bus on it
(`deploy/ci/redis-failover.sh`). `production-boot.e2e-spec.ts` (main run), `two-node.e2e-spec.ts`
(Redis run) and `region-topology.e2e-spec.ts` start processes of the built server, so
`npm run build` comes first. `region-topology.e2e-spec.ts` creates its own databases and starts one
pool of two nodes for each region. It skips without `E2E_SETTINGS_PORT`, the second Postgres of the
settings primary, and without `SMTP_HOST`.
