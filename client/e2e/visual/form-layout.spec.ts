import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  loginViaApi,
  markOAuthRoundTripStarted,
  openedDialog,
  test
} from '../fixtures/base.fixture';
import type { MockServerApi } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';
import { createMockUser, createOAuthAccount } from '../fixtures/mock-data';

/**
 * The measurable part of docs/client/ui-standard.md, on each form of FORMS. A
 * new form gets a line there. The permissions dialog of a role is left out: its
 * two columns have no common edge.
 */

type FormCase = {
  name: string;
  /** Opens the form and returns an element that shows only when it is ready. */
  open: (page: Page, mockServer: MockServerApi) => Promise<Locator>;
};

const PASSWORD = 'Password1';
const ENROLLED_AT = '2026-01-01T00:00:00.000Z';

const guestForm = (path: string, label: string): FormCase => ({
  name: path,
  open: async (page) => {
    await page.goto(path);

    return page.getByLabel(label, { exact: true });
  }
});

const adminForm = (path: string, ready: (page: Page) => Locator): FormCase => ({
  name: path,
  open: async (page, { url }) => {
    await loginViaApi(page, url, { roles: ['admin'] });
    await page.goto(path);

    return ready(page);
  }
});

const adminDialog = (path: string, button: string): FormCase => ({
  name: `${path}, "${button}"`,
  open: async (page, { url }) => {
    await loginViaApi(page, url, { roles: ['admin'] });
    await page.goto(path);
    await page.getByRole('button', { name: button }).click();

    const dialog = await openedDialog(page);

    return dialog.locator('mat-form-field').first();
  }
});

