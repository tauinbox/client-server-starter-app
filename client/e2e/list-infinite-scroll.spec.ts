import type { Locator, Page } from '@playwright/test';
import type { ListUrlKey } from '../src/app/shared/store/list-url-state';
import {
  expect,
  loginViaApi,
  test,
  type MockServerApi
} from './fixtures/base.fixture';
import { createMockUser } from './fixtures/mock-data';
import type { MockErrorIssue } from '../../mock-server/src/types';

// Keyed by `ListUrlKey`, the one key of each list: a new list does not
// compile here until it has a case that seeds more rows than one page.

const ADMIN_ID = '100';
const PAGE_SIZE = 20;
const SEEDED = 25;
const CREATED_AT = '2025-01-01T00:00:00.000Z';

type ListCase = {
  url: string;
  api: string;
  /** Seeds the rows and returns the number of rows the list must show. */
  seed(mock: MockServerApi): Promise<number>;
  rows(page: Page): Locator;
  /** A page that reads the same route for another purpose names its own requests. */
  isListRequest?(url: URL): boolean;
};

const uuidOf = (i: number): string =>
  `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const ERROR_ISSUE_ID = uuidOf(999);

const errorIssue = (id: string, i: number): MockErrorIssue => ({
  id,
  fingerprint: id.replaceAll('-', '').padEnd(64, '0'),
  source: 'client',
  level: 'error',
  status: 'unresolved',
  type: 'TypeError',
  message: `seeded issue ${i}`,
  culprit: null,
  eventCount: 1,
  createdAt: minuteOf(i),
  lastSeen: minuteOf(i),
  firstRelease: null,
  lastRelease: null,
  regressedAt: null,
  regressedRelease: null
});

const seededIds = (prefix: string): string[] =>
  Array.from({ length: SEEDED }, (_, i) => `${prefix}-${i}`);

const minuteOf = (i: number): string =>
  new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString();

async function stateRows(
  mock: MockServerApi,
  key: 'users' | 'roles' | 'resources' | 'featureFlags' | 'errorIssues'
): Promise<unknown[]> {
  const rows = (await mock.getState())[key];

  return Array.isArray(rows) ? rows : [];
}

const tableRows =
  (index = 0) =>
  (page: Page): Locator =>
    page.locator('table').nth(index).locator('tr.mat-mdc-row');

const cases: Record<ListUrlKey, ListCase> = {
  users: {
    url: '/users',
    api: '/api/v1/users/cursor',
    // The seed already holds more users than one page.
    async seed(mock) {
      const users = await stateRows(mock, 'users');

      return users.filter(
        (user) =>
          typeof user === 'object' &&
          user !== null &&
          !('deletedAt' in user && user.deletedAt)
      ).length;
    },
    rows: tableRows()
  },
  roles: {
    url: '/admin/roles',
    api: '/api/v1/roles/cursor',
    async seed(mock) {
      await mock.seedRoles(
        seededIds('seeded-role').map((id) => ({
          id,
          name: id,
          description: null,
          isSystem: false,
          isSuper: false,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT
        }))
      );

      return (await stateRows(mock, 'roles')).length;
    },
    rows: tableRows()
  },
  resources: {
    url: '/admin/resources',
    api: '/api/v1/rbac/resources/cursor',
    async seed(mock) {
      await mock.seedResources(
        seededIds('seeded-resource').map((id, i) => ({
          id,
          name: id,
          subject: `Seeded${i}`,
          displayName: `Seeded ${i}`,
          description: null,
          isOrphaned: false,
          isRegistered: true,
          actionNames: ['read'],
          conditionalActionNames: [],
          allowedActionNames: null,
          lastSyncedAt: CREATED_AT,
          createdAt: CREATED_AT
        }))
      );

      return (await stateRows(mock, 'resources')).length;
    },
    rows: tableRows()
  },
  flags: {
    url: '/admin/feature-flags',
    api: '/api/v1/admin/feature-flags/cursor',
    async seed(mock) {
      await mock.seedFeatureFlags(
        seededIds('seeded-flag').map((id) => ({
          id,
          key: id,
          description: null,
          enabled: false,
          environments: [],
          public: false,
          version: 1,
          updatedByUserId: null,
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT
        }))
      );

      return (await stateRows(mock, 'featureFlags')).length;
    },
    rows: tableRows()
  },
  subs: {
    url: '/admin/billing',
    api: '/api/v1/admin/billing/subscriptions',
    async seed(mock) {
      const ids = seededIds('seeded-subscriber');

      await mock.seedUsers(
        ids.map((id) => createMockUser({ id, email: `${id}@example.com` }))
      );

      for (const userId of ids) {
        await mock.activateBillingSubscription({ userId });
      }

      return SEEDED;
    },
    rows: tableRows(0)
  },
  invoices: {
    url: '/admin/billing',
    api: '/api/v1/admin/billing/invoices',
    // One paid invoice for the activation and one for each renewal.
    async seed(mock) {
      const { id: subscriptionId } = await mock.activateBillingSubscription({
        userId: ADMIN_ID
      });

      for (let i = 1; i < SEEDED; i += 1) {
        await mock.advanceBillingRenewal({ subscriptionId });
      }

      return SEEDED;
    },
    rows: tableRows(1)
  },
  notices: {
    url: '/notifications',
    api: '/api/v1/notifications',
    async seed(mock) {
      await mock.seedNotifications(
        seededIds('seeded-notice').map((id, i) => ({
          id,
          userId: ADMIN_ID,
          kind: 'credit_balance_depleted',
          payload: {},
          createdAt: minuteOf(i),
          readAt: CREATED_AT
        }))
      );

      return SEEDED;
    },
    rows: (page) => page.locator('li.notice')
  },
  audit: {
    url: '/admin/audit-log',
    api: '/api/v1/admin/audit-logs',
    // The sign-in of the admin writes one more row.
    async seed(mock) {
      await mock.seedAuditLogs(
        seededIds('seeded-audit').map((id, i) => ({
          id,
          action: 'USER_LOGOUT',
          actorId: null,
          actorEmail: null,
          targetId: null,
          targetType: null,
          details: null,
          ipAddress: null,
          requestId: null,
          createdAt: minuteOf(i)
        }))
      );

      return SEEDED + 1;
    },
    rows: (page) => page.locator('tbody tr:not(.audit-detail-row)')
  },
  // The page opens on the open errors, so only those rows count.
  errors: {
    url: '/admin/error-tracking',
    api: '/api/v1/admin/error-tracking/issues',
    async seed(mock) {
      await mock.seedErrorIssues(
        Array.from({ length: SEEDED }, (_, i) => errorIssue(uuidOf(i), i))
      );

      const issues = (await stateRows(mock, 'errorIssues')) as MockErrorIssue[];

      return issues.filter(
        ({ status, level }) => status === 'unresolved' && level === 'error'
      ).length;
    },
    rows: tableRows()
  },
  events: {
    url: `/admin/error-tracking/${ERROR_ISSUE_ID}/events`,
    api: `/api/v1/admin/error-tracking/issues/${ERROR_ISSUE_ID}/events`,
    async seed(mock) {
      await mock.seedErrorIssues([errorIssue(ERROR_ISSUE_ID, 0)]);
      await mock.seedErrorEvents(
        Array.from({ length: SEEDED }, (_, i) => ({
          id: uuidOf(i),
          issueId: ERROR_ISSUE_ID,
          createdAt: minuteOf(i),
          release: null,
          requestId: null,
          userId: null,
          payload: { message: `seeded event ${i}` }
        }))
      );

      return SEEDED;
    },
    rows: tableRows(),
    // The header of the page reads the shown event with a page of one.
    isListRequest: (url) => url.searchParams.get('limit') !== '1'
  }
};

/** If the spinner stands in the middle of its block, away from the rows. */
const placeInBlock = (spinner: Element) => {
  const own = spinner.getBoundingClientRect();
  const block = spinner.parentElement?.getBoundingClientRect() ?? own;

  return {
    centred: Math.abs(own.left + own.right - block.left - block.right) <= 2,
    apart: own.top - block.top >= 8
  };
};

test.describe('List infinite scroll', () => {
  for (const [key, list] of Object.entries(cases)) {
    test(`loads every page of the ${key} list`, async ({
      _mockServer,
      page
    }) => {
      // The admin exists only after the sign-in, and a seed can need it.
      await loginViaApi(page, _mockServer.url, {
        id: ADMIN_ID,
        roles: ['admin']
      });

      const total = await list.seed(_mockServer);

      expect(total).toBeGreaterThan(PAGE_SIZE);

      const requests: string[] = [];

      page.on('request', (request) => {
        const url = new URL(request.url());

        if (url.pathname === list.api && (list.isListRequest?.(url) ?? true)) {
          requests.push(request.url());
        }
      });

      const { promise: nextPage, resolve: sendNextPage } =
        Promise.withResolvers<void>();

      await page.route(
        (url) => url.pathname === list.api && url.searchParams.has('cursor'),
        async (route) => {
          await nextPage;
          await route.fallback();
        }
      );
      await page.goto(list.url);

      const rows = list.rows(page);
      const spinner = page.getByRole('progressbar');

      await expect(async () => {
        await rows.last().scrollIntoViewIfNeeded();
        await expect(spinner).toBeVisible({ timeout: 1000 });
      }).toPass();
      expect(await spinner.evaluate(placeInBlock)).toEqual({
        centred: true,
        apart: true
      });
      sendNextPage();

      // A page of tall rows takes the sentinel out of view, as for a user who
      // has to scroll again.
      await expect(async () => {
        await rows.last().scrollIntoViewIfNeeded();
        await expect(rows).toHaveCount(total, { timeout: 1000 });
      }).toPass();

      expect(requests).toHaveLength(Math.ceil(total / PAGE_SIZE));
      expect(requests[0]).not.toContain('cursor=');
      expect(requests.slice(1).every((url) => url.includes('cursor='))).toBe(
        true
      );
    });
  }
});
