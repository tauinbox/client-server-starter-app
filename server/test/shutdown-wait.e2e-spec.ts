import { randomUUID } from 'crypto';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import {
  BeforeApplicationShutdown,
  Controller,
  Get,
  INestApplication,
  Injectable,
  Logger,
  Param
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { configureRouting } from '../src/openapi';
import { Test } from '@nestjs/testing';
import Redis from 'ioredis';
import { DataSource, EntityManager } from 'typeorm';
import { CoreModule } from '../src/modules/core/core.module';
import { AuditService } from '../src/modules/audit/audit.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { Public } from '../src/modules/auth/decorators/public.decorator';
import { AccountSecurityChangedEvent } from '../src/modules/auth/events/account-security-changed.event';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { UserNotification } from '../src/modules/notifications/entities/user-notification.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { CatalogWatchService } from '../src/modules/billing/services/catalog-watch.service';
import {
  SSE_CONNECTIONS_REF,
  type SseConnectionsRef
} from '../src/modules/core/metrics/metrics.module';
import { SettingsChangeLogService } from '../src/modules/core/settings-change-log/settings-change-log.service';
import { NotificationsBus } from '../src/modules/notifications/notifications-bus';
import { RedisNotificationsBus } from '../src/modules/notifications/redis-notifications-bus';
import { withAdminDataSource } from './admin-data-source';
import { eventually } from './eventually';
import { openEventStream } from './event-stream';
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

runWithInfra('Shutdown wait for event listeners (e2e)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('stores the notice of an event that a running request emits after the shutdown starts', async () => {
    const { promise: entered, resolve: markEntered } =
      Promise.withResolvers<void>();
    const { promise: released, resolve: release } =
      Promise.withResolvers<void>();

    // Stands for a request that is still open at the SIGTERM.
    @Controller('shutdown-probe')
    class SlowRequestController {
      constructor(private readonly events: EventEmitter2) {}

      @Public()
      @Get(':userId')
      async change(@Param('userId') userId: string): Promise<string> {
        markEntered();
        await released;
        this.events.emit(
          AccountSecurityChangedEvent.name,
          passwordReset(userId)
        );

        return 'changed';
      }
    }

    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()],
      controllers: [SlowRequestController]
    }).compile();
    const app = moduleRef.createNestApplication();

    await app.listen(0);
    stopSettingsPoll(app);

    const users = app.get(UsersService);
    const findById = users.findById.bind(users);

    // Longer than the end of the request, so only the wait can save the write.
    jest.spyOn(users, 'findById').mockImplementation(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 500));

      return findById(id);
    });

    await withStoredUser(async (userId, countNotices) => {
      const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
      const response = fetch(
        `http://127.0.0.1:${port}/shutdown-probe/${userId}`
      );

      await entered;
      const closing = app.close();

      // With no open work a wait that ignores the request ends in this pause.
      await new Promise((resolve) => setTimeout(resolve, 300));
      release();

      expect((await response).status).toBe(200);
      await closing;
      expect(await countNotices()).toBe(1);
    });
  }, 30000);

  it('stores the notice of an event that was emitted just before the shutdown', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();
    const app = moduleRef.createNestApplication();

    await app.init();
    stopSettingsPoll(app);

    const users = app.get(UsersService);
    const findById = users.findById.bind(users);
    const { promise: released, resolve: release } =
      Promise.withResolvers<void>();

    jest.spyOn(users, 'findById').mockImplementation(async (id) => {
      await released;

      return findById(id);
    });

    await withStoredUser(async (userId, countNotices) => {
      app
        .get(EventEmitter2)
        .emit(AccountSecurityChangedEvent.name, passwordReset(userId));
      let closed = false;
      const closing = app.close().then(() => {
        closed = true;
      });

      // The close must still wait for the held listener after this pause.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const closedEarly = closed;

      release();
      await closing;

      expect(closedEarly).toBe(false);
      expect(await countNotices()).toBe(1);
    });
  }, 30000);

  function passwordReset(userId: string): AccountSecurityChangedEvent {
    return new AccountSecurityChangedEvent(userId, {
      kind: 'password_changed',
      payload: { source: 'reset' }
    });
  }

  // The app of the test is closed when it counts, so the rows are read on a
  // connection of the administrator.
  async function withStoredUser(
    run: (userId: string, countNotices: () => Promise<number>) => Promise<void>
  ): Promise<void> {
    await withAdminDataSource(
      async (admin) => {
        const repository = admin.getRepository(User);
        const user = await repository.save(
          repository.create({
            email: `shutdown-notice-${randomUUID()}@example.com`,
            name: 'Shutdown Notice',
            password: null
          })
        );

        try {
          await run(user.id, () =>
            admin.getRepository(UserNotification).countBy({ userId: user.id })
          );
        } finally {
          await repository.delete({ id: user.id });
        }
      },
      { source: 'regional' }
    );
  }
});

