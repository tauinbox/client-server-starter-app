import { openAdminDataSource } from './admin-data-source';

/**
 * The public status of a region decides the refusal of a resident of another
 * region: `residenceOtherRegion` while it is public, else
 * `residenceRegionNotServed`. The e2e suites share one registry, and jest
 * runs suites in parallel workers. A suite that opens a region holds the lock
 * as the writer; a suite that asserts a refusal holds it as a reader, so the
 * readers stay parallel and never see the region open.
 */
const REGION_REGISTRY_LOCK_KEY = 482_190_002;

/**
 * The writer waits for every reader, and the scenario suite is a reader for
 * its whole run, so a `beforeAll` that takes the lock needs more than the
 * default 30 s.
 */
export const REGION_REGISTRY_LOCK_TIMEOUT_MS = 300_000;

/**
 * Takes the lock on an administrator connection of its own, which the suite
 * keeps until the returned function releases it.
 */
export async function holdRegionRegistryLock(
  role: 'reader' | 'writer'
): Promise<() => Promise<void>> {
  const ds = await openAdminDataSource('regional');
  const runner = ds.createQueryRunner();

  await runner.connect();
  await runner.query(
    role === 'reader'
      ? 'SELECT pg_advisory_lock_shared($1)'
      : 'SELECT pg_advisory_lock($1)',
    [REGION_REGISTRY_LOCK_KEY]
  );

  return async () => {
    await runner.release();
    await ds.destroy();
  };
}
