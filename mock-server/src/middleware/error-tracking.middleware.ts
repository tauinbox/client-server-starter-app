import { Router, type Request, type Response } from 'express';
import {
  ERROR_EVENT_LIST_QUERY,
  ERROR_ISSUE_DISTRIBUTION_EVENTS,
  ERROR_ISSUE_HISTORY_LIMIT,
  ERROR_ISSUE_LIST_QUERY,
  ERROR_ISSUE_STATUSES,
  ErrorKeys,
  type ErrorIssueStatus
} from '@app/shared/constants';
import type {
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueStatusDetails,
  ErrorIssueSummaryResponse,
  ListQuerySpec
} from '@app/shared/types';
import { encodeCursor } from '@app/shared/utils/cursor';
import {
  errorIssueDistribution,
  errorIssueStatusChange,
  eventUserAgent
} from '@app/shared/utils/error-issue-summary';
import { auditActor, permissionGuard } from '../helpers/auth.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import {
  listPage,
  listQueryErrors,
  parseListQuery,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';
import { cursorPaginate } from '../helpers/pagination.helpers';
import {
  requireUuid,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { getState, logAudit } from '../state';
import { oneOfErrors, unknownPropertyErrors } from '../utils/validation';

const router = Router();

/** Mirrors the `ListCursorQueryDto` checks of the validation pipe. */
function validListQuery(
  req: Request,
  res: Response,
  spec: ListQuerySpec
): Record<string, unknown> | null {
  const query = req.query as Record<string, unknown>;
  const errors = listQueryErrors(query, spec);

  if (errors.length > 0) {
    sendValidationError(res, 'query', errors);

    return null;
  }

  return query;
}

/** Mirrors `ErrorTrackingAdminService.findIssue`. */
function findIssue(res: Response, id: string): ErrorIssueResponse | null {
  const issue = getState().errorIssues.get(id);

  if (!issue) {
    sendError(
      res,
      ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND,
      'Error issue not found'
    );

    return null;
  }

  return issue;
}

/** The event is of the request, or one of its browser actions is the request. */
function namesRequest(
  { requestId, payload: { breadcrumbs } }: ErrorEventResponse,
  wanted: string
): boolean {
  return (
    requestId === wanted ||
    (Array.isArray(breadcrumbs) &&
      breadcrumbs.some(
        (crumb: { requestId?: unknown }) => crumb.requestId === wanted
      ))
  );
}

// GET /api/v1/admin/error-tracking/issues - mirrors ErrorTrackingAdminService.listIssues
router.get(
  '/issues',
  permissionGuard('search', 'ErrorTracking'),
  (req, res) => {
    const query = validListQuery(req, res, ERROR_ISSUE_LIST_QUERY);

    if (!query || rejectInvalidCursor(res, query)) return;

    const { requestId } = parseListQuery(query, ERROR_ISSUE_LIST_QUERY);
    const { errorIssues, errorEvents } = getState();
    const events = [...errorEvents.values()];
    const issues = [...errorIssues.values()].filter(
      ({ id }) =>
        !requestId ||
        events.some(
          (event) => event.issueId === id && namesRequest(event, requestId)
        )
    );

    res.json(listPage(issues, ERROR_ISSUE_LIST_QUERY, query));
  }
);

// GET /api/v1/admin/error-tracking/issues/:id - mirrors ErrorTrackingAdminService.findIssue
router.get(
  '/issues/:id',
  permissionGuard('search', 'ErrorTracking'),
  requireUuid('id'),
  (req, res) => {
    const issue = findIssue(res, String(req.params['id']));

    if (issue) res.json({ ...issue });
  }
);

// GET /api/v1/admin/error-tracking/issues/:id/summary - mirrors ErrorTrackingAdminService.summarize
router.get(
  '/issues/:id/summary',
  permissionGuard('search', 'ErrorTracking'),
  requireUuid('id'),
  (req, res) => {
    const issue = findIssue(res, String(req.params['id']));

    if (!issue) return;

    const { errorEvents, auditLogs } = getState();
    const events = [...errorEvents.values()]
      .filter(({ issueId }) => issueId === issue.id)
      .toSorted(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
      )
      .slice(0, ERROR_ISSUE_DISTRIBUTION_EVENTS)
      .map(({ release, userId, payload }) => ({
        release,
        userId,
        userAgent: eventUserAgent(payload)
      }));
    // The rows are in the order of their writes, also inside one millisecond.
    const history = auditLogs
      .filter(
        ({ action, targetId }) =>
          action === 'ERROR_ISSUE_STATUS_UPDATE' && targetId === issue.id
      )
      .slice(-ERROR_ISSUE_HISTORY_LIMIT)
      .toReversed()
      .map(errorIssueStatusChange);
    const summary: ErrorIssueSummaryResponse = {
      distribution: errorIssueDistribution(events),
      history
    };

    res.json(summary);
  }
);

// GET /api/v1/admin/error-tracking/issues/:id/events - mirrors ErrorTrackingAdminService.listEvents
router.get(
  '/issues/:id/events',
  permissionGuard('search', 'ErrorTracking'),
  requireUuid('id'),
  (req, res) => {
    const query = validListQuery(req, res, ERROR_EVENT_LIST_QUERY);

    if (!query) return;

    // The server decodes the cursor in `applyList`, after the issue lookup.
    const issue = findIssue(res, String(req.params['id']));

    if (!issue || rejectInvalidCursor(res, query)) return;

    const events: ErrorEventResponse[] = [
      ...getState().errorEvents.values()
    ].filter((event) => event.issueId === issue.id);

    res.json(listPage(events, ERROR_EVENT_LIST_QUERY, query));
  }
);

// GET /api/v1/admin/error-tracking/issues/:id/events/:eventId/neighbors - mirrors ErrorTrackingAdminService.findEventNeighbors
router.get(
  '/issues/:id/events/:eventId/neighbors',
  permissionGuard('search', 'ErrorTracking'),
  requireUuid('id', 'eventId'),
  (req, res) => {
    const issue = findIssue(res, String(req.params['id']));

    if (!issue) return;

    const { errorEvents } = getState();
    const event = errorEvents.get(String(req.params['eventId']));

    if (event?.issueId !== issue.id) {
      sendError(
        res,
        ErrorKeys.ERROR_TRACKING.EVENT_NOT_FOUND,
        'Error event not found'
      );

      return;
    }

    const events = [...errorEvents.values()].filter(
      ({ issueId }) => issueId === issue.id
    );
    const cursor = encodeCursor({ sortValue: event.createdAt, id: event.id });
    const nearest = (sortOrder: 'asc' | 'desc') =>
      cursorPaginate(events, {
        cursor,
        limit: 1,
        sortBy: 'createdAt',
        sortOrder
      }).data.at(0)?.id ?? null;
    const neighbors: ErrorEventNeighborsResponse = {
      previousId: nearest('desc'),
      nextId: nearest('asc')
    };

    res.json(neighbors);
  }
);

// PATCH /api/v1/admin/error-tracking/issues/:id - mirrors ErrorTrackingAdminService.setStatus
router.patch(
  '/issues/:id',
  permissionGuard('update', 'ErrorTracking'),
  requireUuid('id'),
  (req, res) => {
    const body = (req.body ?? {}) as { status?: unknown };
    const errors = [
      ...unknownPropertyErrors(req.body, ['status']),
      ...oneOfErrors('status', body.status, { values: ERROR_ISSUE_STATUSES })
    ];

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const issue = findIssue(res, String(req.params['id']));

    if (!issue) return;

    const status = body.status as ErrorIssueStatus;

    // A repeat of the current status changes nothing and writes no audit row.
    if (issue.status !== status) {
      const previousStatus = issue.status;

      issue.status = status;
      logAudit('ERROR_ISSUE_STATUS_UPDATE', {
        ...auditActor(req),
        targetId: issue.id,
        targetType: 'ErrorIssue',
        details: {
          status,
          previousStatus,
          release: issue.lastRelease,
          regression: false
        } satisfies ErrorIssueStatusDetails
      });
    }

    res.json({ ...issue });
  }
);

export default router;
