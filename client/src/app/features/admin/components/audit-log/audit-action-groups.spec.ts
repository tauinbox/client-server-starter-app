import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { auditActionOptions } from './audit-action-groups';

describe('auditActionOptions', () => {
  it('keeps every action, each one in a group', () => {
    const options = auditActionOptions(Object.values(AuditAction));

    expect(options.map(({ value }) => value).toSorted()).toEqual(
      Object.values(AuditAction).toSorted()
    );
    expect(
      options.every(({ group }) =>
        group?.startsWith('admin.auditLog.actionGroup.')
      )
    ).toBe(true);
  });

  it('orders the options by group, then by name, so each group is one run', () => {
    const options = auditActionOptions([
      AuditAction.REGION_STATUS_UPDATE,
      AuditAction.USER_LOGOUT,
      AuditAction.MFA_ENABLE,
      AuditAction.OAUTH_LINK
    ]);

    expect(options.map(({ value, group }) => [value, group])).toEqual([
      [AuditAction.OAUTH_LINK, 'admin.auditLog.actionGroup.signIn'],
      [AuditAction.USER_LOGOUT, 'admin.auditLog.actionGroup.signIn'],
      [AuditAction.MFA_ENABLE, 'admin.auditLog.actionGroup.mfa'],
      [AuditAction.REGION_STATUS_UPDATE, 'admin.auditLog.actionGroup.system']
    ]);
  });
});
