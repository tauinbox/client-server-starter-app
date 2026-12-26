import { expect, loginViaApi, test } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

test.describe('Profile page', () => {
  test('shows the account and its data in the form', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);

    await expect(page.getByRole('heading', { name: 'John Doe' })).toBeVisible();
    await expect(page.getByText('testlogin@example.com')).toBeVisible();
    const roleChip = page
      .locator('.profile-badges mat-chip')
      .filter({ hasText: 'user' });

    await expect(roleChip).toBeVisible();
    await expect(roleChip.locator('mat-icon')).toHaveText('person');
    await expect(page.getByText('Active', { exact: true })).toBeVisible();
    await expect(page.getByText(/Member since/)).toBeVisible();
    await expect(page.getByLabel('Full name')).toHaveValue('John Doe');
    await expect(page.getByLabel('New password (optional)')).toHaveValue('');
  });

  test('should display inactive status', async ({ _mockServer, page }) => {
    // Login as active user first, then intercept profile response as inactive
    await loginViaApi(page, _mockServer.url);

    // Intercept GET /api/v1/auth/profile to return inactive status
    await page.route('**/api/v1/auth/profile', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: mockId('user-100'),
            email: 'testlogin@example.com',
            name: 'John Doe',
            isActive: false,
            roles: ['user'],
            isEmailVerified: true,
            failedLoginAttempts: 0,
            lockedUntil: null,
            createdAt: '2025-01-01T00:00:00.000Z',
            updatedAt: '2025-01-01T00:00:00.000Z'
          })
        });
      }

      return route.fallback();
    });

    // Reload profile page to get the intercepted response
    await page.goto('/profile');
    await expect(page.getByText('Inactive', { exact: true })).toBeVisible();
  });

  test('keeps Save disabled for each invalid value and names the reason', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);

    const name = page.getByLabel('Full name');
    const password = page.getByLabel('New password (optional)');
    const confirmation = page.getByLabel('Confirm new password');
    const save = page.getByRole('button', { name: 'Save', exact: true });

    await test.step('a form with no change', async () => {
      await expect(save).toBeDisabled();
    });

    for (const value of ['', '   ']) {
      await test.step(`the name ${JSON.stringify(value)}`, async () => {
        await name.fill(value);
        await page.getByLabel('Email').click();
        await expect(page.getByText('Full name is required')).toBeVisible();
        await expect(save).toBeDisabled();

        // The valid value between the two proves that each one disables Save.
        await name.fill('Jane');
        await expect(save).toBeEnabled();
      });
    }

    await test.step('a short password', async () => {
      await password.fill('short');
      await name.click();
      await expect(
        page.getByText('Password must be at least 8 characters')
      ).toBeVisible();
      await expect(save).toBeDisabled();
    });

    await test.step('a password with no current password', async () => {
      await password.fill('Quartz-Meadow-77');
      await confirmation.fill('Quartz-Meadow-77');
      await expect(save).toBeDisabled();

      await page.getByLabel('Current password').fill('Password1');
      await expect(save).toBeEnabled();
    });

    await test.step('two passwords that differ', async () => {
      await confirmation.fill('different1');
      await name.click();
      await expect(page.getByText(/passwords do not match/i)).toBeVisible();
      await expect(save).toBeDisabled();
    });
  });

  test('saves a new name, shows it and has nothing more to save', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);

    const save = page.getByRole('button', { name: 'Save', exact: true });

    await page.getByLabel('Full name').fill('Jane Smith');
    await page.getByLabel('Full name').blur();
    await save.click();

    await expect(page.getByText('Profile updated successfully')).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Jane Smith' })
    ).toBeVisible();
    await expect(save).toBeDisabled();
  });

  test('saves the name typed alongside an email change', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);

    await page.getByLabel('Full name').fill('Jane Roe');
    await page.getByLabel('Full name').blur();
    await page.getByLabel('Email').fill('changed@example.com');
    await page.getByLabel('Email').blur();
    await page.getByLabel('Current password').fill('Password1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.getByRole('button', { name: 'Send link' }).click();

    await expect(
      page.getByText(/Profile updated\. Confirmation link sent/)
    ).toBeVisible();
    // The name reached the server; the address waits for the emailed link.
    await expect(page.getByRole('heading', { name: 'Jane Roe' })).toBeVisible();
    await expect(page.getByLabel('Email')).toHaveValue('testlogin@example.com');
  });

  test('should show error on update failure', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url);
    // Intercept PATCH profile to return 500
    await page.route('**/api/v1/auth/profile', (route) => {
      if (route.request().method() === 'PATCH') {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            message: 'Failed to update profile',
            statusCode: 500
          })
        });
      }

      return route.fallback();
    });

    await page.getByLabel('Full name').fill('Jane');
    await page.getByLabel('Full name').blur();
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page.locator('.error-message')).toBeVisible();
  });
});
