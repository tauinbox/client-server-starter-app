import * as dotenv from 'dotenv';
import { setTimeout as pause } from 'node:timers/promises';
import type { DataRegion } from '@app/shared/constants';
import { isLockNotAvailable } from './common/utils/is-unique-violation.util';
import { seedAdmin } from './seed-admin';
import { assertConnectionBudget } from './connection-budget';
import {
  POOL_LOCK_KEYS,
  runSerializedInPool
} from './common/utils/pool-lock.util';
import {
  grantSourceRole,
  SETTINGS_MIGRATIONS_TABLE,
  SETTINGS_SCHEMA,
  sourceLogin,
  sourceSchema,
  type SourceAccess,
  type SourceKind
} from './database-roles';
import {
  dataRegionFromEnv,
  runMigrationSets,
  withMigrationSources,
  type MigrationSources
} from './migration-sets';
import { publishSettings, replicationConfig } from './settings-replication';

dotenv.config();

/**
 * The steps that a node needs before it serves: the pending migrations of
 * both sets, the check of the settings schema, then the admin seed. The
 * container entrypoint runs this file under `set -e` on each start, before
 * `main`. The nodes of a pool run the steps one at a time: a node that starts
 * second waits, then finds no pending migration and an existing admin. It
 * does not skip them, because it may not serve on an old schema. A statement
 * that stops at the lock timeout of the migration data sources rolls back its
 * own migration set only: a set or a step before it stays applied. Each step
 * can run again, so the node runs the steps again after a pause.
 */
export async function runBootSteps(
  sources: MigrationSources,
  region: DataRegion,
  {
    env = process.env,
    retry = BOOT_STEPS_LOCK_RETRY
  }: {
    env?: Readonly<Record<string, string | undefined>>;
    retry?: LockRetry;
  } = {}
): Promise<void> {
  await assertConnectionBudget(sources, env);
  await runSerializedInPool(sources.regional, POOL_LOCK_KEYS.bootSteps, () =>
    retryOnLockTimeout(async () => {
      await migrateAndReport(sources, region);
      await seedAdmin(sources);
    }, retry)
  );
}

/** How often and how far apart the boot steps try again after a lock timeout. */
export interface LockRetry {
  attempts: number;
  pauseMs: number;
}

/**
 * About 5 minutes: longer than a scheduled backup of today, short enough that
 * a deploy fails with the old nodes still serving.
 */
export const BOOT_STEPS_LOCK_RETRY: LockRetry = {
  attempts: 20,
  pauseMs: 15_000
};

/** Runs `step` until it ends without a lock timeout, `attempts` times at most. */
export async function retryOnLockTimeout(
  step: () => Promise<void>,
  { attempts, pauseMs }: LockRetry
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (!isLockNotAvailable(error) || attempt >= attempts) throw error;

      console.warn(
        `A lock held the boot steps past its timeout (attempt ${attempt} of ${attempts}); next attempt in ${pauseMs} ms`
      );
      await pause(pauseMs);
    }
  }
}

/**
 * The migration step of the boot, also run by `npm run migrations:run`: the
 * migrations (or the replica of the settings), then the role of each data
 * source, then the publication of the settings. A missing role password or a
 * bad replication value stops the step before the first migration: a rollback
 * to the previous build then finds the schema that it knows.
 */
export async function migrateAndReport(
  sources: MigrationSources,
  region: DataRegion,
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<void> {
  const passwords = sourcePasswords(env);
  const { publishPassword, primaryUrl } = replicationConfig(region, env);
  const { applied } = await runMigrationSets(sources, region, { primaryUrl });

  await grantSourceRoles(sources, passwords, {
    settingsAccess: primaryUrl === null ? 'write' : 'read'
  });

  if (publishPassword !== null) {
    await publishSettings(sources, { password: publishPassword });
  }

  console.log(
    applied.length === 0
      ? 'No migrations are pending'
      : `Applied migrations: ${applied.join(', ')}`
  );
}

/** The password of the role of each data source; a missing one throws. */
export function sourcePasswords(
  env: Readonly<Record<string, string | undefined>>
): Record<SourceKind, string> {
  const read = (key: string) => env[key];

  return {
    regional: sourceLogin('regional', read).password,
    settings: sourceLogin('settings', read).password
  };
}

/** Creates or updates the role of each data source on its database. */
export async function grantSourceRoles(
  sources: MigrationSources,
  passwords: Record<SourceKind, string>,
  { settingsAccess }: { settingsAccess: SourceAccess }
): Promise<void> {
  const regionalSchema = sourceSchema(sources.regional);

  await grantSourceRole(sources.regional, {
    kind: 'regional',
    password: passwords.regional,
    schema: regionalSchema,
    otherSchema: SETTINGS_SCHEMA,
    migrationsTable: 'migrations',
    access: 'write'
  });
  await grantSourceRole(sources.settings, {
    kind: 'settings',
    password: passwords.settings,
    schema: SETTINGS_SCHEMA,
    otherSchema: regionalSchema,
    migrationsTable: SETTINGS_MIGRATIONS_TABLE,
    access: settingsAccess
  });
}

async function main(): Promise<void> {
  const region = dataRegionFromEnv();

  await withMigrationSources((sources) => runBootSteps(sources, region));
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error('Boot steps failed:', err);
    process.exit(1);
  });
}
