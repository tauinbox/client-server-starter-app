import type { Page } from '@playwright/test';
import {
  expect,
  loginViaApi,
  resizeTo,
  runningAnimations,
  sidewaysOverflow,
  test
} from '../fixtures/base.fixture';
import type { MockServerApi } from '../fixtures/base.fixture';
import { mockId } from '../fixtures/ids';
import { createMockUser } from '../fixtures/mock-data';

/**
 * The longest values that a user can enter stay readable on each page that
 * shows them: no page scrolls sideways, no text or icon is cut without a
 * tooltip, and no control covers another one. The rule is in
 * docs/client/ui-standard.md.
 */

type LongCase = {
  path: string;
  /** A long value that shows only when the page is ready. */
  text: string;
  seed?: (mockServer: MockServerApi) => Promise<unknown>;
};

const LONG_NAME =
  'Maximiliana Alexandrovna Konstantinopolskaya-Featherstonehaugh';
const LONG_EMAIL =
  'maximiliana.konstantinopolskaya-featherstonehaugh@subsidiary.example.com';
const LONG_KEY =
  'a-very-long-feature-flag-key-that-an-administrator-could-really-choose';
const LONG_ROLE =
  'a-regional-customer-support-lead-with-read-only-billing-access';
const LONG_CULPRIT =
  'src/app/features/users/components/user-permissions/buildMatrix';
const NEWEST = '2030-01-01T00:00:00.000Z';
const ROLES = ['admin', 'user', 'editor', 'moderator', 'auditor', 'support'];

const user = createMockUser({
  id: mockId('long-user'),
  email: LONG_EMAIL,
  name: LONG_NAME,
  roles: ROLES,
  isActive: false,
  isEmailVerified: false,
  lockedUntil: NEWEST,
  createdAt: NEWEST
});
const seedUser = (mockServer: MockServerApi) => mockServer.seedUsers([user]);

const CASES: LongCase[] = [
  { path: '/profile', text: LONG_NAME, seed: seedUser },
  { path: '/admin/users', text: LONG_NAME, seed: seedUser },
  { path: `/admin/users/${user.id}`, text: LONG_NAME, seed: seedUser },
  {
    path: `/admin/users/${user.id}/edit`,
    text: 'auditor, editor',
    seed: seedUser
  },
  { path: '/admin/resources', text: 'permissions' },
  {
    path: '/admin/roles',
    text: LONG_ROLE,
    seed: (mockServer) =>
      mockServer.seedRoles([
        {
          id: mockId('long-role'),
          name: LONG_ROLE,
          description: 'Which team holds the role and who approves it.',
          isSystem: false,
          isSuper: false,
          createdAt: NEWEST,
          updatedAt: NEWEST
        }
      ])
  },
  {
    path: '/admin/feature-flags',
    text: LONG_KEY,
    seed: (mockServer) =>
      mockServer.seedFeatureFlags([
        {
          id: mockId('long-flag'),
          key: LONG_KEY,
          description: 'Who gets the feature, and from which day.',
          enabled: true,
          environments: ['development', 'staging', 'production'],
          public: true,
          version: 1,
          updatedByUserId: null,
          createdAt: NEWEST,
          updatedAt: NEWEST
        }
      ])
  },
  {
    path: '/admin/billing',
    text: 'business',
    seed: async (mockServer) => {
      await seedUser(mockServer);
      await mockServer.activateBillingSubscription({
        userId: user.id,
        planKey: 'business',
        status: 'past_due'
      });
    }
  },
  {
    path: '/admin/audit-log',
    text: 'MFA_RECOVERY_CODES_REGENERATED',
    seed: (mockServer) =>
      mockServer.seedAuditLogs([
        {
          id: mockId('long-audit'),
          action: 'MFA_RECOVERY_CODES_REGENERATED',
          actorId: user.id,
          actorEmail: LONG_EMAIL,
          targetId: user.id,
          targetType: 'User',
          details: { reason: 'x'.repeat(90) },
          ipAddress: '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
          requestId: mockId('long-request'),
          createdAt: NEWEST
        }
      ])
  },
  {
    path: '/admin/error-tracking',
    text: LONG_CULPRIT,
    seed: (mockServer) =>
      mockServer.seedErrorIssues([
        {
          id: mockId('long-issue'),
          fingerprint: 'a'.repeat(64),
          source: 'client',
          level: 'error',
          status: 'unresolved',
          type: 'TypeError',
          message:
            "Cannot read properties of undefined (reading 'veryLongPropertyNameOfTheUserPermissionsMatrixRow')",
          culprit: LONG_CULPRIT,
          eventCount: 1234,
          createdAt: NEWEST,
          lastSeen: NEWEST,
          firstRelease: 'b41c9d0',
          lastRelease: '7ed4e7a',
          regressedAt: NEWEST,
          regressedRelease: '7ed4e7a'
        }
      ])
  }
];

