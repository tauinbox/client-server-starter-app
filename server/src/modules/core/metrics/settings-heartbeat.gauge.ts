import { Gauge, register } from 'prom-client';

export const SETTINGS_HEARTBEAT_METRIC_NAME = 'settings_heartbeat_age_seconds';

// The part of a TypeORM `DataSource` that the gauge reads.
interface SettingsSource {
  query: (sql: string) => Promise<Array<{ age: number }>>;
}

export function createSettingsHeartbeatGauge(
  settings: SettingsSource
): Gauge<string> {
  // Re-use the existing metric if already registered (multiple module
  // initializations in the same process during E2E tests or hot-reload).
  const existing = register.getSingleMetric(SETTINGS_HEARTBEAT_METRIC_NAME);

  if (existing) {
    return existing as Gauge<string>;
  }

  return new Gauge<string>({
    name: SETTINGS_HEARTBEAT_METRIC_NAME,
    help: 'Age of the heartbeat of the settings primary in the settings database of this pool: the lag of its settings',
    async collect() {
      try {
        const [{ age }] = await settings.query(
          'SELECT EXTRACT(EPOCH FROM now() - "heartbeat_at")::float8 AS "age" FROM "settings"."settings_change_epoch" WHERE "id" = 1'
        );

        this.set(age);
      } catch {
        // A scrape never fails because the settings cannot be read (a replica
        // that is copied again). No series, and not the value of the last
        // scrape: the alert rule keeps its last state.
        this.remove();
      }
    }
  });
}
