import type { Gauge } from 'prom-client';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { createAgeGauge, type AgeSource } from './age.gauge';

export const BILLING_CATALOG_CHANGE_METRIC_NAME =
  'billing_catalog_change_age_seconds';
export const BILLING_CATALOG_WATCH_METRIC_NAME =
  'billing_catalog_watch_age_seconds';

// Read from the rows, and not counted in the process: a change that a node
// records before its first scrape gives a counter no increase.
export function createBillingCatalogChangeGauge(
  regional: AgeSource
): Gauge<string> {
  return createAgeGauge(regional, {
    name: BILLING_CATALOG_CHANGE_METRIC_NAME,
    help: 'Age of the last change of a plan or a product that this pool recorded',
    sql: `SELECT EXTRACT(EPOCH FROM now() - max("created_at"))::float8 AS "age" FROM "audit_logs" WHERE "action" = '${AuditAction.BILLING_CATALOG_CHANGE}'`
  });
}

export function createBillingCatalogWatchGauge(
  regional: AgeSource
): Gauge<string> {
  return createAgeGauge(regional, {
    name: BILLING_CATALOG_WATCH_METRIC_NAME,
    help: 'Age of the last run of the billing catalog watch of this pool that ended',
    sql: 'SELECT EXTRACT(EPOCH FROM now() - "taken_at")::float8 AS "age" FROM "billing_catalog_snapshot" WHERE "id" = 1'
  });
}
