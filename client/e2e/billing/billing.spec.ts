import type { Page } from '@playwright/test';
import {
  test,
  expect,
  expectNoSidewaysScroll,
  loginViaApi
} from '../fixtures/base.fixture';

const USER_ID = '200';
const MOCK_CHECKOUT_URL = /\/api\/__mock-checkout\//;

// Pay returns to a new app load, whose bootstrap rotates the refresh token:
// a navigation before that answer loses the new cookie and ends the session.
async function payOnMockCheckout(page: Page) {
  await expect(page).toHaveURL(MOCK_CHECKOUT_URL);
  const restored = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/auth/refresh-token') &&
      response.request().method() === 'POST',
    { timeout: 0 }
  );

  await page.getByRole('button', { name: 'Pay' }).click();
  expect((await restored).status()).toBe(200);
}

type SnackbarCounter = Window & { snackbarsOpened?: number };

// A second snackbar replaces the first one, so the number on screen cannot tell
// one message from two. This counts each snackbar that the next page opens.
// The overlay moves its host in the DOM, so the count is of distinct elements.
async function countOpenedSnackbars(page: Page) {
  await page.addInitScript(() => {
    const counter = window as SnackbarCounter;
    const opened = new Set<Element>();

    counter.snackbarsOpened = 0;
    new MutationObserver(() => {
      for (const container of document.querySelectorAll(
        'mat-snack-bar-container'
      )) {
        opened.add(container);
      }

      counter.snackbarsOpened = opened.size;
    }).observe(document, { childList: true, subtree: true });
  });
}

