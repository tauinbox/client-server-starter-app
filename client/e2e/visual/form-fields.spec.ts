import { expect, loginViaApi, test } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';
import { tokenColor } from '../fixtures/token-color';

// Material loads its component styles after the global ones, and unit tests load
// no global styles, so only a browser sees the fill and the ring of a field.

for (const theme of ['light', 'dark'] as const) {
  test(`a field shows its fill, focus ring and error ring in the ${theme} theme`, async ({
    _mockServer: _,
    page
  }) => {
    await page.addInitScript((t) => {
      localStorage.setItem('preferred-theme', t);
    }, theme);
    await page.goto('/register');

    const input = page.getByRole('textbox', { name: 'Email' });
    const box = page
      .locator('.mdc-text-field--filled')
      .filter({ has: page.locator('input[type="email"]') });

    await expect(box).toHaveCSS('box-shadow', 'none');
    await expect(box).toHaveCSS(
      'background-color',
      await tokenColor(page, '--mat-sys-surface-container-highest')
    );
    await expect(box).not.toHaveCSS(
      'background-color',
      await tokenColor(page, '--app-card-background')
    );

    await input.focus();
    await expect(box).toHaveCSS(
      'box-shadow',
      `${await tokenColor(page, '--mat-sys-primary')} 0px 0px 0px 2px inset`
    );

    await input.blur();
    await expect(box).toHaveCSS(
      'box-shadow',
      `${await tokenColor(page, '--mat-sys-error')} 0px 0px 0px 1px inset`
    );
  });
}

test('the static email of the own record lines up with the fields below', async ({
  _mockServer,
  page
}) => {
  const id = mockId('user-1');

  await loginViaApi(page, _mockServer.url, { id, roles: ['admin'] });
  await page.goto(`/admin/users/${id}/edit`);
  await expect(page.locator('.own-email-text')).toBeVisible();

  const leftOf = (selector: string): Promise<number> =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => el.getBoundingClientRect().left);
  const text = await leftOf('.own-email-text');

  expect(
    Math.abs(text - (await leftOf('nxs-form-field input')))
  ).toBeLessThanOrEqual(1);
});

test('the most compact density keeps the label of a filled field', async ({
  _mockServer,
  page
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('display-density', '5');
  });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/admin/users');
  await expect(page.locator('html')).toHaveAttribute('data-ui-density', '5');
  await expect(
    page.locator('mat-label').filter({ hasText: 'Status' })
  ).toBeVisible();
});
