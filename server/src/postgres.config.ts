import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DataSourceOptions, LoggerOptions } from 'typeorm';
import { DEFAULT_REGIONAL_SCHEMA, SETTINGS_SCHEMA } from './database-roles';
import { loadExportedClasses } from './load-exported-classes';
import {
  databaseTarget,
  DEFAULT_DB_PORT,
  type DatabaseTarget
} from './postgres-hosts';

const ENTITY_FILE = /\.entity\.(ts|js)$/;
const MIGRATION_FILE = /^\d+-[\w-]+\.(ts|js)$/;

type PostgresConnectionOptions = Extract<
  DataSourceOptions,
  { type: 'postgres' }
>;

const localConfig: Partial<PostgresConnectionOptions> = {
  username: '',
  password: '',
  database: '',
  logging: ['warn', 'error'] as LoggerOptions,
  logger: 'simple-console',
  schema: DEFAULT_REGIONAL_SCHEMA,
  migrationsRun: false
};

export const postgresConfig: () => PostgresConnectionOptions = () => ({
  type: 'postgres',
  ...databaseTarget(
    process.env['DB_HOST'] ?? '',
    process.env['DB_PORT'] ? Number(process.env['DB_PORT']) : DEFAULT_DB_PORT
  ),
  username: process.env['DB_USER'] || localConfig.username,
  password: process.env['DB_PASSWORD'] || localConfig.password,
  database: process.env['DB_NAME'] || localConfig.database,
  schema: process.env['DB_SCHEMA'] || localConfig.schema,
  logging: process.env['DB_LOGGING']
    ? isJsonString(process.env['DB_LOGGING'])
      ? (JSON.parse(process.env['DB_LOGGING']) as LoggerOptions)
      : (process.env['DB_LOGGING'] as LoggerOptions)
    : localConfig.logging,
  logger:
    (process.env['DB_LOGGER'] as PostgresConnectionOptions['logger']) ||
    localConfig.logger,
  maxQueryExecutionTime: process.env['DB_SLOW_QUERY_THRESHOLD']
    ? Number(process.env['DB_SLOW_QUERY_THRESHOLD'])
    : undefined,
  // The login of the administrator (migrations, seeders, tests) reads both
  // schemas. The server replaces `extra` and logs in with the role of each
  // data source, whose search path is its own schema only.
  extra: {
    options: `-c search_path=${process.env['DB_SCHEMA'] || localConfig.schema},${SETTINGS_SCHEMA}`
  },
  migrationsRun: false, // automatically run migrations on startup
  synchronize: false, // always false — run 'npm run build && npm run migrations:run' manually
  entities: loadEntities(),
  migrations: regionalMigrations(),
  applicationName: 'Starter Project'
});

/**
 * The keys of the database of a data source: the server or the host list
 * with its driver, the database and the administrator.
 */
type ConnectionKeys = DatabaseTarget &
  Pick<PostgresConnectionOptions, 'database' | 'username' | 'password'>;

/**
 * The connection of the settings database, as the administrator. Each
 * `SETTINGS_DB_*` value that is not set takes the `DB_*` value of the
 * regional database, so with no `SETTINGS_DB_*` value both data sources use
 * one database in two schemas. `driver` is always set, so a spread of these
 * keys over the regional options does not keep the regional host list.
 */
export function settingsConnection(): ConnectionKeys {
  const regional = postgresConfig();
  const read = (key: string) => process.env[`SETTINGS_DB_${key}`] || undefined;
  const port = read('PORT');

  return {
    ...databaseTarget(
      read('HOST') ?? process.env['DB_HOST'] ?? '',
      port ? Number(port) : (regional.port ?? DEFAULT_DB_PORT)
    ),
    database: read('NAME') ?? regional.database,
    username: read('USER') ?? regional.username,
    password: read('PASSWORD') ?? regional.password
  };
}

/** The migrations of the regional data source, `migrations/regional/`. */
export function regionalMigrations(): NewableFunction[] {
  return loadMigrations('regional');
}

/** The migrations of the settings data source, `migrations/settings/`. */
export function settingsMigrations(): NewableFunction[] {
  return loadMigrations('settings');
}

function loadMigrations(set: 'regional' | 'settings'): NewableFunction[] {
  const dir = join(__dirname, 'migrations', set);

  if (!existsSync(dir)) {
    throw new Error(
      `The migrations folder of the ${set} set is missing: ${dir}`
    );
  }

  return loadExportedClasses(dir, MIGRATION_FILE);
}

/** Every entity class of `modules/`, of both data sources. */
export function loadEntities(): NewableFunction[] {
  return loadExportedClasses(join(__dirname, 'modules'), ENTITY_FILE);
}

function isJsonString(str: string) {
  try {
    JSON.parse(str);
  } catch (_e) {
    return false;
  }

  return true;
}
