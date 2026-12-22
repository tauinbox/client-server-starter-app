import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'http';
import { DataSource } from 'typeorm';
import {
  CLIENT_ERROR_LIMITS,
  CLIENT_ERROR_REPORT_PATH
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type {
  ClientErrorReport,
  ErrorIssueStatusDetails
} from '@app/shared/types';
import { configureRouting } from '../src/openapi';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { ErrorCaptureService } from '../src/modules/error-tracking/error-capture.service';
import { ClientSourceMapsService } from '../src/modules/error-tracking/client-source-maps.service';
import { isolatedConfig } from '../src/common/testing/isolated-config';
import { CLIENT_ERROR_THROTTLE } from '../src/modules/error-tracking/controllers/error-tracking.controller';
import { withPrivateThrottlerStorage } from './private-throttler';

// Letters only: the fingerprint replaces digits.
const TOKEN = [...randomBytes(8)]
  .map((byte) => String.fromCodePoint(97 + (byte % 26)))
  .join('');

const USER_AGENT = 'TestBrowser/131.0 (error-tracking-client)';

const BROWSER_FIELDS = {
  occurredAt: '2026-12-16T10:00:01.000Z',
  windowWidth: 1440,
  windowHeight: 900,
  language: 'ru-RU',
  online: false
};

interface StoredEvent {
  source: string;
  type: string;
  culprit: string | null;
  last_release: string | null;
  user_id: string | null;
  payload: { page?: string; frames?: unknown[]; breadcrumbs?: unknown[] };
}

const runWithDb = process.env['DB_HOST'] ? describe : describe.skip;

// The private storage starts the throttle at 0, also when a run before this
// one left a count of the route in Redis.
runWithDb('Error tracking takes the reports of the browser (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  const email = `${TOKEN}-client-errors@example.com`;
  const password = 'Lantern-Orchard-47';
  // The throttle counts each request of this route from the one IP of the suite.
  let sent = 0;

  function report(message: string): ClientErrorReport {
    return {
      type: 'TypeError',
      message: `${message} ${TOKEN}`,
      frames: [
        {
          function: 'load',
          file: '/main-4F2K7QXA.js',
          line: 1,
          column: 20,
          inApp: true
        }
      ],
      breadcrumbs: [
        {
          kind: 'http',
          at: '2026-12-16T10:00:00.000Z',
          message: 'GET /api/v1/users/cursor',
          status: 200,
          requestId: 'req-1'
        }
      ],
      page: '/admin/users',
      release: 'client-release',
      ...BROWSER_FIELDS
    };
  }

  function post(body: unknown, token?: string) {
    sent += 1;
    const call = request(app.getHttpServer() as Server)
      .post(CLIENT_ERROR_REPORT_PATH)
      .set('User-Agent', USER_AGENT)
      .send(body as object);

    return token ? call.auth(token, { type: 'bearer' }) : call;
  }

  async function eventsOf(message: string): Promise<StoredEvent[]> {
    await app.get(ErrorCaptureService).drain();

    return dataSource.query<StoredEvent[]>(
      `SELECT i."source", i."type", i."culprit", i."last_release",
              e."user_id", e."payload"
       FROM "error_issues" i
       JOIN "error_events" e ON e."issue_id" = i."id"
       WHERE i."message" = $1`,
      [`${message} ${TOKEN}`]
    );
  }

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
        .overrideProvider(ClientSourceMapsService)
        .useValue(
          new ClientSourceMapsService(
            isolatedConfig({
              CLIENT_SOURCE_MAPS_DIR: path.join(
                __dirname,
                'fixtures/client-source-maps'
              )
            })
          )
        )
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
  });

  afterAll(async () => {
    await dataSource?.query(
      `DELETE FROM "audit_logs" WHERE "target_id" IN (
         SELECT "id"::text FROM "error_issues" WHERE "message" LIKE $1)`,
      [`% ${TOKEN}`]
    );
    await dataSource?.query(
      `DELETE FROM "error_issues" WHERE "message" LIKE $1`,
      [`% ${TOKEN}`]
    );
    await dataSource?.getRepository(User).delete({ email });
    await app?.close();
  });

  it('stores the report of a browser with no session as a client issue', async () => {
    const res = await post({ reports: [report('anonymous failure')] });

    expect(res.status).toBe(204);

    const [event] = await eventsOf('anonymous failure');

    expect(event).toMatchObject({
      source: 'client',
      type: 'TypeError',
      culprit: 'load (/main.js)',
      last_release: 'client-release',
      user_id: null
    });
    expect(event.payload).toMatchObject({
      page: '/admin/users',
      frames: [{ file: '/main-4F2K7QXA.js', inApp: true }],
      breadcrumbs: [{ kind: 'http', requestId: 'req-1' }],
      ...BROWSER_FIELDS,
      userAgent: USER_AGENT
    });
  });

  it('stores the frames of a minified build mapped to the TypeScript source', async () => {
    // The throw and the call of `chunk-Pr0beM4p.js` in the fixture maps.
    const minified = report('minified failure');

    minified.frames = [65, 31].map((column, index) => ({
      function: index === 0 ? 'a' : 'i.loadProfile',
      file: 'https://app.example.com/nexus/chunk-Pr0beM4p.js',
      line: 1,
      column,
      inApp: true
    }));

    await post({ reports: [minified] }).expect(204);

    const [event] = await eventsOf('minified failure');

    expect(event.culprit).toBe('fail (src/app/probe/probe.service.ts)');
    expect(event.payload.frames).toEqual([
      {
        function: 'fail',
        file: 'src/app/probe/probe.service.ts',
        line: 8,
        column: 3,
        inApp: true,
        source: {
          firstLine: 6,
          lines: [
            '',
            'function fail(message: string): never {',
            '  throw new TypeError(message);',
            '}',
            ''
          ]
        }
      },
      expect.objectContaining({ function: 'loadProfile', line: 3 })
    ]);
  });

  it('takes the user from the access token, and refuses a user field', async () => {
    await request(app.getHttpServer() as Server)
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Client Errors', residenceCountry: 'DE' })
      .expect(201);

    const [user] = await dataSource.getRepository(User).findBy({ email });
    const { tokens } = await app
      .get(AuthService)
      .login(await app.get(UsersService).findOne(user.id, SYSTEM_ABILITY), {
        userAgent: 'error-tracking-client-e2e',
        ipAddress: null
      });

    await post(
      { reports: [report('signed-in failure')] },
      tokens.access_token
    ).expect(204);
    await post({
      reports: [{ ...report('forged failure'), userId: user.id }]
    }).expect(422);

    expect(await eventsOf('signed-in failure')).toMatchObject([
      { user_id: user.id }
    ]);
    expect(await eventsOf('forged failure')).toEqual([]);
  });

  it('keeps the release of the first event of an issue', async () => {
    const message = 'first release failure';
    const inRelease = (release: string): ClientErrorReport => ({
      ...report(message),
      release
    });
    const releases = () =>
      dataSource.query<Array<{ first_release: string; last_release: string }>>(
        `SELECT "first_release", "last_release"
         FROM "error_issues" WHERE "message" = $1`,
        [`${message} ${TOKEN}`]
      );

    // Two releases in one flush: the first event of the batch creates the issue.
    await post({ reports: [inRelease('rel-a'), inRelease('rel-b')] }).expect(
      204
    );
    await app.get(ErrorCaptureService).drain();
    expect(await releases()).toEqual([
      { first_release: 'rel-a', last_release: 'rel-b' }
    ]);

    await post({ reports: [inRelease('rel-c')] }).expect(204);
    await app.get(ErrorCaptureService).drain();
    expect(await releases()).toEqual([
      { first_release: 'rel-a', last_release: 'rel-c' }
    ]);
  });

  it('keeps the release of the event that reopened a resolved issue', async () => {
    const message = 'regressed failure';
    const inRelease = (release: string): ClientErrorReport => ({
      ...report(message),
      release
    });

    await post({ reports: [inRelease('rel-a')] }).expect(204);
    await app.get(ErrorCaptureService).drain();
    await dataSource.query(
      `UPDATE "error_issues" SET "status" = 'resolved' WHERE "message" = $1`,
      [`${message} ${TOKEN}`]
    );
    // Two releases in one flush: the first event of the batch reopens the issue.
    await post({ reports: [inRelease('rel-b'), inRelease('rel-c')] }).expect(
      204
    );
    await app.get(ErrorCaptureService).drain();
    await post({ reports: [inRelease('rel-d')] }).expect(204);
    await app.get(ErrorCaptureService).drain();

    const [{ id, ...issue }] = await dataSource.query<
      Array<{
        id: string;
        status: string;
        last_release: string;
        regressed_release: string;
      }>
    >(
      `SELECT "id", "status", "last_release", "regressed_release"
       FROM "error_issues" WHERE "message" = $1`,
      [`${message} ${TOKEN}`]
    );

    expect(issue).toEqual({
      status: 'unresolved',
      last_release: 'rel-d',
      regressed_release: 'rel-b'
    });

    // The new issue and the event of the open issue write no row.
    const rows = await dataSource
      .getRepository(AuditLog)
      .findBy({ targetId: id });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: AuditAction.ERROR_ISSUE_STATUS_UPDATE,
      actorId: null,
      actorEmail: null,
      targetType: 'ErrorIssue',
      details: {
        status: 'unresolved',
        previousStatus: 'resolved',
        release: 'rel-b',
        regression: true
      } satisfies ErrorIssueStatusDetails
    });
  });

  it('refuses a body over the limit of the route', async () => {
    const big = report('oversized failure');

    big.message = 'x'.repeat(CLIENT_ERROR_LIMITS.message);

    const reports = Array.from({ length: 18 }, () => big);
    const res = await post({ reports }).expect(413);

    expect(JSON.stringify({ reports }).length).toBeGreaterThan(
      CLIENT_ERROR_LIMITS.bodyBytes
    );
    expect(res.body).toMatchObject({ message: 'request entity too large' });
  });

  it('answers 429 past the throttle of the route', async () => {
    while (sent < CLIENT_ERROR_THROTTLE.limit) {
      await post({ reports: [report('throttle failure')] }).expect(204);
    }

    await post({ reports: [report('throttle failure')] }).expect(429);
  });
});
