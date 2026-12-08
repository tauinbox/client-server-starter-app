import { expect, loginViaApi, test } from '../fixtures/base.fixture';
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
