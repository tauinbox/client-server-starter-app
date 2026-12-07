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

  test('loads the next page from the server on scroll', async ({
    _mockServer,
    page
  }) => {
    // Each sign-in writes one audit row: 24 of them, plus the sign-in of the
    // admin, give more rows than the 20 of one page.
    for (let i = 0; i < 24; i += 1) {
      const response = await fetch(`${_mockServer.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'user@example.com',
          password: 'Password1'
        })
      });

      expect(response.status).toBe(200);
    }

    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    const state = (await (
      await fetch(`${_mockServer.url}/__control/state`)
    ).json()) as { auditLogs: unknown[] };
    const total = state.auditLogs.length;

    expect(total).toBeGreaterThan(20);

    const requests: string[] = [];

    page.on('request', (request) => {
      if (request.url().includes(path)) requests.push(request.url());
    });

    await page.goto('/admin/audit-log');

    const rows = page.locator('tbody tr:not(.audit-detail-row)');

    // The sentinel keeps pulling pages while it stays in view, so the list
    // settles at every row once the server stops handing out cursors.
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(total);

    expect(requests[0]).not.toContain('cursor=');
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.slice(1).every((url) => url.includes('cursor='))).toBe(
      true
    );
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
