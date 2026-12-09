import { DataSource } from 'typeorm';
import { adminOptions } from './admin-data-source';

/**
 * The keys of the session advisory locks of the e2e suites, in one list so
 * that no two locks share a key.
 */
export const ADVISORY_LOCK_KEYS = {
  billingDb: 482_190_001,
  regionRegistry: 482_190_002,
  settingsPrimary: 482_190_003,
  redisFull: 482_190_004,
  probe: 482_190_005
} as const;

export type AdvisoryLockKey =
  (typeof ADVISORY_LOCK_KEYS)[keyof typeof ADVISORY_LOCK_KEYS];

export interface AdvisoryLockOptions {
  /** The database of the lock; the database of the tree when absent. */
  database?: string;
  /** A shared lock, which other shared holders do not wait for. */
  shared?: boolean;
}

/**
 * Takes a session advisory lock on an administrator connection of its own,
 * and keeps it until the returned function closes that connection. The query
 * runner keeps the connection out of the pool, which closes an idle
 * connection and its session lock after 10 s. A killed run closes its
 * connection, so Postgres frees the lock.
 */
export async function holdAdvisoryLock(
  key: AdvisoryLockKey,
  { database, shared = false }: AdvisoryLockOptions = {}
): Promise<() => Promise<void>> {
  const options = adminOptions('regional');
  const ds = new DataSource({
    ...options,
    database: database ?? options.database,
    entities: []
  });

  await ds.initialize();

  const runner = ds.createQueryRunner();
  const release = async () => {
    try {
      await runner.release();
    } finally {
      await ds.destroy();
    }
  };

  try {
    await runner.connect();
    await runner.query(
      shared
        ? 'SELECT pg_advisory_lock_shared($1)'
        : 'SELECT pg_advisory_lock($1)',
      [key]
    );
  } catch (error) {
    await release();
    throw error;
  }

  return release;
}
