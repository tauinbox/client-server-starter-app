import { Router, type Request, type Response } from 'express';
import {
  ERROR_EVENT_LIST_QUERY,
  ERROR_ISSUE_LIST_QUERY,
  ERROR_ISSUE_STATUSES,
  ErrorKeys,
  type ErrorIssueStatus
} from '@app/shared/constants';
import type {
  ErrorEventResponse,
  ErrorIssueResponse,
  ListQuerySpec
} from '@app/shared/types';
import { auditActor, permissionGuard } from '../helpers/auth.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import {
  listPage,
  listQueryErrors,
  parseListQuery,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';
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
        details: { status, previousStatus }
      });
    }

    res.json({ ...issue });
  }
);

export default router;
