import type { Locator, Page } from '@playwright/test';
import type { PermissionCondition } from '@app/shared/types';
import type { MockErrorEvent } from '../../../mock-server/src/types';
import {
  expect,
  expectNoSnackbar,
  loginViaApi,
  openedDialog,
  resizeTo,
  test
} from '../fixtures/base.fixture';
import type { MockServerApi } from '../fixtures/base.fixture';
import { stubTurnstile } from '../fixtures/helpers';
import { mockId } from '../fixtures/ids';
import { createMockUser } from '../fixtures/mock-data';
import { textDefects } from '../fixtures/text-defects';
import { seedUserRole } from '../fixtures/user-roles';

/**
 * States of a screen that a plain visit does not show: a failed request, a
 * missing permission, a cancelled plan, an invalid value. Each one keeps the
 * rules of docs/client/ui-standard.md.
 */

const WIDTHS = [1366, 768, 375];
const T = '2026-01-01T00:00:00.000Z';
const TURNSTILE = 'https://challenges.cloudflare.com/**';
const DIALOG = 'mat-dialog-container';
const OUTLINED = /mdc-button--outlined/;

const ALL_CONDITIONS: PermissionCondition = {
  effect: 'deny',
  ownership: { userField: 'id' },
  fieldMatch: { name: ['a', 'b'] },
  userAttr: { id: 'id' },
  custom: JSON.stringify({ name: { $eq: 'a' } })
};

/** The Russian texts are the longer ones. */
const inRussian = (page: Page) =>
  page.addInitScript(() => localStorage.setItem('preferred-language', 'ru'));

const failRequest = (page: Page, url: string | RegExp) =>
  page.route(url, (route) =>
    route.fulfill({ status: 500, json: { message: 'Unavailable' } })
  );

/** Changes the JSON that the mock server answers. */
const patchAnswer = <T>(
  page: Page,
  mockServer: MockServerApi,
  { path, change }: { path: string; change: (json: T) => T }
) =>
  page.route(`**/api/v1${path}*`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({
      url: mockServer.url + pathname + search
    });

    return route.fulfill({
      response,
      json: change((await response.json()) as T)
    });
  });

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();

  if (!box) throw new Error('The element has no box');

  return box;
};

async function openPermissions(page: Page, role: string): Promise<Locator> {
  await page.goto('/admin/roles');
  await page
    .getByRole('row')
    .filter({ has: page.locator(`.role-name:text-is("${role}")`) })
    .getByRole('button')
    .first()
    .click();
  const dialog = await openedDialog(page);

  await expect(dialog.locator('.content-grid')).toBeVisible();

  return dialog;
}

async function openConditions(
  page: Page,
  mockServer: MockServerApi
): Promise<Locator> {
  await seedUserRole(mockServer, 'reviewed', {
    update: ALL_CONDITIONS,
    read: null
  });
  const dialog = await openPermissions(page, 'reviewed');

  await dialog
    .locator('mat-expansion-panel-header')
    .filter({ hasText: ':update' })
    .click();
  await expect(dialog.locator('.condition-editor')).toBeVisible();

  return dialog;
}