/** A form of a profile card that shows only after a press of `button`. */
const profileCard = (card: string, button: string): FormCase => ({
  name: `/profile, ${card} after "${button}"`,
  open: async (page, { url }) => {
    const email = 'form-layout@example.com';

    await loginViaApi(page, url, { email, password: PASSWORD });
    // A sign-in outside the browser is the second device of the sessions card.
    const { ok } = await fetch(`${url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD })
    });

    expect(ok).toBe(true);
    await page.goto('/profile');
    await page
      .locator(card)
      .getByRole('button', { name: button, exact: true })
      .first()
      .click();

    return page.locator(card).getByLabel('Current password', { exact: true });
  }
});

const signIn = async (page: Page, email: string): Promise<void> => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('main').getByRole('button', { name: 'Login' }).click();
};

const firstRow = (page: Page): Locator => page.locator('tbody tr').first();

const FORMS: FormCase[] = [
  guestForm('/login', 'Email'),
  guestForm('/register', 'Email'),
  guestForm('/forgot-password', 'Email'),
  {
    name: '/reset-password',
    open: async (page, mockServer) => {
      await page.request.post(`${mockServer.url}/api/v1/auth/forgot-password`, {
        data: { email: 'user@example.com' }
      });
      const { passwordResetTokens } = await mockServer.getTokens();
      const [token] = Object.keys(passwordResetTokens);

      await page.goto(`/reset-password?token=${token}`);

      return page.getByLabel('New password');
    }
  },
  {
    name: '/residence',
    open: async (page, mockServer) => {
      const email = 'no-country@example.com';

      await mockServer.seedUsers([
        createMockUser({ email, password: PASSWORD, residenceCountry: null })
      ]);
      await signIn(page, email);
      await expect(page).toHaveURL(/\/residence/);

      return page.getByLabel('Country of residence');
    }
  },
  {
    name: '/login, the second factor',
    open: async (page, mockServer) => {
      const email = 'enrolled@example.com';

      await mockServer.seedUsers([
        createMockUser({
          email,
          password: PASSWORD,
          totpEnabledAt: ENROLLED_AT
        })
      ]);
      await signIn(page, email);

      return page.getByLabel('Authentication code');
    }
  },
  {
    name: '/oauth/callback, the country of a new account',
    open: async (page, mockServer) => {
      const { token, signupToken } = await mockServer.issueOAuthSignup({
        email: 'new-identity@example.com',
        name: 'New Provider User'
      });

      await page.goto('/login');
      await markOAuthRoundTripStarted(page, '/profile');
      const { origin: url } = new URL(page.url());

      await page.context().addCookies([
        { name: 'oauth_data', value: token, url },
        { name: 'oauth_signup', value: signupToken, url }
      ]);
      await page.goto('/oauth/callback');

      return page.getByLabel('Country of residence');
    }
  },
  {
    name: '/profile, a new password with a linked provider',
    open: async (page, mockServer) => {
      const id = mockId('form-layout');

      await loginViaApi(page, mockServer.url, { id });
      await mockServer.seedOAuthAccounts(id, [
        createOAuthAccount({ provider: 'google' })
      ]);
      await page.goto('/profile');
      await page.getByLabel('New password').fill('Quiet-Harbor-58');

      return page.locator('.provider-removal mat-checkbox');
    }
  },
  {
    name: '/profile',
    open: async (page, { url }) => {
      await loginViaApi(page, url);

      return page.getByLabel('New password');
    }
  },
  profileCard('nxs-two-factor', 'Turn on'),
  profileCard('nxs-residence-card', 'Change'),
  profileCard('nxs-active-sessions', 'Sign out all other devices'),
  profileCard('nxs-linked-providers', 'Connect'),
  {
    name: '/billing/plans',
    open: async (page, { url }) => {
      await loginViaApi(page, url);
      await page.goto('/billing/plans');

      return page.locator('nxs-donation-card mat-form-field').first();
    }
  },
  adminForm('/admin/users', firstRow),
  adminForm(`/admin/users/${mockId('user-3')}/edit`, (page) =>
    page.getByRole('checkbox', { name: 'Active' })
  ),
  adminForm('/admin/roles', firstRow),
  adminForm('/admin/resources', firstRow),
  adminForm('/admin/feature-flags', firstRow),
  adminForm('/admin/audit-log', (page) =>
    page.locator('nxs-list-filters mat-form-field').first()
  ),
  adminForm('/admin/error-tracking', (page) =>
    page.locator('nxs-list-filters mat-checkbox').first()
  ),
  adminDialog('/admin/roles', 'New role'),
  {
    name: '/admin/resources, the actions of a resource',
    open: async (page, mockServer) => {
      await adminDialog('/admin/resources', 'Edit resource Users').open(
        page,
        mockServer
      );
      const custom = page.getByRole('dialog').getByRole('switch');

      if (!(await custom.isChecked())) await custom.click();

      return page.getByRole('dialog').getByRole('checkbox').first();
    }
  },
  adminDialog('/admin/feature-flags', 'New flag'),
  {
    name: '/admin/feature-flags, the preview of a flag',
    open: async (page, mockServer) => {
      await adminDialog('/admin/feature-flags', 'Edit flag beta-export').open(
        page,
        mockServer
      );
      const dialog = page.getByRole('dialog');

      await dialog.getByRole('button', { name: 'Preview' }).click();

      return dialog.getByRole('button', { name: 'Run preview' });
    }
  },
  {
    name: '/admin/users/:id/edit, "Reset two-factor"',
    open: async (page, mockServer) => {
      const id = mockId('enrolled');

      await mockServer.seedUsers([
        createMockUser({
          id,
          email: 'enrolled@example.com',
          totpEnabledAt: ENROLLED_AT
        })
      ]);

      return adminDialog(`/admin/users/${id}/edit`, 'Reset two-factor').open(
        page,
        mockServer
      );
    }
  }
];

/** What breaks the layout rules in the cards or the dialog on screen. */
const layoutDefects = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const TOLERANCE = 1;
    const BOX = 'mat-card, mat-dialog-container, mat-expansion-panel';
    const FILLED = '.mat-mdc-unelevated-button';
    const all = (root: Element, selector: string): Element[] =>
      [...root.querySelectorAll(selector)].filter(
        (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0
      );
    // A card or a panel inside another one has edges of its own.
    const own = (box: Element, selector: string): Element[] =>
      all(box, selector).filter((el) => el.closest(BOX) === box);
    const textLeft = (el: Element): number => {
      const range = document.createRange();

      range.selectNodeContents(el);

      return Math.min(...[...range.getClientRects()].map(({ left }) => left));
    };
    const [dialog] = all(document.body, 'mat-dialog-container');
    const boxes = all(document.body, BOX)
      .filter((box) => !dialog || dialog.contains(box))
      .map((box) => ({ box, fields: own(box, 'mat-form-field') }))
      .filter(({ fields }) => fields.length > 0);
    const defects: string[] = [];

    if (boxes.length === 0) defects.push('no form on the page');

    for (const { box, fields } of boxes) {
      const rects = fields.map((field) => field.getBoundingClientRect());
      const left = Math.min(...rects.map((rect) => rect.left));
      const right = Math.max(...rects.map((rect) => rect.right));
      const compare = (what: string, value: number): void => {
        if (Math.abs(value - left) > TOLERANCE) {
          defects.push(`${what}: ${Math.round(value - left)}px off the fields`);
        }
      };

      for (const title of own(box, 'mat-card-title, .mat-mdc-dialog-title')) {
        compare(`title "${title.textContent?.trim()}"`, textLeft(title));
      }

      // Only the first checkbox of a row stands on the edge.
      const rows = new Map<number, number>();

      for (const mark of own(box, '.mdc-checkbox__background')) {
        const rect = mark.getBoundingClientRect();
        const row = Math.round(rect.top);

        rows.set(row, Math.min(rows.get(row) ?? Infinity, rect.left));
      }

      for (const value of rows.values()) compare('checkbox', value);

      for (const button of own(
        box,
        `.mat-mdc-outlined-button, ${FILLED}`
      ).filter((el) => !el.closest('mat-card-header'))) {
        const rect = button.getBoundingClientRect();

        if (rect.left < left - TOLERANCE || rect.right > right + TOLERANCE) {
          defects.push(`button "${button.textContent?.trim()}" is outside`);
        }
      }

      const filled = all(box, FILLED).length;

      if (filled > 1) defects.push(`${filled} filled buttons in one view`);
    }

    const { scrollWidth, clientWidth } = document.documentElement;

    if (scrollWidth > clientWidth) {
      defects.push(`the page overflows by ${scrollWidth - clientWidth}px`);
    }

    return defects;
  });

// The shimmer of a skeleton never ends, so it does not count.
const runningAnimations = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(
          ({ playState, effect }) =>
            playState === 'running' &&
            effect?.getComputedTiming().endTime !== Infinity
        ).length
  );

const contrastDefects = async (page: Page): Promise<string[]> => {
  // Text that still fades in has a low contrast for a moment.
  await expect.poll(() => runningAnimations(page)).toBe(0);

  const { violations } = await new AxeBuilder({ page })
    .withRules(['color-contrast'])
    .analyze();

  return violations.flatMap(({ nodes }) =>
    nodes.map(({ target, failureSummary }) => `${target}: ${failureSummary}`)
  );
};

test.describe('Forms keep the UI standard', () => {
  // An axe scan is CPU-bound and competes with the other parallel workers.
  test.describe.configure({ timeout: 60_000 });

  for (const { name, open } of FORMS) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${name} in the ${theme} theme`, async ({ _mockServer, page }) => {
        await page.addInitScript((t) => {
          localStorage.setItem('preferred-theme', t);
        }, theme);
        await page.setViewportSize({ width: 1366, height: 900 });
        await expect(await open(page, _mockServer)).toBeVisible();

        for (const width of [1366, 375]) {
          await test.step(`${width}px`, async () => {
            await page.setViewportSize({ width, height: 900 });
            await expect.poll(() => layoutDefects(page)).toEqual([]);
            expect(await contrastDefects(page)).toEqual([]);
          });
        }
      });
    }
  }

  // The consent stands in no card and has no field, so its hint gives the edge.
  test('the box of the terms consent stands above its hint', async ({
    _mockServer,
    page
  }) => {
    await _mockServer.setTermsVersion('intl', '2030-01-01');
    await loginViaApi(page, _mockServer.url);
    await page.goto('/billing/plans');

    const leftOf = (selector: string): Promise<number> =>
      page
        .locator(`.terms-consent ${selector}`)
        .evaluate((el) => el.getBoundingClientRect().left);

    await expect(page.locator('.terms-hint')).toBeVisible();
    expect(await leftOf('.mdc-checkbox__background')).toBeCloseTo(
      await leftOf('.terms-hint'),
      0
    );
  });
});
