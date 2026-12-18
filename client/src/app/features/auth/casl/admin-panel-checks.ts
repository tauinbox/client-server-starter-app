import { BILLING_FLAG_KEY } from '@app/shared/constants';
import { AppRouteSegmentEnum } from '../../../app.route-segment.enum';
import type { PermissionCheck } from './app-ability';

export type AdminSection = {
  readonly segment: AppRouteSegmentEnum;
  readonly labelKey: string;
  readonly check: PermissionCheck;
  /** A public feature flag that must be on for the section to show. */
  readonly flag?: string;
};

/**
 * The sections of the admin panel, in menu order. Each section opens on its
 * own check, and an account that passes one of the checks is staff.
 */
export const ADMIN_SECTIONS: readonly AdminSection[] = [
  {
    segment: AppRouteSegmentEnum.Users,
    labelKey: 'sidenav.admin.users',
    check: { action: 'search', subject: 'User' }
  },
  {
    segment: AppRouteSegmentEnum.Roles,
    labelKey: 'sidenav.admin.roles',
    check: { action: 'read', subject: 'Role' }
  },
  {
    segment: AppRouteSegmentEnum.Resources,
    labelKey: 'sidenav.admin.resources',
    check: { action: 'read', subject: 'Permission' }
  },
  {
    segment: AppRouteSegmentEnum.FeatureFlags,
    labelKey: 'sidenav.admin.featureFlags',
    check: { action: 'search', subject: 'FeatureFlag' }
  },
  {
    segment: AppRouteSegmentEnum.Billing,
    labelKey: 'sidenav.admin.billing',
    check: { action: 'search', subject: 'Billing' },
    flag: BILLING_FLAG_KEY
  },
  {
    segment: AppRouteSegmentEnum.AuditLog,
    labelKey: 'sidenav.admin.auditLog',
    check: { action: 'search', subject: 'AuditLog' }
  },
  {
    segment: AppRouteSegmentEnum.ErrorTracking,
    labelKey: 'sidenav.admin.errorTracking',
    check: { action: 'search', subject: 'ErrorTracking' }
  }
];

export const ADMIN_PANEL_CHECKS: readonly PermissionCheck[] =
  ADMIN_SECTIONS.map(({ check }) => check);
