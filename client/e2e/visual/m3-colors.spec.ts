import { expect, loginViaApi, test } from '../fixtures/base.fixture';
import type { Page } from '@playwright/test';
import { mockId } from '../fixtures/ids';
import { tokenColor } from '../fixtures/token-color';

// Visual regression spec for the M3 button colors.
//
// What it protects against: the silent no-op behaviour of the legacy M2
// `color="primary|accent|warn"` attribute under the M3 theme. The static lint
// rule (`lint:no-mat-color`) prevents the attribute itself from re-entering
// the codebase. This spec catches the inverse failure mode — someone removes
// the replacement utility class (`app-btn-danger`, `app-chip-danger`) and the
// element silently falls back to the neutral default tone.
//
// We assert the resolved computed colour against the system token directly
// (`--mat-sys-error`), so the test stays valid across palette/theme tweaks.
// Both light and dark themes are exercised.

const seedTheme = async (
  page: Page,
  theme: 'light' | 'dark'
): Promise<void> => {
  await page.addInitScript((t) => {
    localStorage.setItem('preferred-theme', t);
  }, theme);
};

const computedProp = async (
  page: Page,
  selector: string,
  prop: 'color' | 'background-color' | 'border-color'
): Promise<string> =>
  page.evaluate(
    ({ s, p }) => {
      const el = document.querySelector(s) as HTMLElement | null;

      if (!el) throw new Error(`Selector not found: ${s}`);

      return getComputedStyle(el).getPropertyValue(p).trim();
    },
    { s: selector, p: prop }
  );

// Browsers normalise colour values to `rgb(r, g, b)` form. Strip whitespace
// so the comparison is format-agnostic.
const normalise = (raw: string): string => raw.replaceAll(/\s+/g, '');

for (const theme of ['light', 'dark'] as const) {
  test.describe(`M3 destructive utilities — ${theme} theme`, () => {
    test(`user-edit delete button reads --mat-sys-error in ${theme} mode`, async ({
      _mockServer,
      page
    }) => {
      await seedTheme(page, theme);

      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      await page.goto(`/users/${mockId('user-3')}/edit`);
      await expect(
        page.getByRole('button', { name: 'Delete', exact: true })
      ).toBeVisible();

      const errorToken = await tokenColor(page, '--mat-sys-error');

      expect(errorToken).toMatch(/^rgba?\(/);

      // `app-btn-danger` sets the label colour token of the outlined button.
      const buttonColor = await computedProp(
        page,
        'button.app-btn-danger',
        'color'
      );

      expect(normalise(buttonColor)).toBe(normalise(errorToken));
    });

    // A handset opens the same confirmation as a bottom sheet.
    for (const width of [1366, 375]) {
      test(`delete confirmation at ${width}px is filled with --mat-sys-error in ${theme} mode`, async ({
        _mockServer,
        page
      }) => {
        await page.setViewportSize({ width, height: 800 });
        await seedTheme(page, theme);
        await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
        await page.goto(`/users/${mockId('user-3')}/edit`);
        await page.getByRole('button', { name: 'Delete', exact: true }).click();

        const errorToken = await tokenColor(page, '--mat-sys-error');

        await expect(
          page
            .getByRole('dialog')
            .getByRole('button', { name: 'Delete', exact: true })
        ).toHaveCSS('background-color', errorToken);
        await expect(page.getByRole('dialog').locator('mat-icon')).toHaveCSS(
          'color',
          errorToken
        );
      });
    }
  });
}

for (const path of ['/users', '/admin/roles', '/admin/feature-flags']) {
  test(`delete confirmation of ${path} is filled with --mat-sys-error`, async ({
    _mockServer,
    page
  }) => {
    await page.setViewportSize({ width: 1366, height: 800 });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(path);
    await page.locator('table button.app-btn-danger:enabled').first().click();

    const errorToken = await tokenColor(page, '--mat-sys-error');

    await expect(
      page
        .getByRole('dialog')
        .getByRole('button', { name: 'Delete', exact: true })
    ).toHaveCSS('background-color', errorToken);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`an expansion panel has the ground of its card in the ${theme} theme`, async ({
    _mockServer,
    page
  }) => {
    await seedTheme(page, theme);
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/admin/users/${mockId('user-3')}/permissions`);

    const panel = page.locator('mat-expansion-panel').first();

    await expect(panel).toBeVisible();
    await expect(panel).toHaveCSS(
      'background-color',
      await tokenColor(page, '--app-card-background')
    );
  });
}

/** The WCAG contrast ratio of two opaque `rgb(...)` colours. */
const contrast = (a: string, b: string): number => {
  const [darker, lighter] = [a, b]
    .map((colour) => {
      const [red, green, blue] = (colour.match(/[\d.]+/g) ?? [])
        .map((channel) => Number(channel) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));

      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    })
    .toSorted((x, y) => x - y);

  return (lighter + 0.05) / (darker + 0.05);
};

for (const theme of ['light', 'dark'] as const) {
  test(`the subtitle of a card is quieter than its title in the ${theme} theme`, async ({
    _mockServer,
    page
  }) => {
    await seedTheme(page, theme);
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto('/admin/error-tracking');

    const subtitle = page.locator('mat-card-subtitle');

    await expect(subtitle).toBeVisible();

    const secondary = await tokenColor(page, '--mat-sys-on-surface-variant');

    await expect(subtitle).toHaveCSS('color', secondary);

    const title = await computedProp(page, 'mat-card-title', 'color');

    expect(contrast(title, secondary)).toBeGreaterThanOrEqual(1.25);
  });
}

// The texts of each list wrap, so the test sets a width that does not fit.
test('the actions column stays in view when a table scrolls sideways', async ({
  _mockServer,
  page
}) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/admin/roles');
  await page.addStyleTag({
    content: '.table-wrapper table { min-width: 600px }'
  });

  const edit = page
    .locator('table')
    .getByRole('button', { name: /^Edit/ })
    .first();

  await expect(edit).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('.table-wrapper')
        .evaluate((el) => el.scrollWidth - el.clientWidth)
    )
    .toBeGreaterThan(0);
  await expect(edit).toBeInViewport({ ratio: 1 });
});
