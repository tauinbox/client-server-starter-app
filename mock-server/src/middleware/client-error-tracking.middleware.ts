import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import {
  CLIENT_ERROR_LIMITS,
  ERROR_BREADCRUMB_KINDS
} from '@app/shared/constants';
import type {
  ClientErrorReport,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueStatusDetails
} from '@app/shared/types';
import { maskEmailsInText } from '@app/shared/utils/email';
import {
  clientErrorCulprit,
  clientErrorGroupBy,
  type ClientReporter,
  storedClientReport
} from '@app/shared/utils/error-grouping';
import { optionalAuthentication } from '../helpers/auth.helpers';
import { sendValidationError } from '../helpers/validation-error.helpers';
import { getState, logAudit } from '../state';
import {
  booleanErrors,
  intErrors,
  iso8601Errors,
  nestedErrors,
  oneOfErrors,
  stringErrors,
  unknownPropertyErrors
} from '../utils/validation';

const router = Router();

const FRAME_KEYS = ['function', 'file', 'line', 'column', 'inApp'] as const;
const BREADCRUMB_KEYS = [
  'kind',
  'at',
  'message',
  'status',
  'requestId'
] as const;
const REPORT_KEYS = [
  'type',
  'message',
  'frames',
  'breadcrumbs',
  'page',
  'release',
  'occurredAt',
  'windowWidth',
  'windowHeight',
  'language',
  'online'
] as const;

// `@ValidateIf((_, value) => value !== null)` skips only a null.
function nullableString(field: string, value: unknown): string[] {
  return value === null
    ? []
    : stringErrors(field, value, { max: CLIENT_ERROR_LIMITS.text });
}

function nullablePosition(field: string, value: unknown): string[] {
  return value === null
    ? []
    : intErrors(field, value, { min: 0, max: CLIENT_ERROR_LIMITS.position });
}

// Mirrors `@IsISO8601()` on a required field.
function requiredIso8601Errors(field: string, value: unknown): string[] {
  return value === undefined || value === null
    ? [`${field} must be a valid ISO 8601 date string`]
    : iso8601Errors(field, value);
}

// Mirrors `ClientErrorFrameDto`.
function frameErrors(path: string, frame: object): string[] {
  const f = frame as Record<string, unknown>;

  return [
    ...unknownPropertyErrors(f, FRAME_KEYS),
    ...nullableString('function', f['function']),
    ...nullableString('file', f['file']),
    ...nullablePosition('line', f['line']),
    ...nullablePosition('column', f['column']),
    ...booleanErrors('inApp', f['inApp'])
  ].map((message) => `${path}.${message}`);
}

// Mirrors `ClientErrorBreadcrumbDto`.
function breadcrumbErrors(path: string, breadcrumb: object): string[] {
  const b = breadcrumb as Record<string, unknown>;

  return [
    ...unknownPropertyErrors(b, BREADCRUMB_KEYS),
    ...oneOfErrors('kind', b['kind'], { values: ERROR_BREADCRUMB_KINDS }),
    ...requiredIso8601Errors('at', b['at']),
    ...stringErrors('message', b['message'], {
      max: CLIENT_ERROR_LIMITS.text
    }),
    ...intErrors('status', b['status'], {
      min: 0,
      max: CLIENT_ERROR_LIMITS.status,
      optional: 'nullable'
    }),
    ...stringErrors('requestId', b['requestId'], {
      max: CLIENT_ERROR_LIMITS.requestId,
      optional: 'nullable'
    })
  ].map((message) => `${path}.${message}`);
}

// Mirrors `@IsArray() @ArrayMaxSize(max) @ValidateNested({ each: true })`,
// plus `@ArrayNotEmpty()` when `notEmpty`, reported bottom-up.
function arrayErrors(
  field: string,
  value: unknown,
  rules: {
    parentPath: string;
    max: number;
    notEmpty?: boolean;
    validate: (path: string, value: object) => string[];
  }
): string[] {
  const isArray = Array.isArray(value);
  const own = [
    ...(!isArray || value.length > rules.max
      ? [`${field} must contain no more than ${rules.max} elements`]
      : []),
    ...(rules.notEmpty && (!isArray || value.length === 0)
      ? [`${field} should not be empty`]
      : []),
    ...(isArray ? [] : [`${field} must be an array`])
  ];

  return nestedErrors(field, value, {
    parentPath: rules.parentPath,
    own,
    validate: rules.validate,
    each: true
  });
}