test.describe('Role permissions dialog', () => {
  test.beforeEach(async ({ _mockServer, page }) => {
    await inRussian(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  });

  test('the panel header holds every condition chip in full', async ({
    _mockServer,
    page
  }) => {
    const dialog = await openConditions(page, _mockServer);
    const header = dialog
      .locator('mat-expansion-panel-header')
      .filter({ hasText: ':update' });
    const chips = header.locator('mat-chip');

    await expect(chips).toHaveCount(5);

    for (const width of WIDTHS) {
      await test.step(`${width}px`, async () => {
        await resizeTo(page, width);
        expect.soft(await textDefects(page, DIALOG)).toEqual([]);
        const outer = await boxOf(header);

        for (const chip of await chips.all()) {
          const { y, height } = await boxOf(chip);

          expect.soft(y).toBeGreaterThanOrEqual(outer.y);
          expect
            .soft(y + height)
            .toBeLessThanOrEqual(outer.y + outer.height + 1);
        }
      });
    }
  });

  test('an invalid JSON value shows its error under the field', async ({
    _mockServer,
    page
  }) => {
    const dialog = await openConditions(page, _mockServer);

    await dialog.locator('.builder-toolbar button').nth(1).click();
    const areas = dialog.locator('.condition-editor textarea');

    await expect(areas).toHaveCount(3);

    for (const area of await areas.all()) {
      await area.fill('{ bad');
      await area.blur();
    }

    await expect(dialog.locator('mat-form-field mat-error')).toHaveCount(3);
    await expect(
      dialog.getByRole('button', { name: 'Сохранить' })
    ).toBeDisabled();
  });

  test('the fields of a system role are read-only', async ({
    _mockServer,
    page
  }) => {
    const readOnly = 'reviewed';

    await seedUserRole(_mockServer, readOnly, { update: ALL_CONDITIONS });
    await patchAnswer<{ data: { name: string; isSystem: boolean }[] }>(
      page,
      _mockServer,
      {
        path: '/roles/cursor',
        change: (list) => ({
          ...list,
          data: list.data.map((role) =>
            role.name === readOnly ? { ...role, isSystem: true } : role
          )
        })
      }
    );
    const dialog = await openPermissions(page, readOnly);

    await dialog.locator('mat-expansion-panel-header').click();
    const fields = dialog.locator('.condition-input :is(input, textarea)');

    await expect(fields).toHaveCount(3);

    for (const field of await fields.all()) {
      await expect(field).not.toBeEditable();
    }
  });
});

test.describe('Error issue page', () => {
  const issueId = mockId('state-issue');
  const event: MockErrorEvent = {
    id: mockId('state-event'),
    issueId,
    createdAt: T,
    release: '7ed4e7a',
    requestId: mockId('state-request'),
    userId: null,
    payload: {
      message: 'Broken',
      frames: [],
      breadcrumbs: [],
      page: '/admin/users',
      occurredAt: T,
      windowWidth: 1440,
      windowHeight: 900,
      language: 'ru-RU',
      online: true,
      userAgent: 'Chrome'
    }
  };

  for (const tab of ['stack', 'actions', 'context']) {
    test(`a failed event on the ${tab} tab says so and loads again`, async ({
      _mockServer,
      page
    }) => {
      const events = /\/issues\/[^/]+\/events(\?|$)/;

      await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
      await _mockServer.seedErrorIssues([
        {
          id: issueId,
          fingerprint: 'a'.repeat(64),
          source: 'client',
          level: 'error',
          status: 'unresolved',
          type: 'TypeError',
          message: 'Broken',
          culprit: null,
          eventCount: 1,
          createdAt: T,
          lastSeen: T,
          firstRelease: '7ed4e7a',
          lastRelease: '7ed4e7a',
          regressedAt: null,
          regressedRelease: null
        }
      ]);
      await _mockServer.seedErrorEvents([event]);
      await failRequest(page, events);
      await page.goto(`/admin/error-tracking/${issueId}/${tab}`);

      await expect(page.getByText('Could not load the data')).toBeVisible();
      await page.unroute(events);
      await page.getByRole('button', { name: 'Retry' }).click();
      await expect(page.getByText('Could not load the data')).toBeHidden();
    });
  }
});

test.describe('Feature flag editor', () => {
  test.beforeEach(async ({ _mockServer, page }) => {
    await inRussian(page);
    await page.setViewportSize({ width: 1366, height: 900 });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  });

  test('a rule keeps its labels and the preview its answer in full', async ({
    _mockServer,
    page
  }) => {
    await patchAnswer<{ data: { id: string; rules: unknown[] }[] }>(
      page,
      _mockServer,
      {
        path: '/admin/feature-flags/cursor',
        change: (list) => ({
          ...list,
          data: list.data.slice(0, 1).map((flag) => ({
            ...flag,
            rules: [
              {
                id: mockId('state-rule'),
                flagId: flag.id,
                effect: 'exclude',
                payload: {
                  type: 'attribute',
                  field: 'email',
                  op: 'endsWith',
                  value: '@example.com'
                },
                createdAt: T,
                updatedAt: T
              }
            ]
          }))
        })
      }
    );
    await page.goto('/admin/feature-flags');
    await page.getByRole('button', { name: /^Редактировать флаг/ }).click();
    const dialog = await openedDialog(page);

    await dialog.locator('.preview-panel mat-expansion-panel-header').click();
    await dialog.locator('.preview-actions button').click();
    const answer = dialog.locator('.preview-result');

    await expect(answer).toBeVisible();

    for (const width of WIDTHS) {
      await test.step(`${width}px`, async () => {
        await resizeTo(page, width);
        expect.soft(await textDefects(page, DIALOG)).toEqual([]);

        const fields = dialog.locator(
          'nxs-feature-flag-rule-row mat-form-field'
        );

        for (const field of await fields.all())
          expect.soft((await boxOf(field)).width).toBeGreaterThan(120);
      });
    }

    await expect(answer.locator('mat-chip')).toHaveCount(1);
    await expect(answer.locator('mat-chip')).toHaveCSS(
      '--mat-chip-outline-width',
      '0'
    );
  });
});

test.describe('Billing', () => {
  const userId = '200';

  test.beforeEach(async ({ _mockServer, page }) => {
    await loginViaApi(page, _mockServer.url, { id: userId, roles: ['admin'] });
    await _mockServer.activateBillingSubscription({ userId });
  });

  const openChangePlan = async (page: Page): Promise<Locator> => {
    await page.goto('/billing/settings');
    await page.getByRole('button', { name: 'Change plan' }).click();

    return openedDialog(page);
  };

  test('a failed proration offers an outlined retry', async ({ page }) => {
    await failRequest(page, '**/billing/subscription/change/preview');
    const dialog = await openChangePlan(page);

    await dialog.getByRole('radio').first().click();
    await expect(dialog.getByRole('button', { name: 'Retry' })).toHaveClass(
      OUTLINED
    );
  });

  test('a change with no target plan shows only the reason', async ({
    _mockServer,
    page
  }) => {
    await patchAnswer<{ key: string }[]>(page, _mockServer, {
      path: '/billing/plans',
      change: (plans) =>
        plans.filter(({ key }) => key === 'pro' || key === 'free')
    });
    const dialog = await openChangePlan(page);

    await expect(dialog.locator('.no-options')).toBeVisible();
    await expect(dialog.locator('mat-dialog-content > *')).toHaveCount(1);
  });

  test('a plan that ends says when and leaves no empty row of actions', async ({
    _mockServer,
    page
  }) => {
    const ends = { cancelAtPeriodEnd: true };

    await patchAnswer<object>(page, _mockServer, {
      path: '/billing/subscription',
      change: (plan) => ({ ...plan, ...ends })
    });
    await patchAnswer<{ data: object[] }>(page, _mockServer, {
      path: '/admin/billing/subscriptions',
      change: (list) => ({
        ...list,
        data: list.data.map((row) => ({ ...row, ...ends }))
      })
    });
    await page.goto('/billing/settings');
    await expect(page.getByText(/Cancels on/)).toBeVisible();
    await expect(page.locator('.card-actions:not(:has(button))')).toHaveCount(
      0
    );

    await page.goto('/admin/billing');
    await expect(page.getByText(/Ends \w+ \d/)).toBeVisible();
  });
});

test.describe('Sign-in pages', () => {
  test('a sent reset link leaves one way to the login page', async ({
    _mockServer,
    page
  }) => {
    await page.goto('/forgot-password');
    await page.getByLabel('Email').fill('user@example.com');
    await page.getByRole('button', { name: 'Send link' }).click();
    await expect(page.getByText('Check your email')).toBeVisible();
    await expect(
      page.getByRole('main').getByText('Login', { exact: true })
    ).toHaveCount(1);
  });

  test('a CAPTCHA that did not load says so and loads again', async ({
    _mockServer,
    page
  }) => {
    await page.route(TURNSTILE, (route) => route.abort());
    await _mockServer.setCaptcha(true);
    await page.goto('/forgot-password');
    await page.getByLabel('Email').fill('user@example.com');
    await page.getByRole('button', { name: 'Send link' }).click();

    await expect(
      page.getByText('The CAPTCHA could not be loaded')
    ).toBeVisible();
    await page.unroute(TURNSTILE);
    await stubTurnstile(page);
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('fake-turnstile')).toBeVisible();
    await expect(
      page.getByText('The CAPTCHA could not be loaded')
    ).toBeHidden();
  });
});

