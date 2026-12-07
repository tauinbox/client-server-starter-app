import { Router } from 'express';
import { AUDIT_LOG_LIST_QUERY } from '@app/shared/constants';
import { permissionGuard } from '../helpers/auth.helpers';
import {
  listPage,
  listQueryErrors,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';
import { sendValidationError } from '../helpers/validation-error.helpers';
import { getState, toAuditLogResponse } from '../state';

const router = Router();

// GET /api/v1/admin/audit-logs - mirrors AuditLogListService.list
router.get('/', permissionGuard('search', 'AuditLog'), (req, res) => {
  const query = req.query as Record<string, unknown>;
  const errors = listQueryErrors(query, AUDIT_LOG_LIST_QUERY);

  if (errors.length > 0) {
    sendValidationError(res, 'query', errors);

    return;
  }

  if (rejectInvalidCursor(res, query)) return;

  const page = listPage(getState().auditLogs, AUDIT_LOG_LIST_QUERY, query);

  res.json({ data: page.data.map(toAuditLogResponse), meta: page.meta });
});

export default router;
