import type { Page } from '@playwright/test';
import { HOME_DATA_REGION, type DataRegion } from '@app/shared/constants';
import {
  expect,
  seedResident,
  setPublic,
  test
} from '../fixtures/regions.fixture';

const REGION_NAMES: Record<DataRegion, string> = {
  intl: 'International',
  ru: 'Russia'
};

/** Records the origin of each request of the page to `path`. */
function recordOrigins(page: Page, path: string): string[] {
  const origins: string[] = [];

  page.on('request', (request) => {
    const url = new URL(request.url());

    if (url.pathname === path) origins.push(url.origin);
  });

  return origins;
}

const regionChoice = (page: Page) =>
  page.getByRole('radiogroup', { name: 'Region of your account' });

// One SPA serves every region, and an account lives only in the pool of its
// region. A flow with no session that names an account cannot find that pool
// by itself: sign-in never asks another pool whether it holds an email. So the
// page asks for the region, but only while more than one region is public.
test.describe('The region choice of a flow with no session', () => {
  test('is hidden while only the home region is public', async ({
    page,
    baseURL,
    _mockServer
  }) => {
    const logins = recordOrigins(page, '/api/v1/auth/login');
    const user = await seedResident({
      region: HOME_DATA_REGION,
      url: _mockServer.url
    });

    await page.goto('/login');
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password', { exact: true }).fill(user.password);
    await page.getByRole('main').getByRole('button', { name: 'Login' }).click();

    await expect(page).not.toHaveURL(/\/login/);
    await expect(regionChoice(page)).toHaveCount(0);
    // The home API is on the origin of the SPA.
    expect(logins).toEqual([new URL(baseURL ?? '').origin]);
  });

  test('signs in on the host of the chosen region and keeps the session there', async ({
    page,
    _mockServer,
    regions
  }) => {
    const logins = recordOrigins(page, '/api/v1/auth/login');

    for (const mock of regions) {
      const { region, apiOrigin } = mock;
      const user = await seedResident(mock);

      logins.length = 0;
      await setPublic(_mockServer.url, { region, isPublic: true });
      await page.goto('/login');
      await regionChoice(page)
        .getByRole('radio', { name: REGION_NAMES[region] })
        .click();
      await page.getByLabel('Email').fill(user.email);
      await page.getByLabel('Password', { exact: true }).fill(user.password);
      await page
        .getByRole('main')
        .getByRole('button', { name: 'Login' })
        .click();

      await expect(page).not.toHaveURL(/\/login/);
      expect(logins).toEqual([apiOrigin]);
      expect(
        await page.evaluate(() => localStorage.getItem('auth_region'))
      ).toBe(region);

      // The next sign-in of this browser starts with the same region.
      await page.evaluate(() => {
        localStorage.removeItem('auth_user');
        localStorage.removeItem('auth_region');
      });
      await page.context().clearCookies();
      await page.goto('/login');
      await expect(
        regionChoice(page).getByRole('radio', { name: REGION_NAMES[region] })
      ).toBeChecked();
    }
  });

  test('sends the forgot-password request to the host of the chosen region', async ({
    page,
    _mockServer,
    regions
  }) => {
    const requests = recordOrigins(page, '/api/v1/auth/forgot-password');

    for (const mock of regions) {
      const { region, apiOrigin } = mock;
      const user = await seedResident(mock);

      requests.length = 0;
      await setPublic(_mockServer.url, { region, isPublic: true });
      await page.goto('/forgot-password');
      await regionChoice(page)
        .getByRole('radio', { name: REGION_NAMES[region] })
        .click();
      await page.getByLabel('Email').fill(user.email);
      await page
        .getByRole('main')
        .getByRole('button', { name: 'Send link' })
        .click();

      await expect(
        page.getByRole('heading', { name: 'Check your email' })
      ).toBeVisible();
      expect(requests).toEqual([apiOrigin]);
    }
  });
});
