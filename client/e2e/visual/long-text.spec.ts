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
import { textDefects } from '../fixtures/text-defects';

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
  /** The table of the page becomes cards below `TABLE_FROM`. */
  cards?: true;
  seed?: (mockServer: MockServerApi) => Promise<unknown>;
};

const TABLE_FROM = 1280;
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
const ROLES = [
  'admin',
  'user',
  'editor',
  'moderator',
  'auditor',
  'support',
  LONG_ROLE
];

const longRole = {
  id: mockId('long-role'),
  name: LONG_ROLE,
  description: 'Which team holds the role and who approves it.',
  isSystem: false,
  isSuper: false,
  createdAt: NEWEST,
  updatedAt: NEWEST
};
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
// The users table shows the name of the first role only.
const longRoleUser = createMockUser({
  id: mockId('long-role-user'),
  email: 'long-role@example.com',
  roles: [LONG_ROLE, 'user'],
  createdAt: NEWEST
});

const CASES: LongCase[] = [
  { path: '/profile', text: LONG_NAME, seed: seedUser },
  {
    path: '/admin/users',
    text: LONG_ROLE,
    cards: true,
    seed: (mockServer) => mockServer.seedUsers([user, longRoleUser])
  },
  { path: `/admin/users/${user.id}`, text: LONG_NAME, seed: seedUser },
  {
    path: `/admin/users/${user.id}/edit`,
    text: 'auditor, editor',
    seed: seedUser
  },
  {
    path: `/admin/users/${user.id}/permissions`,
    text: LONG_ROLE,
    seed: seedUser
  },
  { path: '/admin/resources', text: 'permissions' },
  { path: '/admin/roles', text: LONG_ROLE },
  {
    path: '/admin/feature-flags',
    text: LONG_KEY,
    cards: true,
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
    cards: true,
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
    cards: true,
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
    cards: true,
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

test.describe('Long values stay readable', () => {
  for (const { path, text, cards, seed } of CASES) {
    test(path, async ({ _mockServer, page }) => {
      // The Russian texts are the longer ones.
      await page.addInitScript(() =>
        localStorage.setItem('preferred-language', 'ru')
      );
      await page.setViewportSize({ width: 1366, height: 900 });
      // The mock server shows only the roles that it knows.
      await _mockServer.seedRoles([longRole]);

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

          // The app swaps the table a moment after the resize.
          if (cards)
            await expect(page.locator('main table').first()).toBeVisible({
              visible: width >= TABLE_FROM
            });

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
