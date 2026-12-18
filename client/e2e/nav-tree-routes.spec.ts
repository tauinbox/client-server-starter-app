import type { Locator, Page } from '@playwright/test';
import { expect, loginViaApi, test } from './fixtures/base.fixture';

// A menu URL opens its page from a fresh load too. A node with subpages may
// redirect into one of them (`/admin` opens the first section).

async function expandWholeTree(page: Page): Promise<Locator> {
  await page.locator('nxs-sidenav button.toggle-btn').click();

  const nav = page.locator('nxs-sidenav nav');
  const closedBranches = nav.locator(
    'button.nav-toggle[aria-expanded="false"]'
  );

  await expect(nav.locator('.nav-children').first()).toBeVisible();

  while ((await closedBranches.count()) > 0) {
    await closedBranches.first().click();
  }

  return nav;
}

test.describe('Sidenav tree', () => {
  // A cut label reads as "Subscription and pay...", and a tooltip cannot
  // help on a touch screen: a label must fit the wide rail in each language.
  for (const lang of ['en', 'ru'] as const) {
    test(`each label fits the wide rail (${lang})`, async ({
      _mockServer,
      page
    }) => {
      await page.addInitScript((l) => {
        window.localStorage.setItem('preferred-language', l);
      }, lang);
      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      await page.goto('/profile');

      const nav = await expandWholeTree(page);
      const labels = nav.locator('.nav-label, .nav-child-label');

      await expect(labels.first()).not.toBeEmpty();

      // The rail animates its width after the toggle, so a label reads as
      // cut until the transition ends; a label that stays cut fails.
      await expect
        .poll(() =>
          labels.evaluateAll((spans) =>
            spans
              .filter((span) => span.scrollWidth > span.clientWidth)
              .map((span) => span.textContent?.trim())
          )
        )
        .toEqual([]);
    });
  }

  test('each node opens its own page', async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/profile');

    const nav = await expandWholeTree(page);
    const routes = await nav
      .locator('a.nav-link, a.nav-child')
      .evaluateAll((links) =>
        links.map((link) => ({
          route: link.getAttribute('href') ?? '',
          label:
            link
              .querySelector('.nav-label, .nav-child-label')
              ?.textContent?.trim() ?? ''
        }))
      );

    expect(routes.length).toBeGreaterThanOrEqual(7);
    // Each route is a full load of the app, about 3 s on four busy workers;
    // one fixed budget for the loop ran out at the eleventh route.
    test.setTimeout(30_000 + routes.length * 10_000);

    for (const { route, label } of routes) {
      await page.goto(route);
      await expect(page.locator('main')).not.toBeEmpty();

      const path = new URL(page.url()).pathname;

      expect(
        path === route || path.startsWith(`${route}/`),
        `${route} opened ${path}`
      ).toBe(true);
      await expect(
        page.getByRole('heading', { name: 'Page not found' })
      ).toHaveCount(0);

      // An admin section and its page carry one name, so the menu, the page
      // and the feature docs name the same thing.
      if (route.startsWith('/admin/')) {
        await expect(
          page.locator('main mat-card-title').first(),
          `${route} title`
        ).toHaveText(label);
      }
    }
  });
});
