import { ADVISORY_LOCK_KEYS, holdAdvisoryLock } from './advisory-lock';

/**
 * The real-PostgreSQL billing suites share one database, and jest runs suites
 * in parallel workers. `RenewalService.runDueRenewals` charges every due
 * self-managed subscription in the table, so a scan in one suite charged a row
 * that another suite had seeded. Each suite that writes a self-managed
 * (`lifecycleOwner: 'self'`) subscription or runs the scan holds this lock
 * from its seed to its cleanup; the other e2e suites stay parallel.
 */

/**
 * A suite waits for the others that hold the lock, which run for under 40 s
 * in total on a developer machine, so its `beforeAll` needs more than the
 * default 30 s.
 */
export const BILLING_DB_LOCK_TIMEOUT_MS = 180_000;

/** Takes the lock in the database of the tree, until the release. */
export function holdBillingDbLock(): Promise<() => Promise<void>> {
  return holdAdvisoryLock(ADVISORY_LOCK_KEYS.billingDb);
}
