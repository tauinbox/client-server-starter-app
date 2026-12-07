import { describe, it, expect } from 'vitest';
import type { PermissionCheck } from '@features/auth/casl/app-ability';
import {
  ADMIN_PANEL_CHECKS,
  ADMIN_SECTIONS
} from '@features/auth/casl/admin-panel-checks';
import { openAdminSections } from './admin-sections';

function grants(...subjects: string[]): (check: PermissionCheck) => boolean {
  return ({ subject }) => subjects.includes(String(subject));
}

describe('openAdminSections', () => {
  it('returns the sections whose check passes, in menu order', () => {
    const sections = openAdminSections({
      hasPermissions: grants('FeatureFlag', 'User'),
      isFlagEnabled: () => true
    });

    expect(sections.map(({ segment }) => segment)).toEqual([
      'users',
      'feature-flags'
    ]);
  });

  it('hides a section whose flag is off', () => {
    const sections = openAdminSections({
      hasPermissions: grants('Billing', 'Role'),
      isFlagEnabled: () => false
    });

    expect(sections.map(({ segment }) => segment)).toEqual(['roles']);
  });

  it('shows a section whose flag is on', () => {
    const sections = openAdminSections({
      hasPermissions: grants('Billing'),
      isFlagEnabled: (key) => key === 'billing'
    });

    expect(sections.map(({ segment }) => segment)).toEqual(['billing']);
  });

  it('is empty for an account with no admin permission', () => {
    expect(
      openAdminSections({
        hasPermissions: () => false,
        isFlagEnabled: () => true
      })
    ).toEqual([]);
  });
});

describe('ADMIN_PANEL_CHECKS', () => {
  it('holds the check of each section', () => {
    expect(ADMIN_PANEL_CHECKS).toEqual(
      ADMIN_SECTIONS.map(({ check }) => check)
    );
  });
});
