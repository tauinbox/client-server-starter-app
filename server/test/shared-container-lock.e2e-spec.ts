import { setTimeout as pause } from 'timers/promises';
import { DataSource } from 'typeorm';
import { adminOptions } from './admin-data-source';
import {
  holdSharedContainerLock,
  SHARED_CONTAINER_LOCK_KEYS,
  SHARED_LOCK_DATABASE,
  type SharedContainer
} from './shared-container-lock';

// pg-pool closes a connection that stays idle for 10 s by default, and a
// session lock goes with its connection.
const PAST_POOL_IDLE_TIMEOUT_MS = 11_000;

const CONTAINERS: SharedContainer[] = ['settings-primary', 'redis-full'];

async function tryLock(
  database: string | undefined,
  key: number
): Promise<boolean> {
  const ds = new DataSource({
    ...adminOptions('regional'),
    database,
    entities: []
  });

  await ds.initialize();

  try {
    const [{ locked }] = await ds.query<[{ locked: boolean }]>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [key]
    );

    return locked;
  } finally {
    await ds.destroy();
  }
}

describe('the lock of a container that every tree shares (e2e)', () => {
  it('holds each lock in the database that every tree shares for the whole run', async () => {
    const releases = await Promise.all(
      CONTAINERS.map((container) => holdSharedContainerLock(container))
    );

    try {
      await pause(PAST_POOL_IDLE_TIMEOUT_MS);

      for (const container of CONTAINERS) {
        const key = SHARED_CONTAINER_LOCK_KEYS[container];

        await expect(tryLock(SHARED_LOCK_DATABASE, key)).resolves.toBe(false);
        await expect(
          tryLock(adminOptions('regional').database, key)
        ).resolves.toBe(true);
      }
    } finally {
      await Promise.all(releases.map((release) => release()));
    }

    for (const container of CONTAINERS) {
      await expect(
        tryLock(SHARED_LOCK_DATABASE, SHARED_CONTAINER_LOCK_KEYS[container])
      ).resolves.toBe(true);
    }
  }, 60000);
});
