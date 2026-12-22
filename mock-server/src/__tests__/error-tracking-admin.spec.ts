// Parity with server/test/error-tracking-admin.e2e-spec.ts: the same access, the
// same order, the same filters, refusals and audit rows.

import type { Server } from 'http';
import {
  ERROR_ISSUE_DISTRIBUTION_EVENTS,
  ErrorKeys
} from '@app/shared/constants';
import type {
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueSummaryResponse
} from '@app/shared/types';
import { createApp } from '../app';
import { baseUrlOf, listenOnUnblockedPort } from '../utils/listen';
import { getState, resetState } from '../state';

const stamp = 'mock-issue';
const base = Date.parse('2026-12-01T10:00:00.000Z');
const seeded = [
  { level: 'error', status: 'unresolved', count: 2, minutes: 0, seen: 5 },
  { level: 'warning', status: 'unresolved', count: 10, minutes: 1, seen: 3 },
  { level: 'error', status: 'resolved', count: 9, minutes: 2, seen: 4 }
] as const;
const issueIds = seeded.map(() => crypto.randomUUID());
const eventIds = [0, 1, 2].map(() => crypto.randomUUID());
const unknownId = '00000000-0000-4000-8000-000000000000';

let server: Server;
let baseUrl: string;

function at(minutes: number): string {
  return new Date(base + minutes * 60_000).toISOString();
}

beforeAll(async () => {
  resetState();
  server = await listenOnUnblockedPort(createApp());
  baseUrl = baseUrlOf(server);
});

afterAll((done) => {
  server.close(done);
});

beforeEach(() => {
  resetState();
  const { errorIssues, errorEvents } = getState();

  for (const [index, issue] of seeded.entries()) {
    errorIssues.set(issueIds[index], {
      id: issueIds[index],
      fingerprint: 'a'.repeat(63) + String(index),
      source: 'server_http',
      level: issue.level,
      type: 'TypeError',
      message: `${stamp} issue ${index}`,
      culprit: `handler-${index}`,
      status: issue.status,
      eventCount: issue.count,
      createdAt: at(issue.minutes),
      lastSeen: at(issue.seen),
      firstRelease: '0.9.0',
      lastRelease: '1.0.0',
      regressedAt: index === 0 ? at(5) : null,
      regressedRelease: index === 0 ? '1.0.0' : null
    });
  }

  for (const [minutes, id] of eventIds.entries()) {
    errorEvents.set(id, {
      id,
      issueId: issueIds[0],
      createdAt: at(minutes),
      release: '1.0.0',
      requestId: `${stamp}-request-${minutes}`,
      userId: null,
      payload: { stack: `TypeError: ${minutes}` }
    });
  }
});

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

function get(token: string | null, path: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/admin/error-tracking${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {}
  });
}

function patch(token: string, id: string, body: object): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/admin/error-tracking/issues/${id}`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify(body)
  });
}

/** Every row of a list, one keyset page of two rows at a time. */
async function pages<T>(token: string, path: string): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  const join = path.includes('?') ? '&' : '?';

  do {
    const res = await get(
      token,
      `${path}${join}limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: T[];
      meta: { nextCursor: string | null };
    };

    rows.push(...body.data);
    ({ nextCursor: cursor } = body.meta);
  } while (cursor);

  return rows;
}

function issuePages(token: string, query: string) {
  return pages<ErrorIssueResponse>(token, `/issues?q=${stamp}&${query}`);
}

async function errorKeyOf(res: Response): Promise<string> {
  return ((await res.json()) as { errorKey: string }).errorKey;
}

describe('access', () => {
  it('refuses a caller with no session', async () => {
    expect((await get(null, '/issues')).status).toBe(401);
  });

  it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
    const res = await get(await tokenFor('user@example.com'), '/issues');

    expect(res.status).toBe(403);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS
    );
  });
});

