import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type { ListFilterOption } from '@shared/forms/nxs-list-filters/nxs-list-filters.component';

/** The order of the groups in the action filter. */
const AUDIT_ACTION_GROUPS = [
  'signIn',
  'account',
  'mfa',
  'users',
  'access',
  'featureFlags',
  'billing',
  'system'
] as const;

type AuditActionGroup = (typeof AUDIT_ACTION_GROUPS)[number];

/** A Record, so a new action does not compile until it has a group. */
const GROUP_OF: Record<AuditAction, AuditActionGroup> = {
  [AuditAction.USER_LOGIN_SUCCESS]: 'signIn',
  [AuditAction.USER_LOGIN_FAILURE]: 'signIn',
  [AuditAction.USER_LOGOUT]: 'signIn',
  [AuditAction.TOKEN_REFRESH_FAILURE]: 'signIn',
  [AuditAction.TOKEN_REUSE_DETECTED]: 'signIn',
  [AuditAction.SESSION_REVOKE]: 'signIn',
  [AuditAction.STEP_UP_FAILURE]: 'signIn',
  [AuditAction.OAUTH_LINK]: 'signIn',
  [AuditAction.OAUTH_UNLINK]: 'signIn',
  [AuditAction.OAUTH_LINK_FAILURE]: 'signIn',
  [AuditAction.USER_REGISTER]: 'account',
  [AuditAction.USER_REGISTER_CONFLICT]: 'account',
  [AuditAction.USER_EMAIL_CHANGE_REQUEST]: 'account',
  [AuditAction.USER_EMAIL_CHANGE_COMPLETE]: 'account',
  [AuditAction.EMAIL_VERIFICATION_RESEND]: 'account',
  [AuditAction.EMAIL_VERIFIED]: 'account',
  [AuditAction.PASSWORD_CHANGE]: 'account',
  [AuditAction.PASSWORD_RESET_REQUEST]: 'account',
  [AuditAction.PASSWORD_RESET_COMPLETE]: 'account',
  [AuditAction.MFA_ENABLE]: 'mfa',
  [AuditAction.MFA_DISABLE]: 'mfa',
  [AuditAction.MFA_CHALLENGE_FAILURE]: 'mfa',
  [AuditAction.MFA_RECOVERY_CODE_USED]: 'mfa',
  [AuditAction.MFA_RECOVERY_CODES_REGENERATED]: 'mfa',
  [AuditAction.MFA_RESET_BY_ADMIN]: 'mfa',
  [AuditAction.USER_CREATE]: 'users',
  [AuditAction.USER_UPDATE]: 'users',
  [AuditAction.USER_DELETE]: 'users',
  [AuditAction.USER_RESTORE]: 'users',
  [AuditAction.ROLE_CREATE]: 'access',
  [AuditAction.ROLE_UPDATE]: 'access',
  [AuditAction.ROLE_DELETE]: 'access',
  [AuditAction.ROLE_ASSIGN]: 'access',
  [AuditAction.ROLE_UNASSIGN]: 'access',
  [AuditAction.PERMISSION_ASSIGN]: 'access',
  [AuditAction.PERMISSION_UNASSIGN]: 'access',
  [AuditAction.PERMISSION_CHECK_FAILURE]: 'access',
  [AuditAction.PERMISSION_GRANT_DENIED]: 'access',
  [AuditAction.ACTION_CREATE]: 'access',
  [AuditAction.ACTION_UPDATE]: 'access',
  [AuditAction.ACTION_DELETE]: 'access',
  [AuditAction.RESOURCE_UPDATE]: 'access',
  [AuditAction.RESOURCE_SYNC]: 'access',
  [AuditAction.RESOURCE_RESTORE]: 'access',
  [AuditAction.FEATURE_FLAG_CREATE]: 'featureFlags',
  [AuditAction.FEATURE_FLAG_UPDATE]: 'featureFlags',
  [AuditAction.FEATURE_FLAG_DELETE]: 'featureFlags',
  [AuditAction.FEATURE_FLAG_TOGGLE]: 'featureFlags',
  [AuditAction.FEATURE_FLAG_RULES_REPLACE]: 'featureFlags',
  [AuditAction.BILLING_CATALOG_CHANGE]: 'billing',
  [AuditAction.BILLING_SUBSCRIPTION_CANCEL]: 'billing',
  [AuditAction.BILLING_INVOICE_REFUND]: 'billing',
  [AuditAction.BILLING_WEBHOOK_EVENT_REPLAY]: 'billing',
  [AuditAction.BILLING_USAGE_RECORD]: 'billing',
  [AuditAction.BILLING_TERMS_ACCEPT]: 'billing',
  [AuditAction.BILLING_PAYMENT_METHOD_REMOVE]: 'billing',
  [AuditAction.REGION_STATUS_UPDATE]: 'system',
  [AuditAction.ERROR_ISSUE_STATUS_UPDATE]: 'system'
};

/** The options of the action filter: by group, then by name. */
export function auditActionOptions(
  actions: readonly AuditAction[]
): ListFilterOption<AuditAction>[] {
  const rank = (action: AuditAction): number =>
    AUDIT_ACTION_GROUPS.indexOf(GROUP_OF[action]);

  return actions
    .toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((action) => ({
      value: action,
      label: action,
      literal: true,
      group: 'admin.auditLog.actionGroup.' + GROUP_OF[action]
    }));
}
