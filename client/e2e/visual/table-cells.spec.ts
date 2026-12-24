import { expect, loginViaApi, test } from '../fixtures/base.fixture';

test('a text of several lines keeps its distance from the row lines', async ({
  _mockServer,
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/admin/error-tracking');

  const cells = page.locator('td.mat-column-issue');

  await expect(cells.first()).toBeVisible();

  const gaps = await cells.evaluateAll((elements) =>
    elements.map((cell) => {
      const text = document.createRange();

      text.selectNodeContents(cell);
      const inner = text.getBoundingClientRect();
      const outer = cell.getBoundingClientRect();

      return {
        lines: Math.round(inner.height / 20),
        gap: Math.min(inner.top - outer.top, outer.bottom - inner.bottom)
      };
    })
  );
  const tall = gaps.filter(({ lines }) => lines >= 3);

  expect(tall.length).toBeGreaterThan(0);

  for (const { gap } of tall) expect(gap).toBeGreaterThanOrEqual(5);
});

test('a users row with one line of text keeps the 52px height', async ({
  _mockServer,
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto('/users');

  const row = page.locator('table tbody tr').first();

  await expect(row).toBeVisible();
  await expect.poll(async () => (await row.boundingBox())?.height).toBe(52);
});
