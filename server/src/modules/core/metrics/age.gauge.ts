import { Gauge, register } from 'prom-client';

// The part of a TypeORM `DataSource` that the gauge reads.
export interface AgeSource {
  query: (sql: string) => Promise<Array<{ age: number | null }>>;
}

/** A gauge of the `age` column, in seconds, that `sql` gives at each scrape. */
export function createAgeGauge(
  source: AgeSource,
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
      const age = await source
        .query(sql)
        .then((rows) => rows.at(0)?.age ?? null)
        .catch(() => null);

      if (age === null) {
        this.remove();
      } else {
        this.set(age);
      }
    }
  });
}
