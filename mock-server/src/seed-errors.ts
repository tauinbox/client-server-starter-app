import { createHash } from 'node:crypto';
import {
  ERROR_STATUS,
  ErrorKeys,
  type ErrorIssueStatus,
  type ErrorLevel,
  type ErrorSource
} from '@app/shared/constants';
import type { ErrorBreadcrumb, ErrorStackFrame } from '@app/shared/types';
import {
  clientErrorCulprit,
  clientErrorGroupBy
} from '@app/shared/utils/error-grouping';
import type { MockErrorEvent, MockErrorIssue } from './types';
import { mockId } from './utils/mock-id';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// The server keeps an event 30 days, so each seeded event is younger.
const OLDEST_EVENT_MS = 29 * DAY_MS;
const OLDEST_LAST_SEEN_MS = 28 * DAY_MS;
const EVENTS_PER_ISSUE = 5;

interface EventMoment {
  at: Date;
  requestId: string;
}

/** An error as its source reports it, before it becomes an issue. */
interface ErrorSample {
  source: ErrorSource;
  level: ErrorLevel;
  type: string;
  message: string;
  culprit: string | null;
  groupBy: readonly string[];
  /** False when the error has no request or its caller has no session. */
  hasUser: boolean;
  context(moment: EventMoment): Record<string, unknown>;
}

const CLIENT_FAILURES = [
  {
    type: 'TypeError',
    message: "Cannot read properties of undefined (reading 'toLowerCase')",
    code: 'return value.toLowerCase().trim();'
  },
  {
    type: 'TypeError',
    message: 'items.map is not a function',
    code: 'return items.map((item) => this.toRow(item));'
  },
  {
    type: 'ReferenceError',
    message: 'structuredClone is not defined',
    code: 'const draft = structuredClone(this.value());'
  },
  {
    type: 'RangeError',
    message: 'Invalid time value',
    code: 'return this.#format.format(new Date(value));'
  },
  {
    type: 'TypeError',
    message: 'Failed to fetch dynamically imported module',
    code: 'const module = await import(path);'
  },
  {
    type: 'NetworkError',
    message: 'got no answer',
    code: 'return firstValueFrom(this.http.get(url));'
  },
  {
    type: 'QuotaExceededError',
    message: "Failed to execute 'setItem' on 'Storage': the quota is exceeded",
    code: 'localStorage.setItem(key, JSON.stringify(state));'
  }
] as const;

const CLIENT_PLACES = [
  {
    page: '/users',
    fn: 'UserListComponent.applyFilters',
    file: 'src/app/features/users/components/user-list/user-list.component.ts',
    api: 'GET /api/v1/users/cursor'
  },
  {
    page: '/billing/plans',
    fn: 'PricingPageComponent.onChoose',
    file: 'src/app/features/billing/components/pricing-page/pricing-page.component.ts',
    api: 'GET /api/v1/billing/plans'
  },
  {
    page: '/admin/audit-log',
    fn: 'AuditLogListComponent.toggle',
    file: 'src/app/features/admin/components/audit-log/audit-log-list.component.ts',
    api: 'GET /api/v1/admin/audit-logs'
  },
  {
    page: '/profile',
    fn: 'ProfileComponent.onSubmit',
    file: 'src/app/features/auth/components/profile/profile.component.ts',
    api: 'PATCH /api/v1/auth/profile'
  },
  {
    page: '/admin/feature-flags',
    fn: 'FeatureFlagListComponent.toggleFlag',
    file: 'src/app/features/admin/components/feature-flags/feature-flag-list/feature-flag-list.component.ts',
    api: 'GET /api/v1/admin/feature-flags/cursor'
  }
] as const;

const SERVER_FAILURES = [
  {
    type: 'QueryFailedError',
    message: 'canceling statement due to statement timeout'
  },
  {
    type: 'TypeError',
    message: "Cannot read properties of null (reading 'id')"
  },
  { type: 'Error', message: 'connect ECONNREFUSED 10.0.0.12:6379' },
  {
    type: 'TimeoutError',
    message: 'The operation was aborted due to timeout'
  }
] as const;

const SERVER_ROUTES = [
  {
    method: 'GET',
    route: '/api/v1/users/:id',
    fn: 'UsersService.findOne',
    file: 'modules/users/services/users.service'
  },
  {
    method: 'POST',
    route: '/api/v1/billing/checkout',
    fn: 'BillingUserService.checkout',
    file: 'modules/billing/services/billing-user.service'
  },
  {
    method: 'PATCH',
    route: '/api/v1/admin/feature-flags/:id',
    fn: 'FeatureFlagService.update',
    file: 'modules/feature-flags/services/feature-flag.service'
  },
  {
    method: 'DELETE',
    route: '/api/v1/roles/:id',
    fn: 'RoleService.delete',
    file: 'modules/auth/services/role.service'
  }
] as const;

