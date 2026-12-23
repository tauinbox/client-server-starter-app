import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Counter, register } from '@prometheus-io/client';
import { CoreModule } from '../src/modules/core/core.module';

/**
 * Counters whose labels are an open set, so no series can start before its
 * first event. Each one names the series that carries its first event.
 */
const OPEN_LABEL_COUNTERS: Readonly<Record<string, string>> = {
  http_requests_total:
    'route and status_code are open; http_server_errors_total, which has no label, carries the first 5xx'
};

// A counter series that appears at 1 has no earlier sample, so increase() and
// rate() read 0 and a panel or an alert misses the first event. Each counter
// with a closed set of labels starts every series at 0 when the app starts.
describe('Every counter has its series from startup', () => {
  const runWithDb = process.env['DB_HOST'] ? it : it.skip;

  runWithDb(
    'emits at least one series for each counter before any event',
    async () => {
      let app: INestApplication | undefined;

      try {
        const moduleFixture: TestingModule = await Test.createTestingModule({
          imports: [CoreModule.forRoot()]
        }).compile();

        app = moduleFixture.createNestApplication();
        await app.init();

        const counters = register
          .getMetricsAsArray()
          .filter((metric) => metric instanceof Counter);
        const empty: string[] = [];

        for (const counter of counters) {
          const { name, values } = await counter.get();

          if (values.length === 0 && !(name in OPEN_LABEL_COUNTERS)) {
            empty.push(name);
          }
        }

        expect(counters.length).toBeGreaterThan(0);
        expect(empty).toEqual([]);
      } finally {
        await app?.close();
      }
    }
  );

  it('lists only registered counters as open', async () => {
    jest.spyOn(DataSource.prototype, 'initialize').mockImplementation(function (
      this: DataSource
    ) {
      return Promise.resolve(this);
    });

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    try {
      const names = new Set(
        register
          .getMetricsAsArray()
          .filter((metric) => metric instanceof Counter)
          .map(({ name }) => name)
      );

      expect(
        Object.keys(OPEN_LABEL_COUNTERS).filter((name) => !names.has(name))
      ).toEqual([]);
    } finally {
      await moduleFixture.close();
      jest.restoreAllMocks();
    }
  });
});
