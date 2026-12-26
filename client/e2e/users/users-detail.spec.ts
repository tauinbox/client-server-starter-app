import {
  expect,
  expectNoSnackbar,
  loginViaApi,
  test
} from '../fixtures/base.fixture';
import { createMockUser } from '../fixtures/mock-data';
import { mockId } from '../fixtures/ids';
import { seedUserRole } from '../fixtures/user-roles';

test.describe('User Detail page', () => {
  test('shows the user to an administrator and leads to the edit page', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/users/${mockId('user-1')}`);

    await expect(page.locator('h2', { hasText: 'Admin User' })).toBeVisible();
    await expect(page.getByText('admin@example.com')).toBeVisible();

    const roleChip = page
      .locator('.chips mat-chip')
      .filter({ hasText: 'admin' });

    await expect(roleChip.locator('mat-icon')).toHaveText(
      'admin_panel_settings'
    );
    await expect(
      page.locator('.chips').getByText('Active', { exact: true })
    ).toBeVisible();

    for (const label of ['User ID', 'Created on', 'Last updated']) {
      await expect(page.getByText(label)).toBeVisible();
    }

    await expect(
      page.locator('mat-card-header button', {
        has: page.locator('mat-icon', { hasText: 'arrow_back' })
      })
    ).toBeVisible();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page).toHaveURL(
      new RegExp(`/users/${mockId('user-1')}/edit$`)
    );
  });

  test('marks a deactivated user and shows the role of a regular one', async ({
    _mockServer,
    page
  }) => {
    await _mockServer.seedUsers([
      createMockUser({
        id: mockId('user-50'),
        email: 'target@example.com',
        name: 'Target User',
        isActive: false,
        roles: ['user']
      })
    ]);
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/users/${mockId('user-50')}`);

    await expect(page.locator('.chips').getByText('Inactive')).toBeVisible();
    await expect(
      page
        .locator('.chips mat-chip')
        .filter({ hasText: 'user' })
        .locator('mat-icon')
    ).toHaveText('person');
  });

  test('should show "User not found" when API returns 404', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/users/${mockId('user-999')}`);

    await expect(
      page.getByRole('heading', { name: 'User not found' })
    ).toBeVisible();
  });

  test('tells a reader that the grant does not cover the user', async ({
    _mockServer,
    page
  }) => {
    await seedUserRole(_mockServer, 'smith-reader', {
      read: { fieldMatch: { name: ['John Smith'] } }
    });
    await loginViaApi(page, _mockServer.url, {
      id: mockId('user-scoped'),
      email: 'scoped@example.com',
      roles: ['smith-reader']
    });

    await page.goto(`/users/${mockId('user-4')}`);

    await expect(
      page.getByRole('heading', { name: 'No access to this user' })
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'User not found' })
    ).toBeHidden();
    // The reader holds no search:User, so the list is not a way back.
    await expect(
      page.getByRole('button', { name: 'Back', exact: true })
    ).toBeHidden();
  });

  test('offers a retry when the load fails and shows the user after it', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    let failures = 1;

    await page.route(`**/api/v1/users/${mockId('user-3')}`, (route) => {
      if (route.request().method() === 'GET' && failures-- > 0) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Internal error', statusCode: 500 })
        });
      }

      return route.fallback();
    });
    await page.goto(`/users/${mockId('user-3')}`);

    await expect(
      page
        .getByRole('main')
        .getByText('Failed to load user details. Please try again.')
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'User not found' })
    ).toBeHidden();
    // The card reports the failure; a snackbar would report it a second time.
    await expectNoSnackbar(page);

    await page.getByRole('button', { name: 'Retry', exact: true }).click();

    await expect(page.locator('.user-info h2')).toBeVisible();
  });
});
