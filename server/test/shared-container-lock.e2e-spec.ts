import { setTimeout as pause } from 'timers/promises';
import { DataSource } from 'typeorm';
import { adminOptions } from './admin-data-source';
import { ADVISORY_LOCK_KEYS, holdAdvisoryLock } from './advisory-lock';
import { SHARED_LOCK_DATABASE } from './shared-container-lock';

// pg-pool closes a connection that stays idle for 10 s by default, and a
// session lock goes with its connection.
const PAST_POOL_IDLE_TIMEOUT_MS = 11_000;

// A key of its own: the keys of the suites can be held by a run of another tree.
const KEY = ADVISORY_LOCK_KEYS.probe;

async function tryLock(database: string | undefined): Promise<boolean> {
  const ds = new DataSource({
    ...adminOptions('regional'),
    database,
    entities: []
  });

  await ds.initialize();

  try {
    const [{ locked }] = await ds.query<[{ locked: boolean }]>(
      'SELECT pg_try_advisory_lock($1) AS locked',
      [KEY]
    );

    return locked;
  } finally {
    await ds.destroy();
  }
}

describe('a session advisory lock of the e2e suites (e2e)', () => {
  it('holds a lock in the database that every tree shares for the whole run', async () => {
    const release = await holdAdvisoryLock(KEY, {
      database: SHARED_LOCK_DATABASE
    });

    try {
      await pause(PAST_POOL_IDLE_TIMEOUT_MS);

      await expect(tryLock(SHARED_LOCK_DATABASE)).resolves.toBe(false);
      await expect(tryLock(adminOptions('regional').database)).resolves.toBe(
        true
      );
    } finally {
      await release();
    }

    await expect(tryLock(SHARED_LOCK_DATABASE)).resolves.toBe(true);
  }, 60000);
});
