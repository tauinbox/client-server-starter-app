import { randomUUID } from 'crypto';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import { DataSource, EntityManager } from 'typeorm';
import { CoreModule } from '../src/modules/core/core.module';
import { CatalogWatchService } from '../src/modules/billing/services/catalog-watch.service';
import { SettingsChangeLogService } from '../src/modules/core/settings-change-log/settings-change-log.service';
import { RedisNotificationsBus } from '../src/modules/notifications/redis-notifications-bus';
import { waitUntil } from './eventually';
import { stopSettingsPoll } from './settings-poll';

// A shutdown waits for a scheduled job that runs, so the job ends on open data
// sources and an open notifications bus. The job is held in its first regional
// transaction, on a spy of this app only. Runs only when DB_HOST is set.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Shutdown wait for scheduled jobs (e2e)', () => {
  let app: INestApplication;
  let closing: Promise<unknown> | undefined;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    stopSettingsPoll(app);
  }, 60000);

  afterEach(async () => {
    jest.restoreAllMocks();
    await (closing ?? app.close());
    closing = undefined;
  });

  function holdNextTransaction(source: DataSource) {
    const { promise: entered, resolve: markEntered } =
      Promise.withResolvers<void>();
    const { promise: released, resolve: release } =
      Promise.withResolvers<void>();
    const transaction = source.transaction.bind(source);
    let held = false;

    jest.spyOn(source, 'transaction').mockImplementation((async (
      operation: (manager: EntityManager) => Promise<unknown>
    ) => {
      if (!held) {
        held = true;
        markEntered();
        await released;
      }

      return transaction(operation);
    }) as typeof source.transaction);

    return { entered, release };
  }

  it.each<[string, (started: INestApplication) => Promise<void>]>([
    [
      'the billing catalog watch',
      (started) => started.get(CatalogWatchService).watch()
    ],
    [
      'the settings change log poll',
      (started) => started.get(SettingsChangeLogService).poll()
    ]
  ])(
    'closes only after %s ends, and the job logs no error',
    async (_name, runJob) => {
      const { entered, release } = holdNextTransaction(app.get(DataSource));
      const errors = jest.spyOn(Logger.prototype, 'error');
      const order: string[] = [];

      const job = runJob(app).then(() => order.push('job'));

      await entered;
      const close = app.close().then(() => order.push('close'));

      closing = close;
      // The close must still wait for the held job after this pause.
      await new Promise((resolve) => setTimeout(resolve, 500));

      expect(order).toEqual([]);

      release();
      await Promise.all([job, close]);

      expect(order).toEqual(['job', 'close']);
      expect(errors).not.toHaveBeenCalled();
    },
    30000
  );
});

const runWithRedis = process.env['REDIS_URL'] ? describe : describe.skip;

runWithRedis('Redis notifications bus during the shutdown wait (e2e)', () => {
  it('still publishes between its module destroy and the application shutdown', async () => {
    const url = process.env['REDIS_URL'] ?? '';
    const namespace = `shutdown-wait-${randomUUID()}`;
    const bus = new RedisNotificationsBus(url, namespace);
    const listener = new Redis(url);
    const received: string[] = [];

    listener.on('message', (_channel: string, raw: string) => {
      received.push(raw);
    });

    try {
      await listener.subscribe(`${namespace}:push:${listener.options.db ?? 0}`);
      bus.onModuleInit();
      await bus.onModuleDestroy();
      bus.publish({ event: { type: 'notification_created' } });

      await waitUntil('the push of the shutdown wait reaches Redis', () =>
        Promise.resolve(received.length > 0 || null)
      );
    } finally {
      bus.onApplicationShutdown();
      await listener.quit();
    }
  });
});
