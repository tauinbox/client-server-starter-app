import { expect, loginViaApi, test } from '../fixtures/base.fixture';

test.describe('User List page', () => {
  test('shows the title and a column for each field of a user', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    await expect(page.locator('mat-card-title').first()).toHaveText('Users');
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    for (const name of [
      'Email',
      'Name',
      'Status',
      'Role',
      'Created',
      'Actions'
    ]) {
      await expect(page.getByRole('columnheader', { name })).toBeVisible();
    }
  });

  for (const width of [1024, 1279]) {
    test(`a portrait window of ${width}px shows the cards`, async ({
      _mockServer,
      page
    }) => {
      await page.setViewportSize({ width, height: 1920 });
      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      await page.goto('/users');

      await expect(page.locator('nxs-user-card-list')).toBeVisible();
    });
  }

  // 1280px is the narrowest screen that shows the table and not the cards.
  for (const language of ['en', 'ru']) {
    test(`the table fits its card at 1280px beside the wide rail (${language})`, async ({
      _mockServer,
      page
    }) => {
      await page.addInitScript(
        (value) => localStorage.setItem('preferred-language', value),
        language
      );
      await page.setViewportSize({ width: 1280, height: 900 });
      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      await page.goto('/users');
      await page.locator('.toggle-btn').click();

      await expect(page.locator('mat-sidenav')).toHaveCSS('width', '220px');
      await expect(page.locator('table tbody tr').first()).toBeVisible();
      await expect
        .poll(() =>
          page
            .locator('.table-container')
            .evaluate((el) => el.scrollWidth - el.clientWidth)
        )
        .toBe(0);
    });
  }

  test('should show empty state when no users', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    // Override the users endpoint to return empty paginated response
    await page.route('**/api/v1/users/cursor?*', (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [],
            meta: { nextCursor: null, hasMore: false, limit: 10 }
          })
        });
      }

      return route.fallback();
    });
    await page.goto('/users');

    await expect(page.getByText('No users yet')).toBeVisible();
  });
});
