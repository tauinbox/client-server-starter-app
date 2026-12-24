import {
  expect,
  expectAuthRedirect,
  expectForbiddenRedirect,
  loginViaApi,
  test
} from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

test.describe('User List page', () => {
  test('should redirect to login when not authenticated', async ({
    _mockServer,
    page
  }) => {
    await expectAuthRedirect(page, '/users');
  });

  test('should redirect to forbidden when non-admin', async ({
    _mockServer,
    page
  }) => {
    await expectForbiddenRedirect(page, _mockServer.url, '/users');
  });

  test('should display "Users" heading', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    await expect(page.locator('mat-card-title').first()).toHaveText('Users');
  });

  test('should display users table with correct columns', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    await expect(
      page.getByRole('columnheader', { name: 'Email' })
    ).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: 'Name' })
    ).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: 'Status' })
    ).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: 'Role' })
    ).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: 'Created' })
    ).toBeVisible();
    await expect(
      page.getByRole('columnheader', { name: 'Actions' })
    ).toBeVisible();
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

  test('should display user data in table rows', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    // Wait for table to load
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    // Table should have at least one row
    const rowCount = await page.locator('table tbody tr').count();

    expect(rowCount).toBeGreaterThan(0);
  });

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

    await expect(page.getByText('No users yet.')).toBeVisible();
  });

  test('should not display a paginator', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    await expect(page.locator('table tbody tr').first()).toBeVisible();
    await expect(page.locator('mat-paginator')).not.toBeVisible();
  });

  test('should load more users on scroll', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    // Wait for initial batch
    await expect(page.locator('table tbody tr').first()).toBeVisible();
    const initialCount = await page.locator('table tbody tr').count();

    // Scroll to bottom to trigger next page load.
    // Content is inside mat-sidenav-content (overflow: auto) — body does not scroll.
    await page.evaluate(() => {
      const content = document.querySelector('mat-sidenav-content');

      if (content) {
        content.scrollTop = content.scrollHeight;
      } else {
        window.scrollTo(0, document.body.scrollHeight);
      }
    });

    // More rows should appear (seed data has 70 users, page size is 20)
    await expect(async () => {
      const count = await page.locator('table tbody tr').count();

      expect(count).toBeGreaterThan(initialCount);
    }).toPass({ timeout: 5000 });
  });

  test('should navigate to detail page on view button click', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    // Override to return a known user on page 1
    const knownUser = {
      id: mockId('user-1'),
      email: 'admin@example.com',
      name: 'Admin User',
      isActive: true,
      roles: ['admin'],
      isEmailVerified: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z'
    };

    await page.route('**/api/v1/users/cursor?*', (route) => {
      if (
        route.request().method() === 'GET' &&
        !route.request().url().includes('/search')
      ) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [knownUser],
            meta: { nextCursor: null, hasMore: false, limit: 10 }
          })
        });
      }

      return route.fallback();
    });
    await page.goto('/users');

    const row = page.getByRole('row', { name: /admin@example\.com/ });

    await row
      .locator('button', {
        has: page.locator('mat-icon', { hasText: 'visibility' })
      })
      .click();

    await expect(page).toHaveURL(new RegExp(`/users/${mockId('user-1')}$`));
  });

  test('should navigate to edit page on edit button click', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    const knownUser = {
      id: mockId('user-1'),
      email: 'admin@example.com',
      name: 'Admin User',
      isActive: true,
      roles: ['admin'],
      isEmailVerified: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z'
    };

    await page.route('**/api/v1/users/cursor?*', (route) => {
      if (
        route.request().method() === 'GET' &&
        !route.request().url().includes('/search')
      ) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [knownUser],
            meta: { nextCursor: null, hasMore: false, limit: 10 }
          })
        });
      }

      return route.fallback();
    });
    await page.goto('/users');

    const row = page.getByRole('row', { name: /admin@example\.com/ });

    await row
      .locator('button', { has: page.locator('mat-icon', { hasText: 'edit' }) })
      .click();

    await expect(page).toHaveURL(
      new RegExp(`/users/${mockId('user-1')}/edit$`)
    );
  });

  test('should show confirmation dialog on delete button click', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    const knownUser = {
      id: mockId('user-3'),
      email: 'john@example.com',
      name: 'John Smith',
      isActive: true,
      roles: ['user'],
      isEmailVerified: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      createdAt: '2025-02-01T00:00:00.000Z',
      updatedAt: '2025-02-01T00:00:00.000Z'
    };

    await page.route('**/api/v1/users/cursor?*', (route) => {
      if (
        route.request().method() === 'GET' &&
        !route.request().url().includes('/search')
      ) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            data: [knownUser],
            meta: { nextCursor: null, hasMore: false, limit: 10 }
          })
        });
      }

      return route.fallback();
    });
    await page.goto('/users');

    const row = page.getByRole('row', { name: /john@example\.com/ });

    await row
      .locator('button', {
        has: page.locator('mat-icon', { hasText: 'delete' })
      })
      .click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('Confirm delete')).toBeVisible();
    await expect(
      page.getByText(/Are you sure you want to delete user John Smith/)
    ).toBeVisible();
  });

  test('should delete user after confirming', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    // Wait for table to load
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    // Find any user row with a delete button and click it
    const rows = page.locator('table tbody tr');

    await expect(rows.first()).toBeVisible();

    const firstRow = rows.first();

    await firstRow
      .locator('button', {
        has: page.locator('mat-icon', { hasText: 'delete' })
      })
      .click();

    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Delete' })
      .click();

    await expect(page.getByText('User deleted successfully')).toBeVisible();
  });

  test('should not delete user when cancelling dialog', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    // Wait for table to load
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    const rows = page.locator('table tbody tr');

    await expect(rows.first()).toBeVisible();

    const firstRow = rows.first();
    const emailCell = firstRow.locator('td').nth(1);
    const emailText = await emailCell.textContent();

    await firstRow
      .locator('button', {
        has: page.locator('mat-icon', { hasText: 'delete' })
      })
      .click();

    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Cancel' })
      .click();

    await expect(page.getByRole('dialog')).toBeHidden();
    // The user should still be in the table
    await expect(
      page.getByRole('cell', { name: emailText!.trim() })
    ).toBeVisible();
  });
});
