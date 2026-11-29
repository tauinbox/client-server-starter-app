import { DataSource } from 'typeorm';
import {
  DATA_REGIONS,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';
import { adminOptions, settingsHaveOwnDatabase } from './admin-data-source';
import { waitUntil } from './eventually';
import {
  flushRedisDatabase,
  readE2eRedisDb,
  readRedisUrl,
  withRedisDatabase
} from './redis-e2e-isolation';
import {
  LISTENING,
  runMigrations,
  type ServerProcess,
  spawnServer,
  stopServer
} from './server-process';

/**
 * The CI topology of the regions: one settings database, and for each region
 * of `DATA_REGIONS` its own regional database and one process of the built
 * server. The settings database is the one of the test run, so each pool reads
 * the settings that the home pool writes, as with a replica after the split.
 */
export interface RegionTopology {
  pools: Readonly<Record<DataRegion, RegionPool>>;
  stop: () => Promise<void>;
}

export interface RegionPool {
  region: DataRegion;
  database: string;
  server: ServerProcess;
  /** An administrator data source of the regional database of the pool. */
  admin: DataSource;
}

/**
 * True when a topology can run: a database server, the settings in a database
 * of their own, and Redis, which a production node refuses to start without.
 */
export function topologyAvailable(): boolean {
  return (
    Boolean(process.env['DB_HOST']) &&
    Boolean(readRedisUrl()) &&
    settingsHaveOwnDatabase()
  );
}

function poolDatabase(region: DataRegion): string {
  return `${adminOptions('regional').database}_topology_${region}`;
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

/** The environment of the process of a pool: its region and its regional database. */
function poolEnv(region: DataRegion): Record<string, string> {
  return {
    DATA_REGION: region,
    DB_NAME: poolDatabase(region),
    REDIS_URL: poolRedisUrl(region),
    // Each test sends its own client address, so its rate limits are its own.
    TRUSTED_PROXIES: 'loopback',
    // Mail goes only through a provider of the region of the pool.
    ...(region === HOME_DATA_REGION ? {} : { SMTP_HOST: '', SMTP_REGION: '' })
  };
}

async function startPool(region: DataRegion): Promise<ServerProcess> {
  const server = await spawnServer(poolEnv(region));

  await waitUntil(
    `the pool of ${region} listens on port ${server.port}`,
    () => {
      if (server.process.exitCode !== null) {
        throw new Error(
          `the pool of ${region} exited with ${server.process.exitCode}:\n${server.output()}`
        );
      }

      return Promise.resolve(server.output().includes(LISTENING) || null);
    },
    { timeoutMs: 60000, intervalMs: 100 }
  );

  return server;
}

/**
 * Creates the regional database of each region, migrates it (the home pool
 * first, because only it runs the settings set), and starts one server for
 * each region.
 */
export async function startRegionTopology(): Promise<RegionTopology> {
  const databases = DATA_REGIONS.map(poolDatabase);

  await dropDatabases(databases);
  await withServerAdmin(async (admin) => {
    for (const name of databases) {
      await admin.query(`CREATE DATABASE ${quoted(name)}`);
    }
  });

  const ordered = [
    HOME_DATA_REGION,
    ...DATA_REGIONS.filter((region) => region !== HOME_DATA_REGION)
  ];

  for (const region of ordered) {
    await flushRedisDatabase(poolRedisUrl(region));
    await runMigrations(poolEnv(region));
  }

  const servers = await Promise.all(DATA_REGIONS.map(startPool));
  const pools = {} as Record<DataRegion, RegionPool>;

  for (const [index, region] of DATA_REGIONS.entries()) {
    const admin = new DataSource({
      ...adminOptions('regional'),
      database: poolDatabase(region)
    });

    await admin.initialize();
    pools[region] = {
      region,
      database: poolDatabase(region),
      server: servers[index],
      admin
    };
  }

  return {
    pools,
    stop: async () => {
      for (const pool of Object.values(pools)) {
        await stopServer(pool.server);
        await pool.admin.destroy();
      }

      await dropDatabases(databases);
    }
  };
}
