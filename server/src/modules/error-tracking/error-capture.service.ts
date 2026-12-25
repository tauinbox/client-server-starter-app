import { hostname } from 'node:os';
import {
  BeforeApplicationShutdown,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import type { Request } from 'express';
import { DataSource, type EntityManager } from 'typeorm';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type {
  ClientErrorReport,
  ErrorIssueStatusDetails
} from '@app/shared/types';
import { maskEmailsInText } from '@app/shared/utils/email';
import type { ClientReporter } from '@app/shared/utils/error-grouping';
import { AuditService } from '../audit/audit.service';
import {
  EXCEPTION_FILTER_LOG_CONTEXT,
  HTTP_LOG_CONTEXT,
  type LoggedError,
  setLoggedErrorSink
} from '../core/logged-error-sink';
import { MetricsService } from '../core/metrics/metrics.service';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { clientCapturedError } from './client-error-capture';
import { ClientSourceMapsService } from './client-source-maps.service';
import { ErrorEvent } from './entities/error-event.entity';
import {
  culpritOf,
  fingerprintOf,
  normalizeStateMessage
} from './error-fingerprint';
import type { CapturedError } from './error-tracking.types';
import { httpCapturedError, type HttpFailure } from './http-error-capture';

export const ERROR_TRACKING_FLUSH_INTERVAL_MS = 5_000;
/** The name of the flush in the `SchedulerRegistry`. */
export const ERROR_TRACKING_FLUSH_INTERVAL_NAME = 'error-tracking-flush';
/** The events that wait for a flush; past it a new event is dropped. */
export const ERROR_BUFFER_LIMIT = 1000;
/** A buffer of this size flushes before the interval. */
export const ERROR_FLUSH_THRESHOLD = 100;
/** From this buffer size, the client reports are sampled. */
export const CLIENT_SAMPLE_FROM = ERROR_BUFFER_LIMIT / 2;
/** The sampling keeps one client report in this many. */
export const CLIENT_SAMPLE_EVERY = 10;
/** The events of one fingerprint that one flush stores; it counts them all. */
export const EVENTS_PER_FINGERPRINT = 10;

const MAX_TYPE = 200;
const MAX_MESSAGE = 2000;
const MAX_STACK = 16_000;
const MAX_CULPRIT = 500;

interface BufferedEvent {
  fingerprint: string;
  culprit: string | null;
  error: CapturedError;
  at: Date;
}

// The first event of the batch ($11) gives the release of a new issue, and of the
// regression when it reopens a resolved one; an ignored issue stays ignored.
const UPSERT_ISSUE = `
  INSERT INTO "error_issues" AS t
    ("fingerprint", "source", "level", "type", "message", "culprit",
     "event_count", "first_seen", "last_seen", "last_release", "first_release")
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
  ON CONFLICT ("fingerprint") DO UPDATE SET
    "event_count" = t."event_count" + EXCLUDED."event_count",
    "last_seen" = GREATEST(t."last_seen", EXCLUDED."last_seen"),
    "message" = EXCLUDED."message",
    "culprit" = COALESCE(EXCLUDED."culprit", t."culprit"),
    "last_release" = COALESCE(EXCLUDED."last_release", t."last_release"),
    "regressed_at" = CASE WHEN t."status" = 'resolved'
      THEN EXCLUDED."last_seen" ELSE t."regressed_at" END,
    "regressed_release" = CASE WHEN t."status" = 'resolved'
      THEN $11::varchar ELSE t."regressed_release" END,
    "status" = CASE WHEN t."status" = 'resolved'
      THEN 'unresolved' ELSE t."status" END
  RETURNING "id", old."status" = 'resolved' AS "regressed"`;

/**
 * Postgres refuses a NUL in text and jsonb, and a lone surrogate in jsonb. An
 * error text can quote the input of a caller, so one such event would fail
 * the write of its whole batch.
 */
function storableText(text: string): string {
  return text.replaceAll('\u0000', '').toWellFormed();
}

// A cut can split a surrogate pair, so the text is made storable after it.
function truncate(text: string, max: number): string {
  return storableText(text.length > max ? text.slice(0, max) : text);
}

// A capture then a log of one error, in either order, gives one event; requests
// that share one rejection still give one event each.
const capturedByRequest = new WeakSet<object>();
const capturedByLog = new WeakSet<object>();

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/** False for an error that a log line captured before the filter. */
function claimForRequest(error: unknown): boolean {
  if (!isObject(error)) return true;

  if (capturedByLog.delete(error)) {
    capturedByRequest.add(error);

    return false;
  }

  capturedByRequest.add(error);

  return true;
}

/** False for an error that a filter or an earlier log line captured. */
function claimForLog(error: Error): boolean {
  if (capturedByRequest.has(error) || capturedByLog.has(error)) return false;

  capturedByLog.add(error);

  return true;
}

const REQUEST_CAPTURED_CONTEXTS: ReadonlySet<string> = new Set([
  HTTP_LOG_CONTEXT,
  EXCEPTION_FILTER_LOG_CONTEXT
]);

const STACK_CLASS = /^([A-Za-z_$][\w$.]*)(?::|$)/m;

/**
 * A log line that passes a stack string (`@OnEvent` and the Nest exception
 * handlers do) gives a new plain Error; the first stack line keeps the class.
 */
function classOf(error: Error): string {
  if (error.name !== 'Error' || !error.stack) return error.name;

  return STACK_CLASS.exec(error.stack)?.[1] ?? error.name;
}

function storableValue(value: unknown): unknown {
  if (typeof value === 'string') return storableText(value);

  if (Array.isArray(value)) return value.map(storableValue);

  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        storableText(key),
        storableValue(item)
      ])
    );
  }

  return value;
}

