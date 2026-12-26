import type { Page } from '@playwright/test';
import {
  expect,
  expectNoSnackbar,
  loginViaApi,
  test
} from './fixtures/base.fixture';

/** Answers `path` with 500 until the returned function is called. */
async function breakRequest(page: Page, path: string): Promise<() => void> {
  let broken = true;

  await page.route(
    ({ pathname }) => pathname === path,
    (route) =>
      broken
        ? route.fulfill({ status: 500, json: { message: 'Unavailable' } })
        : route.fallback()
  );

  return () => {
    broken = false;
  };
}

test.describe('A load that failed', () => {
  const failure = 'Could not load the data';
  const planCard = (page: Page) => page.locator('nxs-plan-card');

  for (const { url, request, loaded } of [
    {
      url: '/admin/roles',
      request: '/api/v1/roles/cursor',
      loaded: (page: Page) => page.getByRole('cell', { name: 'editor' })
    },
    {
      url: '/profile',
      request: '/api/v1/auth/profile',
      loaded: (page: Page) => page.locator('.profile-name')
    },
    ...['plans', 'subscription', 'credits'].map((part) => ({
      url: '/billing/plans',
      request: `/api/v1/billing/${part}`,
      loaded: planCard
    }))
  ]) {
    test(`${url} without ${request} says so and loads after a retry`, async ({
      _mockServer,
      page
    }) => {
      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      const repair = await breakRequest(page, request);

      await page.goto(url);

      await expect(page.locator('main').getByText(failure)).toBeVisible();
      await expect(loaded(page)).toHaveCount(0);

      repair();
      await page.getByRole('button', { name: 'Retry' }).click();

      await expect(loaded(page).first()).toBeVisible();
      await expect(page.locator('main').getByText(failure)).toBeHidden();
    });
  }

  for (const { url, request, loaded } of [
    {
      url: '/billing/settings',
      request: '/api/v1/billing/subscription',
      loaded: '.credits-units'
    },
    {
      url: '/billing/settings',
      request: '/api/v1/billing/payment-method',
      loaded: '.plan-summary .empty-state'
    },
    {
      url: '/billing/settings',
      request: '/api/v1/billing/usage',
      loaded: '.plan-summary .empty-state'
    },
    {
      url: '/billing/plans',
      request: '/api/v1/billing/products',
      loaded: 'nxs-product-card'
    }
  ]) {
    test(`a part of ${url} without ${request} says so`, async ({
      _mockServer,
      page
    }) => {
      await loginViaApi(page, _mockServer.url);
      const repair = await breakRequest(page, request);

      await page.goto(url);

      await expect(page.locator('main').getByText(failure)).toBeVisible();

      if (request.endsWith('/subscription')) {
        await expect(page.locator(loaded)).toHaveCount(0);
      }

      repair();
      await page.getByRole('button', { name: 'Retry' }).click();

      await expect(page.locator(loaded).first()).toBeVisible();
      await expect(page.locator('main').getByText(failure)).toBeHidden();
    });
  }

  test('a balance that did not load is not shown as 0 credits', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);
    const repair = await breakRequest(page, '/api/v1/billing/credits');

    await page.goto('/billing/settings');

    await expect(page.getByText('No invoices yet')).toBeVisible();
    await expect(page.locator('.credits-units')).toHaveCount(0);
    await expect(page.locator('.plan-summary')).toContainText(failure);

    repair();
    await page.reload();

    await expect(page.locator('.credits-units')).toHaveText('0');
  });

  for (const { url, request } of [
    { url: '/admin/roles', request: '/api/v1/roles/cursor' },
    { url: '/billing/settings', request: '/api/v1/billing/subscription' }
  ]) {
    test(`leaving ${url} cancels ${request}, so its failure shows no message`, async ({
      _mockServer,
      page
    }) => {
      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      const sent = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();

      await page.route(
        ({ pathname }) => pathname === request,
        async (route) => {
          sent.resolve();
          await answer.promise;
          await route.fulfill({
            status: 500,
            json: { message: 'Unavailable' }
          });
          answered.resolve();
        }
      );
      const cancelled: string[] = [];

      page.on('requestfailed', (failed) => {
        cancelled.push(new URL(failed.url()).pathname);
      });
      await page.goto(url);
      await sent.promise;

      await page.getByRole('link', { name: 'Profile' }).click();
      await expect(page.locator('.profile-name')).toBeVisible();
      await expect.poll(() => cancelled).toContain(request);

      answer.resolve();
      await answered.promise;
      await expectNoSnackbar(page);
    });
  }
});
