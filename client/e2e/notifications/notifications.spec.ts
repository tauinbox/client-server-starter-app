import type { Page } from '@playwright/test';
import { BILLING_FLAG_KEY } from '@app/shared/constants';
import {
  test,
  expect,
  loginViaApi,
  loginViaUiKeepSse,
  type MockServerApi
} from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

const USER_ID = '200';

function bell(page: Page) {
  return page.locator('nxs-header a.notices-link');
}

// Waits for the colour transition of the link, then reads the icon colour.
function bellIconColor(page: Page) {
  return bell(page).evaluate(async (link) => {
    await Promise.all(link.getAnimations().map(({ finished }) => finished));
    const icon = link.querySelector('mat-icon');

    return icon ? getComputedStyle(icon).color : '';
  });
}

function turnBillingOff(mockServer: MockServerApi) {
  return mockServer.seedFeatureFlags([
    {
      id: mockId(`flag-${BILLING_FLAG_KEY}`),
      key: BILLING_FLAG_KEY,
      description: null,
      enabled: false,
      environments: [],
      public: true,
      version: 2,
      updatedByUserId: null,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z'
    }
  ]);
}

test.describe('Notices', () => {
  test('with billing off, a password change waits behind the bell after the next sign-in', async ({
    page,
    _mockServer
  }) => {
    const newPassword = 'Quartz-Meadow-77';

    await turnBillingOff(_mockServer);
    await loginViaApi(page, _mockServer.url);

    await page.getByLabel('New password (optional)').fill(newPassword);
    await page.getByLabel('Current password').fill('Password1');
    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/login\?password_changed=1$/);

    await page.getByLabel('Email').fill('testlogin@example.com');
    await page.getByLabel('Password', { exact: true }).fill(newPassword);
    await page.getByRole('main').getByRole('button', { name: 'Login' }).click();

    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread');
    await bell(page).click();

    await expect(page).toHaveURL('/notifications');
    await expect(page.locator('.notice')).toHaveCount(1);
    await expect(page.locator('.notice-text')).toHaveText(
      'Your password was changed on the profile page. If this was not you, reset your password now.'
    );
  });

  test('a notice that arrives before the answer of the password change keeps the message of the sign-in page', async ({
    page,
    _mockServer
  }) => {
    const newPassword = 'Quartz-Meadow-77';

    await page.unroute(/\/api\/.*\/notifications\/stream/);
    const streamOpen = page.waitForResponse(
      (r) => r.url().includes('/api/v1/notifications/stream'),
      { timeout: 0 }
    );

    await loginViaUiKeepSse(page, _mockServer.url);
    await streamOpen;
    await expect(page).toHaveURL('/profile');

    const refreshes: string[] = [];

    page.on('request', (request) => {
      if (request.url().includes('/refresh-token')) {
        refreshes.push(request.url());
      }
    });

    // The answer waits until the bell has read its count with the ended session.
    await page.route('**/api/v1/auth/profile', async (route) => {
      if (route.request().method() !== 'PATCH') return route.fallback();

      const refusedCount = page.waitForResponse(
        (r) => r.url().includes('/unread-count') && r.status() === 401
      );
      const response = await route.fetch({
        url: `${_mockServer.url}/api/v1/auth/profile`
      });

      await refusedCount;
      await route.fulfill({ response });
    });

    await page.getByLabel('New password (optional)').fill(newPassword);
    await page.getByLabel('Current password').fill('Password1');
    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(page).toHaveURL(/\/login\?password_changed=1$/);
    expect(refreshes).toEqual([]);
  });

  test('with billing off, the bell shows and opens the notices page', async ({
    page,
    _mockServer
  }) => {
    await turnBillingOff(_mockServer);
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    // The guard of the billing pages proves that the flag is off.
    await page.goto('/billing/plans');
    await expect(page).not.toHaveURL(/\/billing/);

    await bell(page).click();

    await expect(page).toHaveURL('/notifications');
    await expect(page.getByText('No notifications yet.')).toBeVisible();
  });

  test('a paid invoice shows in the bell and on the notices page, and reading it clears the count', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });
    await page.goto('/');

    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread');

    await bell(page).click();

    await expect(page).toHaveURL('/notifications');
    const notice = page.locator('.notice');

    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveClass(/unread/);
    await expect(notice.locator('.notice-text')).toHaveText(
      /We received your payment of \$\d+\.\d{2}\./
    );

    await notice.getByRole('button', { name: 'Mark as read' }).click();

    await expect(notice).not.toHaveClass(/unread/);
    await expect(
      notice.getByRole('button', { name: 'Mark as read' })
    ).toHaveCount(0);
    await expect(bell(page)).toHaveAccessibleName('Notifications');
  });

  test('the bell icon keeps its toolbar colour on hover and on focus', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/');
    await expect(bell(page)).toBeVisible();

    const toolbarBackground = await page
      .locator('nxs-header mat-toolbar')
      .evaluate((toolbar) => getComputedStyle(toolbar).backgroundColor);
    const restColor = await bellIconColor(page);

    expect(restColor).not.toBe(toolbarBackground);

    await bell(page).hover();
    expect(await bellIconColor(page)).toBe(restColor);

    await page.mouse.move(0, 0);
    await bell(page).focus();
    expect(await bellIconColor(page)).toBe(restColor);
  });

  test('a self-managed renewal shows its date and amount once for each period', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro',
      provider: 'yookassa'
    });

    expect(
      await _mockServer.sendBillingRenewalNotice({ userId: USER_ID })
    ).toEqual({ sent: true });
    expect(
      await _mockServer.sendBillingRenewalNotice({ userId: USER_ID })
    ).toEqual({ sent: false });

    await page.goto('/notifications');

    const notices = page.locator('.notice');

    // The paid first invoice and one renewal notice.
    await expect(notices).toHaveCount(2);
    await expect(notices.first().locator('.notice-text')).toHaveText(
      /Your Pro subscription renews on \w+ \d{1,2}, \d{4}\. On that day we take RUB\s990\.00 from your saved card\. To stop the renewal, cancel the subscription before that day\./
    );
  });

  test('notices reach an open tab live: the bell first, then the open notices page', async ({
    page,
    _mockServer
  }) => {
    // The live stream instead of the empty stub of the base fixture.
    await page.unroute(/\/api\/.*\/notifications\/stream/);

    // The mock registers the connection before it sends the headers, so a
    // push after the response reaches this tab.
    const streamOpen = page.waitForResponse(
      (r) => r.url().includes('/api/v1/notifications/stream'),
      { timeout: 0 }
    );

    await loginViaUiKeepSse(page, _mockServer.url, {
      id: USER_ID,
      roles: ['user']
    });
    await streamOpen;
    await expect(bell(page)).toHaveAccessibleName('Notifications');

    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });

    await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread');

    // An in-app navigation keeps the same stream open.
    await bell(page).click();
    await expect(page.locator('.notice')).toHaveCount(1);

    await _mockServer.advanceBillingRenewal({
      userId: USER_ID,
      outcome: 'failure'
    });

    await expect(page.locator('.notice')).toHaveCount(2);
    // A Paddle subscription: the provider runs the retries, so no date.
    await expect(page.locator('.notice').first()).toContainText(
      'The payment for the Pro plan failed. The payment provider will try again.'
    );
    await expect(bell(page)).toHaveAccessibleName('Notifications, 2 unread');
  });
});
