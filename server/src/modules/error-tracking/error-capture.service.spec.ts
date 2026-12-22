import path from 'node:path';
import { isolatedConfig } from '../../common/testing/isolated-config';
import {
  EXCEPTION_FILTER_LOG_CONTEXT,
  HTTP_LOG_CONTEXT
} from '../core/logged-error-sink';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type { ClientErrorReport } from '@app/shared/types';
import { MAX_USER_AGENT_LENGTH } from '@app/shared/utils/user-agent';
import {
  CLIENT_SAMPLE_EVERY,
  CLIENT_SAMPLE_FROM,
  ERROR_BUFFER_LIMIT,
  ERROR_FLUSH_THRESHOLD,
  EVENTS_PER_FINGERPRINT,
  ErrorCaptureService
} from './error-capture.service';
import type { CapturedError } from './error-tracking.types';
import { ClientSourceMapsService } from './client-source-maps.service';
import type { ErrorEvent } from './entities/error-event.entity';

const SOURCE_MAP_FIXTURES = path.join(
  __dirname,
  '../../../test/fixtures/client-source-maps'
);

function captured(message = 'boom'): CapturedError {
  return {
    source: 'server_http',
    level: 'error',
    type: 'Error',
    message,
    stack: `Error: ${message}\n    at Foo.bar (/app/server/dist/modules/foo.js:1:1)`,
    requestId: 'req-1',
    userId: null,
    context: { route: '/api/v1/foo' }
  };
}

