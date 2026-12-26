import { expect, loginViaApi, test } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

const ADMIN_PAGES = [
  '/users',
  `/users/${mockId('user-3')}`,
  `/users/${mockId('user-3')}/edit`,
  '/admin/resources'
];

test.describe('Guarded pages', () => {
  test('send a guest to the login page', async ({ _mockServer, page }) => {
    // A page that the guard lets through also ends at the login page, after its
    // own request is refused.
    const refused: string[] = [];

    page.on('response', (response) => {
      if (response.status() === 401) refused.push(response.url());
    });

    for (const url of ['/profile', ...ADMIN_PAGES]) {
      await page.goto(url);
      await expect(page, url).toHaveURL(/\/login\b/);
    }

    expect(refused).toEqual([]);
  });

  test('send a user without the grant to the forbidden page', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['user'] });

    for (const url of ADMIN_PAGES) {
      await page.goto(url);
      await expect(page, url).toHaveURL(/\/forbidden$/);
    }
  });
});
