import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';
import { createMockUser } from '../../../mock-server/src/factories';
import {
  expect,
  loginViaApi,
  openedDialog,
  test
} from '../fixtures/base.fixture';
import type { MockServerApi } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';

/**
 * The measurable part of docs/client/ui-standard.md, on each page and dialog
 * with a form. A new form gets a line in FORMS.
 */

type FormCase = {
  name: string;
  /** Opens the form and returns an element that shows only when it is ready. */
  open: (page: Page, mockServer: MockServerApi) => Promise<Locator>;
};

const PASSWORD = 'Password1';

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
      await page.goto('/login');
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await page
        .getByRole('main')
        .getByRole('button', { name: 'Login' })
        .click();
      await expect(page).toHaveURL(/\/residence/);

      return page.getByLabel('Country of residence');
    }
  },
  {
    name: '/profile',
    open: async (page, { url }) => {
      await loginViaApi(page, url);

      return page.getByLabel('New password');
    }
  },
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
  adminDialog('/admin/feature-flags', 'New flag')
];

/** What stands off the edges of the fields of its card or dialog. */
const layoutDefects = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const TOLERANCE = 1;
    const BOX = 'mat-card, mat-dialog-container';
    const all = (root: Element, selector: string): Element[] =>
      [...root.querySelectorAll(selector)].filter(
        (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0
      );
    // A card inside a card has edges of its own.
    const own = (box: Element, selector: string): Element[] =>
      all(box, selector).filter((el) => el.closest(BOX) === box);
    const textLeft = (el: Element): number => {
      const range = document.createRange();

      range.selectNodeContents(el);

      return Math.min(...[...range.getClientRects()].map(({ left }) => left));
    };
    const dialogs = all(document.body, 'mat-dialog-container');
    const boxes = (dialogs.length ? dialogs : all(document.body, 'mat-card'))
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
        'form .mat-mdc-outlined-button, form .mat-mdc-unelevated-button'
      )) {
        const rect = button.getBoundingClientRect();

        if (rect.left < left - TOLERANCE || rect.right > right + TOLERANCE) {
          defects.push(`button "${button.textContent?.trim()}" is outside`);
        }
      }
    }

    const { scrollWidth, clientWidth } = document.documentElement;

    if (scrollWidth > clientWidth) {
      defects.push(`the page overflows by ${scrollWidth - clientWidth}px`);
    }

    return defects;
  });

const contrastDefects = async (page: Page): Promise<string[]> => {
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
});
