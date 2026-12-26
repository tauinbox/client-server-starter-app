import {
  expect,
  loginViaApi,
  loginViaUiKeepSse,
  test
} from '../fixtures/base.fixture';

/**
 * Regression: the server used to return `user.roles` as `string[]` (role
 * names) from `/auth/login`, while the client expected `RoleResponse[]`.
 * That made `AuthStore.isAdmin()` return false for admins immediately after
 * login and correct itself only after a page reload (which re-fetched
 * `/auth/profile` — a different endpoint that already returned objects).
 *
 * These tests pin the fixed wire contract end-to-end: an admin who logs in
 * must see the admin badge / chip on every relevant screen without reloading.
 */
test.describe('Post-login admin badge', () => {
  test('should show the admin role chip on profile immediately after login — no reload', async ({
    _mockServer,
    page
  }) => {
    // The login form, then an in-app link: the page shows the state that the
    // login response gave, with no reload.
    await loginViaUiKeepSse(page, _mockServer.url, { roles: ['admin'] });
    await page.getByRole('link', { name: 'Profile' }).click();
    await expect(page).toHaveURL(/\/profile$/);

    // The next page load reads the user from here before it asks the server.
    const storedRoles = await page.evaluate(() => {
      const raw = localStorage.getItem('auth_user');

      return raw ? (JSON.parse(raw) as { roles: unknown[] }).roles : null;
    });

    expect(storedRoles).toEqual([
      expect.objectContaining({ id: expect.any(String), name: 'admin' })
    ]);

    const roleChip = page
      .locator('.profile-badges mat-chip')
      .filter({ hasText: 'admin' });

    await expect(roleChip).toBeVisible();
    await expect(roleChip.locator('mat-icon')).toHaveText(
      'admin_panel_settings'
    );
  });

  test('should render the admin role chip in the users table for admin rows', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    await page.goto('/users');

    // The mock-server seed includes several admin users; the Role column must
    // render at least one admin chip because the server returns RoleResponse[]
    // objects and the chip is keyed on `r.name === 'admin'`. Pre-fix
    // (`.includes('admin')` against objects), no admin chip was ever shown.
    const adminChip = page
      .locator('.role-chips mat-chip')
      .filter({ hasText: 'admin' })
      .first();

    await expect(adminChip).toBeVisible();
    await expect(adminChip.locator('mat-icon')).toHaveText(
      'admin_panel_settings'
    );
  });
});
