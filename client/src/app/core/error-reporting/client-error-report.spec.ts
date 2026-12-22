import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import type { ClientErrorReport } from '@app/shared/types';
import {
  clientErrorReport,
  repeatKey,
  reportBatches
} from './client-error-report';

const ORIGIN = 'https://app.example.com';

function thrown(): Error {
  const error = new TypeError('boom');

  error.stack = [
    'TypeError: boom',
    `    at UserList.load (${ORIGIN}/main-4F2K7QXA.js?v=1:1:2045)`,
    '    at https://cdn.example.org/lib.js:3:4'
  ].join('\n');

  return error;
}

const context = {
  origin: ORIGIN,
  page: '/admin/users?q=ann',
  breadcrumbs: [],
  release: 'abc123',
  occurredAt: '2026-12-16T10:00:00.000Z',
  windowWidth: 1440,
  windowHeight: 900,
  language: 'ru-RU',
  online: true
};

function report(overrides: Partial<ClientErrorReport> = {}): ClientErrorReport {
  return { ...clientErrorReport(thrown(), context), ...overrides };
}

describe('clientErrorReport', () => {
  it('keeps the class, the message and the frames of an Error, with no query', () => {
    expect(clientErrorReport(thrown(), context)).toEqual({
      type: 'TypeError',
      message: 'boom',
      frames: [
        {
          function: 'UserList.load',
          file: `${ORIGIN}/main-4F2K7QXA.js`,
          line: 1,
          column: 2045,
          inApp: true
        },
        {
          function: null,
          file: 'https://cdn.example.org/lib.js',
          line: 3,
          column: 4,
          inApp: false
        }
      ],
      breadcrumbs: [],
      page: '/admin/users',
      release: 'abc123',
      occurredAt: '2026-12-16T10:00:00.000Z',
      windowWidth: 1440,
      windowHeight: 900,
      language: 'ru-RU',
      online: true
    });
  });

  it('reports a thrown value that is not an Error by its type', () => {
    expect(clientErrorReport({ code: 7 }, context)).toMatchObject({
      type: 'object',
      message: '{"code":7}',
      frames: []
    });
    expect(clientErrorReport('lost', context)).toMatchObject({
      type: 'string',
      message: 'lost'
    });
  });

  it('cuts the message to the limit of the route', () => {
    const long = new Error('x'.repeat(CLIENT_ERROR_LIMITS.message + 10));

    expect(clientErrorReport(long, context).message).toHaveLength(
      CLIENT_ERROR_LIMITS.message
    );
  });
});

describe('repeatKey', () => {
  it('is one key for one error site, and another for another message', () => {
    expect(repeatKey(report())).toBe(repeatKey(report()));
    expect(repeatKey(report({ message: 'other' }))).not.toBe(
      repeatKey(report())
    );
  });
});

describe('reportBatches', () => {
  it('splits the reports by the report limit of one request', () => {
    const reports = Array.from(
      { length: CLIENT_ERROR_LIMITS.reports + 1 },
      () => report()
    );

    expect(reportBatches(reports).map((batch) => batch.length)).toEqual([
      CLIENT_ERROR_LIMITS.reports,
      1
    ]);
  });

  it('keeps each body under the byte limit, and shrinks a report that is too large alone', () => {
    const big = report({ message: 'x'.repeat(CLIENT_ERROR_LIMITS.message) });
    const huge = report({
      frames: Array.from({ length: CLIENT_ERROR_LIMITS.frames }, () => ({
        function: 'f'.repeat(CLIENT_ERROR_LIMITS.text),
        file: 'g'.repeat(CLIENT_ERROR_LIMITS.text),
        line: 1,
        column: 1,
        inApp: true
      }))
    });
    const batches = reportBatches([...Array(18).fill(big), huge]);

    for (const batch of batches) {
      expect(
        new TextEncoder().encode(JSON.stringify({ reports: batch })).length
      ).toBeLessThanOrEqual(CLIENT_ERROR_LIMITS.bodyBytes);
    }

    expect(batches.flat()).toHaveLength(19);
    expect(batches.flat().at(-1)?.frames.length).toBeGreaterThan(0);
  });
});