describe('GET /issues', () => {
  it('lists the issues by their first event, newest first', async () => {
    const rows = await issuePages(await tokenFor('admin@example.com'), '');

    expect(rows.map(({ id }) => id)).toEqual([
      issueIds[2],
      issueIds[1],
      issueIds[0]
    ]);
  });

  it('sorts by the event count as a number', async () => {
    const rows = await issuePages(
      await tokenFor('admin@example.com'),
      'sortBy=eventCount'
    );

    expect(rows.map(({ eventCount }) => eventCount)).toEqual([10, 9, 2]);
  });

  it('sorts by the last event', async () => {
    const rows = await issuePages(
      await tokenFor('admin@example.com'),
      'sortBy=lastSeen&sortOrder=asc'
    );

    expect(rows.map(({ id }) => id)).toEqual([
      issueIds[1],
      issueIds[2],
      issueIds[0]
    ]);
  });

  it('filters by level and by status', async () => {
    const token = await tokenFor('admin@example.com');

    expect(
      (await issuePages(token, 'level=warning')).map(({ id }) => id)
    ).toEqual([issueIds[1]]);
    expect(
      (await issuePages(token, 'level=error&status=unresolved')).map(
        ({ id }) => id
      )
    ).toEqual([issueIds[0]]);
  });

  it('filters the issues that a new event reopened', async () => {
    const token = await tokenFor('admin@example.com');

    expect(
      (await issuePages(token, 'regressed=true')).map(({ id }) => id)
    ).toEqual([issueIds[0]]);
    expect(
      (await issuePages(token, 'regressed=false')).map(({ id }) => id)
    ).toEqual([issueIds[2], issueIds[1]]);
    expect((await get(token, '/issues?regressed=yes')).status).toBe(400);
  });

  it('lists only the issue that holds an event of the request id', async () => {
    const token = await tokenFor('admin@example.com');

    expect(
      (await issuePages(token, `requestId=${stamp}-request-1`)).map(
        ({ id }) => id
      )
    ).toEqual([issueIds[0]]);
    // The match is exact: a part of a request id finds nothing.
    expect(await issuePages(token, `requestId=${stamp}-request`)).toEqual([]);
    expect(
      await issuePages(token, `requestId=${stamp}-request-1&level=warning`)
    ).toEqual([]);
    expect(await issuePages(token, 'requestId=')).toHaveLength(seeded.length);
    expect(
      (await get(token, `/issues?requestId=${'x'.repeat(256)}`)).status
    ).toBe(400);
  });

  it('lists the issue of a browser event whose actions name the request id', async () => {
    const token = await tokenFor('admin@example.com');

    getState().errorEvents.set(unknownId, {
      id: unknownId,
      issueId: issueIds[2],
      createdAt: at(0),
      release: '1.0.0',
      requestId: null,
      userId: null,
      payload: {
        breadcrumbs: [
          { kind: 'click', message: 'button' },
          {
            kind: 'http',
            message: 'GET /api/v1/users',
            requestId: `${stamp}-action`
          }
        ]
      }
    });

    expect(
      (await issuePages(token, `requestId=${stamp}-action`)).map(({ id }) => id)
    ).toEqual([issueIds[2]]);
    expect(await issuePages(token, `requestId=${stamp}-act`)).toEqual([]);
  });

  it('refuses a level outside the error levels', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      '/issues?level=fatal'
    );

    expect(res.status).toBe(400);
  });
});

describe('GET /issues/:id', () => {
  it('answers the issue with its wire fields', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${issueIds[1]}`
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: issueIds[1],
      fingerprint: 'a'.repeat(63) + '1',
      source: 'server_http',
      level: 'warning',
      type: 'TypeError',
      message: `${stamp} issue 1`,
      culprit: 'handler-1',
      status: 'unresolved',
      eventCount: 10,
      createdAt: '2026-12-01T10:01:00.000Z',
      lastSeen: '2026-12-01T10:03:00.000Z',
      firstRelease: '0.9.0',
      lastRelease: '1.0.0',
      regressedAt: null,
      regressedRelease: null
    } satisfies ErrorIssueResponse);
  });

  it('answers errors.errorTracking.issueNotFound for an unknown id', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${unknownId}`
    );

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
    );
  });

  it('refuses an id that is not a UUID', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      '/issues/not-a-uuid'
    );

    expect(res.status).toBe(400);
  });
});

describe('GET /issues/:id/events', () => {
  it('lists the events of the issue newest first over keyset pages', async () => {
    const rows = await pages<ErrorEventResponse>(
      await tokenFor('admin@example.com'),
      `/issues/${issueIds[0]}/events`
    );

    expect(rows.map(({ id }) => id)).toEqual(eventIds.toReversed());
    expect(rows.at(-1)).toEqual({
      id: eventIds[0],
      issueId: issueIds[0],
      createdAt: '2026-12-01T10:00:00.000Z',
      release: '1.0.0',
      requestId: `${stamp}-request-0`,
      userId: null,
      payload: { stack: 'TypeError: 0' }
    } satisfies ErrorEventResponse);
  });

  it('selects events by their ids', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${issueIds[0]}/events?ids=${eventIds[0]},${eventIds[2]}`
    );

    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { data: ErrorEventResponse[] }).data.map(
        ({ id }) => id
      )
    ).toEqual([eventIds[2], eventIds[0]]);
  });

  it('refuses an id list with a value that is not a UUID', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${issueIds[0]}/events?ids=not-a-uuid`
    );

    expect(res.status).toBe(400);
  });

  it('lists no event of another issue', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${issueIds[1]}/events`
    );

    expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
  });

  it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${unknownId}/events`
    );

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
    );
  });
});

