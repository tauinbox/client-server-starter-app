import {
  chooseOption,
  expect,
  listResponse,
  loginViaApi,
  test
} from '../fixtures/base.fixture';

// The sign-in of the test writes the first audit row, so the page has data
// with no seed of its own.

const path = '/api/v1/admin/audit-logs';

test.describe('Audit log', () => {
  test('lists the sign-in, opens its details and filters by action', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/audit-log');

    const row = page
      .getByRole('row')
      .filter({ hasText: 'USER_LOGIN_SUCCESS' })
      .first();

    await expect(row).toBeVisible();

    const requestIdLabel = page.getByText('Request ID', { exact: true });

    await row.getByRole('button', { name: 'Show details' }).click();
    await expect(requestIdLabel).toBeVisible();
    await row.getByRole('button', { name: 'Hide details' }).click();
    await expect(requestIdLabel).toBeHidden();

    const deletes = listResponse(page, path, { action: 'USER_DELETE' });

    await chooseOption(page, 'Action', 'USER_DELETE');
    await deletes;
    await expect(
      page.getByText('Nothing matches these filters.')
    ).toBeVisible();
    await expect(page).toHaveURL(/audit\.action=USER_DELETE/);
  });

  test('is not in the menu of an account without search:AuditLog', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['user'] });
    await page.goto('/admin/audit-log');

    await expect(page).not.toHaveURL(/\/admin\/audit-log/);
    await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
  });
});