const SERVER_JOBS = [
  {
    logger: 'MailProcessor',
    logMessage: 'Mail job 412 to j***e@example.com failed (attempt 3)',
    fn: 'MailProcessor.process',
    file: 'modules/mail/mail.processor'
  },
  {
    logger: 'RenewalService',
    logMessage: `Renewal processing failed for subscription ${mockId('error-subscription')}`,
    fn: 'RenewalService.processSubscription',
    file: 'modules/billing/renewals/renewal.service'
  },
  {
    logger: 'BillingWebhookProcessor',
    logMessage: 'Billing webhook job 97 (reduce) failed (attempt 5)',
    fn: 'BillingWebhookProcessor.process',
    file: 'modules/billing/webhooks/billing-webhook.processor'
  },
  {
    logger: 'TokenCleanupService',
    logMessage: 'Error during token cleanup:',
    fn: 'RefreshTokenService.removeExpiredTokens',
    file: 'modules/auth/services/refresh-token.service'
  }
] as const;

const REFUSALS = [
  {
    key: ErrorKeys.AUTH.INVALID_CREDENTIALS,
    message: 'Invalid credentials',
    method: 'POST',
    route: '/api/v1/auth/login'
  },
  {
    key: ErrorKeys.USERS.EMAIL_EXISTS,
    message: 'User with this email already exists',
    method: 'POST',
    route: '/api/v1/users'
  },
  {
    key: ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS,
    message: 'Insufficient permissions',
    method: 'GET',
    route: '/api/v1/admin/audit-logs'
  },
  {
    key: ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT,
    message: 'Feature flag was modified by another request — reload and retry',
    method: 'PATCH',
    route: '/api/v1/admin/feature-flags/:id'
  },
  {
    key: ErrorKeys.BILLING.INSUFFICIENT_CREDITS,
    message: 'There are not enough credits for this use. Top up credits.',
    method: 'POST',
    route: '/api/v1/admin/billing/usage'
  },
  {
    key: ErrorKeys.AUTH.PASSWORD_BREACHED,
    message:
      'This password has appeared in a public data breach. Please choose a different one.',
    method: 'POST',
    route: '/api/v1/auth/register'
  },
  {
    key: ErrorKeys.USERS.NOT_FOUND,
    message: `User with ID ${mockId('/api/v1/users/:id')} not found`,
    method: 'GET',
    route: '/api/v1/users/:id'
  },
  {
    key: ErrorKeys.ROLES.CANNOT_DELETE_SYSTEM,
    message: 'Cannot delete system roles',
    method: 'DELETE',
    route: '/api/v1/roles/:id'
  },
  {
    key: ErrorKeys.BILLING.SUBSCRIPTION_BUSY,
    message: 'This subscription is already being updated. Please retry.',
    method: 'POST',
    route: '/api/v1/billing/subscription/change'
  },
  {
    key: ErrorKeys.AUTH.RESET_TOKEN_EXPIRED,
    message: 'Password reset token has expired. Please request a new one.',
    method: 'POST',
    route: '/api/v1/auth/reset-password'
  },
  {
    key: ErrorKeys.ROLES.NAME_EXISTS,
    message: 'Role with this name already exists',
    method: 'POST',
    route: '/api/v1/roles'
  },
  {
    key: ErrorKeys.BILLING.ALREADY_SUBSCRIBED,
    message:
      'You already have an active subscription. Cancel it before subscribing to another plan.',
    method: 'POST',
    route: '/api/v1/billing/checkout'
  },
  {
    key: ErrorKeys.AUTH.CAPTCHA_REQUIRED,
    message: 'Captcha verification is required',
    method: 'POST',
    route: '/api/v1/auth/forgot-password'
  },
  {
    key: ErrorKeys.FEATURE_FLAGS.KEY_EXISTS,
    message: 'Feature flag with this key already exists',
    method: 'POST',
    route: '/api/v1/admin/feature-flags'
  }
] as const;

const CLIENT_BROWSERS = [
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    windowWidth: 1440,
    windowHeight: 900,
    language: 'ru-RU'
  },
  {
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    windowWidth: 393,
    windowHeight: 852,
    language: 'en-US'
  },
  {
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
    windowWidth: 1920,
    windowHeight: 1080,
    language: 'de'
  }
] as const;