/**
 * Keeps each captured error in a bounded buffer, and writes the buffer as
 * issues and events of the regional database. A caller never waits for the
 * database, and a failed capture or write never reaches the caller.
 */
@Injectable()
export class ErrorCaptureService
  implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown
{
  readonly #logger = new Logger(ErrorCaptureService.name);
  readonly #release: string | null;
  #buffer: BufferedEvent[] = [];
  #writing: Promise<void> | null = null;
  #releaseSink: (() => void) | null = null;
  #sampleCount = 0;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService,
    private readonly metrics: MetricsService,
    private readonly shutdownWait: ShutdownWaitService,
    private readonly sourceMaps: ClientSourceMapsService,
    private readonly auditService: AuditService
  ) {
    // eslint-disable-next-line no-restricted-syntax -- no value means a build with no release id
    this.#release = config.get<string>('APP_RELEASE') ?? null;
  }

  capture(error: CapturedError): void {
    try {
      this.metrics.recordErrorCaptured(error.source, error.level);

      if (this.#buffer.length >= ERROR_BUFFER_LIMIT) {
        this.metrics.recordErrorsDropped('buffer_full', 1);

        return;
      }

      const stack = error.stack
        ? truncate(maskEmailsInText(error.stack), MAX_STACK)
        : null;
      const prepared: CapturedError = {
        ...error,
        type: truncate(error.type, MAX_TYPE),
        message: truncate(maskEmailsInText(error.message), MAX_MESSAGE),
        stack,
        release:
          error.release === undefined
            ? undefined
            : truncate(error.release, CLIENT_ERROR_LIMITS.release),
        context: storableValue(error.context) as Record<string, unknown>
      };
      const culprit =
        error.culprit === undefined ? culpritOf(stack) : error.culprit;

      // From the raw text: a masked address keeps a letter of the user.
      this.#buffer.push({
        fingerprint: fingerprintOf(error),
        culprit: culprit === null ? null : truncate(culprit, MAX_CULPRIT),
        error: prepared,
        at: new Date()
      });

      if (this.#buffer.length >= ERROR_FLUSH_THRESHOLD) void this.flush();
    } catch (failure) {
      // eslint-disable-next-line no-restricted-syntax -- an error line of the capture is one more event to capture
      this.#logger.warn(`Error capture failed: ${String(failure)}`);
    }
  }

  onModuleInit(): void {
    this.#releaseSink = setLoggedErrorSink((logged) =>
      this.captureLogged(logged)
    );
  }

  onModuleDestroy(): void {
    this.#releaseSink?.();
    this.#releaseSink = null;
  }

  /**
   * Captures an error log line, with or without an Error: a cron job, a
   * listener, a queue worker or a fatal error of the process. The lines of this service are
   * left out, so a failed flush cannot feed the next one.
   */
  captureLogged(logged: LoggedError): void {
    if (logged.context === ErrorCaptureService.name) return;

    if (logged.error === null) {
      this.#captureLoggedState(logged.message, logged.context);

      return;
    }

    const { error, message, context } = logged;

    if (!claimForLog(error)) return;

    this.capture({
      source: 'server_background',
      level: 'error',
      type: classOf(error),
      message: error.message,
      stack: error.stack ?? null,
      requestId: null,
      userId: null,
      context: {
        logger: context,
        logMessage: message === null ? null : maskEmailsInText(message),
        node: hostname()
      }
    });
  }

  /**
   * Captures an error line with no Error: a state that the code found wrong.
   * The request line and the filter line of a failed request are left out,
   * because the filter captured that request.
   */
  #captureLoggedState(message: string, context: string | null): void {
    if (context !== null && REQUEST_CAPTURED_CONTEXTS.has(context)) return;

    this.capture({
      source: 'server_background',
      level: 'error',
      type: context ?? 'log',
      message,
      stack: null,
      groupBy: [context ?? '', normalizeStateMessage(message)],
      requestId: null,
      userId: null,
      context: { logger: context, node: hostname() }
    });
  }

  /** Captures a failed request, unless it is a noise refusal. */
  captureHttp(request: Request, failure: HttpFailure): void {
    try {
      if (!claimForRequest(failure.error)) return;

      const error = httpCapturedError(request, failure);

      if (error) this.capture(error);
    } catch (failed) {
      // eslint-disable-next-line no-restricted-syntax -- an error line of the capture is one more event to capture
      this.#logger.warn(`Error capture failed: ${String(failed)}`);
    }
  }

  /**
   * Captures the reports of a browser. Past half of the buffer limit it keeps
   * one report in `CLIENT_SAMPLE_EVERY`, so a flood of anonymous reports
   * leaves room for the errors of the server. The sampling runs before the
   * source map lookup, so a left-out report costs no lookup.
   */
  async captureClient(
    reports: readonly ClientErrorReport[],
    reporter: ClientReporter
  ): Promise<void> {
    const kept = reports.filter(() => this.keepClientReport());
    const frames = await this.sourceMaps.symbolicate(
      kept.map((report) => report.frames)
    );

    kept.forEach((report, index) => {
      this.capture(
        clientCapturedError({ ...report, frames: frames[index] }, reporter)
      );
    });
  }

  private keepClientReport(): boolean {
    if (this.#buffer.length < CLIENT_SAMPLE_FROM) return true;

    this.#sampleCount += 1;

    if (this.#sampleCount % CLIENT_SAMPLE_EVERY === 0) return true;

    // Counted as captured, as a `buffer_full` drop is.
    this.metrics.recordErrorCaptured('client', 'error');
    this.metrics.recordErrorsDropped('sampled', 1);

    return false;
  }

  @Interval(
    ERROR_TRACKING_FLUSH_INTERVAL_NAME,
    ERROR_TRACKING_FLUSH_INTERVAL_MS
  )
  flushOnInterval(): Promise<void> {
    return this.flush();
  }

  /**
   * Writes the buffer. One write at a time, so a slow database holds one
   * connection and the buffer limit bounds the rest. A failed write drops its
   * batch and counts it.
   */
  flush(): Promise<void> {
    if (this.#writing) return this.#writing;

    if (this.#buffer.length === 0) return Promise.resolve();

    const batch = this.#buffer;

    this.#buffer = [];

    const write = this.dataSource
      .transaction((manager) => this.#write(manager, batch))
      .catch((failure: unknown) => {
        this.metrics.recordErrorsDropped('flush_failed', batch.length);
        this.#logger.error('Error tracking flush failed', failure);
      })
      .finally(() => {
        this.#writing = null;
      });

    this.#writing = write;
    this.shutdownWait.track(write);

    return write;
  }

  /**
   * Writes every event captured so far: a write that runs holds only its own
   * batch, so the buffer is written after it.
   */
  async drain(): Promise<void> {
    await this.#writing;
    await this.flush();
  }

  /** The last batch, before TypeORM destroys the data sources. */
  beforeApplicationShutdown(): Promise<void> {
    return this.drain();
  }

  async #write(manager: EntityManager, batch: BufferedEvent[]): Promise<void> {
    // One order of the row locks on each node, so two flushes cannot deadlock.
    const groups = [
      ...Map.groupBy(batch, ({ fingerprint }) => fingerprint)
    ].toSorted(([a], [b]) => a.localeCompare(b));
    const events: Partial<ErrorEvent>[] = [];

    for (const [fingerprint, group] of groups) {
      const [first] = group;
      const latest = group.at(-1)!;
      const { error } = latest;
      const firstRelease = first.error.release ?? this.#release;
      const [{ id, regressed }] = await manager.query<
        Array<{ id: string; regressed: boolean | null }>
      >(UPSERT_ISSUE, [
        fingerprint,
        error.source,
        error.level,
        error.type,
        error.message,
        latest.culprit,
        group.length,
        first.at,
        latest.at,
        error.release ?? this.#release,
        firstRelease
      ]);

      if (regressed) {
        await this.auditService.log(
          {
            action: AuditAction.ERROR_ISSUE_STATUS_UPDATE,
            targetId: id,
            targetType: 'ErrorIssue',
            details: {
              status: 'unresolved',
              previousStatus: 'resolved',
              release: firstRelease,
              regression: true
            } satisfies ErrorIssueStatusDetails
          },
          manager
        );
      }

      for (const { error: event, at } of group.slice(-EVENTS_PER_FINGERPRINT)) {
        events.push({
          issueId: id,
          createdAt: at,
          release: event.release ?? this.#release,
          requestId: event.requestId,
          userId: event.userId,
          payload: {
            message: event.message,
            stack: event.stack,
            ...event.context
          }
        });
      }
    }

    await manager.insert(ErrorEvent, events);
  }
}