test.describe('Profile', () => {
  test('failed sessions offer an outlined retry', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url);
    await failRequest(page, '**/api/v1/auth/sessions');
    await page.goto('/profile');
    await expect(
      page.locator('nxs-active-sessions').getByRole('button', { name: 'Retry' })
    ).toHaveClass(OUTLINED);
  });

  test('the two-factor setup shows its label and codes in full', async ({
    _mockServer,
    page
  }) => {
    await inRussian(page);
    await page.setViewportSize({ width: 375, height: 900 });
    await loginViaApi(page, _mockServer.url);
    await page.goto('/profile');
    const card = page.locator('nxs-two-factor');
    const submit = card.locator('.two-factor-actions button').first();

    await card.getByRole('button').first().click();
    await card.locator('input').fill('Password1');
    await submit.click();
    await expect(card.locator('.two-factor-qr')).toBeVisible();
    expect(await textDefects(page, 'nxs-two-factor')).toEqual([]);

    await card.locator('input').fill('123456');
    await submit.click();
    const codes = card.locator('.two-factor-codes code');

    await expect(codes.first()).toBeVisible();

    for (const width of WIDTHS) {
      await test.step(`${width}px`, async () => {
        await resizeTo(page, width);
        expect.soft(await textDefects(page, 'nxs-two-factor')).toEqual([]);
        const lines = await codes.evaluateAll((all) =>
          all.map((code) => code.getClientRects().length)
        );

        expect.soft(new Set(lines)).toEqual(new Set([1]));
        const [one, two] = await codes.evaluateAll((all) =>
          all.map((code) => code.getBoundingClientRect().toJSON() as DOMRect)
        );

        expect
          .soft(two!.top >= one!.bottom || two!.left >= one!.right)
          .toBe(true);
      });
    }
  });
});

