import { execFile } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { promisify } from 'util';
import * as dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { createDatabaseIfMissing } from '../scripts/lib/create-database';

/**
 * Settings `postgresConfig()` reads straight from `process.env`, plus the mail
 * ones the delivery suite gates on. The application picks these up from `.env`
 * through ConfigModule, but that happens inside `app.init()` - too late for a
 * suite that builds its own DataSource, and too late for the `describe`-level
 * infra gates, which are evaluated while the file is being imported.
 */
export const E2E_ENV_KEYS = [
  'DB_HOST',
  'DB_PORT',
  'DB_NAME',
  'DB_USER',
  'DB_PASSWORD',
  'DB_REGIONAL_PASSWORD',
  'DB_SETTINGS_PASSWORD',
  'DB_SCHEMA',
  'SMTP_HOST',
  'SMTP_PORT',
  'MAILPIT_URL'
] as const;

/**
 * The keys of a settings database of its own (`settingsConnection`) and of its
 * replication (`replicationConfig`), which the migration step reads.
 */
const SETTINGS_DB_KEYS = [
  'SETTINGS_REPLICATION_PASSWORD',
  'SETTINGS_PRIMARY_URL',
  'SETTINGS_DB_HOST',
  'SETTINGS_DB_PORT',
  'SETTINGS_DB_NAME',
  'SETTINGS_DB_USER',
  'SETTINGS_DB_PASSWORD'
] as const;

const MIGRATE_SCRIPT = join(
  __dirname,
  '..',
  'dist',
  'server',
  'src',
  'run-migrations.js'
);

/**
 * Resolves the settings above the same way the application would: an explicit
 * environment value always wins - including an empty one, which is how a CI job
 * or a shell export stays authoritative - and anything the environment does not
 * mention is taken from `.env`.
 *
 * The merge is per key on purpose. Exporting `DB_HOST` alone used to leave the
 * credentials behind, and the run failed deep inside the pg driver
 * ("client password must be a string") rather than saying what was missing.
 *
 * The databases are the exception: those of `.env` hold the development data,
 * and a run leaves rows behind. The run takes `E2E_DB_NAME`, or the name of
 * `.env` with `_e2e` after it, keeps the settings in that same database, and
 * refuses a database of `.env` that the environment names.
 */
export function resolveE2eEnv(
  env: NodeJS.ProcessEnv = process.env,
  envFilePath = join(__dirname, '..', '.env')
): Record<string, string> {
  const fromFile = parseEnvFile(envFilePath);
  const resolved: Record<string, string> = {};

  for (const key of E2E_ENV_KEYS) {
    const value = key in env ? env[key] : fromFile[key];

    if (value !== undefined) {
      resolved[key] = value;
    }
  }

  if (!env['DB_NAME']) {
    const own = env['E2E_DB_NAME'] || fromFile['E2E_DB_NAME'];

    if (own) {
      resolved['DB_NAME'] = own;
    } else if (fromFile['DB_NAME']) {
      resolved['DB_NAME'] = `${fromFile['DB_NAME']}_e2e`;
    }
  }

  // An empty value wins over `.env` in the application too.
  for (const key of SETTINGS_DB_KEYS) {
    if (!(key in env) && fromFile[key]) {
      resolved[key] = '';
    }
  }

  assertNotDevelopmentDatabase(
    [resolved['DB_NAME'], env['SETTINGS_DB_NAME']],
    [fromFile['DB_NAME'], fromFile['SETTINGS_DB_NAME']]
  );

  return resolved;
}

function assertNotDevelopmentDatabase(
  names: (string | undefined)[],
  development: (string | undefined)[]
): void {
  const refused = names.find((name) => name && development.includes(name));

  if (refused) {
    throw new Error(
      `The e2e run refuses the database "${refused}": it is the development database of server/.env, and the tests leave rows in it. Unset DB_NAME and SETTINGS_DB_NAME; the run then uses E2E_DB_NAME, or a database of its own when that is empty.`
    );
  }
}

/**
 * Creates the database of `env` when it is absent and applies the pending
 * migrations of the last build, so a run by hand needs no step before it.
 */
export async function prepareE2eDatabase(
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  if (!existsSync(MIGRATE_SCRIPT)) {
    throw new Error(
      `Cannot migrate the e2e database: ${MIGRATE_SCRIPT} is missing. Run "npm run build", then try again.`
    );
  }

  const server = { ...env, DB_NAME: 'postgres' };

  await assertDatabaseReachable(server);
  await createDatabaseIfMissing(env['DB_NAME'] ?? '', adminConnection(server));
  await promisify(execFile)(process.execPath, [MIGRATE_SCRIPT], { env });
}

/**
 * Opens one connection so an unreachable database is reported once, in the
 * words of the thing that is missing, instead of as a wall of driver errors in
 * every suite that needs it.
 */
export async function assertDatabaseReachable(
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const options = adminConnection(env);
  const { host, port, database } = options;
  const dataSource = new DataSource(options);

  try {
    await dataSource.initialize();
  } catch (error) {
    const reason = describeConnectionError(error);

    throw new Error(
      `Cannot reach the e2e Postgres (${host}:${port}/${database}): ${reason}. The e2e run needs Postgres - start it (server/docker-compose.yml), then try again. Only a database named in DB_NAME must exist and needs "npm run migrations:run" first, with the same DB_NAME.`,
      { cause: error }
    );
  } finally {
    await dataSource.destroy().catch(() => undefined);
  }
}

function adminConnection(env: NodeJS.ProcessEnv) {
  return {
    type: 'postgres' as const,
    host: env['DB_HOST'],
    port: Number(env['DB_PORT'] || 5432),
    username: env['DB_USER'],
    password: env['DB_PASSWORD'],
    database: env['DB_NAME'] ?? '',
    entities: [],
    synchronize: false,
    logging: false,
    extra: { connectionTimeoutMillis: 5000 }
  };
}

/**
 * A refused connection arrives as an AggregateError with an empty message and
 * one entry per address family, so the plain `.message` says nothing at all.
 */
function describeConnectionError(error: unknown): string {
  if (error instanceof AggregateError) {
    const causes = error.errors
      .map((inner: unknown) =>
        inner instanceof Error ? inner.message : String(inner)
      )
      .filter(Boolean);

    if (causes.length > 0) {
      return [...new Set(causes)].join('; ');
    }
  }

  if (error instanceof Error) {
    return error.message || (error as { code?: string }).code || error.name;
  }

  return String(error);
}

export function parseEnvFile(path: string): Record<string, string> {
  try {
    return dotenv.parse(readFileSync(path));
  } catch {
    return {};
  }
}
