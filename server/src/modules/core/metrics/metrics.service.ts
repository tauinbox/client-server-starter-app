import { Injectable } from '@nestjs/common';
import { InjectMetric } from '@willsoto/nestjs-prometheus';
import type { Counter, Histogram } from '@prometheus-io/client';
import {
  BILLING_PROVIDER_FLAGS,
  ERROR_LEVELS,
  ERROR_SOURCES,
  type ErrorLevel,
  type ErrorSource
} from '@app/shared/constants';
import type { BillingProviderId } from '@app/shared/types';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ERROR_DROP_REASONS } from '../../error-tracking/error-tracking.types';
import type { ErrorDropReason } from '../../error-tracking/error-tracking.types';

export const AUTH_EVENTS = [
  'login_success',
  'login_failure',
  'token_refresh_success',
  'token_refresh_failure',
  'token_reuse_detected',
  'logout',
  'register'
] as const;

export type AuthEvent = (typeof AUTH_EVENTS)[number];

export const PERMISSION_DENIAL_LEVELS = ['guard', 'instance'] as const;

export type PermissionDenialLevel = (typeof PERMISSION_DENIAL_LEVELS)[number];

// `retried` is a failed attempt that BullMQ retries; `failed` is a mail that
// failed its last attempt and was not delivered.
export const MAIL_JOB_OUTCOMES = ['completed', 'retried', 'failed'] as const;

export type MailJobOutcome = (typeof MAIL_JOB_OUTCOMES)[number];

export const CACHE_NAMES = [
  'permissions',
  'roles',
  'resources',
  'feature_flags_all',
  'entitlements'
] as const;

export type CacheName = (typeof CACHE_NAMES)[number];

export const CACHE_OUTCOMES = ['hit', 'miss'] as const;

export type CacheOutcome = (typeof CACHE_OUTCOMES)[number];

/**
 * `unavailable` is the fail-open branch: the blocklist could not be reached, so
 * the password was accepted unchecked. Without this label a check that is never
 * wired looks exactly like a check that always passes.
 */
export const BREACH_LOOKUP_OUTCOMES = [
  'clean',
  'breached',
  'unavailable'
] as const;

export type BreachLookupOutcome = (typeof BREACH_LOOKUP_OUTCOMES)[number];

export const SERVER_ERROR_STATUS = 500;

@Injectable()
export class MetricsService {
  constructor(
    @InjectMetric('http_requests_total')
    private readonly httpRequestsCounter: Counter<string>,
    @InjectMetric('http_request_duration_seconds')
    private readonly httpDurationHistogram: Histogram<string>,
    @InjectMetric('auth_events_total')
    private readonly authEventsCounter: Counter<string>,
    @InjectMetric('rbac_permission_denied_total')
    private readonly permissionDeniedCounter: Counter<string>,
    @InjectMetric('mail_jobs_processed_total')
    private readonly mailJobsCounter: Counter<string>,
    @InjectMetric('cache_requests_total')
    private readonly cacheRequestsCounter: Counter<string>,
    @InjectMetric('billing_off_session_charges_unmatched_total')
    private readonly unmatchedChargeCounter: Counter<string>,
    @InjectMetric('password_breach_lookups_total')
    private readonly breachLookupCounter: Counter<string>,
    @InjectMetric('audit_write_failures_total')
    private readonly auditWriteFailureCounter: Counter<string>,
    @InjectMetric('http_server_errors_total')
    private readonly httpServerErrorsCounter: Counter<string>,
    @InjectMetric('app_errors_captured_total')
    private readonly errorsCapturedCounter: Counter<string>,
    @InjectMetric('app_errors_dropped_total')
    private readonly errorsDroppedCounter: Counter<string>
  ) {
    // A series that first appears at 1 has no earlier sample, so increase()
    // reads 0 and a panel or an alert misses the first event. Each counter
    // with a closed set of labels starts every series at 0.
    for (const action of Object.values(AuditAction)) {
      this.auditWriteFailureCounter.inc({ action }, 0);
    }

    for (const event of AUTH_EVENTS) {
      this.authEventsCounter.inc({ event }, 0);
    }

    for (const outcome of MAIL_JOB_OUTCOMES) {
      this.mailJobsCounter.inc({ outcome }, 0);
    }

    for (const cache of CACHE_NAMES) {
      for (const outcome of CACHE_OUTCOMES) {
        this.cacheRequestsCounter.inc({ cache, outcome }, 0);
      }
    }

    for (const { provider } of BILLING_PROVIDER_FLAGS) {
      this.unmatchedChargeCounter.inc({ provider }, 0);
    }

    for (const outcome of BREACH_LOOKUP_OUTCOMES) {
      this.breachLookupCounter.inc({ outcome }, 0);
    }

    for (const source of ERROR_SOURCES) {
      for (const level of ERROR_LEVELS) {
        this.errorsCapturedCounter.inc({ source, level }, 0);
      }
    }

    for (const reason of ERROR_DROP_REASONS) {
      this.errorsDroppedCounter.inc({ reason }, 0);
    }
  }

  /**
   * `durationMs` is null for an answer whose duration is not a latency (a
   * server-sent event stream): it counts, and the histogram is not changed.
   */
  recordHttpRequest(
    {
      method,
      route,
      statusCode
    }: { method: string; route: string; statusCode: number },
    durationMs: number | null
  ): void {
    const labels = { method, route, status_code: String(statusCode) };

    this.httpRequestsCounter.inc(labels);

    if (durationMs !== null) {
      this.httpDurationHistogram.observe(labels, durationMs / 1000);
    }

    if (statusCode >= SERVER_ERROR_STATUS) {
      this.httpServerErrorsCounter.inc();
    }
  }

  recordAuthEvent(event: AuthEvent): void {
    this.authEventsCounter.inc({ event });
  }

  /**
   * Starts the denial series of each declared action and subject at 0, for
   * both levels, so increase() sees the first denial of a pair. The pairs are
   * the closed set of @RegisterResource, which the resource sync reads.
   */
  startPermissionDenials(
    pairs: readonly { action: string; subject: string }[]
  ): void {
    for (const { action, subject } of pairs) {
      for (const level of PERMISSION_DENIAL_LEVELS) {
        this.permissionDeniedCounter.inc({ action, subject, level }, 0);
      }
    }
  }

  recordPermissionDenied(
    level: PermissionDenialLevel,
    action: string,
    subject: string
  ): void {
    this.permissionDeniedCounter.inc({ action, subject, level });
  }

  recordMailJob(outcome: MailJobOutcome): void {
    this.mailJobsCounter.inc({ outcome });
  }

  recordCacheAccess(cache: CacheName, outcome: CacheOutcome): void {
    this.cacheRequestsCounter.inc({ cache, outcome });
  }

  recordUnmatchedOffSessionCharge(provider: BillingProviderId): void {
    this.unmatchedChargeCounter.inc({ provider });
  }

  recordBreachLookup(outcome: BreachLookupOutcome): void {
    this.breachLookupCounter.inc({ outcome });
  }

  recordAuditWriteFailure(action: AuditAction): void {
    this.auditWriteFailureCounter.inc({ action });
  }

  recordErrorCaptured(source: ErrorSource, level: ErrorLevel): void {
    this.errorsCapturedCounter.inc({ source, level });
  }

  recordErrorsDropped(reason: ErrorDropReason, count: number): void {
    this.errorsDroppedCounter.inc({ reason }, count);
  }
}
