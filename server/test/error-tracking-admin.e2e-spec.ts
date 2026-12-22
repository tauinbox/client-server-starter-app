import { INestApplication } from '@nestjs/common';
import { configureRouting } from '../src/openapi';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { Server } from 'http';
import { randomBytes } from 'crypto';
import { DataSource, In, Like } from 'typeorm';
import { settingsDataSourceOf } from './settings-data-source';
import {
  ERROR_ISSUE_DISTRIBUTION_EVENTS,
  ErrorKeys
} from '@app/shared/constants';
import type {
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueStatusDetails,
  ErrorIssueSummaryResponse
} from '@app/shared/types';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { User } from '../src/modules/users/entities/user.entity';
import { Role } from '../src/modules/auth/entities/role.entity';
import { Permission } from '../src/modules/auth/entities/permission.entity';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { ErrorIssue } from '../src/modules/error-tracking/entities/error-issue.entity';
import { ErrorEvent } from '../src/modules/error-tracking/entities/error-event.entity';
import { withPrivateThrottlerStorage } from './private-throttler';

// Each list call searches for the stamp in the seeded messages, so the issues
// that other suites capture do not reach the assertions.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Error tracking admin API (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let settingsDataSource: DataSource;
  const stamp = `el${Date.now()}`;
  const password = 'Lantern-Orchard-47';
  const superEmail = `${stamp}-super@example.com`;
  const readerEmail = `${stamp}-reader@example.com`;
  const plainEmail = `${stamp}-plain@example.com`;
  const readerRoleName = `${stamp}-reader`;
  const base = Date.parse('2026-12-01T10:00:00.000Z');
  // The counts sort in another order as text, so a count read as a string
  // fails the sort case.
  const seeded = [
    { level: 'error', status: 'unresolved', count: 2, minutes: 0, seen: 5 },
    { level: 'warning', status: 'unresolved', count: 10, minutes: 1, seen: 3 },
    { level: 'error', status: 'resolved', count: 9, minutes: 2, seen: 4 }
  ] as const;
  const issueIds: string[] = [];
  const eventIds: string[] = [];

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    const expressApp = moduleRef.createNestApplication<NestExpressApplication>(
      HTTP_BODY_APP_OPTIONS
    );

    applyBodyParsers(expressApp);
    app = expressApp;
    app.useGlobalPipes(new ApiValidationPipe());
    configureRouting(app);
    await app.init();

    dataSource = app.get(DataSource);
    settingsDataSource = settingsDataSourceOf(app);

    for (const email of [superEmail, readerEmail, plainEmail]) {
      await request(http())
        .post('/api/v1/auth/register')
        .send({
          email,
          password,
          name: 'Error Tracking',
          residenceCountry: 'DE'
        })
        .expect(201);
    }

    const roleService = app.get(RoleService);
    const superRole = await settingsDataSource
      .getRepository(Role)
      .findOneByOrFail({ isSuper: true });

    await roleService.assignRoleToUser(await userId(superEmail), superRole.id, {
      ability: SYSTEM_ABILITY
    });

    const searchErrorTracking = (
      await settingsDataSource.getRepository(Permission).find()
    ).find(
      ({ action, resource }) =>
        action.name === 'search' && resource.subject === 'ErrorTracking'
    );

    if (!searchErrorTracking)
      throw new Error('Permission search:ErrorTracking missing');

    const reader = await roleService.create(
      { name: readerRoleName },
      { ability: SYSTEM_ABILITY }
    );

    await roleService.setPermissionsForRole(
      reader.id,
      [{ permissionId: searchErrorTracking.id, conditions: null }],
      { ability: SYSTEM_ABILITY }
    );
    await roleService.assignRoleToUser(await userId(readerEmail), reader.id, {
      ability: SYSTEM_ABILITY
    });

    for (const [index, issue] of seeded.entries()) {
      const { id } = await dataSource.getRepository(ErrorIssue).save({
        fingerprint: randomBytes(32).toString('hex'),
        source: 'server_http',
        level: issue.level,
        type: 'TypeError',
        message: `${stamp} issue ${index}`,
        culprit: `handler-${index}`,
        status: issue.status,
        eventCount: issue.count,
        createdAt: new Date(base + issue.minutes * 60_000),
        lastSeen: new Date(base + issue.seen * 60_000),
        firstRelease: '0.9.0',
        lastRelease: '1.0.0',
        regressedAt: index === 0 ? new Date(base + 5 * 60_000) : null
      });

      issueIds.push(id);
    }

    for (const minutes of [0, 1, 2]) {
      const { id } = await dataSource.getRepository(ErrorEvent).save({
        issueId: issueIds[0],
        createdAt: new Date(base + minutes * 60_000),
        release: '1.0.0',
        requestId: `${stamp}-request-${minutes}`,
        userId: null,
        payload: { stack: `TypeError: ${minutes}` }
      });

      eventIds.push(id);
    }
  }, 60000);

  afterAll(async () => {
    if (issueIds.length > 0) {
      await dataSource
        ?.getRepository(AuditLog)
        .delete({ targetId: In(issueIds) });
    }

    await dataSource
      ?.getRepository(ErrorIssue)
      .delete({ message: Like(`${stamp}%`) });
    await dataSource
      ?.getRepository(User)
      .delete({ email: In([superEmail, readerEmail, plainEmail]) });
    await settingsDataSource
      ?.getRepository(Role)
      .delete({ name: readerRoleName });
    await app?.close();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  async function userId(email: string): Promise<string> {
    const found = await dataSource
      .getRepository(User)
      .findOneOrFail({ where: { email } });

    return found.id;
  }

  // Minted through AuthService.login: the login route allows fewer requests a
  // minute than this suite needs.
  async function tokenFor(email: string): Promise<string> {
    const user = await app
      .get(UsersService)
      .findOne(await userId(email), SYSTEM_ABILITY);
    const { tokens } = await app.get(AuthService).login(user, {
      userAgent: 'error-tracking-e2e',
      ipAddress: null
    });

    return tokens.access_token;
  }

  function get(token: string, path: string, query = '') {
    return request(http())
      .get(`/api/v1/admin/error-tracking${path}`)
      .query(query)
      .auth(token, { type: 'bearer' });
  }

  function patch(token: string, id: string, body: object) {
    return request(http())
      .patch(`/api/v1/admin/error-tracking/issues/${id}`)
      .send(body)
      .auth(token, { type: 'bearer' });
  }

  /** Every row of a list, one keyset page of two rows at a time. */
  async function pages<T>(
    token: string,
    { path, query }: { path: string; query: string }
  ): Promise<T[]> {
    const rows: T[] = [];
    let cursor: string | null = null;

    do {
      const res = await get(
        token,
        path,
        `${query}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      ).expect(200);
      const body = res.body as {
        data: T[];
        meta: { nextCursor: string | null };
      };

      rows.push(...body.data);
      ({ nextCursor: cursor } = body.meta);
    } while (cursor);

    return rows;
  }

  function issuePages(token: string, query: string) {
    return pages<ErrorIssueResponse>(token, {
      path: '/issues',
      query: `q=${stamp}&${query}`
    });
  }

  async function auditRowsOf(issueId: string): Promise<AuditLog[]> {
    return dataSource.getRepository(AuditLog).findBy({
      targetId: issueId,
      action: AuditAction.ERROR_ISSUE_STATUS_UPDATE
    });
  }

  describe('access', () => {
    it('refuses a caller with no session', async () => {
      await request(http())
        .get('/api/v1/admin/error-tracking/issues')
        .expect(401);
    });

    it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
      const res = await get(await tokenFor(plainEmail), '/issues').expect(403);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS
      );
    });

    it('lets a role with search:ErrorTracking read but not change an issue', async () => {
      const token = await tokenFor(readerEmail);

      expect(await issuePages(token, '')).toHaveLength(seeded.length);
      await patch(token, issueIds[0], { status: 'ignored' }).expect(403);
    });
  });

  describe('GET /issues', () => {
    it('lists the issues by their first event, newest first', async () => {
      const rows = await issuePages(await tokenFor(superEmail), '');

      expect(rows.map(({ id }) => id)).toEqual([
        issueIds[2],
        issueIds[1],
        issueIds[0]
      ]);
    });

    it('sorts by the event count as a number', async () => {
      const rows = await issuePages(
        await tokenFor(superEmail),
        'sortBy=eventCount'
      );

      expect(rows.map(({ eventCount }) => eventCount)).toEqual([10, 9, 2]);
    });

    it('sorts by the last event', async () => {
      const rows = await issuePages(
        await tokenFor(superEmail),
        'sortBy=lastSeen&sortOrder=asc'
      );

      expect(rows.map(({ id }) => id)).toEqual([
        issueIds[1],
        issueIds[2],
        issueIds[0]
      ]);
    });

    it('filters by level and by status', async () => {
      const token = await tokenFor(superEmail);

      expect(
        (await issuePages(token, 'level=warning')).map(({ id }) => id)
      ).toEqual([issueIds[1]]);
      expect(
        (await issuePages(token, 'level=error&status=unresolved')).map(
          ({ id }) => id
        )
      ).toEqual([issueIds[0]]);
    });

    it('refuses a level outside the error levels', async () => {
      await get(await tokenFor(superEmail), '/issues', 'level=fatal').expect(
        400
      );
    });

    it('filters the issues that a new event reopened', async () => {
      const token = await tokenFor(superEmail);

      expect(
        (await issuePages(token, 'regressed=true')).map(({ id }) => id)
      ).toEqual([issueIds[0]]);
      expect(
        (await issuePages(token, 'regressed=false')).map(({ id }) => id)
      ).toEqual([issueIds[2], issueIds[1]]);
      await get(token, '/issues', 'regressed=yes').expect(400);
    });

    it('lists only the issue that holds an event of the request id', async () => {
      const token = await tokenFor(superEmail);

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
      await get(token, '/issues', `requestId=${'x'.repeat(256)}`).expect(400);
    });

    it('lists the issue of a browser event whose actions name the request id', async () => {
      const token = await tokenFor(superEmail);

      await dataSource.getRepository(ErrorEvent).save({
        issueId: issueIds[2],
        createdAt: new Date(base),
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
        (await issuePages(token, `requestId=${stamp}-action`)).map(
          ({ id }) => id
        )
      ).toEqual([issueIds[2]]);
      expect(await issuePages(token, `requestId=${stamp}-act`)).toEqual([]);
    });
  });

  describe('GET /issues/:id', () => {
    it('answers the issue with its wire fields', async () => {
      const res = await get(
        await tokenFor(superEmail),
        `/issues/${issueIds[1]}`
      ).expect(200);

      const { fingerprint, ...rest } = res.body as ErrorIssueResponse;

      expect(fingerprint).toMatch(/^[\da-f]{64}$/);
      expect(rest).toEqual({
        id: issueIds[1],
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
      } satisfies Omit<ErrorIssueResponse, 'fingerprint'>);
    });

    it('answers errors.errorTracking.issueNotFound for an unknown id', async () => {
      const res = await get(
        await tokenFor(superEmail),
        '/issues/00000000-0000-4000-8000-000000000000'
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
      );
    });

    it('refuses an id that is not a UUID', async () => {
      await get(await tokenFor(superEmail), '/issues/not-a-uuid').expect(400);
    });
  });

  describe('GET /issues/:id/events', () => {
    it('lists the events of the issue newest first over keyset pages', async () => {
      const rows = await pages<ErrorEventResponse>(await tokenFor(superEmail), {
        path: `/issues/${issueIds[0]}/events`,
        query: ''
      });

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
        await tokenFor(superEmail),
        `/issues/${issueIds[0]}/events`,
        `ids=${eventIds[0]},${eventIds[2]}`
      ).expect(200);

      expect(
        (res.body as { data: ErrorEventResponse[] }).data.map(({ id }) => id)
      ).toEqual([eventIds[2], eventIds[0]]);
    });

    it('refuses an id list with a value that is not a UUID', async () => {
      await get(
        await tokenFor(superEmail),
        `/issues/${issueIds[0]}/events`,
        'ids=not-a-uuid'
      ).expect(400);
    });

    it('lists no event of another issue', async () => {
      const res = await get(
        await tokenFor(superEmail),
        `/issues/${issueIds[1]}/events`
      ).expect(200);

      expect((res.body as { data: unknown[] }).data).toEqual([]);
    });

    it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
      const res = await get(
        await tokenFor(superEmail),
        '/issues/00000000-0000-4000-8000-000000000000/events'
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
      );
    });
  });

  describe('GET /issues/:id/events/:eventId/neighbors', () => {
    // Two of the four events share their time, so the id orders them.
    const ids = [1, 2, 3, 4].map(
      (n) => `${randomBytes(4).toString('hex')}-0000-4000-8000-00000000000${n}`
    );
    const twins = [ids[1], ids[2]].toSorted();
    const ordered = [ids[0], ...twins, ids[3]];
    let id: string;

    beforeAll(async () => {
      ({ id } = await dataSource.getRepository(ErrorIssue).save({
        fingerprint: randomBytes(32).toString('hex'),
        source: 'client',
        level: 'error',
        type: 'TypeError',
        // Without the stamp, so the list cases do not find it.
        message: 'neighbors probe',
        status: 'unresolved',
        eventCount: ids.length,
        createdAt: new Date(base),
        lastSeen: new Date(base)
      }));
      await dataSource.getRepository(ErrorEvent).insert(
        [0, 1, 1, 2].map((ms, index) => ({
          id: ids[index],
          issueId: id,
          createdAt: new Date(base + ms),
          release: null,
          requestId: null,
          userId: null,
          payload: {}
        }))
      );
    });

    afterAll(async () => {
      await dataSource.getRepository(ErrorIssue).delete({ id });
    });

    it('answers the older and the newer event, also for events of one time', async () => {
      const token = await tokenFor(readerEmail);

      for (const [index, eventId] of ordered.entries()) {
        const res = await get(
          token,
          `/issues/${id}/events/${eventId}/neighbors`
        ).expect(200);

        expect(res.body).toEqual({
          previousId: ordered[index - 1] ?? null,
          nextId: ordered[index + 1] ?? null
        } satisfies ErrorEventNeighborsResponse);
      }
    });

    it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
      await get(
        await tokenFor(plainEmail),
        `/issues/${id}/events/${ids[0]}/neighbors`
      ).expect(403);
    });

    it('answers errors.errorTracking.eventNotFound for an event of another issue', async () => {
      const res = await get(
        await tokenFor(superEmail),
        `/issues/${id}/events/${eventIds[0]}/neighbors`
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.EVENT_NOT_FOUND
      );
    });

    it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
      const res = await get(
        await tokenFor(superEmail),
        `/issues/00000000-0000-4000-8000-000000000000/events/${ids[0]}/neighbors`
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
      );
    });

    it('refuses an event id that is not a UUID', async () => {
      await get(
        await tokenFor(superEmail),
        `/issues/${id}/events/not-a-uuid/neighbors`
      ).expect(400);
    });
  });

  describe('GET /issues/:id/summary', () => {
    const chrome =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const firefox =
      'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';
    let id: string;

    beforeAll(async () => {
      ({ id } = await dataSource.getRepository(ErrorIssue).save({
        fingerprint: randomBytes(32).toString('hex'),
        source: 'client',
        level: 'error',
        type: 'TypeError',
        // Without the stamp, so the list cases do not find it.
        message: 'summary probe',
        status: 'unresolved',
        eventCount: ERROR_ISSUE_DISTRIBUTION_EVENTS + 1,
        createdAt: new Date(base),
        lastSeen: new Date(base),
        firstRelease: '1.0.0',
        lastRelease: '2.0.0'
      }));

      const users = [await userId(superEmail), await userId(readerEmail)];

      // The oldest event is past the window, so nothing of it is counted.
      await dataSource.getRepository(ErrorEvent).save(
        Array.from({ length: ERROR_ISSUE_DISTRIBUTION_EVENTS + 1 }, (_, i) => ({
          issueId: id,
          createdAt: new Date(base + i * 1000),
          release: i === 0 ? 'too-old' : i <= 50 ? '1.0.0' : '2.0.0',
          requestId: null,
          userId: i <= 20 ? null : users[i % 2],
          payload:
            i <= 50
              ? { headers: { 'user-agent': firefox } }
              : i <= 60
                ? {}
                : { userAgent: chrome }
        }))
      );
    });

    afterAll(async () => {
      await dataSource.getRepository(AuditLog).delete({ targetId: id });
      await dataSource.getRepository(ErrorIssue).delete({ id });
    });

    it('counts the newest events by release, browser and user', async () => {
      const res = await get(
        await tokenFor(readerEmail),
        `/issues/${id}/summary`
      ).expect(200);

      expect(res.body).toEqual({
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
      const token = await tokenFor(superEmail);

      await patch(token, id, { status: 'resolved' }).expect(200);
      await patch(token, id, { status: 'unresolved' }).expect(200);

      const res = await get(token, `/issues/${id}/summary`).expect(200);
      const { history } = res.body as ErrorIssueSummaryResponse;

      expect(history).toEqual(
        ['unresolved', 'resolved'].map((status) => ({
          at: expect.any(String) as string,
          status,
          regression: false,
          actorEmail: superEmail,
          release: '2.0.0'
        }))
      );
    });

    it('refuses an account whose roles do not grant search:ErrorTracking', async () => {
      await get(await tokenFor(plainEmail), `/issues/${id}/summary`).expect(
        403
      );
    });

    it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
      const res = await get(
        await tokenFor(superEmail),
        '/issues/00000000-0000-4000-8000-000000000000/summary'
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
      );
    });
  });

  describe('PATCH /issues/:id', () => {
    it('changes the status and writes one audit row; a repeat writes none', async () => {
      const token = await tokenFor(superEmail);
      const [, , id] = issueIds;

      const res = await patch(token, id, { status: 'ignored' }).expect(200);

      expect((res.body as ErrorIssueResponse).status).toBe('ignored');
      await patch(token, id, { status: 'ignored' }).expect(200);

      const rows = await auditRowsOf(id);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorId: await userId(superEmail),
        actorEmail: superEmail,
        targetType: 'ErrorIssue',
        details: {
          status: 'ignored',
          previousStatus: 'resolved',
          release: '1.0.0',
          regression: false
        } satisfies ErrorIssueStatusDetails
      });
      await expect(
        dataSource.getRepository(ErrorIssue).findOneByOrFail({ id })
      ).resolves.toMatchObject({ status: 'ignored' });
    });

    it('refuses a status outside the issue statuses', async () => {
      await patch(await tokenFor(superEmail), issueIds[0], {
        status: 'closed'
      }).expect(422);
    });

    it('answers errors.errorTracking.issueNotFound for an unknown issue', async () => {
      const res = await patch(
        await tokenFor(superEmail),
        '00000000-0000-4000-8000-000000000000',
        { status: 'resolved' }
      ).expect(404);

      expect((res.body as { errorKey: string }).errorKey).toBe(
        ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND
      );
    });
  });
});
