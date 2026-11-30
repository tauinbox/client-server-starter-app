import { setTimeout as pause } from 'node:timers/promises';
import { DataSource, EntityManager } from 'typeorm';
import {
  HOME_DATA_REGION,
  writesSettings,
  type DataRegion
} from '@app/shared/constants';
import {
  createLoginRole,
  createSettingsSchema,
  SETTINGS_MIGRATIONS_TABLE,
  SETTINGS_SCHEMA,
  SOURCE_ROLES
} from './database-roles';
import { SETTINGS_TABLES } from './modules/core/settings-change-log/settings-change.types';
import {
  migrationName,
  SettingsMigration,
  type ReplicaPhase
} from './settings-migration';

type Env = Readonly<Record<string, string | undefined>>;

/** The publication of the settings primary. */
export const SETTINGS_PUBLICATION = 'app_settings';

/** The role that the replica of each other region reads the primary with. */
export const REPLICATION_ROLE = 'app_replication';

/**
 * The tables of the publication, one closed list: a new table of the settings
 * schema does not leave the home pool until this list names it.
 */
export const PUBLISHED_TABLES: readonly string[] = [
  ...SETTINGS_TABLES,
  'settings_change_log',
  'settings_change_epoch',
  SETTINGS_MIGRATIONS_TABLE
];

/**
 * The parts of the settings migrations that this replica ran. Only a replica
 * has this table: `settings_migrations` comes from the primary and says
 * nothing about the DDL of the replica.
 */
const REPLICA_DDL_TABLE = 'settings_replica_ddl';

/** The `srsubstate` of a table that is copied and follows the primary. */
const COPIED = 'r';
const COPY_TIMEOUT_MS = 60_000;
const COPY_POLL_MS = 200;

/** The subscription of a region, and its replication slot on the primary. */
export function settingsSubscription(region: DataRegion): string {
  return `app_settings_${region}`;
}

/** What a pool replicates: the home pool publishes, each other one subscribes. */
export interface ReplicationConfig {
  /** The password of the replication role; `null` publishes nothing. */
  publishPassword: string | null;
  /** The connection of the replica to the primary; `null` means no replica. */
  primaryUrl: string | null;
}

/**
 * Reads the replication of a pool. Outside the local environment the
 * connection to the primary must verify its certificate and host name, because
 * it crosses a border (MR-04).
 */
export function replicationConfig(
  region: DataRegion,
  env: Env
): ReplicationConfig {
  if (writesSettings(region)) {
    return {
      publishPassword: env['SETTINGS_REPLICATION_PASSWORD'] || null,
      primaryUrl: null
    };
  }

  const primaryUrl = env['SETTINGS_PRIMARY_URL'] || null;

  if (primaryUrl !== null) {
    // The text of a parse error can hold the URL, which holds the password.
    if (!URL.canParse(primaryUrl)) {
      throw new Error('SETTINGS_PRIMARY_URL must be a postgresql:// URL');
    }

    const sslmode = new URL(primaryUrl).searchParams.getAll('sslmode').at(-1);

    if (env['ENVIRONMENT'] !== 'local' && sslmode !== 'verify-full') {
      throw new Error('SETTINGS_PRIMARY_URL must set sslmode=verify-full');
    }
  }

  return { publishPassword: null, primaryUrl };
}

function settingsTable(table: string): string {
  return `"${SETTINGS_SCHEMA}"."${table}"`;
}

async function systemIdentifier(source: DataSource): Promise<string> {
  const [{ id }] = await source.query<Array<{ id: string }>>(
    'SELECT "system_identifier"::text AS "id" FROM pg_control_system()'
  );

  return id;
}

/**
 * Creates or updates the replication role and the publication of the primary.
 * Throws when a regional database is on the same Postgres server: a role with
 * the REPLICATION attribute can open a logical slot with the `test_decoding`
 * plugin in each database of its server and read the changes of every table
 * there, whatever its privileges on the rows are. Throws also when the server
 * keeps the WAL of a slot without a limit: the slot of a pool that is down
 * would fill the disk of the primary. A pool whose slot passed the limit copies
 * its replica again (`resyncSettingsReplica`).
 */