// Without an end of the open SSE streams, the HTTP server never closes and
// the close waits for the kill of the container.
runWithInfra('Shutdown with open SSE streams (e2e)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('ends each open stream, then destroys the data source, and the close resolves', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    }).compile();
    const app = moduleRef.createNestApplication();

    configureRouting(app);
    await app.listen(0);
    stopSettingsPoll(app);
    jest.spyOn(app.get(AuditService), 'log').mockResolvedValue(undefined);
    jest
      .spyOn(app.get(AuditService), 'logFireAndForget')
      .mockImplementation(() => undefined);

    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    const dataSource = app.get(DataSource);
    const repository = dataSource.getRepository(User);
    const email = `shutdown-sse-${randomUUID()}@example.com`;
    const user = await repository.save(
      repository.create({
        email,
        name: 'Shutdown Stream',
        isEmailVerified: true,
        password: null
      })
    );
    const { tokens } = await app
      .get(AuthService)
      .login(await app.get(UsersService).findOne(user.id, SYSTEM_ABILITY), {
        userAgent: 'shutdown-e2e',
        ipAddress: '203.0.113.10'
      });
    const streams = [
      await openEventStream(port, tokens.access_token),
      await openEventStream(port, tokens.access_token)
    ];

    // The stream checks the session only at the heartbeat of 30 s.
    await repository.delete({ email });

    const sseRef = app.get<SseConnectionsRef>(SSE_CONNECTIONS_REF);
    const openAtDestroy: number[] = [];
    const destroy = dataSource.destroy.bind(dataSource);

    expect(sseRef.getCount()).toBe(2);
    jest.spyOn(dataSource, 'destroy').mockImplementation(() => {
      openAtDestroy.push(sseRef.getCount());

      return destroy();
    });

    const closing = app.close();

    try {
      await eventually(() =>
        Promise.resolve(streams.every((stream) => stream.ended()) || null)
      );
    } finally {
      // A stream that did not end holds the close: the client drops it, so
      // the close ends and the assertions below report the failure.
      for (const stream of streams) stream.close();

      await closing;
    }

    expect(streams.map((stream) => stream.ended())).toEqual([true, true]);
    expect(openAtDestroy).toEqual([0]);
  }, 30000);
});

const runWithRedis = process.env['REDIS_URL'] ? describe : describe.skip;

runWithRedis('Redis notifications bus during the shutdown wait (e2e)', () => {
  it('delivers a push that a job sends in the shutdown wait', async () => {
    const url = process.env['REDIS_URL'] ?? '';
    const namespace = `shutdown-wait-${randomUUID()}`;
    const listener = new Redis(url);
    const received: string[] = [];

    listener.on('message', (_channel: string, raw: string) => {
      received.push(raw);
    });

    // Stands for a scheduled job that ends in the wait and pushes.
    @Injectable()
    class PushInShutdownWait implements BeforeApplicationShutdown {
      constructor(private readonly bus: NotificationsBus) {}

      async beforeApplicationShutdown(): Promise<void> {
        this.bus.publish({ event: { type: 'notification_created' } });
        await eventually(
          () => Promise.resolve(received.length > 0 || null),
          3000
        );
      }
    }

    try {
      await listener.subscribe(`${namespace}:push:${listener.options.db ?? 0}`);
      const moduleRef = await Test.createTestingModule({
        providers: [
          {
            provide: NotificationsBus,
            useFactory: () => new RedisNotificationsBus(url, namespace)
          },
          PushInShutdownWait
        ]
      }).compile();

      await moduleRef.init();
      await moduleRef.close();

      expect(received).toHaveLength(1);
    } finally {
      await listener.quit();
    }
  });
});