test.describe('Billing', () => {
  test('anonymous visitor sees pricing without the region control', async ({
    page,
    _mockServer
  }) => {
    await page.goto('/billing');

    await expect(
      page.getByRole('heading', { name: 'Plans', level: 1 })
    ).toBeVisible();
    await expect(page.locator('nxs-plan-card')).toHaveCount(3);
    await expect(page.locator('.region-control')).toHaveCount(0);
    await expect(
      page.getByRole('link', { name: 'Manage billing' })
    ).toHaveCount(0);
  });

  test('a signed-in user reaches billing settings from the pricing page', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    await page.getByRole('link', { name: 'Manage billing' }).click();

    await expect(page).toHaveURL(/\/billing\/settings$/);
    await expect(
      page.getByRole('heading', { name: 'Billing', level: 1 })
    ).toBeVisible();
  });

  test('anonymous "Choose" routes to login with a billing return url', async ({
    page,
    _mockServer
  }) => {
    await page.goto('/billing');
    await page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' })
      .click();

    await expect(page).toHaveURL(/\/login\?returnUrl=%2Fbilling%2Fplans$/);
  });

  test('authenticated pricing shows the region control', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    await expect(page.locator('.region-control')).toBeVisible();
    await expect(
      page.locator('.region-control').getByRole('radio', { name: 'Auto' })
    ).toBeVisible();
  });

  test('with every provider off, the plans cannot be chosen and a notice says why', async ({
    page,
    _mockServer
  }) => {
    await _mockServer.setBillingProviderEnabled('paddle', false);
    await _mockServer.setBillingProviderEnabled('yookassa', false);
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    const notice = page.locator('.payments-unavailable');

    await expect(notice).toHaveAttribute('role', 'status');
    await expect(notice).toContainText(
      'Payments are temporarily unavailable in your billing region.'
    );
    await expect(
      page
        .locator('nxs-plan-card', { hasText: 'Pro' })
        .getByRole('button', { name: 'Choose' })
    ).toBeDisabled();
  });

  test('leaving a region whose provider is off enables the plans again', async ({
    page,
    _mockServer
  }) => {
    await _mockServer.setBillingProviderEnabled('paddle', false);
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    const choosePro = page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' });
    const notice = page.locator('.payments-unavailable');

    await expect(notice).toBeVisible();
    await expect(choosePro).toBeDisabled();

    const saved = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() === 'PUT'
    );

    await page
      .locator('.region-control')
      .getByRole('radio', { name: 'Russia' })
      .click();
    expect((await saved).status()).toBe(200);

    await expect(notice).toHaveCount(0);
    await expect(choosePro).toBeEnabled();
  });

  test('a refused region change leaves the toggle on the stored region', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });
    await page.goto('/billing');

    const region = page.locator('.region-control');
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() !== 'GET'
    );

    await region.getByRole('radio', { name: 'Russia' }).click();
    expect((await refused).status()).toBe(409);

    await expect(region.getByRole('radio', { name: 'Auto' })).toBeChecked();
    await expect(
      region.getByRole('radio', { name: 'Russia' })
    ).not.toBeChecked();
  });

  test('a refused region change shows its reason on the Russian interface', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });
    await page.evaluate(() =>
      window.localStorage.setItem('preferred-language', 'ru')
    );
    await countOpenedSnackbars(page);
    await page.goto('/billing');

    const region = page.locator('.region-control');
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() !== 'GET'
    );

    await region.getByRole('radio', { name: 'Россия' }).click();
    expect((await refused).status()).toBe(409);

    const snackbar = page.locator('mat-snack-bar-container');

    await expect(snackbar).toContainText(
      'Чтобы сменить регион оплаты, сначала отмените текущую подписку.'
    );
    await expect(snackbar).not.toContainText(
      'Не удалось изменить регион оплаты.'
    );
    expect(
      await page.evaluate(() => (window as SnackbarCounter).snackbarsOpened)
    ).toBe(1);
  });

  test('plan and product cards are translated on the Russian interface', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.evaluate(() =>
      window.localStorage.setItem('preferred-language', 'ru')
    );
    await page.goto('/billing');

    await expect(
      page.locator('nxs-plan-card', { hasText: 'Бесплатный' })
    ).toContainText('Базовый доступ без оплаты');
    await expect(
      page.locator('nxs-product-card', { hasText: 'Пакет отчётов' })
    ).toContainText('30 дней доступа к отчётам без подписки');
    await expect(
      page.locator('nxs-donation-card', { hasText: 'Пожертвование' })
    ).toContainText('Поддержите проект любой суммой');
    await expect(page.locator('main')).not.toContainText('Core access');
  });

  for (const planKey of [null, 'pro']) {
    test(`the settings page has one filled button and no sideways scroll with ${planKey ? 'a' : 'no'} plan`, async ({
      page,
      _mockServer
    }) => {
      await loginViaApi(page, _mockServer.url, {
        id: USER_ID,
        roles: ['user']
      });

      if (planKey) {
        await _mockServer.activateBillingSubscription({
          userId: USER_ID,
          planKey
        });
      }

      await page.goto('/billing/settings');
      await expect(page.locator('.credits-units')).toHaveText('0');

      await expect(
        page.locator('.settings-grid .mat-mdc-unelevated-button')
      ).toHaveText([planKey ? 'Top up' : 'Explore plans']);
      await expectNoSidewaysScroll(page);
    });
  }

  test('the renewal date is formatted in Russian on the Russian interface', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });
    await page.evaluate(() =>
      window.localStorage.setItem('preferred-language', 'ru')
    );
    await page.goto('/billing/settings');

    await expect(page.locator('.renewal')).toHaveText(
      /^\s*Продление \d{1,2} [а-я]+\.? \d{4} г\.\s*$/
    );
  });

  test('a region whose provider was turned off after the page loaded is refused with the reason', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    const region = page.locator('.region-control');

    await expect(region.getByRole('radio', { name: 'Russia' })).toBeVisible();
    await _mockServer.setBillingProviderEnabled('yookassa', false);
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() !== 'GET'
    );

    await region.getByRole('radio', { name: 'Russia' }).click();
    expect((await refused).status()).toBe(403);

    await expect(page.locator('mat-snack-bar-container')).toContainText(
      'Payments are not available in this billing region.'
    );
    await expect(region.getByRole('radio', { name: 'Auto' })).toBeChecked();
  });

  test('the region control hides with one provider, but shows to leave a provider that was turned off', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing/settings');

    const region = page.locator('.settings-header .region-control');
    const saved = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() === 'PUT'
    );

    await region.getByRole('radio', { name: 'Russia' }).click();
    expect((await saved).status()).toBe(200);

    await _mockServer.setBillingProviderEnabled('yookassa', false);
    await page.reload();
    await expect(region.getByRole('radio', { name: 'Russia' })).toBeChecked();

    const left = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() === 'PUT'
    );

    await region.getByRole('radio', { name: 'International' }).click();
    expect((await left).status()).toBe(200);
    await expect(region).toHaveCount(0);

    // Plans and region load together, so a rendered card means the region is known.
    await page.goto('/billing');
    await expect(page.locator('nxs-plan-card').first()).toBeVisible();
    await expect(page.locator('.region-control')).toHaveCount(0);
  });

  test('checkout → active subscription → cancel', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    // Start checkout for Pro from the pricing page.
    await page.goto('/billing');
    await page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' })
      .click();

    await payOnMockCheckout(page);

    await expect(page).toHaveURL(/\/billing\/success$/);
    await expect(
      page.getByRole('heading', { name: /You're on Pro/ })
    ).toBeVisible();

    // Settings reflects the active plan + a paid invoice. Fixed-mode plans
    // have no metered usage, so the usage meter must not render.
    await page.goto('/billing/settings');
    await expect(page.locator('.plan-summary')).toContainText('Pro');
    await expect(page.locator('.plan-summary')).toContainText('Active');
    await expect(page.locator('.invoice-table tbody tr')).toHaveCount(1);
    await expect(page.locator('nxs-usage-meter')).toHaveCount(0);

    // Cancel at period end via the confirm dialog.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Cancel subscription' }).click();

    await expect(page.locator('.plan-summary')).toContainText('Cancels on');
  });

  test('published terms hold the checkout until the buyer accepts them, and the consent is recorded', async ({
    page,
    _mockServer
  }) => {
    await _mockServer.setTermsVersion('intl', '2030-01-01');
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    await page.goto('/billing');
    const choosePro = page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' });
    const consent = page.locator('.terms-consent');

    await expect(consent).toContainText(
      'To choose a paid plan or to buy, accept the terms of service.'
    );
    await expect(choosePro).toBeDisabled();

    await consent
      .getByRole('checkbox', { name: 'I accept the terms of service' })
      .check();
    await expect(choosePro).toBeEnabled();
    await choosePro.click();

    await payOnMockCheckout(page);
    await expect(page).toHaveURL(/\/billing\/success$/);

    const state = await _mockServer.getState();

    expect(state.billingConsents).toEqual([
      expect.objectContaining({
        userId: USER_ID,
        kind: 'terms',
        jurisdiction: 'intl',
        documentVersion: '2030-01-01'
      })
    ]);
  });

  test('terms that change while the page is open refuse the checkout and ask for a new consent', async ({
    page,
    _mockServer
  }) => {
    await _mockServer.setTermsVersion('intl', '2030-01-01');
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    await page.goto('/billing');
    const checkbox = page.getByRole('checkbox', {
      name: 'I accept the terms of service'
    });
    const choosePro = page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' });

    await checkbox.check();
    await _mockServer.setTermsVersion('intl', '2030-02-01');
    await choosePro.click();

    await expect(page.locator('mat-snack-bar-container')).toContainText(
      'Accept the current terms of service to continue.'
    );
    await expect(checkbox).not.toBeChecked();
    await expect(choosePro).toBeDisabled();
    await expect(page).toHaveURL(/\/billing\/plans$/);
  });

  test('a subscriber is sent from the pricing page to the plan change in settings', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });
    let checkouts = 0;

    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().endsWith('/billing/checkout')
      ) {
        checkouts++;
      }
    });

    await page.goto('/billing');

    await expect(
      page
        .locator('nxs-plan-card', { hasText: 'Free' })
        .getByRole('button', { name: 'Switch to the free plan' })
    ).toBeVisible();
    await expect(
      page
        .locator('nxs-plan-card', { hasText: 'Business' })
        .getByRole('button', { name: 'Change plan' })
    ).toBeVisible();

    await expect(page.getByRole('button', { name: 'Choose' })).toHaveCount(0);

    await page
      .locator('nxs-plan-card', { hasText: 'Business' })
      .getByRole('button', { name: 'Change plan' })
      .click();

    await expect(page).toHaveURL(/\/billing\/settings$/);
    await expect(page.locator('.plan-summary')).toContainText('Pro');
    expect(checkouts).toBe(0);
  });

  test('an unpaid incomplete checkout keeps "Choose" on the pricing page', async ({
    page,
    _mockServer
  }) => {
    // A residence in Russia routes the user to YooKassa, whose checkout leaves
    // an `incomplete` subscription until the payment settles.
    await loginViaApi(page, _mockServer.url, {
      id: USER_ID,
      roles: ['user'],
      residenceCountry: 'RU'
    });

    await page.goto('/billing');
    await page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' })
      .click();
    await expect(page).toHaveURL(MOCK_CHECKOUT_URL);
    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/billing\/cancel$/);
    // A navigation that aborts the bootstrap refresh of the page ends the
    // session (lost rotation response), so wait for the page to render.
    await expect(
      page.getByRole('heading', { name: 'Checkout canceled' })
    ).toBeVisible();

    await page.goto('/billing');
    const pro = page.locator('nxs-plan-card', { hasText: 'Pro' });

    await expect(pro.getByRole('button', { name: 'Choose' })).toBeVisible();
    await expect(
      page
        .locator('nxs-plan-card', { hasText: 'Free' })
        .locator('.current-badge')
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change plan' })).toHaveCount(
      0
    );
  });

  test('an unpaid YooKassa checkout does not block a change to the international region', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, {
      id: USER_ID,
      roles: ['user'],
      residenceCountry: 'RU'
    });

    await page.goto('/billing');
    await page
      .locator('nxs-plan-card', { hasText: 'Pro' })
      .getByRole('button', { name: 'Choose' })
      .click();
    await expect(page).toHaveURL(MOCK_CHECKOUT_URL);
    await page.getByRole('link', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/billing\/cancel$/);
    await expect(
      page.getByRole('heading', { name: 'Checkout canceled' })
    ).toBeVisible();

    await page.goto('/billing/settings');
    const region = page.locator('.settings-header .region-control');

    await expect(region.getByRole('radio', { name: 'Auto' })).toBeChecked();
    const changed = page.waitForResponse(
      (response) =>
        response.url().includes('/billing/region') &&
        response.request().method() === 'PUT'
    );

    await region.getByRole('radio', { name: 'International' }).click();

    expect((await changed).status()).toBe(200);
    await expect(
      region.getByRole('radio', { name: 'International' })
    ).toBeChecked();
    await expect(page.locator('mat-snack-bar-container')).toHaveCount(0);
  });

  test('a Paddle plan change via the proration dialog adds no local receipt', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });

    await page.goto('/billing/settings');
    await page.getByRole('button', { name: 'Change plan' }).click();

    const dialog = page.getByRole('dialog');

    await expect(
      dialog.getByRole('heading', { name: 'Change plan' })
    ).toBeVisible();

    // Selecting a target fetches the proration preview. The user (residence DE) is
    // on Paddle (delegated lifecycle), so the ledger shows the net amount:
    // business $29.00 minus the unused pro $12.00 with a full period left.
    await dialog.getByRole('radio', { name: /Business/ }).click();
    await expect(dialog.locator('.due-now dd')).toHaveText('$17.00');

    await dialog.getByRole('button', { name: 'Confirm' }).click();

    await expect(page.locator('.plan-summary')).toContainText('Business');

    // Paddle prorates on its side, so the history keeps the period invoice only.
    await expect(page.locator('.invoice-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.invoice-table')).not.toContainText('Refunded');
  });

  test('a YooKassa plan change via the proration dialog surfaces the receipts', async ({
    page,
    _mockServer
  }) => {
    // A residence in Russia routes the user to YooKassa; the UI stays English.
    await loginViaApi(page, _mockServer.url, {
      id: USER_ID,
      roles: ['user'],
      residenceCountry: 'RU'
    });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });

    await page.goto('/billing/settings');
    await page.getByRole('button', { name: 'Change plan' }).click();

    const dialog = page.getByRole('dialog');

    await dialog.getByRole('radio', { name: /Business/ }).click();
    await expect(dialog.locator('.due-now dd')).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm' }).click();

    await expect(page.locator('.plan-summary')).toContainText('Business');

    // The period invoice plus the two legs of the switch (charge + refund).
    await expect(page.locator('.invoice-table tbody tr')).toHaveCount(3);
    await expect(page.locator('.invoice-table')).toContainText('Refunded');
  });

  test('payment-method update redirects to the provider and swaps the card', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });

    await page.goto('/billing/settings');
    await expect(page.locator('.payment-method')).toContainText('4242');

    await page.getByRole('button', { name: 'Update' }).click();
    await payOnMockCheckout(page);

    // The mock swaps the default method when the update starts, so the new
    // card is visible as soon as the user returns.
    await expect(page).toHaveURL(/\/billing\/settings$/);
    await expect(page.locator('.payment-method')).toContainText('mastercard');
    await expect(page.locator('.payment-method')).toContainText('4444');
  });

  test('removing the saved card stops autopay and schedules the end of the plan', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await _mockServer.activateBillingSubscription({
      userId: USER_ID,
      planKey: 'pro'
    });

    await page.goto('/billing/settings');
    await expect(page.locator('.payment-method')).toContainText('4242');
    await expect(page.locator('.plan-summary')).toContainText('Renews');

    await page.getByRole('button', { name: 'Remove card' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Remove card' })
      .click();

    await expect(
      page.getByText('Card removed. Automatic payments are off.')
    ).toBeVisible();
    await expect(page.locator('.payment-method')).toContainText(
      'No payment method on file.'
    );
    await expect(page.locator('.plan-summary')).toContainText('Cancels on');
    await expect(page.getByRole('button', { name: 'Remove card' })).toHaveCount(
      0
    );

    // The refusal is stored: a reload shows the same state.
    await page.reload();
    await expect(page.locator('.payment-method')).toContainText(
      'No payment method on file.'
    );
    await expect(page.locator('.plan-summary')).toContainText('Cancels on');
  });

  test('one-time SKU purchase settles into a paid invoice and a thank-you return', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    // The one-time section renders the seeded catalog below the plans.
    await page.goto('/billing');
    const skuCard = page.locator('nxs-product-card', {
      hasText: 'Report pack'
    });

    await expect(skuCard).toBeVisible();
    await expect(skuCard).toContainText('$5.00');

    await skuCard.getByRole('button', { name: 'Buy' }).click();
    await payOnMockCheckout(page);
    await expect(page).toHaveURL(/\/billing\/success$/);

    await expect(
      page.getByRole('heading', { name: 'Thank you for your purchase!' })
    ).toBeVisible();
    await expect(page.locator('.purchase-summary')).toContainText(
      'Report pack'
    );
    await expect(page.locator('.purchase-summary')).toContainText('$5.00');

    // The paid one-time invoice is in the history; no subscription appeared.
    await page.goto('/billing/settings');
    await expect(page.locator('.invoice-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.invoice-table')).toContainText('$5.00');
    await expect(page.locator('.plan-summary')).toContainText(
      'No subscription yet'
    );
  });

  test('donation with a custom amount and note settles at the chosen amount', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    await page.goto('/billing');
    const donationCard = page.locator('nxs-donation-card');

    await expect(donationCard).toBeVisible();

    // Quick presets derive from the catalog minimum ($1): $3 / $5 / Custom.
    await expect(
      donationCard.getByRole('button', { name: 'Pay $3.00' })
    ).toBeEnabled();

    await donationCard.getByRole('radio', { name: 'Custom' }).click();
    await donationCard.getByRole('textbox', { name: 'Amount' }).fill('15');
    await donationCard
      .getByRole('textbox', { name: 'Note (optional)' })
      .fill('Keep it up');
    await donationCard.getByRole('button', { name: 'Pay $15.00' }).click();

    await payOnMockCheckout(page);
    await expect(page).toHaveURL(/\/billing\/success$/);

    await expect(
      page.getByRole('heading', { name: 'Thank you for your purchase!' })
    ).toBeVisible();
    await expect(page.locator('.purchase-summary')).toContainText('$15.00');

    await page.goto('/billing/settings');
    await expect(page.locator('.invoice-table tbody tr')).toHaveCount(1);
    await expect(page.locator('.invoice-table')).toContainText('$15.00');
  });

  test('donation rejects an out-of-bounds custom amount client-side', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    await page.goto('/billing');
    const donationCard = page.locator('nxs-donation-card');

    await donationCard.getByRole('radio', { name: 'Custom' }).click();

    // $0.50 is below the $1 catalog minimum: error shown, pay disabled.
    const amount = donationCard.getByRole('textbox', { name: 'Amount' });

    await amount.fill('0.50');
    await amount.blur();
    await expect(donationCard.locator('mat-error')).toContainText(
      'between $1.00 and $500.00'
    );
    await expect(
      donationCard.getByRole('button', { name: /^Pay/ })
    ).toBeDisabled();
  });

  test('buying a credit pack raises the wallet balance in settings', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });

    // Before any purchase the wallet shows the confident zero state.
    await page.goto('/billing/settings');
    const credits = page.locator('.credits-card');

    await expect(credits.locator('.credits-units')).toHaveText('0');
    await expect(credits.locator('.credits-hint')).toBeVisible();
    await expect(credits.getByRole('link', { name: 'Top up' })).toBeVisible();

    // The top-up action lands on the pricing page's credit packs.
    await credits.getByRole('link', { name: 'Top up' }).click();
    await expect(page).toHaveURL(/\/billing\/plans$/);
    const pack = page.locator('nxs-product-card', {
      hasText: '1000 credits'
    });

    await expect(pack).toContainText('$9.00');
    await pack.getByRole('button', { name: 'Buy' }).click();
    await payOnMockCheckout(page);
    await expect(page).toHaveURL(/\/billing\/success$/);

    // The wallet reflects the pack.
    await page.goto('/billing/settings');
    await expect(credits.locator('.credits-units')).toHaveText('1,000');
    await expect(credits.locator('.credits-hint.active')).toBeVisible();
    await expect(
      credits.getByRole('link', { name: 'Buy credits' })
    ).toBeVisible();
  });

  test('pay as you go: a credit pack turns it on, each use takes credits, and it stops at 0', async ({
    page,
    _mockServer
  }) => {
    await loginViaApi(page, _mockServer.url, { id: USER_ID, roles: ['user'] });
    await page.goto('/billing');

    // The pay-as-you-go card sells no subscription: its action opens the packs.
    await page.getByRole('radio', { name: 'Pay as you go' }).click();
    await expect(page.locator('.usage-how')).toContainText(
      'All capabilities work while your balance is above 0.'
    );
    await page
      .locator('.paid-grid nxs-plan-card', { hasText: 'Pay as you go' })
      .getByRole('button', { name: 'Top up credits' })
      .click();
    await expect(page.locator('#one-time-purchases')).toBeInViewport();

    await page
      .locator('nxs-product-card', { hasText: '1000 credits' })
      .getByRole('button', { name: 'Buy' })
      .click();
    await payOnMockCheckout(page);
    await expect(page).toHaveURL(/\/billing\/success$/);

    await page.goto('/billing/settings');
    const summary = page.locator('.plan-summary');
    const credits = page.locator('.credits-card');

    await expect(summary).toContainText(
      'Pay as you go is on. Each use takes credits.'
    );
    await expect(credits.locator('.credits-hint.active')).toBeVisible();

    // Each use takes its units at once.
    const state = (await _mockServer.getState()) as {
      billingCustomers: { id: string; userId: string }[];
    };
    const customer = state.billingCustomers.find((c) => c.userId === USER_ID);

    expect(customer).toBeDefined();
    await _mockServer.consumeBillingCredits({
      customerId: customer!.id,
      quantity: 142
    });
    await page.reload();
    await expect(credits.locator('.credits-units')).toHaveText('858');
    await expect(
      page.locator('nxs-usage-meter .usage-readout .total')
    ).toHaveText('142');

    // The pricing page marks pay as you go as the current tier.
    await page.goto('/billing');
    await expect(
      page
        .locator('.paid-grid nxs-plan-card', { hasText: 'Pay as you go' })
        .locator('.current-badge')
    ).toBeVisible();

    // The last credits switch it off.
    await _mockServer.consumeBillingCredits({
      customerId: customer!.id,
      quantity: 858
    });
    await page.goto('/billing/settings');
    await expect(credits.locator('.credits-units')).toHaveText('0');
    await expect(credits.locator('.credits-hint')).toContainText(
      'Pay as you go is off'
    );
    await expect(summary.locator('.empty-state')).toBeVisible();
    await expect(
      page.locator('nxs-usage-meter .usage-readout .total')
    ).toHaveText('1,000');
  });
});