export async function publishSettings(
  { regional, settings }: { regional: DataSource; settings: DataSource },
  { password }: { password: string }
): Promise<void> {
  if (
    (await systemIdentifier(regional)) === (await systemIdentifier(settings))
  ) {
    throw new Error(
      'The settings can be published only from a Postgres server that holds no regional database'
    );
  }

  const [{ unlimited }] = await settings.query<Array<{ unlimited: boolean }>>(
    `SELECT current_setting('max_slot_wal_keep_size') = '-1' AS "unlimited"`
  );

  if (unlimited) {
    throw new Error(
      'The settings can be published only from a Postgres server with a limit in max_slot_wal_keep_size'
    );
  }

  const published = PUBLISHED_TABLES.map(settingsTable).join(', ');

  await settings.transaction(async (manager) => {
    await createLoginRole(manager, {
      role: REPLICATION_ROLE,
      password,
      replication: 'logical'
    });

    const [{ exists }] = await manager.query<Array<{ exists: boolean }>>(
      'SELECT EXISTS (SELECT 1 FROM "pg_publication" WHERE "pubname" = $1) AS "exists"',
      [SETTINGS_PUBLICATION]
    );

    for (const statement of [
      `REVOKE ALL ON ALL TABLES IN SCHEMA "${SETTINGS_SCHEMA}" FROM "${REPLICATION_ROLE}"`,
      `GRANT USAGE ON SCHEMA "${SETTINGS_SCHEMA}" TO "${REPLICATION_ROLE}"`,
      `GRANT SELECT ON ${published} TO "${REPLICATION_ROLE}"`,
      exists
        ? `ALTER PUBLICATION "${SETTINGS_PUBLICATION}" SET TABLE ${published}`
        : `CREATE PUBLICATION "${SETTINGS_PUBLICATION}" FOR TABLE ${published}`
    ]) {
      await manager.query(statement);
    }
  });
}

/**
 * Creates the replica of the settings in the database of `settings`, or runs
 * the expand DDL that it lacks and adds the published tables that its
 * subscription does not have, then waits until each table is copied: the
 * tables are copied one by one, so a node that started earlier could read a
 * grant without its role. A complete replica needs no connection to the
 * primary, so a node also starts while the primary is down.
 */
export async function ensureSettingsReplica(
  settings: DataSource,
  { region, primaryUrl }: { region: DataRegion; primaryUrl: string }
): Promise<void> {
  const subscription = settingsSubscription(region);
  const states = await subscribedTables(settings, subscription);

  if (states === null) {
    await createReplica(settings, { subscription, primaryUrl });
  } else {
    await runReplicaDdl(settings, 'expand');

    if (PUBLISHED_TABLES.some((table) => !states.has(table))) {
      await settings.query(
        `ALTER SUBSCRIPTION "${subscription}" REFRESH PUBLICATION`
      );
    }
  }

  await waitUntilCopied(settings, subscription);
}

/**
 * Starts the copy of every table of the replica again, after a restore of the
 * primary: the restored primary has no slot of this replica, so the old
 * subscription never continues and the replica keeps rows that the restore
 * removed. The new subscription takes the same slot name, so a primary that
 * still has the slot refuses it, and a refusal leaves the replica as it was.
 * The tables are copied one by one, and half of the settings is worse than
 * none (a flag without its rules is on for everyone, a membership of a role
 * that is not copied yet is deleted), so the same transaction takes the rows
 * from the settings role. The boot steps give them back after the copy.
 */
export async function resyncSettingsReplica(
  settings: DataSource,
  { region, primaryUrl }: { region: DataRegion; primaryUrl: string }
): Promise<void> {
  const subscription = settingsSubscription(region);
  const next = `${subscription}_next`;

  if ((await subscribedTables(settings, subscription)) === null) {
    throw new Error(
      `No subscription "${subscription}" in this database: the boot steps create a new replica`
    );
  }

  // A run that stopped before its swap left it.
  if ((await subscribedTables(settings, next)) !== null) {
    await settings.query(`DROP SUBSCRIPTION "${next}"`);
  }

  await subscribe(settings, {
    subscription: next,
    primaryUrl,
    slot: subscription,
    enabled: false
  });

  try {
    assertPublished((await subscribedTables(settings, next)) ?? new Map());
  } catch (error) {
    await settings.query(`DROP SUBSCRIPTION "${next}"`);

    throw error;
  }

  await settings.transaction(async (manager) => {
    for (const statement of [
      // A join of a node can take the tables in another order than TRUNCATE:
      // the node looks for the deadlock after 1 s, so it is the one that stops.
      `SET LOCAL deadlock_timeout = '1min'`,
      `ALTER SUBSCRIPTION "${subscription}" DISABLE`,
      `ALTER SUBSCRIPTION "${subscription}" SET (slot_name = NONE)`,
      `DROP SUBSCRIPTION "${subscription}"`,
      `REVOKE SELECT ON ALL TABLES IN SCHEMA "${SETTINGS_SCHEMA}" FROM "${SOURCE_ROLES.settings.role}"`
    ]) {
      await manager.query(statement);
    }

    await emptyReplica(manager);
    await manager.query(
      `ALTER SUBSCRIPTION "${next}" RENAME TO "${subscription}"`
    );
    await manager.query(`ALTER SUBSCRIPTION "${subscription}" ENABLE`);
  });
}

