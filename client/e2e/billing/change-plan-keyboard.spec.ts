import {
  expect,
  loginViaApi,
  openedDialog,
  test
} from '../fixtures/base.fixture';

const USER_ID = '210';

test.describe('Change plan dialog keyboard', () => {
  test('the plan options are one tab stop and the arrow keys pick a plan', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'free'
    });
    await page.goto('/billing/settings');
    await page.getByRole('button', { name: 'Change plan' }).click();
    const dialog = await openedDialog(page);
    const pro = dialog.getByRole('radio', { name: /Pro/ });
    const business = dialog.getByRole('radio', { name: /Business/ });

    await pro.focus();
    await page.keyboard.press('ArrowDown');

    await expect(business).toBeFocused();
    await expect(business).toBeChecked();

    await page.keyboard.press('Tab');

    await expect(pro).not.toBeFocused();
    await expect(business).not.toBeFocused();
  });
});