describe('ErrorCaptureService', () => {
  let query: jest.Mock;
  let insert: jest.Mock<Promise<void>, [unknown, unknown[]]>;
  let transaction: jest.Mock;
  let auditLog: jest.Mock;
  let metrics: {
    recordErrorCaptured: jest.Mock;
    recordErrorsDropped: jest.Mock;
  };
  let service: ErrorCaptureService;

  beforeEach(() => {
    auditLog = jest.fn().mockResolvedValue(undefined);
    query = jest.fn().mockResolvedValue([{ id: 'issue-1', regressed: null }]);
    insert = jest
      .fn<Promise<void>, [unknown, unknown[]]>()
      .mockResolvedValue(undefined);
    transaction = jest.fn(
      (work: (manager: unknown) => Promise<void>): Promise<void> =>
        work({ query, insert })
    );
    metrics = {
      recordErrorCaptured: jest.fn(),
      recordErrorsDropped: jest.fn()
    };
    service = new ErrorCaptureService(
      // @ts-expect-error partial mock: the service calls only transaction
      { transaction },
      isolatedConfig({ APP_RELEASE: 'abc123' }),
      metrics,
      new ShutdownWaitService(),
      new ClientSourceMapsService(
        isolatedConfig({ CLIENT_SOURCE_MAPS_DIR: SOURCE_MAP_FIXTURES })
      ),
      { log: auditLog }
    );
  });

  it('writes an audit row in the transaction when an event reopens an issue', async () => {
    query.mockResolvedValue([{ id: 'issue-1', regressed: true }]);
    service.capture(captured());
    await service.flush();

    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith(
      {
        action: AuditAction.ERROR_ISSUE_STATUS_UPDATE,
        targetId: 'issue-1',
        targetType: 'ErrorIssue',
        details: {
          status: 'unresolved',
          previousStatus: 'resolved',
          release: 'abc123',
          regression: true
        }
      },
      expect.objectContaining({ query })
    );
  });

  it('writes no audit row for a new issue or an open one', async () => {
    query
      .mockResolvedValueOnce([{ id: 'issue-1', regressed: null }])
      .mockResolvedValueOnce([{ id: 'issue-2', regressed: false }]);
    service.capture(captured('one'));
    service.capture(captured('two'));
    await service.flush();

    expect(query).toHaveBeenCalledTimes(2);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty buffer', async () => {
    await service.flush();

    expect(transaction).not.toHaveBeenCalled();
  });

  it('upserts one issue per fingerprint and counts every event', async () => {
    service.capture(captured('Row 1 missing'));
    service.capture(captured('Row 2 missing'));
    service.capture(captured('another'));
    await service.flush();

    expect(query).toHaveBeenCalledTimes(2);

    const [[, first]] = query.mock.calls as [[string, unknown[]]];

    expect(first[6]).toBe(2);
    expect(first[9]).toBe('abc123');
    expect(insert.mock.calls[0][1]).toHaveLength(3);
    expect(metrics.recordErrorCaptured).toHaveBeenCalledTimes(3);
  });

  it('upserts the issues in the order of their fingerprints', async () => {
    for (const message of ['first', 'second', 'third', 'fourth']) {
      service.capture(captured(message));
    }

    await service.flush();

    const fingerprints = (query.mock.calls as [[string, unknown[]]]).map(
      ([, [fingerprint]]) => String(fingerprint)
    );

    expect(fingerprints).toHaveLength(4);
    expect(fingerprints).toEqual(fingerprints.toSorted());
  });

  it('stores at most the cap of events of one fingerprint in a flush', async () => {
    for (let i = 0; i < EVENTS_PER_FINGERPRINT + 5; i++) {
      service.capture(captured());
    }

    await service.flush();

    const [[, params]] = query.mock.calls as [[string, unknown[]]];

    expect(params[6]).toBe(EVENTS_PER_FINGERPRINT + 5);
    expect(insert.mock.calls[0][1]).toHaveLength(EVENTS_PER_FINGERPRINT);
  });

  it('groups the errors of two users whose emails differ', async () => {
    service.capture(captured('no user ann@example.com'));
    service.capture(captured('no user bob@example.org'));
    await service.flush();

    expect(query).toHaveBeenCalledTimes(1);
  });

  it('keeps a stored text well formed when the cut splits a surrogate pair', async () => {
    service.capture(captured(`${'a'.repeat(1999)}\u{1F600}`));
    await service.flush();

    const [[, [event]]] = insert.mock.calls as [[unknown, [ErrorEvent]]];
    const { message } = event.payload as { message: string };

    expect(message).toHaveLength(2000);
    expect(message.isWellFormed()).toBe(true);
  });

  it('masks an email in the message and the stack', async () => {
    service.capture(captured('no user ann@example.com'));
    await service.flush();

    const [[, events]] = insert.mock.calls as [[unknown, unknown[]]];

    expect(JSON.stringify(events)).not.toContain('ann@example.com');
  });

  it('holds one write at a time and drops past the buffer limit', () => {
    transaction.mockReturnValue(new Promise(() => undefined));

    // The first threshold takes its batch into a write that never ends.
    for (let i = 0; i < ERROR_FLUSH_THRESHOLD + ERROR_BUFFER_LIMIT; i++) {
      service.capture(captured());
    }

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(metrics.recordErrorsDropped).not.toHaveBeenCalled();

    service.capture(captured());

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(metrics.recordErrorsDropped).toHaveBeenCalledWith('buffer_full', 1);
  });

  describe('captureClient', () => {
    function report(overrides: Partial<ClientErrorReport> = {}) {
      return {
        type: 'TypeError',
        message: 'Cannot read properties of undefined (reading 7)',
        frames: [
          {
            function: 'load',
            file: 'https://app.example.com/main-4F2K7QXA.js?v=1',
            line: 1,
            column: 20,
            inApp: true
          }
        ],
        breadcrumbs: [
          {
            kind: 'http' as const,
            at: '2026-12-16T10:00:00.000Z',
            message: 'GET /api/v1/users?token=secret',
            status: 500,
            requestId: 'req-9'
          }
        ],
        page: '/admin/users?q=ann@example.com',
        release: 'client-1',
        occurredAt: '2026-12-16T10:00:01.000Z',
        windowWidth: 1440,
        windowHeight: 900,
        language: 'ru-RU',
        online: true,
        ...overrides
      };
    }

    const anonymous = { userId: null, userAgent: undefined };

    it('masks an email address that the length limit of the browser cuts', async () => {
      const start = 'B/1.0 '.padEnd(MAX_USER_AGENT_LENGTH - 15, 'x ');

      await service.captureClient([report()], {
        userId: null,
        userAgent: `${start} ann.smith@example.com`
      });
      await service.flush();

      const [[, [event]]] = insert.mock.calls as [[unknown, ErrorEvent[]]];
      const { userAgent } = event.payload as { userAgent: string };

      expect(userAgent).not.toContain('ann.smith');
      expect(userAgent).toHaveLength(MAX_USER_AGENT_LENGTH);
    });

    it('stores a client issue with the release, the user, the browser and the frames of the report', async () => {
      await service.captureClient([report()], {
        userId: 'user-1',
        userAgent: 'TestBrowser/1.0 (+bot; ann@example.com)'
      });
      await service.flush();

      const [[, issue]] = query.mock.calls as [[string, unknown[]]];
      const [[, [event]]] = insert.mock.calls as [[unknown, ErrorEvent[]]];

      expect(issue.slice(1, 6)).toEqual([
        'client',
        'error',
        'TypeError',
        'Cannot read properties of undefined (reading 7)',
        'load (/main.js)'
      ]);
      expect(issue[9]).toBe('client-1');
      expect(event).toMatchObject({ release: 'client-1', userId: 'user-1' });
      expect(event.payload).toMatchObject({
        page: '/admin/users',
        frames: [{ file: 'https://app.example.com/main-4F2K7QXA.js' }],
        breadcrumbs: [{ message: 'GET /api/v1/users', requestId: 'req-9' }],
        occurredAt: '2026-12-16T10:00:01.000Z',
        windowWidth: 1440,
        windowHeight: 900,
        language: 'ru-RU',
        online: true,
        userAgent: 'TestBrowser/1.0 (+bot; a***n@example.com)'
      });
    });

    it('groups two builds of one error, and splits two errors', async () => {
      const build = (file: string) =>
        report({
          message: 'Cannot read properties of undefined (reading 8)',
          frames: [{ ...report().frames[0], file }]
        });

      await service.captureClient(
        [
          report(),
          build('/main-ZZZZ9999.js'),
          build('https://app.example.com/main--A6Ui_hg.js')
        ],
        anonymous
      );
      await service.captureClient([report({ message: 'other' })], anonymous);
      await service.flush();

      expect(query).toHaveBeenCalledTimes(2);
    });

    it('maps the frames before the grouping, so other minified names give one issue', async () => {
      // `chunk-Pr0beM4p.js` of the fixture maps: the throw at column 65, the
      // call at column 31.
      const minified = (names: [string, string]) =>
        report({
          frames: names.map((name, index) => ({
            function: name,
            file: '/nexus/chunk-Pr0beM4p.js',
            line: 1,
            column: index === 0 ? 65 : 31,
            inApp: true
          }))
        });

      await service.captureClient(
        [minified(['a', 'i.loadProfile']), minified(['b', 'k.loadProfile'])],
        anonymous
      );
      await service.flush();

      const [[, issue]] = query.mock.calls as [[string, unknown[]]];
      const [[, [event]]] = insert.mock.calls as [[unknown, ErrorEvent[]]];

      expect(query).toHaveBeenCalledTimes(1);
      expect(issue[5]).toBe('fail (src/app/probe/probe.service.ts)');
      expect(event.payload).toMatchObject({
        frames: [
          {
            function: 'fail',
            file: 'src/app/probe/probe.service.ts',
            line: 8,
            source: { firstLine: 6 }
          },
          { function: 'loadProfile', line: 3 }
        ]
      });
    });

    it('keeps one report in CLIENT_SAMPLE_EVERY from half of the buffer limit', async () => {
      transaction.mockReturnValue(new Promise(() => undefined));

      for (let i = 0; i < ERROR_FLUSH_THRESHOLD + CLIENT_SAMPLE_FROM; i++) {
        service.capture(captured());
      }

      metrics.recordErrorCaptured.mockClear();
      await service.captureClient(
        Array.from({ length: CLIENT_SAMPLE_EVERY * 2 }, () => report()),
        anonymous
      );

      // Each report counts as captured, the sampled ones too.
      expect(metrics.recordErrorCaptured).toHaveBeenCalledTimes(
        CLIENT_SAMPLE_EVERY * 2
      );
      expect(metrics.recordErrorsDropped).toHaveBeenCalledTimes(
        (CLIENT_SAMPLE_EVERY - 1) * 2
      );
      expect(metrics.recordErrorsDropped).toHaveBeenCalledWith('sampled', 1);
    });
  });

  it('drains the events captured while a write runs', async () => {
    let finishFirst: () => void = () => undefined;

    transaction.mockImplementationOnce(
      (work: (manager: unknown) => Promise<void>) =>
        new Promise<void>((resolve) => {
          finishFirst = () => void work({ query, insert }).then(resolve);
        })
    );
    service.capture(captured('first'));
    void service.flush();
    service.capture(captured('fatal'));

    const drained = service.drain();

    finishFirst();
    await drained;

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(insert).toHaveBeenCalledTimes(2);
  });

  it('drops and counts a batch whose write fails, and does not throw', async () => {
    transaction.mockRejectedValue(new Error('database down'));
    service.capture(captured());
    service.capture(captured());

    await expect(service.flush()).resolves.toBeUndefined();
    expect(metrics.recordErrorsDropped).toHaveBeenCalledWith('flush_failed', 2);
  });

  it('never throws to the caller', () => {
    metrics.recordErrorCaptured.mockImplementation(() => {
      throw new Error('metrics down');
    });

    expect(() => service.capture(captured())).not.toThrow();
  });

  describe('captureLogged', () => {
    const request = {
      method: 'GET',
      originalUrl: '/api/v1/foo',
      headers: {}
    };

    async function storedEvents(): Promise<ErrorEvent[]> {
      await service.flush();

      return insert.mock.calls.flatMap(([, events]) => events as ErrorEvent[]);
    }

    it('captures the Error of a log line as a background error', async () => {
      service.captureLogged({
        error: new TypeError('listener failed'),
        message: 'Handler failed',
        context: 'SomeListener'
      });

      const [event] = await storedEvents();
      const [[, params]] = query.mock.calls as [[string, unknown[]]];

      expect(params.slice(1, 5)).toEqual([
        'server_background',
        'error',
        'TypeError',
        'listener failed'
      ]);
      expect(event.payload).toMatchObject({
        logger: 'SomeListener',
        logMessage: 'Handler failed'
      });
    });

    it('masks an email in the message of the log line', async () => {
      service.captureLogged({
        error: new Error('rejected'),
        message: 'Mail to ann@example.com failed',
        context: 'MailProcessor'
      });

      const [event] = await storedEvents();

      expect(JSON.stringify(event.payload)).not.toContain('ann@example.com');
    });

    it.each([
      ['with a message', new TypeError('listener failed')],
      ['with no message', new TypeError()]
    ])(
      'reads the class from the stack of an Error built from a stack string, %s',
      async (_label, thrown) => {
        const wrapper = new Error(thrown.message);

        wrapper.stack = thrown.stack;
        service.captureLogged({
          error: wrapper,
          message: thrown.message,
          context: 'EventSubscribersLoader'
        });
        await storedEvents();

        const [[, params]] = query.mock.calls as [[string, unknown[]]];

        expect(params[3]).toBe('TypeError');
      }
    );

    it('skips the log lines of the capture service itself', async () => {
      service.captureLogged({
        error: new Error('database down'),
        message: 'Error tracking flush failed',
        context: ErrorCaptureService.name
      });

      expect(await storedEvents()).toHaveLength(0);
    });

    it('captures an error line with no Error as one issue with no stack', async () => {
      for (const id of [41, 42]) {
        service.captureLogged({
          error: null,
          message: `Invoice ${id} settled onto no pending invoice`,
          context: 'BillingEventReducer'
        });
      }

      const events = await storedEvents();
      const [[, params]] = query.mock.calls as [[string, unknown[]]];

      expect(query).toHaveBeenCalledTimes(1);
      expect(params.slice(1, 5)).toEqual([
        'server_background',
        'error',
        'BillingEventReducer',
        'Invoice 42 settled onto no pending invoice'
      ]);
      expect(events).toHaveLength(2);
      expect(events[0].payload).toMatchObject({
        stack: null,
        logger: 'BillingEventReducer'
      });
    });

    it('groups the lines with no Error that differ only by a provider id', async () => {
      for (const id of ['evt_01h9bx4kv2vbqa', 'evt_01j3kq8mv5xy7r']) {
        service.captureLogged({
          error: null,
          message: `Cannot replay webhook (paddle ${id}): no stored payload`,
          context: 'WebhookReconciliation'
        });
      }

      await storedEvents();

      expect(query).toHaveBeenCalledTimes(1);
    });

    it('keeps two lines with no Error of two loggers apart', async () => {
      for (const context of ['RenewalService', 'WebhookReconciliation']) {
        service.captureLogged({ error: null, message: 'Failed', context });
      }

      await storedEvents();

      expect(query).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['the request log', HTTP_LOG_CONTEXT],
      ['the exception filter', EXCEPTION_FILTER_LOG_CONTEXT],
      ['the capture service', ErrorCaptureService.name]
    ])('skips a line with no Error of %s', async (_label, context) => {
      service.captureLogged({ error: null, message: 'GET /x 500', context });

      expect(await storedEvents()).toHaveLength(0);
    });

    it('captures one Error once, however often it is logged', async () => {
      const error = new Error('retry failed');

      service.captureLogged({ error, message: 'first', context: 'Job' });
      service.captureLogged({ error, message: 'second', context: 'Job' });

      expect(await storedEvents()).toHaveLength(1);
    });

    it('skips a logged Error that a filter captured first', async () => {
      const error = new Error('route failed');

      // @ts-expect-error partial mock: the capture reads these fields only
      service.captureHttp(request, {
        fault: true,
        status: 500,
        message: 'route failed',
        error
      });
      service.captureLogged({ error, message: 'GET 500', context: 'Filter' });

      expect(await storedEvents()).toHaveLength(1);
    });

    it('counts each request that fails with one shared Error', async () => {
      const shared = new Error('database down');

      for (const _ of [1, 2]) {
        // @ts-expect-error partial mock: the capture reads these fields only
        service.captureHttp(request, {
          fault: true,
          status: 500,
          message: 'database down',
          error: shared
        });
      }

      expect(await storedEvents()).toHaveLength(2);
    });

    it('gives one event when code logs an Error, throws it, and the filter logs it', async () => {
      const error = new Error('logged, thrown, logged');

      service.captureLogged({ error, message: 'Failed', context: 'Service' });
      // @ts-expect-error partial mock: the capture reads these fields only
      service.captureHttp(request, {
        fault: true,
        status: 500,
        message: 'logged, thrown, logged',
        error
      });
      service.captureLogged({ error, message: 'GET 500', context: 'Filter' });

      expect(await storedEvents()).toHaveLength(1);
    });

    it('skips a request failure whose Error a log line captured first', async () => {
      const error = new Error('logged, then thrown');

      service.captureLogged({ error, message: 'Failed', context: 'Service' });
      // @ts-expect-error partial mock: the capture reads these fields only
      service.captureHttp(request, {
        fault: true,
        status: 500,
        message: 'logged, then thrown',
        error
      });

      expect(await storedEvents()).toHaveLength(1);
    });
  });
});
