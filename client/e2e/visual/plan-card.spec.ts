import { expect, test } from '../fixtures/base.fixture';

// Material pads the bottom of the last child of a card only, so an element after
// the content of a card puts the button on the edge of the card.
test('the buttons of the paid plans stand at one height inside their cards', async ({
  _mockServer: _,
  page
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/billing/plans');

  const cards = page.locator('nxs-plan-card mat-card').filter({
    has: page.locator('.plan-action button')
  });

  await expect(cards.filter({ hasText: 'Most popular' })).toBeVisible();

  const rooms = await cards.evaluateAll((els) =>
    els.map((card) => {
      const button = card.querySelector('.plan-action button');

      if (!button) throw new Error('No button in the card');

      return Math.round(
        card.getBoundingClientRect().bottom -
          button.getBoundingClientRect().bottom
      );
    })
  );

  expect(Math.min(...rooms)).toBeGreaterThanOrEqual(16);
  expect(new Set(rooms).size).toBe(1);
});
