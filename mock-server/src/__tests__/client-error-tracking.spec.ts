// Parity with server/test/error-tracking-client.e2e-spec.ts. The messages are the
// answers of the real server to the same bodies.

import type { Server } from 'http';
import {
  CLIENT_ERROR_LIMITS,
  CLIENT_ERROR_REPORT_PATH
} from '@app/shared/constants';
import type { ClientErrorReport } from '@app/shared/types';
import { createApp } from '../app';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import { getState, resetState } from '../state';

let server: Server;
let baseUrl: string;

const browserFields = {
  occurredAt: '2026-12-16T10:00:01.000Z',
  windowWidth: 1440,
  windowHeight: 900,
  language: 'ru-RU',
  online: false
};

const valid = {
  type: 'T',
  message: 'm',
  frames: [],
  breadcrumbs: [],
  page: '/',
  release: 'r',
  ...browserFields
};

function report(message: string): ClientErrorReport {
  return {
    type: 'TypeError',
    message,
    frames: [
      {
        function: 'load',
        file: '/main-4F2K7QXA.js?v=1',
        line: 1,
        column: 20,
        inApp: true
      }
    ],
    breadcrumbs: [
      {
        kind: 'http',
        at: '2026-12-16T10:00:00.000Z',
        message: 'GET /api/v1/users?token=secret',
        status: 200,
        requestId: 'req-1'
      }
    ],
    page: '/admin/users?q=ann@example.com',
    release: 'client-release',
    ...browserFields
  };
}

beforeAll(async () => {
  server = await listenOnUnblockedPort(createApp());
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
  // Each test reads the whole store, so it starts with no seeded issue.
  getState().errorIssues.clear();
  getState().errorEvents.clear();
});

