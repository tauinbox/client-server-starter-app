import { ADVISORY_LOCK_KEYS, holdAdvisoryLock } from './advisory-lock';

/**
 * The public status of a region decides the refusal of a resident of another
 * region: `residenceOtherRegion` while it is public, else
 * `residenceRegionNotServed`. The e2e suites share one registry, and jest
 * runs suites in parallel workers. A suite that opens a region holds the lock
 * as the writer; a suite that asserts a refusal holds it as a reader, so the
 * readers stay parallel and never see the region open.
 */

/**
 * The writer waits for every reader, and the scenario suite is a reader for
 * its whole run, so a `beforeAll` that takes the lock needs more than the
 * default 30 s.
 */
export const REGION_REGISTRY_LOCK_TIMEOUT_MS = 300_000;

/** Takes the lock in the database of the tree, until the release. */
export function holdRegionRegistryLock(
  role: 'reader' | 'writer'
): Promise<() => Promise<void>> {
  return holdAdvisoryLock(ADVISORY_LOCK_KEYS.regionRegistry, {
    shared: role === 'reader'
  });
}