/**
 * Texts and icons that are cut with no tooltip or that leave their button or
 * card, and texts and controls that lie under a control or a sticky cell. A select shows
 * its cut value in the open panel, so it is exempt.
 */
const textDefects = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    type Box = { el: Element; rect: DOMRect };

    const label = ({ el }: Box): string =>
      `${el.tagName.toLowerCase()} "${el.textContent?.trim().slice(0, 40)}"`;
    const seen = [...document.body.querySelectorAll('*')].filter(
      (el) =>
        el.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true
        }) &&
        // The create button floats over the list, which scrolls clear of it.
        !el.closest('.cdk-visually-hidden, svg, nxs-create-button')
    );
    const texts = seen.flatMap((el): Box[] =>
      [...el.childNodes]
        .filter(
          ({ nodeType, textContent }) =>
            nodeType === Node.TEXT_NODE && textContent?.trim()
        )
        .map((node) => {
          const range = document.createRange();

          range.selectNodeContents(node);

          return { el, rect: range.getBoundingClientRect() };
        })
    );
    const isCut = ({ el, rect }: Box): boolean => {
      if (el.closest('.mat-mdc-tooltip-trigger, mat-select')) return false;

      for (let box: Element | null = el; box; box = box.parentElement) {
        const { overflowX, paddingRight } = getComputedStyle(box);

        if (overflowX === 'auto' || overflowX === 'scroll') return false;

        const holds = box.matches('button, mat-card-content');

        if (overflowX !== 'visible' || holds) {
          const { left, right } = box.getBoundingClientRect();
          const end = holds ? parseFloat(paddingRight) : 0;

          if (rect.left < left - 1 || rect.right > right - end + 1) return true;
        }
      }

      return false;
    };
    const overlaps = ({ el: a, rect: one }: Box, { el: b, rect: two }: Box) =>
      !a.contains(b) &&
      !b.contains(a) &&
      Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 &&
      Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top) > 1;
    const covers = seen
      .filter(
        (el) =>
          el.matches('button, a[href], .mat-column-actions') &&
          // The handle of the rail lies on its edge on purpose.
          el.closest('main, mat-toolbar')
      )
      .map((el): Box => ({ el, rect: el.getBoundingClientRect() }));

    return [
      ...texts.filter(isCut).map((text) => `cut: ${label(text)}`),
      ...[...texts, ...covers].flatMap((under) =>
        covers
          .filter((over) => overlaps(under, over))
          .map((over) => `covered: ${label(under)} by ${label(over)}`)
      )
    ];
  });

test.describe('Long values stay readable', () => {
  for (const { path, text, seed } of CASES) {
    test(path, async ({ _mockServer, page }) => {
      // The Russian texts are the longer ones.
      await page.addInitScript(() =>
        localStorage.setItem('preferred-language', 'ru')
      );
      await page.setViewportSize({ width: 1366, height: 900 });

      if (path === '/profile') {
        await loginViaApi(page, _mockServer.url, {
          name: LONG_NAME,
          email: LONG_EMAIL,
          roles: ROLES
        });
      } else {
        await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
        await seed?.(_mockServer);
      }

      await page.goto(path);

      for (const width of [1366, 768, 375]) {
        await test.step(`${width}px`, async () => {
          await resizeTo(page, width);
          await expect(
            page.locator('main').getByText(text).first()
          ).toBeVisible();
          await expect.poll(() => runningAnimations(page)).toBe(0);
          expect.soft(await textDefects(page)).toEqual([]);
          await expect
            .poll(() => sidewaysOverflow(page))
            .toBeLessThanOrEqual(0);
        });
      }
    });
  }
});
