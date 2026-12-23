import { Gauge, register } from '@prometheus-io/client';

// The part of a TypeORM `DataSource` that the gauge reads.
export interface QuerySource {
  query: (sql: string) => Promise<Array<{ value: number | null }>>;
}

/**
 * A gauge of the `value` column that `sql` gives at each scrape. It reads the
 * rows, so every node of a pool reports the same value, also a node that
 * started later; a counter in the process would miss what happened before it.
 */
export function createQueryGauge(
  source: QuerySource,
  { name, help, sql }: { name: string; help: string; sql: string }
): Gauge<string> {
  // Re-use the existing metric if already registered (multiple module
  // initializations in the same process during E2E tests or hot-reload).
  const existing = register.getSingleMetric(name);

  if (existing) {
    return existing as Gauge<string>;
  }

  return new Gauge<string>({
    name,
    help,
    async collect() {
      // A scrape never fails because the database cannot be read. No series,
      // and not the value of the last scrape: the alert rule keeps its last
      // state.
      const value = await source
        .query(sql)
        .then((rows) => rows.at(0)?.value ?? null)
        .catch(() => null);

      if (value === null) {
        this.remove();
      } else {
        this.set(value);
      }
    }
  });
}