test.describe('Users', () => {
  test('a reader of users gets no role filter and no failure message', async ({
    _mockServer,
    page
  }) => {
    await seedUserRole(_mockServer, 'reader', { read: null, search: null });
    await loginViaApi(page, _mockServer.url, { roles: ['reader'] });
    await page.goto('/admin/users');
    await expect(page.locator('nxs-user-table tbody tr').first()).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Status' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Role' })).toHaveCount(0);
    await expectNoSnackbar(page);
  });

  test('a user with no role shows a dash in the table and on the card', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await _mockServer.seedUsers([
      createMockUser({
        id: mockId('state-no-role'),
        email: 'none@example.com',
        name: 'No Roles',
        roles: [],
        createdAt: '2030-01-01T00:00:00.000Z'
      })
    ]);
    await page.goto('/admin/users');
    await expect(
      page
        .getByRole('row')
        .filter({ hasText: 'none@example.com' })
        .locator('.mat-column-role')
    ).toHaveText('—');

    await resizeTo(page, 375);
    await expect(
      page
        .locator('nxs-user-card-list mat-card')
        .filter({ hasText: 'none@example.com' })
        .locator('dd')
        .filter({ hasText: /^\s*—\s*$/ })
    ).toHaveCount(1);
  });

  test('the edit form keeps Cancel beside Save on a phone', async ({
    _mockServer,
    page
  }) => {
    await inRussian(page);
    await page.setViewportSize({ width: 375, height: 900 });
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await page.goto(`/admin/users/${mockId('user-3')}/edit`);
    const cancel = page.getByRole('button', { name: 'Отмена' });
    const save = page.getByRole('button', { name: 'Сохранить' });

    await expect(save).toBeVisible();
    expect((await boxOf(cancel)).y).toBeCloseTo((await boxOf(save)).y, 0);
  });

  test('Save stays disabled for an administrator with no way to confirm', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await patchAnswer<object>(page, _mockServer, {
      path: '/auth/profile',
      change: (user) => ({ ...user, hasPassword: false })
    });
    await patchAnswer<{ user: object }>(page, _mockServer, {
      path: '/auth/refresh-token',
      change: (session) => ({
        ...session,
        user: { ...session.user, hasPassword: false }
      })
    });
    await page.goto(`/admin/users/${mockId('user-3')}/edit`);
    await page.getByLabel('New password (optional)').fill('Copper-Meadow-83');
    await expect(
      page.getByText('To change the email or the password, first')
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Save', exact: true })
    ).toBeDisabled();
  });
});

test('the groups of the shortcuts help share one column', async ({
  _mockServer,
  page
}) => {
  await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
  await page.goto(`/admin/users/${mockId('user-3')}/edit`);
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.keyboard.press('?');
  const dialog = await openedDialog(page);
  const labels = dialog.locator('td:nth-child(2)');

  await expect(dialog.locator('table')).toHaveCount(2);
  const lefts = await labels.evaluateAll((all) =>
    all.map((cell) => Math.round(cell.getBoundingClientRect().left))
  );

  expect(new Set(lefts).size).toBe(1);
});
