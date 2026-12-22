import { Router } from 'express';
import { auditContext } from '../helpers/audit-context.helpers';
import { changedFields, withChanges } from '@app/shared/utils/changed-fields';
import {
  grantableActionNames,
  reofferedActionNames
} from '@app/shared/utils/grantable-actions';
import { pushToAll } from '../sse-hub';
import { ErrorKeys, RESOURCE_LIST_QUERY } from '@app/shared/constants';
import {
  listPage,
  listQueryErrors,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';

import { getState, logAudit, toResourceResponse } from '../state';
import {
  assertInstancePermission,
  permissionGuard
} from '../helpers/auth.helpers';
import { assertCanWiden } from '../helpers/grant-scope.helpers';
import type { AuthenticatedRequest } from '../types';
import {
  requireUuid,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import { refuseSettingsWrite } from '../helpers/region.helpers';
import {
  optionalBodyErrors,
  stringArrayErrors,
  stringErrors,
  trimmedStringErrors,
  unknownPropertyErrors
} from '../utils/validation';

const router = Router();

// GET /api/v1/rbac/resources/cursor
router.get(
  '/resources/cursor',
  permissionGuard('read', 'Permission'),
  (req, res) => {
    const query = req.query as Record<string, unknown>;
    const errors = listQueryErrors(query, RESOURCE_LIST_QUERY);

    if (errors.length > 0) {
      sendValidationError(res, 'query', errors);

      return;
    }

    if (rejectInvalidCursor(res, query)) return;

    const page = listPage(
      Array.from(getState().resources.values()),
      RESOURCE_LIST_QUERY,
      query
    );

    res.json({ data: page.data.map(toResourceResponse), meta: page.meta });
  }
);

// GET /api/v1/rbac/resources
router.get('/resources', permissionGuard('read', 'Permission'), (_req, res) => {
  const resources = Array.from(getState().resources.values())
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(toResourceResponse);

  res.json(resources);
});

// POST /api/v1/rbac/resources/:id/restore
router.post(
  '/resources/:id/restore',
  permissionGuard('update', 'Permission'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();
    const resource = state.resources.get(id);

    if (!resource) {
      sendError(res, ErrorKeys.RESOURCES.NOT_FOUND, 'Resource not found');

      return;
    }

    // `ResourceService.restore` raises `CANNOT_RESTORE`, so it sits below
    // the instance check on the server.
    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Permission',
        record: resource,
        targetType: 'Resource'
      })
    ) {
      return;
    }

    if (!resource.isRegistered) {
      sendError(
        res,
        ErrorKeys.RESOURCES.CANNOT_RESTORE,
        `Cannot restore resource "${resource.name}": its @RegisterResource controller is not registered. Restore the controller code first.`
      );

      return;
    }

    if (!resource.isOrphaned) {
      sendError(
        res,
        ErrorKeys.RESOURCES.NOT_ORPHANED,
        `Resource "${resource.name}" is not orphaned, so there is nothing to restore`
      );

      return;
    }

    const woken = grantableActionNames(resource);

    if (!assertCanWiden(req, res, { resource, reEnabled: woken })) {
      return;
    }

    if (refuseSettingsWrite(res)) return;

    resource.isOrphaned = false;
    // As the settings change log of the server: a change of a resource row is
    // one broadcast.
    pushToAll({ type: 'permissions_updated' });

    const actor = (req as AuthenticatedRequest).user;

    logAudit('RESOURCE_RESTORE', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Resource',
      context: auditContext(req)
    });

    res.json(toResourceResponse(resource));
  }
);

// PATCH /api/v1/rbac/resources/:id
router.patch(
  '/resources/:id',
  permissionGuard('update', 'Permission'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();

    const { description, allowedActionNames } = req.body;
    const rawDisplayName: unknown = req.body.displayName;

    // The server's global pipe runs before the handler, so a malformed body
    // fails the DTO whether or not the resource exists, and it reports every
    // violation at once, in DTO declaration order.
    const errors = optionalBodyErrors(req.body, [
      ...unknownPropertyErrors(req.body, [
        'displayName',
        'description',
        'allowedActionNames'
      ]),
      ...trimmedStringErrors('displayName', rawDisplayName, {
        max: 100,
        notEmpty: true,
        optional: 'definedOnly'
      }),
      ...stringErrors('description', description, {
        max: 500,
        optional: 'nullable'
      }),
      ...stringArrayErrors('allowedActionNames', allowedActionNames, {
        maxItems: 100,
        maxItemLength: 50,
        optional: 'nullable'
      })
    ]);

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const displayName =
      typeof rawDisplayName === 'string' ? rawDisplayName.trim() : undefined;

    const resource = state.resources.get(id);

    if (!resource) {
      sendError(res, ErrorKeys.RESOURCES.NOT_FOUND, 'Resource not found');

      return;
    }

    // The record after the write is checked too, as on the server.
    const after = withChanges(resource, {
      displayName,
      description,
      allowedActionNames
    });

    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Permission',
        record: resource,
        targetType: 'Resource'
      }) ||
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Permission',
        record: after,
        targetType: 'Resource'
      })
    ) {
      return;
    }

    // Mirrors ResourceService.update: an admin may offer fewer actions than
    // the code checks, never one it does not check.
    const undeclared = ((allowedActionNames as string[] | null) ?? []).filter(
      (name) => !resource.actionNames.includes(name)
    );

    if (undeclared.length > 0) {
      sendError(
        res,
        ErrorKeys.RESOURCES.ACTION_NOT_DECLARED,
        `Resource "${resource.name}" does not check the actions: ${undeclared.join(', ')}`
      );

      return;
    }

    if (
      allowedActionNames !== undefined &&
      !assertCanWiden(req, res, {
        resource,
        reEnabled: reofferedActionNames(
          resource,
          allowedActionNames as string[] | null
        )
      })
    ) {
      return;
    }

    if (refuseSettingsWrite(res)) return;

    const changed = changedFields(resource, {
      displayName,
      description,
      allowedActionNames
    });

    if (displayName !== undefined) {
      resource.displayName = displayName;
    }

    if (description !== undefined) {
      resource.description = description;
    }

    if (allowedActionNames !== undefined) {
      resource.allowedActionNames = allowedActionNames;
    }

    // As the settings change log of the server: a change of the resource row
    // is one broadcast, and an update that changes nothing pushes nothing.
    if (changed.length > 0) {
      pushToAll({ type: 'permissions_updated' });
    }

    const actor = (req as AuthenticatedRequest).user;

    logAudit('RESOURCE_UPDATE', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Resource',
      details: { changedFields: changed },
      context: auditContext(req)
    });

    res.json(toResourceResponse(resource));
  }
);

export default router;