/**
 * Runs the expand DDL of this build on the replica of a region, before the
 * home pool migrates the primary: a row of a column or of a table that the
 * replica does not have stops the subscription for every table. A database
 * with no replica yet needs nothing. Returns the names of the migrations.
 */
export async function expandSettingsReplica(
  settings: DataSource,
  region: DataRegion
): Promise<string[]> {
  const states = await subscribedTables(settings, settingsSubscription(region));

  return states === null ? [] : runReplicaDdl(settings, 'expand');
}

/**
 * Runs the contract DDL of this build on a replica that holds each settings
 * migration of the build. The primary commits the rows of a migration with its
 * name, so the replica holds both before this DDL tightens a column.
 */
export async function contractSettingsReplica(
  settings: DataSource
): Promise<string[]> {
  return runReplicaDdl(settings, 'contract');
}

/**
 * Runs one part of each settings migration that the replica did not run. Each
 * migration commits with its record.
 */
async function runReplicaDdl(
  settings: DataSource,
  phase: ReplicaPhase
): Promise<string[]> {
  const rows = await settings.query<Array<{ name: string }>>(
    `SELECT "name" FROM ${settingsTable(REPLICA_DDL_TABLE)} WHERE "phase" = $1`,
    [phase]
  );
  const ran = new Set(rows.map(({ name }) => name));
  const pending = settings.migrations.filter(
    (migration) => !ran.has(migrationName(migration))
  );

  for (const migration of pending) {
    if (!(migration instanceof SettingsMigration)) {
      throw new Error(
        `${migrationName(migration)} does not extend SettingsMigration, so a replica of the settings cannot run its DDL`
      );
    }

    await settings.transaction(async (manager) => {
      for (const statement of migration[phase]) await manager.query(statement);

      await manager.query(
        `INSERT INTO ${settingsTable(REPLICA_DDL_TABLE)} ("name", "phase") VALUES ($1, $2)`,
        [migration.name, phase]
      );
    });
  }

  return pending.map(migrationName);
}

/** Records that the schema of a new replica holds each migration of the build. */
async function recordNewReplica(settings: DataSource): Promise<void> {
  const table = settingsTable(REPLICA_DDL_TABLE);

  await settings.query(
    `CREATE TABLE ${table} ("name" varchar NOT NULL, "phase" varchar NOT NULL, PRIMARY KEY ("name", "phase"))`
  );
  await settings.query(
    `INSERT INTO ${table} ("name", "phase")
     SELECT m."name", p."phase"
     FROM unnest($1::varchar[]) AS m("name")
     CROSS JOIN unnest($2::varchar[]) AS p("phase")`,
    [
      settings.migrations.map(migrationName),
      ['expand', 'contract'] satisfies ReplicaPhase[]
    ]
  );
}

/** The copy state of each table of a subscription; `null` when it is absent. */
async function subscribedTables(
  settings: DataSource,
  subscription: string
): Promise<Map<string, string> | null> {
  const rows = await settings.query<
    Array<{ table: string | null; state: string | null }>
  >(
    `SELECT c."relname" AS "table", r."srsubstate" AS "state"
     FROM "pg_subscription" s
     JOIN "pg_database" d ON d."oid" = s."subdbid"
     LEFT JOIN "pg_subscription_rel" r ON r."srsubid" = s."oid"
     LEFT JOIN "pg_class" c ON c."oid" = r."srrelid"
     WHERE s."subname" = $1 AND d."datname" = current_database()`,
    [subscription]
  );

  if (rows.length === 0) return null;

  return new Map(
    rows.flatMap(({ table, state }) =>
      table !== null && state !== null ? [[table, state] as const] : []
    )
  );
}

