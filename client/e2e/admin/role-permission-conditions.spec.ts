import {
  expect,
  loginViaApi,
  openedDialog,
  test
} from '../fixtures/base.fixture';

test.describe('Role permission conditions', () => {
  test('the condition editor of a permission opens from a header that states its state', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/roles');

    await page.getByRole('button', { name: 'Manage permissions user' }).click();
    const dialog = await openedDialog(page);
    const header = dialog.getByRole('button', { name: /profile:update/ });

    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await expect(dialog.locator('.condition-editor')).toHaveCount(0);

    await header.click();

    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.locator('.condition-editor')).toBeVisible();
  });
});
