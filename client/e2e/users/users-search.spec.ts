import type { Page } from '@playwright/test';
import {
  chooseOption,
  expect,
  listResponse,
  loginViaApi,
  pauseClockSoon,
  test
} from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

const SEARCH_PATH = '/api/v1/users/search/cursor';

/** Types a term and waits for the search that the pause in typing sends. */
async function searchFor(page: Page, q: string): Promise<void> {
  const response = listResponse(page, SEARCH_PATH, { q });

  await page.getByLabel('Search').fill(q);
  await response;
}

const rowButton = (page: Page, email: string, icon: string) =>
  page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: email }) })
    .locator('button', { has: page.locator('mat-icon', { hasText: icon }) });

test.describe('Inline user search (User management page)', () => {
  test('narrows the list, says when nothing matches and returns to the full list', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    const anyUser = page.getByRole('cell', { name: /example\.com/ }).first();

    await searchFor(page, 'example');
    await expect(anyUser).toBeVisible();

    await searchFor(page, 'nonexistent@nowhere.com');
    await expect(page.getByText('Nothing matches these filters')).toBeVisible();

    const fullList = listResponse(page, '/api/v1/users/cursor', {});

    await page.getByLabel('Search').fill('');
    await fullList;

    await expect(anyUser).toBeVisible();
  });

  test('should send one search for a burst of typing', async ({
    _mockServer,
    page
  }) => {
    const searches: string[] = [];

    // Before any navigation, so the page still loads on a running clock.
    await page.clock.install();
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.route(`**${SEARCH_PATH}*`, (route) => {
      searches.push(new URL(route.request().url()).searchParams.get('q') ?? '');

      return route.fallback();
    });
    await page.goto('/users');

    const searchBox = page.getByLabel('Search');

    await expect(searchBox).toBeVisible();
    // A paused clock makes the burst independent of the real time between keys.
    await pauseClockSoon(page);

    const response = listResponse(page, SEARCH_PATH, { q: 'admin@' });

    await searchBox.pressSequentially('admin@', { delay: 30 });
    // The debounce (LIST_SEARCH_DEBOUNCE_MS, 350) shares the paused clock with
    // other work, so a run that stops at exactly 350 can leave it unsent.
    await page.clock.runFor(1000);
    await response;

    expect(searches).toEqual(['admin@']);
  });

  test('opens the detail page and the edit page of a found user', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    for (const [icon, path] of [
      ['visibility', ''],
      ['edit', '/edit']
    ]) {
      await page.goto('/users');
      await searchFor(page, 'admin@example.com');
      await rowButton(page, 'admin@example.com', icon).click();
      await expect(page).toHaveURL(
        new RegExp(`/users/${mockId('user-1')}${path}$`)
      );
    }
  });

  test('should send isActive=true at once when "Active" status is selected', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    const response = listResponse(page, SEARCH_PATH, { isActive: 'true' });

    await chooseOption(page, 'Status', 'Active');
    await response;

    await expect(
      page.getByRole('cell', { name: /example\.com/ }).first()
    ).toBeVisible();
  });

  test('should send the account-state filters the selects set', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    // The seeded admin is far down the default order, so narrow to it first.
    await searchFor(page, 'admin@example.com');

    const twoFactor = listResponse(page, SEARCH_PATH, {
      q: 'admin@example.com',
      mfaEnabled: 'false'
    });

    await chooseOption(page, 'Two-factor', 'Off');
    await twoFactor;

    const both = listResponse(page, SEARCH_PATH, {
      q: 'admin@example.com',
      mfaEnabled: 'false',
      hasPassword: 'true'
    });

    await chooseOption(page, 'Sign-in', 'Has a password');
    await both;

    await expect(
      page.getByRole('cell', { name: 'admin@example.com' })
    ).toBeVisible();

    // The seeded admin has a password, so "Provider only" leaves no row.
    const providerOnly = listResponse(page, SEARCH_PATH, {
      q: 'admin@example.com',
      hasPassword: 'false'
    });

    await chooseOption(page, 'Sign-in', 'Provider only');
    await providerOnly;
    await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  });

  test('should filter users by selected role', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');

    const response = listResponse(page, SEARCH_PATH, { role: 'admin' });

    await chooseOption(page, 'Role', 'admin');
    await response;

    // Seeded admin appears; a user-only account is filtered out.
    await expect(
      page.getByRole('cell', { name: 'admin@example.com' })
    ).toBeVisible();
    await expect(
      page.getByRole('cell', { name: 'user@example.com' })
    ).toHaveCount(0);
  });

  test('deletes a found user only after the confirmation', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/users');
    await searchFor(page, 'john@example.com');

    const remove = rowButton(page, 'john@example.com', 'delete');
    const dialog = page.getByRole('dialog');

    await remove.click();
    await expect(dialog).toContainText('Confirm delete');
    await expect(dialog).toContainText(
      'Are you sure you want to delete user John Smith'
    );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole('cell', { name: 'john@example.com' })
    ).toBeVisible();

    await remove.click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('User deleted successfully')).toBeVisible();
    await expect(
      page.getByRole('cell', { name: 'john@example.com' })
    ).toHaveCount(0);
  });
});