function post(body: unknown, token?: string): Promise<Response> {
  return fetch(`${baseUrl}${CLIENT_ERROR_REPORT_PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'TestBrowser/1.0 (ann@example.com)',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(body)
  });
}

async function tokenFor(email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'Password1' })
  });
  const { tokens } = (await res.json()) as {
    tokens: { access_token: string };
  };

  return tokens.access_token;
}

describe('POST /api/v1/error-tracking/client', () => {
  it('keeps the release of the first event of an issue', async () => {
    const inRelease = (release: string): ClientErrorReport => ({
      ...report('first release failure'),
      release
    });

    await post({ reports: [inRelease('rel-a'), inRelease('rel-b')] });

    expect([...getState().errorIssues.values()]).toMatchObject([
      { firstRelease: 'rel-a', lastRelease: 'rel-b' }
    ]);
  });

  it('keeps the release of the event that reopened a resolved issue', async () => {
    const inRelease = (release: string): ClientErrorReport => ({
      ...report('regressed failure'),
      release
    });

    await post({ reports: [inRelease('rel-a')] });
    const [issue] = [...getState().errorIssues.values()];

    issue.status = 'resolved';
    await post({ reports: [inRelease('rel-b'), inRelease('rel-c')] });
    await post({ reports: [inRelease('rel-d')] });

    expect(getState().errorIssues.get(issue.id)).toMatchObject({
      status: 'unresolved',
      lastRelease: 'rel-d',
      regressedRelease: 'rel-b'
    });
    // The new issue and the event of the open issue write no row.
    expect(getState().auditLogs).toEqual([
      expect.objectContaining({
        action: 'ERROR_ISSUE_STATUS_UPDATE',
        actorId: null,
        actorEmail: null,
        targetId: issue.id,
        targetType: 'ErrorIssue',
        details: {
          status: 'unresolved',
          previousStatus: 'resolved',
          release: 'rel-b',
          regression: true
        }
      })
    ]);
  });

  it('stores the report of a browser with no session as a client issue', async () => {
    const res = await post({ reports: [report('anonymous failure')] });

    expect(res.status).toBe(204);

    const [issue] = [...getState().errorIssues.values()];
    const [event] = [...getState().errorEvents.values()];

    expect(issue).toMatchObject({
      source: 'client',
      level: 'error',
      type: 'TypeError',
      message: 'anonymous failure',
      culprit: 'load (/main.js)',
      lastRelease: 'client-release',
      eventCount: 1
    });
    expect(event).toMatchObject({
      issueId: issue.id,
      userId: null,
      release: 'client-release',
      payload: {
        page: '/admin/users',
        frames: [{ file: '/main-4F2K7QXA.js', inApp: true }],
        breadcrumbs: [{ message: 'GET /api/v1/users', requestId: 'req-1' }],
        ...browserFields,
        userAgent: 'TestBrowser/1.0 (a***n@example.com)'
      }
    });
  });

  it('groups a repeat into one issue, and takes the user from the token', async () => {
    const token = await tokenFor('user@example.com');

    await post({ reports: [report('repeat failure')] });
    await post({ reports: [report('repeat failure')] }, token);

    const issues = [...getState().errorIssues.values()];
    const events = [...getState().errorEvents.values()];

    expect(issues).toHaveLength(1);
    expect(issues[0].eventCount).toBe(2);
    expect(events.map(({ userId }) => userId === null)).toEqual([true, false]);
  });

  it('cuts the culprit to the text limit, as the server stores it', async () => {
    const long = report('long culprit');

    long.frames = [
      {
        ...long.frames[0],
        function: 'f'.repeat(CLIENT_ERROR_LIMITS.text),
        file: `/${'g'.repeat(CLIENT_ERROR_LIMITS.text - 1)}`
      }
    ];

    expect((await post({ reports: [long] })).status).toBe(204);

    const [issue] = [...getState().errorIssues.values()];

    expect(issue.culprit).toHaveLength(CLIENT_ERROR_LIMITS.text);
  });

  it('exposes X-Request-Id to an allowed origin, as the server does', async () => {
    const res = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: 'http://localhost:4200' }
    });

    expect(res.headers.get('access-control-expose-headers')).toBe(
      'X-Request-Id'
    );
  });

  it('refuses a body over the limit of the route', async () => {
    const big = { ...report('big'), message: 'x'.repeat(2000) };
    const res = await post({ reports: Array.from({ length: 18 }, () => big) });

    expect(
      JSON.stringify({ reports: Array(18).fill(big) }).length
    ).toBeGreaterThan(CLIENT_ERROR_LIMITS.bodyBytes);
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      message: 'request entity too large'
    });
  });

  it.each([
    [
      {},
      'reports must contain no more than 20 elements. reports should not be empty. reports must be an array'
    ],
    [{ reports: [] }, 'reports should not be empty'],
    [
      { reports: 'x' },
      'reports must contain no more than 20 elements. reports should not be empty. reports must be an array. each value in nested property reports must be either object or array'
    ],
    [
      { reports: [{}] },
      'reports.0.type must be shorter than or equal to 200 characters. reports.0.type must be a string. reports.0.message must be shorter than or equal to 2000 characters. reports.0.message must be a string. reports.0.frames must contain no more than 50 elements. reports.0.frames must be an array. reports.0.breadcrumbs must contain no more than 30 elements. reports.0.breadcrumbs must be an array. reports.0.page must be shorter than or equal to 500 characters. reports.0.page must be a string. reports.0.release must be shorter than or equal to 64 characters. reports.0.release must be a string. reports.0.occurredAt must be a valid ISO 8601 date string. reports.0.windowWidth must not be greater than 100000. reports.0.windowWidth must not be less than 0. reports.0.windowWidth must be an integer number. reports.0.windowHeight must not be greater than 100000. reports.0.windowHeight must not be less than 0. reports.0.windowHeight must be an integer number. reports.0.language must be shorter than or equal to 35 characters. reports.0.language must be a string. reports.0.online must be a boolean value'
    ],
    [
      {
        reports: [
          {
            type: 1,
            message: 'm',
            frames: [
              {
                function: null,
                file: 3,
                line: -1,
                column: 'a',
                inApp: 'y',
                extra: 1
              }
            ],
            breadcrumbs: [
              {
                kind: 'bad',
                at: 'nope',
                message: 'x',
                status: 700,
                requestId: 5
              }
            ],
            page: '/',
            release: 'r',
            occurredAt: 'nope',
            windowWidth: -1,
            windowHeight: 1.5,
            language: 'x'.repeat(36),
            online: 'yes',
            userId: 'u'
          }
        ]
      },
      'reports.0.property userId should not exist. reports.0.type must be shorter than or equal to 200 characters. reports.0.type must be a string. reports.0.frames.0.property extra should not exist. reports.0.frames.0.file must be shorter than or equal to 500 characters. reports.0.frames.0.file must be a string. reports.0.frames.0.line must not be less than 0. reports.0.frames.0.column must not be greater than 10000000. reports.0.frames.0.column must not be less than 0. reports.0.frames.0.column must be an integer number. reports.0.frames.0.inApp must be a boolean value. reports.0.breadcrumbs.0.kind must be one of the following values: navigation, http, click. reports.0.breadcrumbs.0.at must be a valid ISO 8601 date string. reports.0.breadcrumbs.0.status must not be greater than 599. reports.0.breadcrumbs.0.requestId must be shorter than or equal to 100 characters. reports.0.breadcrumbs.0.requestId must be a string. reports.0.occurredAt must be a valid ISO 8601 date string. reports.0.windowWidth must not be less than 0. reports.0.windowHeight must be an integer number. reports.0.language must be shorter than or equal to 35 characters. reports.0.online must be a boolean value'
    ],
    [
      { reports: [{ ...valid, frames: 'x', breadcrumbs: [1] }], other: 1 },
      'property other should not exist. reports.0.frames must contain no more than 50 elements. reports.0.frames must be an array. reports.0.each value in nested property frames must be either object or array. reports.0.breadcrumbs.each value in nested property breadcrumbs must be either object or array'
    ],
    [
      {
        reports: [{ ...valid, breadcrumbs: [{ kind: 'http', message: 'a' }] }]
      },
      'reports.0.breadcrumbs.0.at must be a valid ISO 8601 date string'
    ],
    [
      { reports: Array.from({ length: 21 }, () => valid) },
      'reports must contain no more than 20 elements'
    ]
  ])('refuses %j as the server does', async (body, message) => {
    const res = await post(body);

    expect(res.status).toBe(422);
    expect(((await res.json()) as { message: string }).message).toBe(message);
    expect(getState().errorIssues.size).toBe(0);
  });
});
