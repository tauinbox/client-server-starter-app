import { expect, loginViaApi, test } from '../fixtures/base.fixture';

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

test('each block of the pricing page has the ground, edge and corners of a plan card', async ({
  _mockServer,
  page
}) => {
  await _mockServer.setTermsVersion('intl', '2030-01-01');
  await _mockServer.setBillingProviderEnabled('paddle', false);
  await _mockServer.setBillingProviderEnabled('yookassa', false);
  await loginViaApi(page, _mockServer.url);
  await page.goto('/billing/plans');
  await page.getByRole('radio', { name: 'Pay as you go' }).click();

  const look = (selector: string): Promise<Record<string, string>> =>
    page.locator(selector).evaluate((el) => {
      const { backgroundColor, border, borderRadius, boxShadow } =
        getComputedStyle(el);

      return { backgroundColor, border, borderRadius, boxShadow };
    });
  const card = await look('.free-column mat-card');

  for (const block of [
    '.usage-how',
    '.terms-consent',
    '.payments-unavailable'
  ]) {
    expect.soft(await look(block), block).toEqual(card);
  }
});
