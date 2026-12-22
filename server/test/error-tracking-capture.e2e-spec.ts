import { randomBytes } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  INestApplication,
  Injectable,
  Logger,
  Module,
  Post
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Logger as PinoNestLogger } from 'nestjs-pino';
import { IsString } from 'class-validator';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { Server } from 'http';
import { DataSource } from 'typeorm';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import { configureRouting } from '../src/openapi';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { CoreModule } from '../src/modules/core/core.module';
import {
  EXCEPTION_FILTER_LOG_CONTEXT,
  HTTP_LOG_CONTEXT
} from '../src/modules/core/logged-error-sink';
import { Public } from '../src/modules/auth/decorators/public.decorator';
import { ErrorCaptureService } from '../src/modules/error-tracking/error-capture.service';
import {
  ErrorTrackingCleanupService,
  EVENTS_KEPT_PER_ISSUE
} from '../src/modules/error-tracking/error-tracking-cleanup.service';
import { withPrivateThrottlerStorage } from './private-throttler';

// Letters only: the fingerprint replaces digits, so a digit token would not
// keep the issues of this run apart from the issues of another run.
const TOKEN = [...randomBytes(8)]
  .map((byte) => String.fromCodePoint(97 + (byte % 26)))
  .join('');
const PATH = `error-tracking-probe-${TOKEN}`;
const PREFIX = `/api/v1/${PATH}`;

class ProbeBody {
  @IsString()
  name: string;
}

@Controller({ path: PATH, version: '1' })
class ErrorTrackingProbeController {
  @Public()
  @Get('boom')
  boom(): never {
    throw new Error(`probe failure ${TOKEN}`);
  }

  @Public()
  @Post('check')
  check(@Body() body: ProbeBody): ProbeBody {
    return body;
  }

  @Get('guarded')
  guarded(): { ok: true } {
    return { ok: true };
  }

  @Public()
  @Get('thrown-value')
  thrownValue(): never {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- the filter must handle a thrown value that is not an Error
    throw `thrown value ${TOKEN}`;
  }

  // Postgres refuses a NUL in text and jsonb, and a lone surrogate in jsonb.
  @Public()
  @Get('dirty')
  dirty(): never {
    throw new Error(`dirty \u0000 \uD800 ${TOKEN}`);
  }
}

const PROBE_EVENT = `error-tracking-probe.${TOKEN}`;
const ANOMALY_EVENT = `error-tracking-anomaly.${TOKEN}`;

@Injectable()
class ErrorTrackingProbeListener {
  readonly #logger = new Logger(ErrorTrackingProbeListener.name);

  @OnEvent(PROBE_EVENT)
  fail(): never {
    throw new TypeError(`listener failure ${TOKEN}`);
  }

  @OnEvent(ANOMALY_EVENT)
  reportAnomaly(invoiceId: number): void {
    this.#logger.error(`invoice ${invoiceId} has no pending row ${TOKEN}`);
  }
}

@Module({
  controllers: [ErrorTrackingProbeController],
  providers: [ErrorTrackingProbeListener]
})
class ErrorTrackingProbeModule {}

interface IssueRow {
  id: string;
  level: string;
  source: string;
  status: string;
  event_count: string;
  regressed_at: Date | null;
}

const runWithDb = process.env['DB_HOST'] ? describe : describe.skip;

