import { DataSource } from 'typeorm';
import {
  DATA_REGIONS,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';
import { createSettingsSchema } from '../src/database-roles';
import {
  SETTINGS_MIGRATIONS_TABLE,
  settingsMigrationOptions
} from '../src/migration-sets';
import { settingsMigrations } from '../src/postgres.config';
import { adminOptions } from './admin-data-source';
import {
  flushRedisDatabase,
  readE2eRedisDb,
  readRedisUrl,
  withRedisDatabase
} from './redis-e2e-isolation';
import {
  runBootSteps,
  type ServerProcess,
  startListeningServer,
  stopServer
} from './server-process';

/**
 * The CI topology of the regions: one settings database, and for each region
 * of `DATA_REGIONS` its own regional database and two processes of the built
 * server, as two nodes of one pool. Every pool reads the settings database
 * that the home pool writes, as with a replica after the split. No other suite
 * writes that database, so a test can count what one settings change does.
 */
export interface RegionTopology {
  pools: Readonly<Record<DataRegion, RegionPool>>;
  /** An administrator data source of the settings database. */
  settings: DataSource;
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
 * True when a topology can run: a database server, and Redis, which a
 * production node refuses to start without.
 */
export function topologyAvailable(): boolean {
  return Boolean(process.env['DB_HOST']) && Boolean(readRedisUrl());
}

function poolDatabase(region: DataRegion): string {
  return `${adminOptions('regional').database}_topology_${region}`;
}

/** The options of an administrator connection to the settings database of the topology. */
export function topologySettingsOptions(): ReturnType<typeof adminOptions> {
  const options = adminOptions('settings');

  return { ...options, database: `${options.database}_topology_settings` };
}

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

async function withServerAdmin<T>(
  run: (admin: DataSource) => Promise<T>
): Promise<T> {
  const admin = new DataSource({
    ...adminOptions('regional'),
    database: 'postgres',
    entities: []
  });

  await admin.initialize();

  try {
    return await run(admin);
  } finally {
    await admin.destroy();
  }
}

function dropDatabases(names: readonly string[]): Promise<void> {
  return withServerAdmin(async (admin) => {
    for (const name of names) {
      await admin.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
    }
  });
}

/** The origin of the SPA that every pool of the topology serves. */
export const TOPOLOGY_SPA_ORIGIN = 'https://app.example.com';

/** The environment of each node of a pool: its region and its databases. */
function poolEnv(region: DataRegion): Record<string, string> {
  return {
    DATA_REGION: region,
    DB_NAME: poolDatabase(region),
    SETTINGS_DB_NAME: String(topologySettingsOptions().database),
    REDIS_URL: poolRedisUrl(region),
    CLIENT_URL: `${TOPOLOGY_SPA_ORIGIN}/`,
    // Production sets no CORS_ORIGINS, and a local .env must not hide that.
    CORS_ORIGINS: '',
    // Each test seeds its own accounts; a local .env must not add one.
    ADMIN_EMAIL: '',
    // Each test sends its own client address, so its rate limits are its own.
    TRUSTED_PROXIES: 'loopback',
    // Mail goes only through a provider of the region of the pool.
    ...(region === HOME_DATA_REGION ? {} : { SMTP_HOST: '', SMTP_REGION: '' })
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
 * of the build except the last one built, and drops it. The topology must
 * run, because the boot steps use the regional databases of its pools.
 */
export async function withOlderSettings<T>(
  run: (older: OlderSettings) => Promise<T>
): Promise<T> {
  const options = settingsMigrationOptions();
  const database = `${options.database}_topology_older`;
  const migrations = settingsMigrations();
  const last = migrations.at(-1);

  if (!last) throw new Error('the settings set has no migration');

  await dropDatabases([database]);
  await withServerAdmin((admin) =>
    admin.query(`CREATE DATABASE ${quoted(database)}`)
  );

  const settings = new DataSource({
    ...options,
    database,
    logging: false,
    migrations: migrations.slice(0, -1)
  });

  try {
    await settings.initialize();
    await createSettingsSchema(settings);
    await settings.runMigrations();

    return await run({
      missing: last.name,
      boot: (region) =>
        runBootSteps({ ...poolEnv(region), SETTINGS_DB_NAME: database }),
      applied: async () => {
        const rows = await settings.query<Array<{ name: string }>>(
          `SELECT "name" FROM ${quoted(SETTINGS_MIGRATIONS_TABLE)} ORDER BY "id"`
        );

        return rows.map(({ name }) => name);
      }
    });
  } finally {
    if (settings.isInitialized) await settings.destroy();

    await dropDatabases([database]);
  }
}

/**
 * Creates the settings database and the regional database of each region,
 * and starts the pools as a deploy does: the home pool first, because only it
 * runs the settings set and writes the resources, then the other pools.
 */
export async function startRegionTopology(): Promise<RegionTopology> {
  const databases = [
    String(topologySettingsOptions().database),
    ...DATA_REGIONS.map(poolDatabase)
  ];

  await dropDatabases(databases);
  await withServerAdmin(async (admin) => {
    for (const name of databases) {
      await admin.query(`CREATE DATABASE ${quoted(name)}`);
    }
  });

  const pools = {} as Record<DataRegion, RegionPool>;
  const settings = new DataSource(topologySettingsOptions());
  const stop = async (): Promise<void> => {
    for (const pool of Object.values(pools)) {
      await Promise.all(pool.nodes.map(stopServer));

      if (pool.admin.isInitialized) await pool.admin.destroy();
    }

    if (settings.isInitialized) await settings.destroy();

    await dropDatabases(databases);
  };

  try {
    await settings.initialize();

    for (const region of [
      HOME_DATA_REGION,
      ...DATA_REGIONS.filter((other) => other !== HOME_DATA_REGION)
    ]) {
      await flushRedisDatabase(poolRedisUrl(region));
      await runBootSteps(poolEnv(region));

      const nodes = await startNodes(region);
      const admin = new DataSource(poolAdminOptions(region));

      pools[region] = { region, nodes, admin };
      await admin.initialize();
    }
  } catch (error) {
    await stop();

    throw error;
  }

  return { pools, settings, stop };
}