/**
 * Builds the settings schema with the migrations of this build, empties it and
 * subscribes it. It empties only a schema that it built itself: a schema that
 * holds a table could be the primary, so it stops there.
 */
async function createReplica(
  settings: DataSource,
  { subscription, primaryUrl }: { subscription: string; primaryUrl: string }
): Promise<void> {
  const [{ count }] = await settings.query<Array<{ count: number }>>(
    'SELECT count(*)::int AS "count" FROM "pg_tables" WHERE "schemaname" = $1',
    [SETTINGS_SCHEMA]
  );

  if (count > 0) {
    throw new Error(
      `The schema "${SETTINGS_SCHEMA}" holds tables and no subscription "${subscription}": ` +
        'a replica of the settings is created only in an empty schema'
    );
  }

  try {
    await settings.runMigrations();
    await recordNewReplica(settings);
    await settings.transaction(emptyReplica);
    await subscribe(settings, {
      subscription,
      primaryUrl,
      slot: subscription,
      enabled: true
    });
  } catch (error) {
    // The next start then finds an empty schema again.
    await settings.query(`DROP SCHEMA "${SETTINGS_SCHEMA}" CASCADE`);
    await createSettingsSchema(settings);

    throw error;
  }
}

/** Empties the published tables in the transaction of `manager`. */
async function emptyReplica(manager: EntityManager): Promise<void> {
  // The triggers of the change log do not run for this session.
  await manager.query(`SET LOCAL session_replication_role = 'replica'`);
  await manager.query(
    `TRUNCATE ${PUBLISHED_TABLES.map(settingsTable).join(', ')}`
  );
}

/** Throws when a subscription with `states` lacks a table of this build. */
function assertPublished(states: ReadonlyMap<string, string>): void {
  const missing = PUBLISHED_TABLES.filter((table) => !states.has(table));

  if (missing.length > 0) {
    throw new Error(
      `The settings primary does not publish: ${missing.join(', ')}. ` +
        `Deploy the ${HOME_DATA_REGION} pool first.`
    );
  }
}

/**
 * Creates a subscription and its slot on the primary. Its statement holds the
 * password of the replication role, so it runs on a connection of its own that
 * writes it to no log, and a failure carries only the message of the database.
 */
async function subscribe(
  settings: DataSource,
  {
    subscription,
    primaryUrl,
    slot,
    enabled
  }: {
    subscription: string;
    primaryUrl: string;
    slot: string;
    enabled: boolean;
  }
): Promise<void> {
  const quiet = new DataSource({
    ...settings.options,
    logging: false,
    maxQueryExecutionTime: undefined,
    entities: [],
    migrations: []
  });

  await quiet.initialize();

  const runner = quiet.createQueryRunner();

  try {
    await runner.query(`SET log_statement = 'none'`);
    await runner.query(`SET log_min_error_statement = 'panic'`);
    await runner.query(`SET log_min_duration_statement = -1`);
    await runner.query(
      `CREATE SUBSCRIPTION "${subscription}" CONNECTION '${primaryUrl.replaceAll("'", "''")}' PUBLICATION "${SETTINGS_PUBLICATION}" WITH (slot_name = '${slot}', enabled = ${enabled})`
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    // eslint-disable-next-line preserve-caught-error -- the caught error holds the statement with the password
    throw new Error(`Cannot subscribe to the settings primary: ${reason}`);
  } finally {
    await runner.release();
    await quiet.destroy();
  }
}

async function waitUntilCopied(
  settings: DataSource,
  subscription: string
): Promise<void> {
  const deadline = Date.now() + COPY_TIMEOUT_MS;

  for (;;) {
    const states =
      (await subscribedTables(settings, subscription)) ?? new Map();

    assertPublished(states);

    const waiting = PUBLISHED_TABLES.filter(
      (table) => states.get(table) !== COPIED
    );

    if (waiting.length === 0) return;

    if (Date.now() >= deadline) {
      throw new Error(
        `The replica of the settings is not complete. Not copied: ${waiting.join(', ')}`
      );
    }

    await pause(COPY_POLL_MS);
  }
}
