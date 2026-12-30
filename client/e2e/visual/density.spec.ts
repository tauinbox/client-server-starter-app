import type { Locator } from '@playwright/test';
import {
  expect,
  loginViaApi,
  runningAnimations,
  test
} from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

// mat.all-component-densities with a number gives M2 sizes (32px at level 1);
// unit tests load no global styles, so only a browser sees it.

const M3_BUTTON_HEIGHT: Record<number, number> = {
  0: 40,
  1: 36,
  2: 32,
  3: 28,
  5: 28
};

for (const [level, height] of Object.entries(M3_BUTTON_HEIGHT)) {
  test(`density ${level} gives the M3 button height ${height}px`, async ({
    _mockServer,
    page
  }) => {
    await page.addInitScript((d) => {
      localStorage.setItem('display-density', d);
    }, level);
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/users/${mockId('user-3')}/edit`);

    const button = page.getByRole('button', { name: 'Delete', exact: true });

    await expect(button).toBeVisible();
    await expect
      .poll(async () => (await button.boundingBox())?.height)
      .toBeCloseTo(height, 0);
  });
}

const centreY = async (locator: Locator): Promise<number> => {
  const box = await locator.boundingBox();

  if (!box) throw new Error('The element has no box');

  return box.y + box.height / 2;
};

test('the icon buttons of the header stand on one line at the highest density', async ({
  _mockServer,
  page
}) => {
  await page.addInitScript(() => {
    localStorage.setItem('display-density', '5');
  });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto(`/users/${mockId('user-3')}/edit`);

  const bell = page.locator('.notices-link');

  await expect(bell).toBeVisible();
  await expect.poll(() => runningAnimations(page)).toBe(0);

  const line = await centreY(bell);

  for (const host of ['nxs-language-switcher', 'nxs-theme-toggle']) {
    const centre = await centreY(page.locator(`${host} button`));

    expect(Math.abs(centre - line), host).toBeLessThanOrEqual(0.5);
  }
});

for (const path of ['/users', '/admin/audit-log']) {
  test(`the button of a table row stands in its middle at the highest density on ${path}`, async ({
    _mockServer,
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem('display-density', '5');
    });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(path);

    const cell = page.locator('td:has(button)').first();
    const button = cell.getByRole('button').first();

    await expect(button).toBeVisible();
    await expect.poll(() => runningAnimations(page)).toBe(0);

    const offset = (await centreY(button)) - (await centreY(cell));

    // The line below the row is a part of the cell: its middle is 0.5px lower.
    expect(Math.abs(offset)).toBeLessThanOrEqual(1);
  });
}

test('the reset icon of a list stands in the middle of its host at the highest density', async ({
  _mockServer,
  page
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('display-density', '5');
  });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/admin/error-tracking');

  const host = page.locator('nxs-reset-filters-button');
  const button = host.getByRole('button');

  await expect(button).toBeVisible();
  await expect.poll(() => runningAnimations(page)).toBe(0);

  const offset = (await centreY(button)) - (await centreY(host));

  expect(Math.abs(offset)).toBeLessThanOrEqual(0.5);
});
