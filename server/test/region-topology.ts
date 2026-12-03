import { readFileSync } from 'fs';
import { join } from 'path';
import { DataSource } from 'typeorm';
import {
  DATA_REGIONS,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';
import {
  createSettingsSchema,
  SETTINGS_MIGRATIONS_TABLE
} from '../src/database-roles';
import { type MigrationSources, runMigrationSets } from '../src/migration-sets';
import { RESOURCE_NAMES } from '../src/modules/auth/constants/resource-names';
import { settingsMigrations } from '../src/postgres.config';
import {
  expandSettingsReplica,
  REPLICATION_ROLE
} from '../src/settings-replication';
import { adminOptions } from './admin-data-source';
import { waitUntil } from './eventually';
import {
  flushRedisDatabase,
  readE2eRedisDb,
  readRedisUrl,
  withRedisDatabase
} from './redis-e2e-isolation';
import {
  runBootSteps,
  runExpandSettings,
  runResyncSettings,
  type ServerProcess,
  startListeningServer,
  stopServer
} from './server-process';

/**
 * The CI topology of the regions: one settings primary on a Postgres server of
 * its own, and for each region of `DATA_REGIONS` its own regional database and
 * two processes of the built server, as two nodes of one pool. The home pool
 * writes the primary; each other pool reads its own replica, a logical
 * subscription that its boot steps create. No other suite writes the primary,
 * so a test can count what one settings change does.
 */
export interface RegionTopology {
  pools: Readonly<Record<DataRegion, RegionPool>>;
  /** An administrator data source of the settings primary. */
  settings: DataSource;
  /** Runs the boot steps of the pool of a region again, as a new node does. */
  boot: (region: DataRegion) => Promise<void>;
  /** Runs the expand step of the pool of a region, as a deploy does first. */
  expand: (region: DataRegion) => Promise<void>;
  /** Copies the replica of a region again, as after a restore of the settings. */
  resync: (region: DataRegion) => Promise<void>;
  /**
   * Runs the SQL of the last step of a deploy on the settings primary, with
   * the names that this build declares, as `scripts/cell.sh orphan-resources`
   * does on the home pool.
   */
  orphanResources: () => Promise<void>;
  /** Starts one more node of the pool of a region; the caller stops it. */
  startNode: (region: DataRegion) => Promise<ServerProcess>;
  stop: () => Promise<void>;
}

export interface RegionPool {
  region: DataRegion;
  nodes: readonly ServerProcess[];
  /** An administrator data source of the regional database of the pool. */
  admin: DataSource;
}

const NODE_NAMES = ['A', 'B'] as const;

/**
 * The name of the server of the settings primary on the network of the
 * containers, where the Postgres server of a replica connects to it.
 */
const SETTINGS_SERVER = 'postgres-settings';

const REPLICATION_PASSWORD = 'topology-replication';

/**
 * True when a topology can run: the server of the regional databases, the
 * server of the settings primary, the mail sink, and Redis, which a production
 * node refuses to start without.
 */
export function topologyAvailable(): boolean {
  return (
    Boolean(process.env['DB_HOST']) &&
    Boolean(process.env['E2E_SETTINGS_PORT']) &&
    Boolean(process.env['SMTP_HOST']) &&
    Boolean(readRedisUrl())
  );
}

function poolDatabase(region: DataRegion): string {
  return `${adminOptions('regional').database}_topology_${region}`;
}

/** The keys of the server of the settings primary. */
function settingsServer(): { host: string; port: number } {
  return {
    host: String(adminOptions('regional').host),
    port: Number(process.env['E2E_SETTINGS_PORT'])
  };
}

/** The options of an administrator connection to the settings primary. */
export function topologySettingsOptions(): ReturnType<typeof adminOptions> {
  const { database, username, password } = adminOptions('regional');

  return {
    ...adminOptions('settings'),
    ...settingsServer(),
    username,
    password,
    database: `${database}_topology_settings`
  };
}

/** The options of an administrator connection to the settings replica of a pool. */
export function replicaOptions(
  region: DataRegion
): ReturnType<typeof adminOptions> {
  const { host, port, username, password } = adminOptions('regional');

  return {
    ...adminOptions('settings'),
    host,
    port,
    username,
    password,
    database: `${topologySettingsOptions().database}_${region}`
  };
}

const REPLICA_REGIONS = DATA_REGIONS.filter(
  (region) => region !== HOME_DATA_REGION
);

/** The options of an administrator connection to the regional database of a pool. */
export function poolAdminOptions(
  region: DataRegion
): ReturnType<typeof adminOptions> {
  return { ...adminOptions('regional'), database: poolDatabase(region) };
}

/**
 * The Redis of a pool: a database of its own below the one of the e2e run, so
 * no pool reads the shared state of another region.
 */
function poolRedisUrl(region: DataRegion): string {
  const db = readE2eRedisDb() - 1 - DATA_REGIONS.indexOf(region);

  return withRedisDatabase(readRedisUrl() ?? '', db);
}

function quoted(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

type DatabaseOptions = ReturnType<typeof adminOptions>;

/** Runs `run` on an administrator connection to `database` of the server of `options`. */
async function withDatabase<T>(
  { options, database }: { options: DatabaseOptions; database: string },
  run: (admin: DataSource) => Promise<T>
): Promise<T> {
  const admin = new DataSource({ ...options, database, entities: [] });

  await admin.initialize();

  try {
    return await run(admin);
  } finally {
    await admin.destroy();
  }
}

/** Runs `run` beside the database of `options`, on its server. */
function withServerOf<T>(
  options: DatabaseOptions,
  run: (server: DataSource, name: string) => Promise<T>
): Promise<T> {
  return withDatabase({ options, database: 'postgres' }, (server) =>
    run(server, String(options.database))
  );
}

async function databaseExists(
  server: DataSource,
  name: string
): Promise<boolean> {
  const rows = await server.query<unknown[]>(
    'SELECT 1 FROM "pg_database" WHERE "datname" = $1',
    [name]
  );

  return rows.length > 0;
}

/**
 * Drops a database with its subscriptions, which detach from their slots
 * first, and then its own replication slots: either of them blocks the drop.
 */
function dropDatabase(options: DatabaseOptions): Promise<void> {
  return withServerOf(options, async (server, name) => {
    if (!(await databaseExists(server, name))) return;

    await server.query(`ALTER DATABASE ${quoted(name)} ALLOW_CONNECTIONS true`);
    await withDatabase({ options, database: name }, async (admin) => {
      const subscriptions = await admin.query<Array<{ name: string }>>(
        `SELECT s."subname" AS "name" FROM "pg_subscription" s
         JOIN "pg_database" d ON d."oid" = s."subdbid"
         WHERE d."datname" = current_database()`
      );

      for (const subscription of subscriptions) {
        const own = quoted(subscription.name);

        await admin.query(`ALTER SUBSCRIPTION ${own} DISABLE`);
        await admin.query(`ALTER SUBSCRIPTION ${own} SET (slot_name = NONE)`);
        await admin.query(`DROP SUBSCRIPTION ${own}`);
      }
    });
    // A subscription whose connection was closed connects again every 5 s.
    await server.query(
      `ALTER DATABASE ${quoted(name)} ALLOW_CONNECTIONS false`
    );
    await waitUntil(`the slots of ${name} are free`, async () => {
      const slots = await server.query<Array<{ pid: number | null }>>(
        `SELECT "active_pid" AS "pid" FROM "pg_replication_slots" WHERE "database" = $1`,
        [name]
      );

      for (const { pid } of slots) {
        if (pid !== null) {
          await server.query('SELECT pg_terminate_backend($1)', [pid]);
        }
      }

      return slots.every(({ pid }) => pid === null) || null;
    });
    await server.query(
      'SELECT pg_drop_replication_slot("slot_name") FROM "pg_replication_slots" WHERE "database" = $1',
      [name]
    );
    await server.query(`DROP DATABASE ${quoted(name)} WITH (FORCE)`);
  });
}

function createDatabase(options: DatabaseOptions): Promise<void> {
  return withServerOf(options, async (server, name) => {
    await server.query(`CREATE DATABASE ${quoted(name)}`);
  });
}

/**
 * Runs `run` on a new database beside the replicas, as the administrator of
 * the settings of a pool that has no replica yet, and drops it.
 */
export async function withNewReplicaDatabase<T>(
  region: DataRegion,
  run: (settings: DataSource) => Promise<T>
): Promise<T> {
  const replica = replicaOptions(region);
  const options = { ...replica, database: `${replica.database}_new` };

  await dropDatabase(options);
  await createDatabase(options);

  const settings = new DataSource({
    ...options,
    migrationsTableName: SETTINGS_MIGRATIONS_TABLE,
    migrations: settingsMigrations()
  });

  try {
    await settings.initialize();
    await createSettingsSchema(settings);

    return await run(settings);
  } finally {
    if (settings.isInitialized) await settings.destroy();

    await dropDatabase(options);
  }
}

/**
 * Runs `run` while the settings primary takes no connection: it closes each
 * one, the ones of the home pool and of the replication included.
 */
export async function whileSettingsPrimaryIsDown(
  run: () => Promise<void>
): Promise<void> {
  const options = topologySettingsOptions();

  await withServerOf(options, async (server, name) => {
    await server.query(
      `ALTER DATABASE ${quoted(name)} ALLOW_CONNECTIONS false`
    );

    try {
      await server.query(
        'SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1',
        [name]
      );
      await run();
    } finally {
      await server.query(
        `ALTER DATABASE ${quoted(name)} ALLOW_CONNECTIONS true`
      );
    }
  });
}

/** The database that keeps the dump of the settings primary. */
function settingsDumpOptions(): DatabaseOptions {
  const primary = topologySettingsOptions();

  return { ...primary, database: `${primary.database}_dump` };
}

/** Creates the database of `copy` as a copy of the one of `source`, which has no slots. */
async function copyDatabase(
  source: DatabaseOptions,
  copy: DatabaseOptions
): Promise<void> {
  await withServerOf(copy, async (server, name) => {
    await server.query(
      `CREATE DATABASE ${quoted(name)} TEMPLATE ${quoted(String(source.database))}`
    );
  });
}

/** Takes a dump of the settings primary, which is down for that time. */
export async function dumpSettings(): Promise<void> {
  await dropDatabase(settingsDumpOptions());
  await whileSettingsPrimaryIsDown(() =>
    copyDatabase(topologySettingsOptions(), settingsDumpOptions())
  );
}

const RENEW_EPOCH_SQL = readFileSync(
  join(__dirname, '..', '..', 'scripts', 'restore-renew-settings-epoch.sql'),
  'utf8'
);

const ORPHAN_RESOURCES_SQL = readFileSync(
  join(__dirname, '..', '..', 'scripts', 'orphan-resources.sql'),
  'utf8'
);

/**
 * Restores the settings primary from the dump into a new database, as the
 * restore of a cell does: it has no slot of a replica and a new epoch.
 */
export async function restoreSettings(): Promise<void> {
  const primary = topologySettingsOptions();

  await dropDatabase(primary);
  await copyDatabase(settingsDumpOptions(), primary);
  await withDatabase(
    { options: primary, database: String(primary.database) },
    (admin) => admin.query(RENEW_EPOCH_SQL)
  );
}

/** The origin of the SPA that every pool of the topology serves. */
export const TOPOLOGY_SPA_ORIGIN = 'https://app.example.com';

/** The settings database of a pool: the primary at home, else its replica. */
function settingsEnv(options: DatabaseOptions): Record<string, string> {
  return {
    SETTINGS_DB_HOST: String(options.host),
    SETTINGS_DB_PORT: String(options.port),
    SETTINGS_DB_NAME: String(options.database),
    SETTINGS_DB_USER: String(options.username),
    SETTINGS_DB_PASSWORD: String(options.password)
  };
}

/** The connection of the Postgres server of a replica to the primary. */
function primaryUrl(): string {
  const { database } = topologySettingsOptions();

  return `postgresql://${REPLICATION_ROLE}:${REPLICATION_PASSWORD}@${SETTINGS_SERVER}:5432/${database}`;
}

/** The environment of the boot steps of a pool. */
function bootEnv(region: DataRegion): Record<string, string> {
  return {
    ...poolEnv(region),
    // The containers of the test serve no TLS, which only `local` accepts.
    ENVIRONMENT: 'local',
    SETTINGS_REPLICATION_PASSWORD: REPLICATION_PASSWORD,
    SETTINGS_PRIMARY_URL: primaryUrl()
  };
}

/** The environment of each node of a pool: its region and its databases. */
function poolEnv(region: DataRegion): Record<string, string> {
  return {
    DATA_REGION: region,
    DB_NAME: poolDatabase(region),
    ...settingsEnv(
      region === HOME_DATA_REGION
        ? topologySettingsOptions()
        : replicaOptions(region)
    ),
    REDIS_URL: poolRedisUrl(region),
    CLIENT_URL: `${TOPOLOGY_SPA_ORIGIN}/`,
    // Production sets no CORS_ORIGINS, and a local .env must not hide that.
    CORS_ORIGINS: '',
    // Each test seeds its own accounts; a local .env must not add one.
    ADMIN_EMAIL: '',
    // Each test sends its own client address, so its rate limits are its own.
    TRUSTED_PROXIES: 'loopback',
    // Mailpit stands for the mail provider of the region of each pool.
    SMTP_REGION: region
  };
}

/** Starts the nodes of a pool at the same time; a node that fails stops the others. */
async function startNodes(region: DataRegion): Promise<ServerProcess[]> {
  const starts = await Promise.allSettled(
    NODE_NAMES.map((name) =>
      startListeningServer(`node ${name} of ${region}`, poolEnv(region))
    )
  );
  const nodes = starts.flatMap((start) =>
    start.status === 'fulfilled' ? [start.value] : []
  );
  const failed = starts.find((start) => start.status === 'rejected');

  if (failed) {
    await Promise.all(nodes.map(stopServer));

    throw failed.reason;
  }

  return nodes;
}

/** A settings database that lacks the last settings migration of the build. */
export interface OlderSettings {
  missing: string;
  /** Runs the boot steps of the pool of a region on these settings. */
  boot: (region: DataRegion) => Promise<void>;
  /** The names of the settings migrations that these settings hold. */
  applied: () => Promise<string[]>;
}

/**
 * Runs `run` on a settings database of its own, which the settings migrations
 * of the build except the last one built, and drops it. Each pool reads it
 * with no replica. The topology must run, because the boot steps use the
 * regional databases of its pools.
 */
export async function withOlderSettings<T>(
  run: (older: OlderSettings) => Promise<T>
): Promise<T> {
  const primary = topologySettingsOptions();
  const options = { ...primary, database: `${primary.database}_older` };
  const migrations = settingsMigrations();
  const last = migrations.at(-1);

  if (!last) throw new Error('the settings set has no migration');

  await dropDatabase(options);
  await createDatabase(options);

  const settings = new DataSource({
    ...options,
    migrationsTableName: SETTINGS_MIGRATIONS_TABLE,
    migrations: migrations.slice(0, -1)
  });

  try {
    await settings.initialize();
    await createSettingsSchema(settings);
    await settings.runMigrations();

    return await run({
      missing: last.name,
      boot: (region) =>
        runBootSteps({
          ...bootEnv(region),
          ...settingsEnv(options),
          SETTINGS_PRIMARY_URL: ''
        }),
      applied: async () => {
        const rows = await settings.query<Array<{ name: string }>>(
          `SELECT "name" FROM ${quoted(SETTINGS_MIGRATIONS_TABLE)} ORDER BY "id"`
        );

        return rows.map(({ name }) => name);
      }
    });
  } finally {
    if (settings.isInitialized) await settings.destroy();

    await dropDatabase(options);
  }
}

/** A deploy of a build whose settings set has more migrations. */
export interface NextBuild {
  /** The step of a pool with a replica, before the home pool. */
  expand: (region: DataRegion) => Promise<string[]>;
  /** The migration step of the boot of a pool. */
  migrate: (region: DataRegion) => Promise<unknown>;
}

/**
 * Runs `run` with the steps of a build whose settings set is the one of this
 * build and `migrations`, on the databases of the topology. The steps run in
 * this process, because the built server has no such migration.
 */
export async function withNextBuild<T>(
  migrations: NewableFunction[],
  run: (build: NextBuild) => Promise<T>
): Promise<T> {
  const open = new Map<DataRegion, MigrationSources>();

  try {
    for (const region of DATA_REGIONS) {
      const sources = {
        regional: new DataSource(poolAdminOptions(region)),
        settings: new DataSource({
          ...(region === HOME_DATA_REGION
            ? topologySettingsOptions()
            : replicaOptions(region)),
          migrationsTableName: SETTINGS_MIGRATIONS_TABLE,
          migrations: [...settingsMigrations(), ...migrations]
        })
      };

      open.set(region, sources);
      await sources.regional.initialize();
      await sources.settings.initialize();
    }

    const sourcesOf = (region: DataRegion): MigrationSources => {
      const sources = open.get(region);

      if (!sources) throw new Error(`no data sources of ${region}`);

      return sources;
    };

    return await run({
      expand: (region) =>
        expandSettingsReplica(sourcesOf(region).settings, region),
      migrate: (region) =>
        runMigrationSets(sourcesOf(region), region, {
          primaryUrl: region === HOME_DATA_REGION ? null : primaryUrl()
        })
    });
  } finally {
    for (const { regional, settings } of open.values()) {
      if (regional.isInitialized) await regional.destroy();

      if (settings.isInitialized) await settings.destroy();
    }
  }
}

/**
 * Creates the settings primary, the replica of each other region and the
 * regional database of each region, and starts the pools as a deploy does: the
 * home pool first, because only it runs the settings set, writes the resources
 * and publishes the settings, then the other pools.
 */
export async function startRegionTopology(): Promise<RegionTopology> {
  // The replicas go first in a drop: a primary has their slots.
  const databases = [
    ...REPLICA_REGIONS.map(replicaOptions),
    settingsDumpOptions(),
    topologySettingsOptions(),
    ...DATA_REGIONS.map(poolAdminOptions)
  ];

  for (const database of databases) await dropDatabase(database);

  for (const database of databases) {
    if (database.database !== settingsDumpOptions().database) {
      await createDatabase(database);
    }
  }

  const pools = {} as Record<DataRegion, RegionPool>;
  const settings = new DataSource(topologySettingsOptions());
  const stop = async (): Promise<void> => {
    for (const pool of Object.values(pools)) {
      await Promise.all(pool.nodes.map(stopServer));

      if (pool.admin.isInitialized) await pool.admin.destroy();
    }

    if (settings.isInitialized) await settings.destroy();

    for (const database of databases) await dropDatabase(database);
  };

  try {
    await settings.initialize();

    for (const region of [HOME_DATA_REGION, ...REPLICA_REGIONS]) {
      await flushRedisDatabase(poolRedisUrl(region));
      await runBootSteps(bootEnv(region));

      const nodes = await startNodes(region);
      const admin = new DataSource(poolAdminOptions(region));

      pools[region] = { region, nodes, admin };
      await admin.initialize();
    }
  } catch (error) {
    await stop();

    throw error;
  }

  return {
    pools,
    settings,
    boot: (region) => runBootSteps(bootEnv(region)),
    expand: (region) => runExpandSettings(bootEnv(region)),
    resync: (region) => runResyncSettings(bootEnv(region)),
    orphanResources: async () => {
      await settings.query(ORPHAN_RESOURCES_SQL, [RESOURCE_NAMES.join(',')]);
    },
    startNode: (region) =>
      startListeningServer(`one more node of ${region}`, poolEnv(region)),
    stop
  };
}
