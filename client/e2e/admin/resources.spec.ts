import {
  expect,
  loginViaApi,
  openedDialog,
  test
} from '../fixtures/base.fixture';

test.describe('Admin Resources page', () => {
  test('lists the resources, and saves an edit after a cancelled one', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/resources');

    await expect(
      page.locator('mat-card-title', { hasText: 'Resources' })
    ).toBeVisible();
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    for (const name of ['Display name', 'Name', 'Subject']) {
      await expect(
        page.getByRole('columnheader', { name, exact: true })
      ).toBeVisible();
    }

    const edit = page.getByRole('button', { name: /^Edit resource / }).first();
    const dialog = page.getByRole('dialog');

    await edit.click();
    await expect(
      dialog.getByRole('heading', { name: 'Edit resource' })
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await edit.click();
    await openedDialog(page);
    await page.getByLabel('Display name').fill('Updated Resource Name');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(dialog).toBeHidden();
    await expect(page.locator('mat-snack-bar-container')).toBeVisible();
    await expect(
      page.getByRole('cell', { name: 'Updated Resource Name', exact: true })
    ).toBeVisible();
  });

  // The picker offers the actions the code checks on the resource, read from
  // the resource itself, so nothing outside that list can be offered.
  test('offers only the actions the resource declares', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/resources');
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    await page.getByRole('button', { name: 'Edit resource Users' }).click();
    await openedDialog(page);

    await expect(page.getByRole('dialog')).toContainText(
      'Create, Read, Update, Delete, Search'
    );

    const customToggle = page.getByRole('switch', { name: 'Custom' });

    await customToggle.click();
    await expect(customToggle).toBeChecked();

    await expect(page.locator('mat-dialog-content mat-checkbox')).toHaveCount(
      5
    );
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(5);
    await expect(page.getByRole('checkbox', { name: 'Assign' })).toHaveCount(0);
  });

  test('offers a single action for a resource that checks one', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/resources');
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    await page.getByRole('button', { name: 'Edit resource Profile' }).click();
    await openedDialog(page);

    await page.getByRole('switch', { name: 'Custom' }).click();

    await expect(page.locator('mat-dialog-content mat-checkbox')).toHaveCount(
      1
    );
    await expect(page.getByRole('checkbox', { name: 'Update' })).toBeChecked();
  });
});