/** The nth pair of two lists; no pair repeats before each one was used. */
function pairAt<A, B>(
  first: readonly A[],
  second: readonly B[],
  n: number
): [A, B] {
  return [
    first[n % first.length],
    second[(n + Math.floor(n / first.length)) % second.length]
  ];
}

function clientSample(n: number): ErrorSample {
  const [failure, { page, fn, file, api }] = pairAt(
    CLIENT_FAILURES,
    CLIENT_PLACES,
    n
  );
  const { type, code } = failure;
  const noAnswer = type === 'NetworkError';
  // The browser names the call in the message of a call with no answer.
  const message = noAnswer ? `${api} ${failure.message}` : failure.message;
  const line = 40 + n * 7;
  const frames: ErrorStackFrame[] = [
    {
      function: fn,
      file,
      line,
      column: 18,
      inApp: true,
      source: { firstLine: line - 1, lines: ['  ) {', `    ${code}`, '  }'] }
    },
    {
      function: 'executeListenerWithErrorHandling',
      file: '/node_modules/@angular/core/fesm2022/core.mjs',
      line: 13_120,
      column: 12,
      inApp: false
    }
  ];

  return {
    source: 'client',
    level: 'error',
    type,
    message,
    culprit: clientErrorCulprit(frames),
    groupBy: clientErrorGroupBy({ message, frames }),
    hasUser: true,
    context: ({ at, requestId }) => {
      const before = (seconds: number): string =>
        new Date(at.getTime() - seconds * 1000).toISOString();
      const breadcrumbs: ErrorBreadcrumb[] = [
        { kind: 'navigation', at: before(12), message: page },
        {
          kind: 'http',
          at: before(11),
          message: api,
          ...(noAnswer ? { status: 0 } : { status: 200, requestId })
        },
        { kind: 'click', at: before(1), message: 'button' }
      ];

      return {
        stack: null,
        frames,
        breadcrumbs,
        page,
        occurredAt: before(0),
        ...CLIENT_BROWSERS[n % CLIENT_BROWSERS.length],
        online: !noAnswer,
        node: 'mock'
      };
    }
  };
}

function requestContext(
  method: string,
  route: string,
  status: number
): Record<string, unknown> {
  return {
    method,
    route,
    url: route.replace(':id', mockId(route)),
    status,
    headers: {
      host: 'localhost:3000',
      'accept-language': 'en',
      'user-agent': CLIENT_BROWSERS[0].userAgent
    },
    node: 'mock'
  };
}

interface ServerFailure {
  type: string;
  message: string;
  fn: string;
  file: string;
}

function serverStack({ type, message, fn, file }: ServerFailure): string {
  return [
    `${type}: ${message}`,
    `    at ${fn} (/app/dist/${file}.js:118:23)`,
    '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)'
  ].join('\n');
}

function serverFaultSample(n: number): ErrorSample {
  const [failure, { method, route, fn, file }] = pairAt(
    SERVER_FAILURES,
    SERVER_ROUTES,
    n
  );
  const stack = serverStack({ ...failure, fn, file });

  return {
    ...failure,
    source: 'server_http',
    level: 'error',
    culprit: `${fn} (${file})`,
    groupBy: [failure.message, `${file}#${fn}`],
    hasUser: true,
    context: () => ({
      stack,
      ...requestContext(method, route, 500),
      errorKey: ErrorKeys.GENERAL.INTERNAL_SERVER_ERROR
    })
  };
}

function refusalSample(n: number): ErrorSample {
  const { key, message, method, route } = REFUSALS[n % REFUSALS.length];
  const status = ERROR_STATUS[key];

  return {
    source: 'server_http',
    level: 'warning',
    type: key,
    message,
    culprit: null,
    groupBy: [String(status), method, route],
    hasUser: !route.startsWith('/api/v1/auth/'),
    context: () => ({
      stack: null,
      ...requestContext(method, route, status),
      errorKey: key
    })
  };
}

function backgroundSample(n: number): ErrorSample {
  const [failure, { logger, logMessage, fn, file }] = pairAt(
    SERVER_FAILURES,
    SERVER_JOBS,
    n
  );
  const stack = serverStack({ ...failure, fn, file });

  return {
    ...failure,
    source: 'server_background',
    level: 'error',
    culprit: `${fn} (${file})`,
    groupBy: [failure.message, `${file}#${fn}`],
    hasUser: false,
    context: () => ({ stack, logger, logMessage, node: 'mock' })
  };
}

