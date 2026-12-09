import { DataSource } from 'typeorm';
import { adminOptions } from './admin-data-source';

/**
 * A container of `docker-compose.yml` that every working tree of the
 * repository uses, so the same suite started in two trees at once breaks the
 * other run: a replication slot name is unique on one Postgres server, and a
 * `FLUSHALL` empties the Redis that the other run filled.
 */
export type SharedContainer = 'settings-primary' | 'redis-full';

export const SHARED_CONTAINER_LOCK_KEYS: Record<SharedContainer, number> = {
  'settings-primary': 482_190_003,
  'redis-full': 482_190_004
};

/**
 * The database that every tree shares on the e2e Postgres server. An advisory
 * lock is local to one database, and the database of a tree is its own.
 */
export const SHARED_LOCK_DATABASE = 'postgres';

/**
 * Takes the lock of `container` on a connection of its own to the database
 * `postgres`, and keeps it until the returned function closes that
 * connection. A killed run closes its connection, so Postgres frees the lock.
 */
export async function holdSharedContainerLock(
  container: SharedContainer
): Promise<() => Promise<void>> {
  const ds = new DataSource({
    ...adminOptions('regional'),
    database: SHARED_LOCK_DATABASE,
    entities: []
  });

  await ds.initialize();

  try {
    await ds.query('SELECT pg_advisory_lock($1)', [
      SHARED_CONTAINER_LOCK_KEYS[container]
    ]);
  } catch (error) {
    await ds.destroy();
    throw error;
  }

  return () => ds.destroy();
}
