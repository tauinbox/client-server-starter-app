import type { Gauge } from '@prometheus-io/client';
import { createQueryGauge, type QuerySource } from './query.gauge';

export const SETTINGS_HEARTBEAT_METRIC_NAME = 'settings_heartbeat_age_seconds';

// No series while a replica is copied again: it cannot be read then.
export function createSettingsHeartbeatGauge(
  settings: QuerySource
): Gauge<string> {
  return createQueryGauge(settings, {
    name: SETTINGS_HEARTBEAT_METRIC_NAME,
    help: 'Age of the heartbeat of the settings primary in the settings database of this pool: the lag of its settings',
    sql: 'SELECT EXTRACT(EPOCH FROM now() - "heartbeat_at")::float8 AS "value" FROM "settings"."settings_change_epoch" WHERE "id" = 1'
  });
}
