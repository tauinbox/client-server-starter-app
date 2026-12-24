import { expect, loginViaApi, test } from '../fixtures/base.fixture';
import { tokenColor } from '../fixtures/token-color';
import type { Page } from '@playwright/test';

// An undeclared `--nav-width-*` custom property makes the service's
// `style.width = 'var(--nav-width-narrow)'` an invalid declaration: the drawer
// silently falls back to `auto` and the content offset disappears. Unit tests
// cannot see it - global styles are not loaded there.

const NARROW_PX = 64;
const WIDE_PX = 220;

const widthOf = async (page: Page, selector: string): Promise<number> => {
  const box = await page.locator(selector).boundingBox();

  if (box === null) throw new Error(`Not visible: ${selector}`);

  return box.width;
};

const marginLeftOf = (page: Page, selector: string): Promise<number> =>
  page.evaluate((s) => {
    const el = document.querySelector(s);

    if (el === null) throw new Error(`Selector not found: ${s}`);

    return parseFloat(getComputedStyle(el).marginLeft);
  }, selector);

// Rail width and content offset are transitioned over 300ms, so a bare read can
// land mid-animation. Poll to the settled value, to within a subpixel.
const expectSettled = async (
  measure: () => Promise<number>,
  expected: number
): Promise<void> => {
  await expect.poll(measure).toBeCloseTo(expected, 0);
};

test.describe('Sidenav width tokens', () => {
  test('narrow rail and content offset both resolve to the token width', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    await expect(page.locator('mat-sidenav')).toBeVisible();

    await expectSettled(() => widthOf(page, 'mat-sidenav'), NARROW_PX);
    await expectSettled(() => widthOf(page, '.nav-container'), NARROW_PX);
    await expectSettled(
      () => marginLeftOf(page, 'mat-sidenav-content'),
      NARROW_PX
    );
  });

  test('expanding switches every consumer to the wide token', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });

    await page.getByRole('button', { name: 'Expand' }).click();
    await expect(page.getByRole('button', { name: 'Collapse' })).toBeVisible();

    await expectSettled(() => widthOf(page, '.nav-container'), WIDE_PX);
    await expectSettled(() => widthOf(page, 'mat-sidenav'), WIDE_PX);
    await expectSettled(
      () => marginLeftOf(page, 'mat-sidenav-content'),
      WIDE_PX
    );
  });

  test('the toggle button is centered on the divider of the footer', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await expect(page.locator('.nav-footer')).toBeVisible();

    const offset = await page.evaluate(() => {
      const rectOf = (s: string): DOMRect | undefined =>
        document.querySelector(s)?.getBoundingClientRect();
      const button = rectOf('.toggle-btn');
      const footer = rectOf('.nav-footer');

      if (!button || !footer) throw new Error('No toggle button or footer');

      return Math.abs(button.top + button.height / 2 - footer.top);
    });

    expect(offset).toBeLessThanOrEqual(1);
  });

  test('only the open page has a fill in the wide rail', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/roles');

    const section = page.locator('a.nav-link[aria-label="Admin panel"]');
    const fill = await tokenColor(page, '--mat-sys-secondary-container');

    // The narrow rail hides the pages, so the section marks the place.
    await expect(section).toHaveCSS('background-color', fill);

    await page.getByRole('button', { name: 'Expand' }).click();
    await expect(
      page.locator('a.nav-child').filter({ hasText: 'Roles' })
    ).toHaveCSS('background-color', fill);
    await expect(section).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    // The hover layer is translucent, so it does not read as a second open page.
    await section.hover();
    await expect(section).toHaveCSS('background-color', / 0\.08\)$/);
    await expect(section).toHaveCSS(
      'color',
      await tokenColor(page, '--mat-sys-primary')
    );
  });

  test('the handset drawer is wide while the rail choice is narrow', async ({
    _mockServer,
    page
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.getByRole('button', { name: 'Open navigation' }).click();

    await expectSettled(() => widthOf(page, 'mat-sidenav'), WIDE_PX);
    await expect(
      page.locator('.nav-label', { hasText: 'Admin panel' })
    ).toBeVisible();
    // The choice of the rail has no effect here, so the drawer does not offer it.
    await expect(
      page.locator('mat-sidenav').getByRole('button', {
        name: /^(Expand|Collapse)$/
      })
    ).toHaveCount(0);
  });
});
