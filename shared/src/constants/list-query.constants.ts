import type {
  ListFilters,
  ListQuery,
  ListQuerySpec
} from '../types/list-query.types';
import { AuditAction } from '../enums/audit-action.enum';
import { APP_ENVIRONMENTS } from './environment.constants';
import {
  ERROR_ISSUE_STATUSES,
  ERROR_LEVELS,
  ERROR_SOURCES
} from './error-tracking.constants';
import {
  ALLOWED_AUDIT_LOG_SORT_COLUMNS,
  ALLOWED_ERROR_EVENT_SORT_COLUMNS,
  ALLOWED_ERROR_ISSUE_SORT_COLUMNS,
  ALLOWED_FEATURE_FLAG_SORT_COLUMNS,
  ALLOWED_INVOICE_SORT_COLUMNS,
  ALLOWED_RESOURCE_SORT_COLUMNS,
  ALLOWED_ROLE_SORT_COLUMNS,
  ALLOWED_SUBSCRIPTION_SORT_COLUMNS,
  ALLOWED_USER_NOTIFICATION_SORT_COLUMNS
} from './sort-columns.constants';
import { ALLOWED_USER_SORT_COLUMNS } from './user.constants';

/**
 * Cap for `q` and for every text filter of a list. The searchable values are
 * capped at 255 on write, so a longer needle cannot match anything - accepting
 * it only builds a larger ILIKE pattern.
 */
export const MAX_LIST_FILTER_LENGTH = 255;

export const USER_LIST_QUERY = {
  search: ['email', 'name', 'id'],
  filters: {
    email: { kind: 'contains' },
    name: { kind: 'contains' },
    ids: { kind: 'uuidList', field: 'id' },
    isActive: { kind: 'boolean' },
    isEmailVerified: { kind: 'boolean' },
    mfaEnabled: { kind: 'isSet', field: 'totpEnabledAt' },
    hasPassword: { kind: 'isSet', field: 'password' },
    isLocked: { kind: 'inFuture', field: 'lockedUntil' }
  },
  params: {
    /** Users that have a role with this exact name (a join). */
    role: { kind: 'equals' },
    /** Soft-deleted users are listed too (a scope switch). */
    includeDeleted: { kind: 'boolean' }
  },
  sort: ALLOWED_USER_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const FEATURE_FLAG_LIST_QUERY = {
  search: ['key', 'description'],
  filters: {
    enabled: { kind: 'boolean' },
    public: { kind: 'boolean' },
    environment: {
      kind: 'scopeIncludes',
      field: 'environments',
      values: APP_ENVIRONMENTS
    }
  },
  sort: ALLOWED_FEATURE_FLAG_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const ROLE_LIST_QUERY = {
  search: ['name', 'description'],
  filters: {
    isSystem: { kind: 'boolean' }
  },
  sort: ALLOWED_ROLE_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const RESOURCE_LIST_QUERY = {
  search: ['displayName', 'name', 'subject', 'description'],
  filters: {
    isOrphaned: { kind: 'boolean' }
  },
  sort: ALLOWED_RESOURCE_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const SUBSCRIPTION_LIST_QUERY = {
  search: [],
  filters: {},
  sort: ALLOWED_SUBSCRIPTION_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const INVOICE_LIST_QUERY = {
  search: [],
  filters: {},
  sort: ALLOWED_INVOICE_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const USER_NOTIFICATION_LIST_QUERY = {
  search: [],
  filters: {},
  sort: ALLOWED_USER_NOTIFICATION_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const AUDIT_LOG_LIST_QUERY = {
  search: ['actorEmail', 'targetId', 'ipAddress', 'requestId'],
  filters: {
    action: { kind: 'oneOf', values: Object.values(AuditAction) }
  },
  sort: ALLOWED_AUDIT_LOG_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export const ERROR_ISSUE_LIST_QUERY = {
  search: ['type', 'message', 'culprit'],
  filters: {
    status: { kind: 'oneOf', values: ERROR_ISSUE_STATUSES },
    level: { kind: 'oneOf', values: ERROR_LEVELS },
    source: { kind: 'oneOf', values: ERROR_SOURCES },
    /** A new event reopened the resolved issue. */
    regressed: { kind: 'isSet', field: 'regressedAt' }
  },
  params: {
    /** Issues with an event of this exact request id, or an action of it (a join). */
    requestId: { kind: 'equals' }
  },
  sort: ALLOWED_ERROR_ISSUE_SORT_COLUMNS
} as const satisfies ListQuerySpec;

/** The events of one issue; the route names the issue. */
export const ERROR_EVENT_LIST_QUERY = {
  search: [],
  filters: {
    /** The issue page opens one event by its id (`?event=`). */
    ids: { kind: 'uuidList', field: 'id' }
  },
  sort: ALLOWED_ERROR_EVENT_SORT_COLUMNS
} as const satisfies ListQuerySpec;

export type UserListQuery = ListQuery<typeof USER_LIST_QUERY>;
export type UserListFilters = ListFilters<typeof USER_LIST_QUERY>;
export type FeatureFlagListQuery = ListQuery<typeof FEATURE_FLAG_LIST_QUERY>;
export type RoleListQuery = ListQuery<typeof ROLE_LIST_QUERY>;
export type ResourceListQuery = ListQuery<typeof RESOURCE_LIST_QUERY>;
export type AuditLogListQuery = ListQuery<typeof AUDIT_LOG_LIST_QUERY>;
export type ErrorIssueListFilters = ListFilters<typeof ERROR_ISSUE_LIST_QUERY>;
export type ErrorEventListQuery = ListQuery<typeof ERROR_EVENT_LIST_QUERY>;
