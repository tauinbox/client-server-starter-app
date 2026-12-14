# Server container and boot steps

The `Dockerfile` has more than one stage, for a production build.

**Build stages:**
1. **deps** installs the production `node_modules` only, with `npm ci --omit=dev`.
2. **builder** installs each dependency and compiles the TypeScript with `nest build`. The build
   includes `shared/`.
3. **runner** copies `dist/` and the production `node_modules`. It runs `docker-entrypoint.sh`.

**`docker-entrypoint.sh`** runs at the start of the container:
```sh
node dist/server/src/run-boot-steps.js   # Apply pending migrations of both
                                         # sets, check the settings schema, then
                                         # create the admin user if ADMIN_EMAIL
                                         # set
exec node dist/server/src/main           # Start NestJS
```

`server/src/run-boot-steps.ts` first checks the connection budget (`assertConnectionBudget`,
`server/src/connection-budget.ts`; see `SERVER_NODES`), then runs the boot steps under a Postgres advisory
lock (`runSerializedInPool`, `server/src/common/utils/pool-lock.util.ts`). The migration step (`runMigrationSets`,
`server/src/migration-sets.ts`) first creates the `settings` schema. It then runs the regional set, then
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
`server/src/settings-migration.ts`): `expand` before the check, `contract` after it. A release with a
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

The administrator seeder (`server/src/seed-admin.ts`) reads `ADMIN_EMAIL`, `ADMIN_PASSWORD` and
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
