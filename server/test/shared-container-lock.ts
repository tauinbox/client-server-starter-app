import {
  ADVISORY_LOCK_KEYS,
  type AdvisoryLockKey,
  holdAdvisoryLock
} from './advisory-lock';

/**
 * A container of `docker-compose.yml` that every working tree of the
 * repository uses, so the same suite started in two trees at once breaks the
 * other run: a replication slot name is unique on one Postgres server, and a
 * `FLUSHALL` empties the Redis that the other run filled.
 */
export type SharedContainer = 'settings-primary' | 'redis-full';

const SHARED_CONTAINER_LOCK_KEYS: Record<SharedContainer, AdvisoryLockKey> = {
  'settings-primary': ADVISORY_LOCK_KEYS.settingsPrimary,
  'redis-full': ADVISORY_LOCK_KEYS.redisFull
};

/**
 * The database that every tree shares on the e2e Postgres server. An advisory
 * lock is local to one database, and the database of a tree is its own.
 */
export const SHARED_LOCK_DATABASE = 'postgres';

/** Takes the lock of `container` across every tree, until the release. */
export function holdSharedContainerLock(
  container: SharedContainer
): Promise<() => Promise<void>> {
  return holdAdvisoryLock(SHARED_CONTAINER_LOCK_KEYS[container], {
    database: SHARED_LOCK_DATABASE
  });
}
