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
    // 25 seeded rows and the sign-in of the admin: 26 rows at a 20-row page.
    await _mockServer.seedAuditLogs(
      Array.from({ length: 25 }, (_, i) => ({
        id: `seeded-audit-${i}`,
        action: 'USER_LOGOUT',
        actorId: null,
        actorEmail: null,
        targetId: null,
        targetType: null,
        details: null,
        ipAddress: null,
        requestId: null,
        createdAt: new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString()
      }))
    );
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    const requests: string[] = [];

    page.on('request', (request) => {
      if (request.url().includes(path)) requests.push(request.url());
    });

    await page.goto('/admin/audit-log');

    const rows = page.locator('tbody tr:not(.audit-detail-row)');

    // The sentinel keeps pulling pages while it stays in view, so the list
    // settles at every row once the server stops handing out cursors.
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(26);

    // Two requests: the first page without a cursor, the second with one.
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toContain('cursor=');
    expect(requests[1]).toContain('cursor=');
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
