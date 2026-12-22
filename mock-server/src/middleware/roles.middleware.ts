import { Router, type Request, type Response } from 'express';
import { auditContext } from '../helpers/audit-context.helpers';
import { randomUUID } from 'crypto';
import {
  ErrorKeys,
  type ErrorKey,
  ROLE_LIST_QUERY,
  ROLE_NAME_MAX_LENGTH,
  SYSTEM_ROLES
} from '@app/shared/constants';
import {
  listPage,
  listQueryErrors,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';

import type { PermissionCondition } from '@app/shared/types';
import { findCustomQueryError } from '@app/shared/utils/mongo-query-safety';
import { changedFields, withChanges } from '@app/shared/utils/changed-fields';
import { grantableActionNames } from '@app/shared/utils/grantable-actions';
import { permissionIdOf } from '@app/shared/utils/permission-id';
import {
  findConditionActionError,
  findConditionFieldError,
  findConditionSupportError,
  findFieldMatchShapeError,
  findOwnershipShapeError,
  findUserAttrShapeError
} from '@app/shared/utils/permission-condition-shape';
import {
  findUserById,
  getState,
  logAudit,
  revokeUserSessions,
  toPermissionResponse
} from '../state';
import {
  assertCanWriteUser,
  assertInstancePermission,
  isActorSuper,
  logRefusal,
  permissionGuard
} from '../helpers/auth.helpers';
import type { AuthenticatedRequest } from '../types';
import {
  isWithinUserRoleCeiling,
  sameConditions
} from '@app/shared/utils/grant-scope';
import { assertGrantScope, denyRowsOf } from '../helpers/grant-scope.helpers';
import { pushToUser } from '../sse-hub';
import {
  pushUserCrudEvent,
  pushUserListStale
} from '../helpers/user-list-events.helpers';
import { rewriteRoleNameInRules } from './feature-flags.middleware';
import {
  requireUuid,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { sendError, sendUserNotFound } from '../helpers/error-envelope.helpers';
import { refuseSettingsWrite } from '../helpers/region.helpers';
import {
  isUuidV4,
  nestedErrors,
  objectErrors,
  oneOfErrors,
  optionalBodyErrors,
  stringErrors,
  trimmedStringErrors,
  trimName,
  unknownPropertyErrors,
  type OptionalMode
} from '../utils/validation';

const router = Router();

/** The properties of `CreateRoleDto`; `UpdateRoleDto` is its partial. */
const ROLE_BODY_KEYS = ['name', 'description'];

/** The `@MaxLength` of `CreateRoleDto.description`. */
const ROLE_DESCRIPTION_MAX_LENGTH = 500;

// Mirrors CreateRoleDto. UpdateRoleDto makes `name` optional but refuses a
// null, so it passes `definedOnly`.
function roleBodyErrors(
  body: Record<string, unknown>,
  nameOptional?: OptionalMode
): string[] {
  return [
    ...unknownPropertyErrors(body, ROLE_BODY_KEYS),
    ...trimmedStringErrors('name', body['name'], {
      max: ROLE_NAME_MAX_LENGTH,
      notEmpty: true,
      optional: nameOptional
    }),
    ...stringErrors('description', body['description'], {
      max: ROLE_DESCRIPTION_MAX_LENGTH,
      optional: 'nullable'
    })
  ];
}

// Mirrors AssignRoleDto: `@IsNotEmpty() @IsString() @IsUUID('4')`, reported
// bottom-up.
function assignRoleErrors(body: Record<string, unknown>): string[] {
  const { roleId } = body;

  return [
    ...unknownPropertyErrors(body, ['roleId']),
    ...(isUuidV4(roleId) ? [] : ['roleId must be a UUID']),
    ...(typeof roleId === 'string' ? [] : ['roleId must be a string']),
    ...(roleId === undefined || roleId === null || roleId === ''
      ? ['roleId should not be empty']
      : [])
  ];
}

const CONDITION_KEYS = [
  'effect',
  'ownership',
  'fieldMatch',
  'userAttr',
  'custom'
];
const ASSIGN_PERMISSIONS_KEYS = ['permissionIds', 'conditions'];
const PERMISSION_ITEM_KEYS = ['permissionId', 'conditions'];
const SET_PERMISSIONS_KEYS = ['items'];
const MAX_PERMISSION_ITEMS = 500;

// Mirrors `@IsOptional() @IsObject() @Is<Branch>Shape()`, reported bottom-up.
function conditionBranchErrors(
  field: string,
  value: unknown,
  findShapeError: (value: unknown) => string | null
): string[] {
  if (value === undefined || value === null) return [];

  const shapeError = findShapeError(value);

  return [...(shapeError ? [shapeError] : []), ...objectErrors(field, value)];
}

// Mirrors `@IsOptional() @IsString() @IsSafeMongoQuery()`, reported bottom-up.
function customConditionErrors(value: unknown): string[] {
  if (value === undefined || value === null) return [];

  const queryError = findCustomQueryError(value);

  return [
    ...(queryError ? [queryError] : []),
    ...(typeof value === 'string' ? [] : ['custom must be a string'])
  ];
}

// Mirrors PermissionConditionDto, so a payload that fails the DTO on the real
// server cannot pass the mock and turn an e2e run false-green.
function conditionObjectErrors(path: string, value: object): string[] {
  const cond = value as Record<string, unknown>;

  return [
    ...unknownPropertyErrors(cond, CONDITION_KEYS),
    ...oneOfErrors('effect', cond['effect'], {
      values: ['allow', 'deny'],
      optional: 'nullable'
    }),
    ...conditionBranchErrors(
      'ownership',
      cond['ownership'],
      findOwnershipShapeError
    ),
    ...conditionBranchErrors(
      'fieldMatch',
      cond['fieldMatch'],
      findFieldMatchShapeError
    ),
    ...conditionBranchErrors(
      'userAttr',
      cond['userAttr'],
      findUserAttrShapeError
    ),
    ...customConditionErrors(cond['custom'])
  ].map((message) => `${path}.${message}`);
}

// Mirrors `@IsOptional() @IsObject() @ValidateNested()
// @Type(() => PermissionConditionDto)`.
function conditionsErrors(parentPath: string, value: unknown): string[] {
  if (value === undefined || value === null) return [];

  return nestedErrors('conditions', value, {
    parentPath,
    own: objectErrors('conditions', value),
    validate: conditionObjectErrors
  });
}

// Mirrors `@ArrayUniqueWithin(MAX_PERMISSION_ITEMS, identifier)`: a value that
// is not an array or is over the cap passes, a null or undefined item is its
// own key, and keys compare by value.
function isUniqueArray(
  value: unknown,
  identifier: (item: unknown) => unknown = (item) => item
): boolean {
  if (!Array.isArray(value) || value.length > MAX_PERMISSION_ITEMS) return true;

  const keys = value.map((item: unknown) =>
    item != null ? identifier(item) : item
  );

  return new Set(keys).size === keys.length;
}

// Mirrors AssignPermissionsDto. `permissionIds` carries `@IsArray()
// @ArrayNotEmpty() @ArrayMaxSize(MAX_PERMISSION_ITEMS)
// @ArrayUniqueWithin(MAX_PERMISSION_ITEMS) @IsUUID('4', { each: true })`,
// reported bottom-up.
function assignPermissionsErrors(body: Record<string, unknown>): string[] {
  const ids = body['permissionIds'];
  const isArray = Array.isArray(ids);

  return [
    ...unknownPropertyErrors(body, ASSIGN_PERMISSIONS_KEYS),
    ...((isArray ? ids : [ids]).some((id) => !isUuidV4(id))
      ? ['each value in permissionIds must be a UUID']
      : []),
    ...(isUniqueArray(ids)
      ? []
      : ["All permissionIds's elements must be unique"]),
    ...(!isArray || ids.length > MAX_PERMISSION_ITEMS
      ? [
          `permissionIds must contain no more than ${MAX_PERMISSION_ITEMS} elements`
        ]
      : []),
    ...(!isArray || ids.length === 0
      ? ['permissionIds should not be empty']
      : []),
    ...(isArray ? [] : ['permissionIds must be an array']),
    ...conditionsErrors('', body['conditions'])
  ];
}

// Mirrors PermissionItemDto.
function permissionItemErrors(path: string, value: object): string[] {
  const item = value as Record<string, unknown>;

  return [
    ...[
      ...unknownPropertyErrors(item, PERMISSION_ITEM_KEYS),
      ...(isUuidV4(item['permissionId']) ? [] : ['permissionId must be a UUID'])
    ].map((message) => `${path}.${message}`),
    ...conditionsErrors(path, item['conditions'])
  ];
}

// Mirrors SetPermissionsDto. `items` carries `@IsArray()
// @ArrayMaxSize(MAX_PERMISSION_ITEMS) @ArrayUniqueWithin(MAX_PERMISSION_ITEMS,
// permissionIdOf) @IsObject({ each: true }) @ValidateNested({ each: true })`.
function setPermissionsErrors(body: Record<string, unknown>): string[] {
  const { items } = body;
  const isArray = Array.isArray(items);
  const isPlainObject = (value: unknown): boolean =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  const own = [
    ...((isArray ? items : [items]).some((item) => !isPlainObject(item))
      ? ['each value in items must be an object']
      : []),
    ...(isUniqueArray(items, permissionIdOf)
      ? []
      : ["All items's elements must be unique"]),
    ...(!isArray || items.length > MAX_PERMISSION_ITEMS
      ? [`items must contain no more than ${MAX_PERMISSION_ITEMS} elements`]
      : []),
    ...(isArray ? [] : ['items must be an array'])
  ];

  return [
    ...unknownPropertyErrors(body, SET_PERMISSIONS_KEYS),
    ...nestedErrors('items', items, {
      parentPath: '',
      own,
      validate: permissionItemErrors,
      each: true
    })
  ];
}

// Mirrors RoleService.assertGrantsApplicable, in the same order: a grant that
// would enforce nothing is rejected on write instead of being stored. Unknown
// permission ids fall through to `UNKNOWN_PERMISSION`, as on the server.
function findGrantError(
  role: { name: string },
  { permissionId, conditions }: { permissionId: string; conditions?: unknown }
): { message: string; errorKey: ErrorKey } | null {
  const state = getState();
  const permission = state.permissions.get(permissionId);

  if (!permission) return null;

  const resource = state.resources.get(permission.resourceId);
  const action = state.actions.get(permission.actionId);

  if (!resource || !action) return null;

  const label = `${action.name}:${resource.subject}`;

  if (
    (conditions as PermissionCondition | null)?.effect !== 'deny' &&
    !grantableActionNames(resource).includes(action.name)
  ) {
    return {
      message: `Cannot grant ${label} - the resource does not offer this action`,
      errorKey: ErrorKeys.ROLES.ACTION_NOT_GRANTABLE
    };
  }

  const supportError = findConditionSupportError(
    action.name,
    resource.conditionalActionNames,
    conditions
  );

  if (supportError) {
    return {
      message: `Cannot grant ${label} - ${supportError}`,
      errorKey: ErrorKeys.ROLES.CONDITION_NOT_SUPPORTED
    };
  }

  const actionError = findConditionActionError(action.name, conditions);

  if (actionError) {
    return {
      message: `Cannot grant ${label} - ${actionError}`,
      errorKey: ErrorKeys.ROLES.CONDITION_NOT_APPLICABLE
    };
  }

  const fieldError = findConditionFieldError(resource.subject, conditions);

  if (fieldError) {
    return {
      message: `Cannot grant ${label} - ${fieldError}`,
      errorKey: ErrorKeys.ROLES.CONDITION_FIELD_UNKNOWN
    };
  }

  if (
    role.name === SYSTEM_ROLES.USER &&
    !isWithinUserRoleCeiling({
      resource: resource.name,
      action: action.name,
      conditions: conditions as PermissionCondition | null | undefined
    })
  ) {
    return {
      message: `Cannot grant ${label} to the ${SYSTEM_ROLES.USER} role - it holds only the self-service permissions`,
      errorKey: ErrorKeys.ROLES.GRANT_OUTSIDE_USER_ROLE
    };
  }

  return null;
}

// Mirrors RoleService.assertNotSystem: a super caller may change the grants of
// a system role, so refusing any other caller is a refusal by privilege.
function refuseSystemRole(req: Request, res: Response, roleId: string): void {
  logRefusal(req, (req as AuthenticatedRequest).user.id, {
    targetId: roleId,
    targetType: 'Role',
    details: { deniedAction: 'update', subject: 'Role', systemRole: true }
  });
  sendError(
    res,
    ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM,
    'Cannot modify system roles'
  );
}

// Mirrors RoleService.refuseSuperRole: no API path assigns or removes a super
// role, a super caller included.
function refuseSuperRole(
  req: Request,
  res: Response,
  { action, roleId }: { action: 'assign' | 'unassign'; roleId: string }
): void {
  logRefusal(req, (req as AuthenticatedRequest).user.id, {
    targetId: roleId,
    targetType: 'Role',
    details: { deniedAction: action, subject: 'Role', superRole: true }
  });

  if (action === 'assign') {
    sendError(
      res,
      ErrorKeys.ROLES.SUPER_ROLE_ASSIGN_FORBIDDEN,
      'Cannot assign super roles'
    );
  } else {
    sendError(
      res,
      ErrorKeys.ROLES.SUPER_ROLE_REMOVE_FORBIDDEN,
      'Cannot remove super roles'
    );
  }
}

// Notify every connected holder of a role that its effective permission set
// changed, so their client refreshes abilities without a reload. Mirrors the
// server's RolePermissionsChangedEvent fan-out (no token revocation).
export function notifyRoleHolders(roleName: string): void {
  for (const user of getState().users.values()) {
    if (user.roles.includes(roleName)) {
      pushToUser(user.id, { type: 'permissions_updated' });
    }
  }
}

// GET /api/v1/roles
// GET /api/v1/roles/cursor
router.get('/cursor', permissionGuard('read', 'Role'), (req, res) => {
  const query = req.query as Record<string, unknown>;
  const errors = listQueryErrors(query, ROLE_LIST_QUERY);

  if (errors.length > 0) {
    sendValidationError(res, 'query', errors);

    return;
  }

  if (rejectInvalidCursor(res, query)) return;

  res.json(
    listPage(Array.from(getState().roles.values()), ROLE_LIST_QUERY, query)
  );
});

router.get('/', permissionGuard('read', 'Role'), (_req, res) => {
  const roles = Array.from(getState().roles.values());

  res.json(roles.toSorted((a, b) => a.name.localeCompare(b.name)));
});

// GET /api/v1/roles/permissions
router.get('/permissions', permissionGuard('read', 'Role'), (_req, res) => {
  const state = getState();
  const permissions = Array.from(state.permissions.values())
    .map((p) => toPermissionResponse(p))
    .filter((p): p is NonNullable<typeof p> => p !== null);

  permissions.sort((a, b) => {
    const cmp = a.resource.name.localeCompare(b.resource.name);

    return cmp !== 0 ? cmp : a.action.name.localeCompare(b.action.name);
  });
  res.json(permissions);
});

// GET /api/v1/roles/:id/permissions
router.get(
  '/:id/permissions',
  permissionGuard('read', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();
    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'read',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    const rolePerms = state.rolePermissions
      .filter((rp) => rp.roleId === id)
      .map((rp) => {
        const permission = state.permissions.get(rp.permissionId);

        if (!permission) return null;

        const permResponse = toPermissionResponse(permission);

        if (!permResponse) return null;

        return {
          id: rp.id,
          roleId: rp.roleId,
          permissionId: rp.permissionId,
          permission: permResponse,
          conditions: rp.conditions
        };
      })
      .filter((rp): rp is NonNullable<typeof rp> => rp !== null);

    res.json(rolePerms);
  }
);

// GET /api/v1/roles/:id
router.get(
  '/:id',
  permissionGuard('read', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const role = getState().roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'read',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    res.json(role);
  }
);

// POST /api/v1/roles
router.post('/', permissionGuard('create', 'Role'), (req, res) => {
  const errors = roleBodyErrors(req.body);

  if (errors.length > 0) {
    sendValidationError(res, 'body', errors);

    return;
  }

  const { description } = req.body;
  // The validation above rejects a name that is not a string.
  const name = trimName(req.body.name) as string;

  // CreateRoleDto carries `name` and `description`; the service raises every
  // check below, so the instance check sits between the pipe and the service.
  if (
    !assertInstancePermission(req, res, {
      action: 'create',
      subjectName: 'Role',
      record: { name, description }
    })
  ) {
    return;
  }

  const state = getState();

  for (const existing of state.roles.values()) {
    if (existing.name === name) {
      sendError(
        res,
        ErrorKeys.ROLES.NAME_EXISTS,
        'Role with this name already exists'
      );

      return;
    }
  }

  if (refuseSettingsWrite(res)) return;

  const now = new Date().toISOString();
  const role = {
    id: randomUUID(),
    name,
    description: description ?? null,
    isSystem: false,
    isSuper: false,
    createdAt: now,
    updatedAt: now
  };

  state.roles.set(role.id, role);
  // A new role row is a settings change: the server pushes it to the user lists.
  pushUserListStale();

  const actor = (req as AuthenticatedRequest).user;

  logAudit('ROLE_CREATE', {
    actorId: actor.id,
    actorEmail: actor.email,
    targetId: role.id,
    targetType: 'Role',
    details: { name },
    context: auditContext(req)
  });

  res.status(201).json(role);
});

// PATCH /api/v1/roles/:id
router.patch(
  '/:id',
  permissionGuard('update', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();

    // The server's global ValidationPipe runs before the handler, so a body
    // that fails UpdateRoleDto is a validation error whether or not the role
    // exists.
    const errors = optionalBodyErrors(
      req.body,
      roleBodyErrors(req.body, 'definedOnly')
    );

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const { description } = req.body;
    // The validation above rejects any other type.
    const name = trimName(req.body.name) as string | undefined;

    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.update` raises `CANNOT_MODIFY_SYSTEM`, so it sits below the
    // instance check on the server. The record after the write is checked too.
    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Role',
        record: role
      }) ||
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Role',
        record: withChanges(role, { name, description })
      })
    ) {
      return;
    }

    if (role.isSystem) {
      sendError(
        res,
        ErrorKeys.ROLES.CANNOT_MODIFY_SYSTEM,
        'Cannot modify system roles'
      );

      return;
    }

    const renamed = name !== undefined && name !== role.name ? name : null;

    if (
      renamed !== null &&
      state.roles.values().some((existing) => existing.name === renamed)
    ) {
      sendError(
        res,
        ErrorKeys.ROLES.NAME_EXISTS,
        'Role with this name already exists'
      );

      return;
    }

    if (refuseSettingsWrite(res)) return;

    const changed = changedFields(role, { name, description });

    if (renamed !== null) {
      // Users hold role names here, where the server joins by role id, so
      // the holders follow the rename to keep the role.
      const oldName = role.name;

      role.name = renamed;

      for (const user of state.users.values()) {
        user.roles = user.roles.map((r) => (r === oldName ? role.name : r));
      }

      rewriteRoleNameInRules(oldName, role.name);
    }

    if (description !== undefined) {
      role.description = description;
    }

    // As the settings change log of the server: a change of the role row
    // reaches its holders and the user lists; an update that changes nothing
    // writes no log entry and pushes nothing.
    if (changed.length > 0) {
      notifyRoleHolders(role.name);
      pushUserListStale();
    }

    role.updatedAt = new Date().toISOString();

    const actor = (req as AuthenticatedRequest).user;

    logAudit('ROLE_UPDATE', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Role',
      details: { changedFields: changed },
      context: auditContext(req)
    });

    res.json(role);
  }
);

// DELETE /api/v1/roles/:id
router.delete(
  '/:id',
  permissionGuard('delete', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();
    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.delete` raises `CANNOT_DELETE_SYSTEM`, so it sits below the
    // instance check on the server.
    if (
      !assertInstancePermission(req, res, {
        action: 'delete',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    if (role.isSystem) {
      sendError(
        res,
        ErrorKeys.ROLES.CANNOT_DELETE_SYSTEM,
        'Cannot delete system roles'
      );

      return;
    }

    if (refuseSettingsWrite(res)) return;

    if (
      !assertGrantScope(req, res, {
        check: 'lift',
        roleId: id,
        items: denyRowsOf(id)
      })
    ) {
      return;
    }

    // Capture holders before unassigning — the loop below clears user.roles.
    const holderIds = Array.from(state.users.values())
      .filter((u) => u.roles.includes(role.name))
      .map((u) => u.id);

    // Remove role-permission associations
    state.rolePermissions = state.rolePermissions.filter(
      (rp) => rp.roleId !== id
    );

    // Remove role from users
    for (const user of state.users.values()) {
      user.roles = user.roles.filter((r) => r !== role.name);
    }

    state.roles.delete(id);
    rewriteRoleNameInRules(role.name, null);

    for (const userId of holderIds) {
      pushToUser(userId, { type: 'permissions_updated' });
    }

    pushUserListStale();

    const actor = (req as AuthenticatedRequest).user;

    logAudit('ROLE_DELETE', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Role',
      details: { name: role.name },
      context: auditContext(req)
    });

    res.send();
  }
);

// PUT /api/v1/roles/:id/permissions  — replaces the full permission set atomically
router.put(
  '/:id/permissions',
  permissionGuard('update', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();

    // SetPermissionsDto is validated by the server's global pipe before the
    // handler runs, so its shape checks precede the role lookup. Everything
    // that needs the role or the permission registry stays below `NOT_FOUND`.
    const errors = setPermissionsErrors(req.body);

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const { items } = req.body as {
      items: { permissionId: string; conditions?: unknown }[];
    };

    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.assertCanRole` runs above `assertNotSystem`, so the
    // instance check sits above `CANNOT_MODIFY_SYSTEM` on the server.
    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    if (role.isSystem && !isActorSuper(req)) {
      refuseSystemRole(req, res, role.id);

      return;
    }

    for (const item of items) {
      const error = findGrantError(role, item);

      if (error) {
        sendError(res, error.errorKey, error.message);

        return;
      }
    }

    // Mirror the server: unknown ids are refused before the existing set is
    // touched.
    const unknownItem = items.find(
      (item) => !state.permissions.has(item.permissionId)
    );

    if (unknownItem) {
      sendError(
        res,
        ErrorKeys.ROLES.UNKNOWN_PERMISSION,
        `Permission ${unknownItem.permissionId} not found`
      );

      return;
    }

    const grantItems = items.map((item) => ({
      permissionId: item.permissionId,
      conditions: (item.conditions as PermissionCondition | null) ?? null
    }));

    if (
      !assertGrantScope(req, res, {
        check: 'grant',
        roleId: id,
        items: grantItems
      })
    ) {
      return;
    }

    if (refuseSettingsWrite(res)) return;

    // A deny row survives a replace only when it is sent back unchanged.
    const liftedRows = denyRowsOf(id).filter(
      (row) =>
        !grantItems.some(
          (item) =>
            item.permissionId === row.permissionId &&
            sameConditions(item.conditions, row.conditions)
        )
    );

    if (
      !assertGrantScope(req, res, {
        check: 'lift',
        roleId: id,
        items: liftedRows
      })
    ) {
      return;
    }

    // Replace all existing assignments for this role
    state.rolePermissions = state.rolePermissions.filter(
      (rp) => rp.roleId !== id
    );

    for (const item of items) {
      state.rolePermissions.push({
        id: randomUUID(),
        roleId: id,
        permissionId: item.permissionId,
        conditions: (item.conditions as null) ?? null
      });
    }

    notifyRoleHolders(role.name);

    const actor = (req as AuthenticatedRequest).user;

    logAudit('PERMISSION_ASSIGN', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Role',
      details: { permissionIds: items.map((i) => i.permissionId) },
      context: auditContext(req)
    });

    res.send();
  }
);

// POST /api/v1/roles/:id/permissions
router.post(
  '/:id/permissions',
  permissionGuard('update', 'Role'),
  requireUuid('id'),
  (req, res) => {
    const id = req.params['id'] as string;
    const state = getState();

    // AssignPermissionsDto is validated by the server's global pipe before the
    // handler runs, so its shape checks precede the role lookup. Everything
    // that needs the role or the permission registry stays below `NOT_FOUND`.
    const errors = assignPermissionsErrors(req.body);

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const { permissionIds, conditions } = req.body;

    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.assertCanRole` runs above `assertNotSystem`, so the
    // instance check sits above `CANNOT_MODIFY_SYSTEM` on the server.
    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    if (role.isSystem && !isActorSuper(req)) {
      refuseSystemRole(req, res, role.id);

      return;
    }

    for (const permissionId of permissionIds as string[]) {
      const error = findGrantError(role, { permissionId, conditions });

      if (error) {
        sendError(res, error.errorKey, error.message);

        return;
      }
    }

    // Mirror the server: unknown ids fail with `UNKNOWN_PERMISSION` before
    // anything is written, then a duplicate pair maps to `UNIQUE_VIOLATION`
    // with no partial writes (single-transaction save on the server).
    const unknownId = (permissionIds as string[]).find(
      (permissionId) => !state.permissions.has(permissionId)
    );

    if (unknownId !== undefined) {
      sendError(
        res,
        ErrorKeys.ROLES.UNKNOWN_PERMISSION,
        `Permission ${unknownId} not found`
      );

      return;
    }

    const grantItems = (permissionIds as string[]).map((permissionId) => ({
      permissionId,
      conditions: (conditions as PermissionCondition | undefined) ?? null
    }));

    if (
      !assertGrantScope(req, res, {
        check: 'grant',
        roleId: id,
        items: grantItems
      })
    ) {
      return;
    }

    if (refuseSettingsWrite(res)) return;

    const duplicateId = (permissionIds as string[]).find((permissionId) =>
      state.rolePermissions.some(
        (rp) => rp.roleId === id && rp.permissionId === permissionId
      )
    );

    if (duplicateId !== undefined) {
      sendError(
        res,
        ErrorKeys.DB.UNIQUE_VIOLATION,
        'A record with this value already exists'
      );

      return;
    }

    for (const permissionId of permissionIds as string[]) {
      state.rolePermissions.push({
        id: randomUUID(),
        roleId: id,
        permissionId,
        conditions: conditions ?? null
      });
    }

    notifyRoleHolders(role.name);

    const actor = (req as AuthenticatedRequest).user;

    logAudit('PERMISSION_ASSIGN', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Role',
      details: { permissionIds },
      context: auditContext(req)
    });

    res.status(201).send();
  }
);

// DELETE /api/v1/roles/:id/permissions/:permissionId
router.delete(
  '/:id/permissions/:permissionId',
  permissionGuard('update', 'Role'),
  requireUuid('id', 'permissionId'),
  (req, res) => {
    const id = req.params['id'] as string;
    const permissionId = req.params['permissionId'] as string;
    const state = getState();
    const role = state.roles.get(id);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.assertCanRole` runs above `assertNotSystem`, so the
    // instance check sits above `CANNOT_MODIFY_SYSTEM` on the server.
    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    if (role.isSystem && !isActorSuper(req)) {
      refuseSystemRole(req, res, role.id);

      return;
    }

    if (refuseSettingsWrite(res)) return;

    const removedRows = denyRowsOf(id).filter(
      (row) => row.permissionId === permissionId
    );

    if (
      !assertGrantScope(req, res, {
        check: 'lift',
        roleId: id,
        items: removedRows
      })
    ) {
      return;
    }

    if (
      !state.rolePermissions.some(
        (rp) => rp.roleId === id && rp.permissionId === permissionId
      )
    ) {
      sendError(
        res,
        ErrorKeys.ROLES.PERMISSION_NOT_ASSIGNED,
        'The role does not hold this permission'
      );

      return;
    }

    state.rolePermissions = state.rolePermissions.filter(
      (rp) => !(rp.roleId === id && rp.permissionId === permissionId)
    );

    notifyRoleHolders(role.name);

    const actor = (req as AuthenticatedRequest).user;

    logAudit('PERMISSION_UNASSIGN', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: id,
      targetType: 'Role',
      details: { permissionId },
      context: auditContext(req)
    });

    res.send();
  }
);

// POST /api/v1/roles/assign/:userId
router.post(
  '/assign/:userId',
  permissionGuard('assign', 'Role'),
  requireUuid('userId'),
  (req, res) => {
    const userId = req.params['userId'] as string;
    // The server's global pipe runs before the handler, so a bad body is
    // refused whether or not the user exists.
    const errors = assignRoleErrors(req.body);

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const { roleId } = req.body;
    const state = getState();
    const user = findUserById(userId);

    if (!user) {
      sendUserNotFound(res, userId);

      return;
    }

    // The role id comes from the body, as on the server.
    const role = state.roles.get(roleId);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.UNKNOWN_ROLE, 'Role not found');

      return;
    }

    // `RoleService.assignRoleToUser` refuses a super role to every caller of
    // this route, a super caller included: no API path grants one.
    if (role.isSuper) {
      refuseSuperRole(req, res, { action: 'assign', roleId });

      return;
    }

    // `RoleService.assignRoleToUser` re-checks `update` on the target user,
    // and refuses a super target to a non-super caller, below the super-role
    // test and above the duplicate `UNIQUE_VIOLATION`.
    if (!assertCanWriteUser(req, res, { action: 'update', target: user })) {
      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'assign',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    // `RoleService.assignRoleToUser` checks the rows of the role before the
    // insert that raises the duplicate `UNIQUE_VIOLATION`.
    const roleRows = state.rolePermissions.filter((rp) => rp.roleId === roleId);

    if (
      !assertGrantScope(req, res, { check: 'grant', roleId, items: roleRows })
    ) {
      return;
    }

    // Mirror the server: a duplicate assignment hits the user_roles unique
    // constraint and maps to `UNIQUE_VIOLATION` before any side effect (no
    // token revocation, no audit entry, no SSE push).
    if (user.roles.includes(role.name)) {
      sendError(
        res,
        ErrorKeys.DB.UNIQUE_VIOLATION,
        'A record with this value already exists'
      );

      return;
    }

    user.roles.push(role.name);

    // Revoke tokens on any role change (mirrors UserRoleChangedListener)
    revokeUserSessions(user.id);

    const actor = (req as AuthenticatedRequest).user;

    logAudit('ROLE_ASSIGN', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: userId,
      targetType: 'User',
      details: { roleId },
      context: auditContext(req)
    });

    pushUserCrudEvent('updated', userId);
    // The server route is a @Post with no @HttpCode, so Nest answers 201.
    res.status(201).send();
  }
);

// DELETE /api/v1/roles/assign/:userId/:roleId
router.delete(
  '/assign/:userId/:roleId',
  permissionGuard('assign', 'Role'),
  requireUuid('userId', 'roleId'),
  (req, res) => {
    const userId = req.params['userId'] as string;
    const roleId = req.params['roleId'] as string;

    const state = getState();
    const user = findUserById(userId);

    if (!user) {
      sendUserNotFound(res, userId);

      return;
    }

    const role = state.roles.get(roleId);

    if (!role) {
      sendError(res, ErrorKeys.ROLES.NOT_FOUND, 'Role not found');

      return;
    }

    // `RoleService.removeRoleFromUser` refuses a super role to every caller of
    // this route, a super caller included: no API path removes one.
    if (role.isSuper) {
      refuseSuperRole(req, res, { action: 'unassign', roleId });

      return;
    }

    if (!assertCanWriteUser(req, res, { action: 'update', target: user })) {
      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'assign',
        subjectName: 'Role',
        record: role
      })
    ) {
      return;
    }

    if (
      !assertGrantScope(req, res, {
        check: 'lift',
        roleId,
        items: denyRowsOf(roleId)
      })
    ) {
      return;
    }

    if (!user.roles.includes(role.name)) {
      sendError(
        res,
        ErrorKeys.ROLES.ROLE_NOT_ASSIGNED,
        'The user does not hold this role'
      );

      return;
    }

    user.roles = user.roles.filter((r) => r !== role.name);

    // Revoke tokens on any role change (mirrors UserRoleChangedListener)
    revokeUserSessions(user.id);

    const actor = (req as AuthenticatedRequest).user;

    logAudit('ROLE_UNASSIGN', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: userId,
      targetType: 'User',
      details: { roleId },
      context: auditContext(req)
    });

    pushUserCrudEvent('updated', userId);
    res.send();
  }
);

export default router;
