import type { Gauge } from '@prometheus-io/client';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { createQueryGauge, type QuerySource } from './query.gauge';

export const BILLING_CATALOG_CHANGE_METRIC_NAME =
  'billing_catalog_change_age_seconds';
export const BILLING_CATALOG_WATCH_METRIC_NAME =
  'billing_catalog_watch_age_seconds';
export const BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME =
  'billing_webhook_dead_letter_events';

// Read from the rows, and not counted in the process: a change that a node
// records before its first scrape gives a counter no increase.
export function createBillingCatalogChangeGauge(
  regional: QuerySource
): Gauge<string> {
  return createQueryGauge(regional, {
    name: BILLING_CATALOG_CHANGE_METRIC_NAME,
    help: 'Age of the last change of a plan or a product that this pool recorded',
    sql: `SELECT EXTRACT(EPOCH FROM now() - max("created_at"))::float8 AS "value" FROM "audit_logs" WHERE "action" = '${AuditAction.BILLING_CATALOG_CHANGE}'`
  });
}

export function createBillingCatalogWatchGauge(
  regional: QuerySource
): Gauge<string> {
  return createQueryGauge(regional, {
    name: BILLING_CATALOG_WATCH_METRIC_NAME,
    help: 'Age of the last run of the billing catalog watch of this pool that ended',
    sql: 'SELECT EXTRACT(EPOCH FROM now() - "taken_at")::float8 AS "value" FROM "billing_catalog_snapshot" WHERE "id" = 1'
  });
}

// A delivery that failed every replay of the reconciliation sweep waits in
// dead_letter for an admin to requeue it; until then its payment event has no
// effect. The count falls when an admin requeues it.
export function createBillingWebhookDeadLetterGauge(
  regional: QuerySource
): Gauge<string> {
  return createQueryGauge(regional, {
    name: BILLING_WEBHOOK_DEAD_LETTER_METRIC_NAME,
    help: 'Billing webhook deliveries of this pool in dead_letter: provider events that had no effect',
    sql: `SELECT count(*)::float8 AS "value" FROM "billing_webhook_events" WHERE "status" = 'dead_letter'`
  });
}
