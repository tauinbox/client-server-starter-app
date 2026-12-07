import type { PermissionCheck } from '@features/auth/casl/app-ability';
import {
  ADMIN_SECTIONS,
  type AdminSection
} from '@features/auth/casl/admin-panel-checks';

type SectionAccess = {
  hasPermissions: (check: PermissionCheck) => boolean;
  isFlagEnabled: (key: string) => boolean;
};

/** Whether the account may open the section now. */
export function isAdminSectionOpen(
  { check, flag }: AdminSection,
  { hasPermissions, isFlagEnabled }: SectionAccess
): boolean {
  return hasPermissions(check) && (flag === undefined || isFlagEnabled(flag));
}

/** The admin sections that the account may open now, in menu order. */
export function openAdminSections(access: SectionAccess): AdminSection[] {
  return ADMIN_SECTIONS.filter((section) =>
    isAdminSectionOpen(section, access)
  );
}