runWithDb('Error tracking captures the failed requests (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let capture: ErrorCaptureService;
  let server: Server;

  // A flush that runs from the interval returns its own write; the second
  // call writes what the probe added.
  const drain = async (): Promise<void> => {
    await capture.flush();
    await capture.flush();
  };

  const issuesOf = (route: string): Promise<IssueRow[]> =>
    dataSource.query<IssueRow[]>(
      `SELECT DISTINCT i."id", i."level", i."source", i."status",
              i."event_count", i."regressed_at"
       FROM "error_issues" i
       JOIN "error_events" e ON e."issue_id" = i."id"
       WHERE e."payload"->>'route' = $1`,
      [route]
    );

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({
        imports: [CoreModule.forRoot(), ErrorTrackingProbeModule]
      })
    ).compile();

    app = moduleRef.createNestApplication();
    // As main.ts: the error tracking hook is in the pino logger.
    app.useLogger(app.get(PinoNestLogger));
    app.useGlobalPipes(new ApiValidationPipe());
    configureRouting(app);
    await app.init();

    dataSource = app.get(DataSource);
    capture = app.get(ErrorCaptureService);
    server = app.getHttpServer() as Server;
  }, 60000);

  const seedIssue = async (
    name: string,
    { status, daysAgo }: { status: string; daysAgo: number }
  ): Promise<string> => {
    const [{ id }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "error_issues" ("fingerprint", "source", "level", "type",
         "message", "status", "event_count", "first_seen", "last_seen")
       VALUES ($1, 'server_http', 'error', 'Error', 'seeded', $2, 1,
         now() - make_interval(days => $3), now() - make_interval(days => $3))
       RETURNING "id"`,
      [`${TOKEN}-${name}`, status, daysAgo]
    );

    return id;
  };

  const issueExists = async (id: string): Promise<boolean> =>
    (
      await dataSource.query<unknown[]>(
        `SELECT 1 FROM "error_issues" WHERE "id" = $1`,
        [id]
      )
    ).length > 0;

  afterAll(async () => {
    await dataSource?.query(
      `DELETE FROM "audit_logs" WHERE "target_id" IN (
         SELECT "issue_id"::text FROM "error_events" WHERE "payload"->>'url' LIKE $1)`,
      [`%${TOKEN}%`]
    );
    await dataSource?.query(
      `DELETE FROM "error_issues" WHERE "fingerprint" LIKE $1 OR "message" LIKE $2 OR "id" IN (
         SELECT "issue_id" FROM "error_events" WHERE "payload"->>'url' LIKE $2)`,
      [`${TOKEN}-%`, `%${TOKEN}%`]
    );
    await app?.close();
  });

  it('stores a fault as an error issue with its stack and route template', async () => {
    const response = await request(server).get(`${PREFIX}/boom`).expect(500);

    await drain();

    const [issue, ...rest] = await issuesOf(`${PREFIX}/boom`);

    expect(rest).toEqual([]);
    expect(issue).toMatchObject({
      level: 'error',
      source: 'server_http',
      status: 'unresolved'
    });

    const [event] = await dataSource.query<
      Array<{ request_id: string; payload: Record<string, unknown> }>
    >(
      `SELECT "request_id", "payload" FROM "error_events" WHERE "issue_id" = $1`,
      [issue.id]
    );

    expect(event.request_id).toBe(response.headers['x-request-id']);
    expect(event.payload['stack']).toEqual(
      expect.stringContaining('ErrorTrackingProbeController.boom')
    );
    expect(event.payload['message']).toBe(`probe failure ${TOKEN}`);

    // The filter logs the fault too; the log hook must not record it again.
    const sameError = await dataSource.query<unknown[]>(
      `SELECT 1 FROM "error_events" WHERE "payload"->>'message' = $1`,
      [`probe failure ${TOKEN}`]
    );

    expect(sameError).toHaveLength(1);

    // The request log line of the 500 has no Error; the filter captured it.
    const requestLines = await dataSource.query<unknown[]>(
      `SELECT 1 FROM "error_issues" WHERE "type" = $1 AND "message" LIKE $2`,
      [HTTP_LOG_CONTEXT, `%${TOKEN}%`]
    );

    expect(requestLines).toEqual([]);
  });

  it('stores a thrown value that is not an Error as one issue', async () => {
    await request(server).get(`${PREFIX}/thrown-value`).expect(500);

    await drain();

    expect(await issuesOf(`${PREFIX}/thrown-value`)).toHaveLength(1);

    const filterLines = await dataSource.query<unknown[]>(
      `SELECT 1 FROM "error_issues" WHERE "type" = $1 AND "message" LIKE $2`,
      [EXCEPTION_FILTER_LOG_CONTEXT, `%${TOKEN}%`]
    );

    expect(filterLines).toEqual([]);
  });

  it('stores error lines with no Error as one background issue with no stack', async () => {
    app.get(EventEmitter2).emit(ANOMALY_EVENT, 41);
    app.get(EventEmitter2).emit(ANOMALY_EVENT, 42);

    await drain();

    const issues = await dataSource.query<
      Array<IssueRow & { type: string; message: string }>
    >(
      `SELECT "id", "level", "source", "event_count", "type", "message"
       FROM "error_issues" WHERE "message" LIKE $1`,
      [`invoice % has no pending row ${TOKEN}`]
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      level: 'error',
      source: 'server_background',
      event_count: '2',
      type: ErrorTrackingProbeListener.name
    });

    const events = await dataSource.query<
      Array<{ payload: Record<string, unknown> }>
    >(`SELECT "payload" FROM "error_events" WHERE "issue_id" = $1`, [
      issues[0].id
    ]);

    expect(events.map(({ payload }) => payload['stack'])).toEqual([null, null]);
  });

  it('stores the error of a failed event listener as a background issue', async () => {
    app.get(EventEmitter2).emit(PROBE_EVENT);

    await drain();

    const issues = await dataSource.query<Array<IssueRow & { type: string }>>(
      `SELECT "id", "level", "source", "status", "event_count", "regressed_at", "type"
       FROM "error_issues" WHERE "message" = $1`,
      [`listener failure ${TOKEN}`]
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      level: 'error',
      source: 'server_background',
      event_count: '1',
      // @OnEvent logs a stack string; the class still reaches the issue.
      type: 'TypeError'
    });

    const [event] = await dataSource.query<
      Array<{ payload: Record<string, unknown> }>
    >(`SELECT "payload" FROM "error_events" WHERE "issue_id" = $1`, [
      issues[0].id
    ]);

    expect(event.payload['stack']).toEqual(
      expect.stringContaining('ErrorTrackingProbeListener.fail')
    );
  });

  it('stores a refusal as a warning issue with no stack', async () => {
    await request(server).post(`${PREFIX}/check`).send({}).expect(422);

    await drain();

    const [issue] = await issuesOf(`${PREFIX}/check`);

    expect(issue).toMatchObject({ level: 'warning', source: 'server_http' });

    const [event] = await dataSource.query<
      Array<{ payload: Record<string, unknown> }>
    >(`SELECT "payload" FROM "error_events" WHERE "issue_id" = $1`, [issue.id]);

    expect(event.payload['stack']).toBeNull();
    expect(event.payload['status']).toBe(422);
  });

  it('stores no issue for an unknown path or a request with no token', async () => {
    await request(server).get(`/api/v1/no-route-${TOKEN}`).expect(404);
    await request(server).get(`${PREFIX}/guarded`).expect(401);

    await drain();

    const rows = await dataSource.query<unknown[]>(
      `SELECT 1 FROM "error_events"
       WHERE "payload"->>'url' IN ($1, $2)`,
      [`/api/v1/no-route-${TOKEN}`, `${PREFIX}/guarded`]
    );

    expect(rows).toEqual([]);
  });

  it('stores an error whose text Postgres refuses, and the others of its flush', async () => {
    const [before] = await issuesOf(`${PREFIX}/boom`);

    await request(server).get(`${PREFIX}/dirty`).expect(500);
    await request(server).get(`${PREFIX}/boom`).expect(500);
    await drain();

    const [dirty] = await issuesOf(`${PREFIX}/dirty`);
    const [after] = await issuesOf(`${PREFIX}/boom`);

    expect(dirty).toBeDefined();
    expect(Number(after.event_count)).toBe(Number(before.event_count) + 1);
  });

  it('stores a release that the column refuses, and the others of its flush', async () => {
    const inRelease = (release: string) => ({
      type: 'TypeError',
      message: `release ${TOKEN}`,
      frames: [],
      breadcrumbs: [],
      page: '/',
      release,
      occurredAt: '2026-12-16T10:00:00.000Z',
      windowWidth: 1440,
      windowHeight: 900,
      language: 'en',
      online: true
    });

    await capture.captureClient(
      [
        inRelease('valid'),
        inRelease('rel\u0000-x'),
        inRelease('r'.repeat(CLIENT_ERROR_LIMITS.release + 1))
      ],
      { userId: null, userAgent: undefined }
    );
    await drain();

    expect(
      await dataSource.query<Array<{ release: string }>>(
        `SELECT e."release" FROM "error_events" e
         JOIN "error_issues" i ON i."id" = e."issue_id"
         WHERE i."message" = $1 ORDER BY e."release"`,
        [`release ${TOKEN}`]
      )
    ).toEqual([
      { release: 'rel-x' },
      { release: 'r'.repeat(CLIENT_ERROR_LIMITS.release) },
      { release: 'valid' }
    ]);
  });

  it('adds the events of two flushes into one issue', async () => {
    const [before] = await issuesOf(`${PREFIX}/boom`);

    await request(server).get(`${PREFIX}/boom`).expect(500);
    await drain();
    await request(server).get(`${PREFIX}/boom`).expect(500);
    await drain();

    const [after, ...rest] = await issuesOf(`${PREFIX}/boom`);

    expect(rest).toEqual([]);
    expect(after.id).toBe(before.id);
    expect(Number(after.event_count)).toBe(Number(before.event_count) + 2);
  });

  it('reopens a resolved issue on a new event and records the regression', async () => {
    const [issue] = await issuesOf(`${PREFIX}/boom`);

    await dataSource.query(
      `UPDATE "error_issues" SET "status" = 'resolved' WHERE "id" = $1`,
      [issue.id]
    );

    await request(server).get(`${PREFIX}/boom`).expect(500);
    await drain();

    const [reopened] = await issuesOf(`${PREFIX}/boom`);

    expect(reopened.status).toBe('unresolved');
    expect(reopened.regressed_at).not.toBeNull();
  });

  it('keeps an ignored issue ignored on a new event', async () => {
    const [issue] = await issuesOf(`${PREFIX}/boom`);

    await dataSource.query(
      `UPDATE "error_issues" SET "status" = 'ignored', "regressed_at" = NULL, "regressed_release" = NULL WHERE "id" = $1`,
      [issue.id]
    );

    await request(server).get(`${PREFIX}/boom`).expect(500);
    await drain();

    const [after] = await issuesOf(`${PREFIX}/boom`);

    expect(after.status).toBe('ignored');
    expect(after.regressed_at).toBeNull();
  });

  it('deletes an event older than the retention window', async () => {
    const [issue] = await issuesOf(`${PREFIX}/boom`);
    const [old] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO "error_events" ("issue_id", "created_at", "payload")
       VALUES ($1, now() - interval '400 days', $2) RETURNING "id"`,
      [issue.id, { route: `${PREFIX}/boom`, url: `${PREFIX}/boom` }]
    );

    await app
      .get(ErrorTrackingCleanupService)
      .deleteExpired(dataSource.manager);

    const left = await dataSource.query<Array<{ id: string }>>(
      `SELECT "id" FROM "error_events" WHERE "issue_id" = $1`,
      [issue.id]
    );

    expect(left.map(({ id }) => id)).not.toContain(old.id);
    expect(left.length).toBeGreaterThan(0);
  });

  it('keeps only the newest events of an issue', async () => {
    const issueId = await seedIssue('surplus', {
      status: 'unresolved',
      daysAgo: 0
    });
    const extra = 3;

    await dataSource.query(
      `INSERT INTO "error_events" ("issue_id", "created_at", "payload")
       SELECT $1, now() - make_interval(mins => n), '{}'::jsonb
       FROM generate_series(1, $2::int) AS n`,
      [issueId, EVENTS_KEPT_PER_ISSUE + extra]
    );

    await app
      .get(ErrorTrackingCleanupService)
      .deleteExpired(dataSource.manager);

    // One statement wrote every event with one now(), a minute apart.
    const [{ count, span }] = await dataSource.query<
      Array<{ count: string; span: string }>
    >(
      `SELECT count(*) AS "count",
              extract(epoch FROM max("created_at") - min("created_at")) / 60 AS "span"
       FROM "error_events" WHERE "issue_id" = $1`,
      [issueId]
    );

    expect(Number(count)).toBe(EVENTS_KEPT_PER_ISSUE);
    expect(Number(span)).toBe(EVENTS_KEPT_PER_ISSUE - 1);
  });

  it('deletes an old unresolved issue with no event, and keeps the others', async () => {
    const stale = await seedIssue('stale', {
      status: 'unresolved',
      daysAgo: 400
    });
    const resolved = await seedIssue('resolved', {
      status: 'resolved',
      daysAgo: 400
    });
    const ignored = await seedIssue('ignored', {
      status: 'ignored',
      daysAgo: 400
    });
    // A flush updated it after its events expired: `last_seen` is new.
    const touched = await seedIssue('touched', {
      status: 'unresolved',
      daysAgo: 0
    });

    await app
      .get(ErrorTrackingCleanupService)
      .deleteExpired(dataSource.manager);

    expect(await issueExists(stale)).toBe(false);
    expect(await issueExists(resolved)).toBe(true);
    expect(await issueExists(ignored)).toBe(true);
    expect(await issueExists(touched)).toBe(true);
  });
});