describe('GET /issues/:id/events/:eventId/neighbors', () => {
  // Two of the four events share their time, so the id orders them.
  const ids = [1, 2, 3, 4].map(() => crypto.randomUUID());
  const twins = [ids[1], ids[2]].toSorted();
  const ordered = [ids[0], ...twins, ids[3]];
  const [, id] = issueIds;

  beforeEach(() => {
    for (const [index, minutes] of [0, 1, 1, 2].entries()) {
      getState().errorEvents.set(ids[index], {
        id: ids[index],
        issueId: id,
        createdAt: at(minutes),
        release: null,
        requestId: null,
        userId: null,
        payload: {}
      });
    }
  });

  it('answers the older and the newer event, also for events of one time', async () => {
    const token = await tokenFor('admin@example.com');

    for (const [index, eventId] of ordered.entries()) {
      const res = await get(token, `/issues/${id}/events/${eventId}/neighbors`);

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        previousId: ordered[index - 1] ?? null,
        nextId: ordered[index + 1] ?? null
      } satisfies ErrorEventNeighborsResponse);
    }
  });

  it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
    const res = await get(
      await tokenFor('user@example.com'),
      `/issues/${id}/events/${ids[0]}/neighbors`
    );

    expect(res.status).toBe(403);
  });

  it('answers errors.errorTracking.eventNotFound for an event of another issue', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${id}/events/${eventIds[0]}/neighbors`
    );

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.EVENT_NOT_FOUND
    );
  });

  it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${unknownId}/events/${ids[0]}/neighbors`
    );

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
    );
  });

  it('refuses an event id that is not a UUID', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${id}/events/not-a-uuid/neighbors`
    );

    expect(res.status).toBe(400);
  });
});

describe('GET /issues/:id/summary', () => {
  const chrome =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const firefox =
    'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';
  const [, id] = issueIds;

  it('counts the newest events by release, browser and user', async () => {
    const { errorEvents } = getState();

    // The oldest event is past the window, so nothing of it is counted.
    for (let i = 0; i <= ERROR_ISSUE_DISTRIBUTION_EVENTS; i++) {
      const eventId = crypto.randomUUID();

      errorEvents.set(eventId, {
        id: eventId,
        issueId: id,
        createdAt: at(i),
        release: i === 0 ? 'too-old' : i <= 50 ? '1.0.0' : '2.0.0',
        requestId: null,
        userId: i <= 20 ? null : `user-${i % 2}`,
        payload:
          i <= 50
            ? { headers: { 'user-agent': firefox } }
            : i <= 60
              ? {}
              : { userAgent: chrome }
      });
    }

    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${id}/summary`
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      distribution: {
        eventCount: ERROR_ISSUE_DISTRIBUTION_EVENTS,
        userCount: 2,
        releases: [
          { value: '2.0.0', count: 150 },
          { value: '1.0.0', count: 50 }
        ],
        browsers: [
          { value: 'Chrome', count: 140 },
          { value: 'Firefox', count: 50 },
          { value: null, count: 10 }
        ]
      },
      history: []
    } satisfies ErrorIssueSummaryResponse);
  });

  it('lists the status changes, newest first', async () => {
    const token = await tokenFor('admin@example.com');

    await patch(token, id, { status: 'resolved' });
    await patch(token, id, { status: 'unresolved' });

    const res = await get(token, `/issues/${id}/summary`);

    expect(((await res.json()) as ErrorIssueSummaryResponse).history).toEqual(
      ['unresolved', 'resolved'].map((status) => ({
        at: expect.any(String),
        status,
        regression: false,
        actorEmail: 'admin@example.com',
        release: '1.0.0'
      }))
    );
  });

  it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
    const res = await get(
      await tokenFor('user@example.com'),
      `/issues/${id}/summary`
    );

    expect(res.status).toBe(403);
  });

  it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
    const res = await get(
      await tokenFor('admin@example.com'),
      `/issues/${unknownId}/summary`
    );

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
    );
  });
});

describe('PATCH /issues/:id', () => {
  function auditRowsOf(issueId: string) {
    return getState().auditLogs.filter(
      ({ action, targetId }) =>
        action === 'ERROR_ISSUE_STATUS_UPDATE' && targetId === issueId
    );
  }

  it('changes the status and writes one audit row; a repeat writes none', async () => {
    const token = await tokenFor('admin@example.com');
    const [, , id] = issueIds;

    const res = await patch(token, id, { status: 'ignored' });

    expect(res.status).toBe(200);
    expect(((await res.json()) as ErrorIssueResponse).status).toBe('ignored');
    expect((await patch(token, id, { status: 'ignored' })).status).toBe(200);
    expect(auditRowsOf(id)).toEqual([
      expect.objectContaining({
        actorEmail: 'admin@example.com',
        targetType: 'ErrorIssue',
        details: {
          status: 'ignored',
          previousStatus: 'resolved',
          release: '1.0.0',
          regression: false
        },
        requestId: res.headers.get('x-request-id'),
        ipAddress: expect.any(String)
      })
    ]);
    expect(getState().errorIssues.get(id)?.status).toBe('ignored');
  });

  it('refuses a status outside the issue statuses', async () => {
    const res = await patch(await tokenFor('admin@example.com'), issueIds[0], {
      status: 'closed'
    });

    expect(res.status).toBe(422);
  });

  it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
    const res = await patch(await tokenFor('admin@example.com'), unknownId, {
      status: 'resolved'
    });

    expect(res.status).toBe(404);
    expect(await errorKeyOf(res)).toBe(
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
    );
  });
});