// Mirrors `ClientErrorReportDto`, in the order of its properties.
function reportErrors(path: string, report: object): string[] {
  const r = report as Record<string, unknown>;
  const own = (messages: string[]): string[] =>
    messages.map((message) => `${path}.${message}`);

  return [
    ...own(unknownPropertyErrors(r, REPORT_KEYS)),
    ...own(stringErrors('type', r['type'], { max: CLIENT_ERROR_LIMITS.type })),
    ...own(
      stringErrors('message', r['message'], {
        max: CLIENT_ERROR_LIMITS.message
      })
    ),
    ...arrayErrors('frames', r['frames'], {
      parentPath: path,
      max: CLIENT_ERROR_LIMITS.frames,
      validate: frameErrors
    }),
    ...arrayErrors('breadcrumbs', r['breadcrumbs'], {
      parentPath: path,
      max: CLIENT_ERROR_LIMITS.breadcrumbs,
      validate: breadcrumbErrors
    }),
    ...own(stringErrors('page', r['page'], { max: CLIENT_ERROR_LIMITS.text })),
    ...own([
      ...stringErrors('release', r['release'], {
        max: CLIENT_ERROR_LIMITS.release
      }),
      ...requiredIso8601Errors('occurredAt', r['occurredAt']),
      ...['windowWidth', 'windowHeight'].flatMap((field) =>
        intErrors(field, r[field], {
          min: 0,
          max: CLIENT_ERROR_LIMITS.windowSize
        })
      ),
      ...stringErrors('language', r['language'], {
        max: CLIENT_ERROR_LIMITS.language
      }),
      ...booleanErrors('online', r['online'])
    ])
  ];
}

/** Mirrors `ErrorCaptureService.captureClient` and its flush, at once. */
function storeReport(
  report: ClientErrorReport,
  reporter: ClientReporter
): void {
  const state = getState();
  const stored = storedClientReport(report, reporter);
  const fingerprint = createHash('sha256')
    .update(
      [
        'client',
        report.type,
        ...clientErrorGroupBy({
          message: report.message,
          frames: stored.frames
        })
      ].join('\n')
    )
    .digest('hex');
  const now = new Date().toISOString();
  const message = maskEmailsInText(report.message);
  const culprit = clientErrorCulprit(stored.frames);
  let issue: ErrorIssueResponse | undefined = state.errorIssues
    .values()
    .find((existing) => existing.fingerprint === fingerprint);

  if (issue) {
    issue.eventCount += 1;
    issue.lastSeen = now;
    issue.message = message;
    issue.culprit = culprit ?? issue.culprit;
    issue.lastRelease = report.release;

    if (issue.status === 'resolved') {
      issue.status = 'unresolved';
      issue.regressedAt = now;
      issue.regressedRelease = report.release;
      logAudit('ERROR_ISSUE_STATUS_UPDATE', {
        targetId: issue.id,
        targetType: 'ErrorIssue',
        details: {
          status: 'unresolved',
          previousStatus: 'resolved',
          release: report.release,
          regression: true
        } satisfies ErrorIssueStatusDetails,
        // No request makes this change on the server: the flush does.
        context: { ip: undefined, requestId: undefined }
      });
    }
  } else {
    issue = {
      id: randomUUID(),
      fingerprint,
      source: 'client',
      level: 'error',
      type: report.type,
      message,
      culprit,
      status: 'unresolved',
      eventCount: 1,
      createdAt: now,
      lastSeen: now,
      firstRelease: report.release,
      lastRelease: report.release,
      regressedAt: null,
      regressedRelease: null
    };
    state.errorIssues.set(issue.id, issue);
  }

  const event: ErrorEventResponse = {
    id: randomUUID(),
    issueId: issue.id,
    createdAt: now,
    release: report.release,
    requestId: null,
    userId: reporter.userId,
    payload: { message, stack: null, ...stored, node: 'mock' }
  };

  state.errorEvents.set(event.id, event);
}

// POST /api/v1/error-tracking/client - mirrors ErrorTrackingController.report. The
// body limit is the parser of app.ts; the throttle is not mirrored.
router.post('/client', (req, res) => {
  const { body } = req as { body: unknown };
  const errors = [
    ...unknownPropertyErrors(body, ['reports']),
    ...arrayErrors('reports', (body as { reports?: unknown }).reports, {
      parentPath: '',
      max: CLIENT_ERROR_LIMITS.reports,
      notEmpty: true,
      validate: reportErrors
    })
  ];

  if (errors.length > 0) {
    sendValidationError(res, 'body', errors);

    return;
  }

  const reporter: ClientReporter = {
    userId: optionalAuthentication(req)?.user.id ?? null,
    userAgent: req.headers['user-agent']
  };

  for (const report of (body as { reports: ClientErrorReport[] }).reports) {
    storeReport(report, reporter);
  }

  res.status(204).end();
});

export default router;