// Two of five issues come from the browser. The lengths of the cycles below
// have no common factor, so each kind gets each status, count and age.
const SAMPLE_CYCLE = [
  { sampleOf: clientSample, perCycle: 2, offset: 0 },
  { sampleOf: serverFaultSample, perCycle: 1, offset: 0 },
  { sampleOf: clientSample, perCycle: 2, offset: 1 },
  { sampleOf: refusalSample, perCycle: 1, offset: 0 },
  { sampleOf: backgroundSample, perCycle: 1, offset: 0 }
] as const;

const STATUS_CYCLE: readonly ErrorIssueStatus[] = [
  'unresolved',
  'unresolved',
  'resolved',
  'unresolved',
  'ignored',
  'unresolved',
  'resolved'
];

const COUNT_CYCLE = [3, 1, 148, 12, 2, 37, 1, 1204, 6, 21, 5] as const;

const AGE_CYCLE = [
  35 * MINUTE_MS,
  9 * 60 * MINUTE_MS,
  4 * DAY_MS,
  45 * DAY_MS
] as const;

function sampleAt(index: number): ErrorSample {
  const { sampleOf, perCycle, offset } =
    SAMPLE_CYCLE[index % SAMPLE_CYCLE.length];

  return sampleOf(Math.floor(index / SAMPLE_CYCLE.length) * perCycle + offset);
}

function releaseAt(at: Date, now: number): string {
  const age = now - at.getTime();

  if (age < 4 * DAY_MS) return '3e8b33a';

  return age < 14 * DAY_MS ? '7ed4e7a' : 'b41c9d0';
}

export interface ErrorTrackingSeed {
  issues: MockErrorIssue[];
  events: MockErrorEvent[];
}

/**
 * The seeded issues, the last seen first, with the newest events of each one.
 * The times count back from `now`, so the list never looks out of date.
 */
export function generateErrorTracking(
  count: number,
  { userIds, now }: { userIds: readonly string[]; now: number }
): ErrorTrackingSeed {
  const issues: MockErrorIssue[] = [];
  const events: MockErrorEvent[] = [];

  for (let index = 0; index < count; index++) {
    const sample = sampleAt(index);
    const { source, level, type, message, culprit, groupBy } = sample;
    const id = mockId(`error-issue-${index}`);
    const status = STATUS_CYCLE[index % STATUS_CYCLE.length];
    const eventCount = COUNT_CYCLE[index % COUNT_CYCLE.length];
    const lastSeen =
      now -
      3 * MINUTE_MS -
      Math.round((index / count) ** 2 * OLDEST_LAST_SEEN_MS);
    const firstSeen =
      eventCount === 1
        ? lastSeen
        : lastSeen - AGE_CYCLE[index % AGE_CYCLE.length];
    const oldest = Math.max(firstSeen, now - OLDEST_EVENT_MS);
    // The retention removed at least the first event of an older issue.
    const stored = firstSeen < oldest ? eventCount - 1 : eventCount;
    const kept = Math.min(stored, EVENTS_PER_ISSUE);
    const times = Array.from(
      { length: kept },
      (_, k) =>
        new Date(
          Math.round(
            lastSeen - ((lastSeen - oldest) * k) / Math.max(stored - 1, 1)
          )
        )
    );
    // The newest event but one reopened the issue.
    const reopenedAt =
      status === 'unresolved' && index % 3 === 0 ? times[1] : undefined;

    issues.push({
      id,
      fingerprint: createHash('sha256')
        .update([source, type, ...groupBy].join('\n'))
        .digest('hex'),
      source,
      level,
      type,
      message,
      culprit,
      status,
      eventCount,
      createdAt: new Date(firstSeen).toISOString(),
      lastSeen: new Date(lastSeen).toISOString(),
      firstRelease: releaseAt(new Date(firstSeen), now),
      lastRelease: releaseAt(new Date(lastSeen), now),
      regressedAt: reopenedAt?.toISOString() ?? null,
      regressedRelease: reopenedAt ? releaseAt(reopenedAt, now) : null
    });

    for (const [k, at] of times.entries()) {
      const requestId = mockId(`error-request-${index}-${k}`);

      events.push({
        id: mockId(`error-event-${index}-${k}`),
        issueId: id,
        createdAt: at.toISOString(),
        release: releaseAt(at, now),
        requestId: source === 'server_http' ? requestId : null,
        userId: sample.hasUser ? userIds[(index + k) % userIds.length] : null,
        payload: { message, ...sample.context({ at, requestId }) }
      });
    }
  }

  return { issues, events };
}
