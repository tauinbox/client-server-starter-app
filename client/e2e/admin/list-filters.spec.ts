import {
  chooseOption,
  expect,
  listResponse,
  loginViaApi,
  test
} from '../fixtures/base.fixture';

// The admin lists share one search-and-filter bar: the search applies after a
// pause in typing, a select at once. One button in the card header resets all.

test.describe('Admin list search and filters', () => {
  test.beforeEach(async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  });

  test('feature flags: search, status and environment narrow the list', async ({
    page
  }) => {
    const path = '/api/v1/admin/feature-flags/cursor';

    await page.goto('/admin/feature-flags');
    await expect(page.getByText('new-dashboard')).toBeVisible();

    const searched = listResponse(page, path, { q: 'dashboard' });

    await page.getByLabel('Search').fill('dashboard');
    await searched;
    await expect(page.getByText('new-dashboard')).toBeVisible();
    await expect(page.getByText('beta-export')).toBeHidden();

    const disabled = listResponse(page, path, {
      q: 'dashboard',
      enabled: 'false'
    });

    await chooseOption(page, 'Status', 'Disabled');
    await disabled;
    await expect(page.getByText('new-dashboard')).toBeVisible();

    // The seeded flags list no environment, so they apply in every one.
    const staging = listResponse(page, path, { environment: 'staging' });

    await chooseOption(page, 'Environments', 'staging');
    await staging;
    await expect(page.getByText('new-dashboard')).toBeVisible();

    const enabled = listResponse(page, path, { enabled: 'true' });

    await chooseOption(page, 'Status', 'Enabled');
    await enabled;
    await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  });

  test('roles: the type select and the search narrow the list', async ({
    page
  }) => {
    const path = '/api/v1/roles/cursor';
    const editor = page.getByRole('cell', { name: 'editor', exact: true });

    await page.goto('/admin/roles');
    await expect(editor).toBeVisible();

    const custom = listResponse(page, path, { isSystem: 'false' });

    await chooseOption(page, 'Type', 'Custom');
    await custom;
    await expect(editor).toBeVisible();
    await expect(
      page.getByRole('cell', { name: 'admin', exact: true })
    ).toBeHidden();

    const none = listResponse(page, path, {
      isSystem: 'false',
      q: 'no-such-role'
    });

    await page.getByLabel('Search').fill('no-such-role');
    await none;
    await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  });

  test('resources: the status select sends isOrphaned', async ({ page }) => {
    const path = '/api/v1/rbac/resources/cursor';

    await page.goto('/admin/resources');
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    const orphaned = listResponse(page, path, { isOrphaned: 'true' });

    await chooseOption(page, 'Status', 'Orphaned');
    await orphaned;

    // The mock seeds no orphaned resource.
    await expect(page.getByText('Nothing matches these filters')).toBeVisible();

    const active = listResponse(page, path, { isOrphaned: 'false' });

    await chooseOption(page, 'Status', 'Active');
    await active;
    await expect(page.locator('table tbody tr').first()).toBeVisible();
  });

  test('one press resets the search and the selects, and Back restores them', async ({
    page
  }) => {
    const path = '/api/v1/admin/feature-flags/cursor';
    const reset = page.getByRole('button', { name: 'Reset filters' });

    await page.goto(
      '/admin/feature-flags?flags.sortBy=key&flags.sortOrder=asc'
    );
    await expect(page.getByText('new-dashboard')).toBeVisible();
    await expect(reset).toBeHidden();

    const filtered = listResponse(page, path, {
      q: 'dashboard',
      enabled: 'false'
    });

    await chooseOption(page, 'Status', 'Disabled');
    await page.getByLabel('Search').fill('dashboard');
    await filtered;
    await expect(page.getByText('beta-export')).toBeHidden();

    await reset.click();
    await expect(page).toHaveURL(
      /\/admin\/feature-flags\?flags\.sortBy=key&flags\.sortOrder=asc$/
    );
    await expect(page.getByLabel('Search')).toHaveValue('');
    await expect(page.getByText('beta-export')).toBeVisible();
    await expect(reset).toBeHidden();

    await page.goBack();
    await expect(page.getByLabel('Search')).toHaveValue('dashboard');
    await expect(page.getByText('beta-export')).toBeHidden();
  });

  test('the reset button stays inside the card header on a narrow phone', async ({
    page
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem('preferred-language', 'ru')
    );
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/admin/audit-log?audit.q=user');

    const reset = page.getByRole('button', { name: 'Сбросить фильтры' });

    await expect(reset).toBeVisible();
    const button = await reset.boundingBox();
    const header = await page
      .locator('mat-card-header')
      .filter({ has: reset })
      .boundingBox();

    expect((button?.x ?? 0) + (button?.width ?? 0)).toBeLessThanOrEqual(
      (header?.x ?? 0) + (header?.width ?? 0)
    );
  });
});
