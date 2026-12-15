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
import {
  optionalAuthentication,
  permissionGuard
} from '../helpers/auth.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import {
  listPage,
  listQueryErrors,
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

/** Mirrors `ErrorLogAdminService.findIssue`. */
function findIssue(res: Response, id: string): ErrorIssueResponse | null {
  const issue = getState().errorIssues.get(id);

  if (!issue) {
    sendError(
      res,
      ErrorKeys.ERROR_LOG.ISSUE_NOT_FOUND,
      'Error issue not found'
    );

    return null;
  }

  return issue;
}

// GET /api/v1/admin/error-logs/issues - mirrors ErrorLogAdminService.listIssues
router.get('/issues', permissionGuard('search', 'ErrorLog'), (req, res) => {
  const query = validListQuery(req, res, ERROR_ISSUE_LIST_QUERY);

  if (!query || rejectInvalidCursor(res, query)) return;

  const issues = [...getState().errorIssues.values()];

  res.json(listPage(issues, ERROR_ISSUE_LIST_QUERY, query));
});

// GET /api/v1/admin/error-logs/issues/:id - mirrors ErrorLogAdminService.findIssue
router.get(
  '/issues/:id',
  permissionGuard('search', 'ErrorLog'),
  requireUuid('id'),
  (req, res) => {
    const issue = findIssue(res, String(req.params['id']));

    if (issue) res.json({ ...issue });
  }
);

// GET /api/v1/admin/error-logs/issues/:id/events - mirrors ErrorLogAdminService.listEvents
router.get(
  '/issues/:id/events',
  permissionGuard('search', 'ErrorLog'),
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

// PATCH /api/v1/admin/error-logs/issues/:id - mirrors ErrorLogAdminService.setStatus
router.patch(
  '/issues/:id',
  permissionGuard('update', 'ErrorLog'),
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
      const auth = optionalAuthentication(req);

      issue.status = status;
      logAudit('ERROR_ISSUE_STATUS_UPDATE', {
        actorId: auth?.user.id ?? null,
        actorEmail: auth?.user.email ?? null,
        targetId: issue.id,
        targetType: 'ErrorIssue',
        details: { status, previousStatus }
      });
    }

    res.json({ ...issue });
  }
);

export default router;
