import type {
  MockErrorEvent,
  MockErrorIssue
} from '../../../mock-server/src/types';
import { expect, loginViaApi, test } from '../fixtures/base.fixture';

const ISSUE_ID = '00000000-0000-4000-8000-000000000001';
const OLD_EVENT_ID = '00000000-0000-4000-8000-000000000011';
const NEW_EVENT_ID = '00000000-0000-4000-8000-000000000012';

const issue: MockErrorIssue = {
  id: ISSUE_ID,
  fingerprint: 'a'.repeat(64),
  source: 'client',
  level: 'error',
  status: 'unresolved',
  type: 'TypeError',
  message: "Cannot read properties of undefined (reading 'roles')",
  culprit: 'buildMatrix',
  eventCount: 2,
  createdAt: '2026-12-09T14:05:00.000Z',
  lastSeen: '2026-12-15T10:27:41.000Z',
  lastRelease: '7ed4e7a',
  regressedAt: null
};

function event(
  id: string,
  createdAt: string,
  requestId: string
): MockErrorEvent {
  return {
    id,
    issueId: ISSUE_ID,
    createdAt,
    release: '7ed4e7a',
    requestId,
    userId: null,
    payload: {
      message: issue.message,
      frames: [
        {
          function: 'buildMatrix',
          file: 'src/app/user-permissions.component.ts',
          line: 142,
          column: 31,
          inApp: true,
          // The server adds the lines from the source map of the build.
          source: {
            firstLine: 140,
            lines: [
              '  private buildMatrix(user: User): Row[] {',
              '    const granted = this.granted();',
              '    return user.roles.map((role) => toRow(role, granted));',
              '  }',
              ''
            ]
          }
        },
        {
          function: 'invokeTask',
          file: '/node_modules/zone.js/fesm2015/zone.js',
          line: 1,
          column: 2,
          inApp: false
        }
      ],
      breadcrumbs: [
        {
          kind: 'http',
          at: createdAt,
          message: 'GET /api/v1/users/1',
          status: 500,
          requestId
        }
      ],
      url: '/admin/users/1/permissions'
    }
  };
}

test.describe('Error tracking', () => {
  test('opens an issue, reads its event and resolves it', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await _mockServer.seedErrorIssues([issue]);
    await _mockServer.seedErrorEvents([
      event(OLD_EVENT_ID, '2026-12-14T09:00:00.000Z', 'req-old'),
      event(NEW_EVENT_ID, '2026-12-15T10:27:41.000Z', 'req-new')
    ]);

    await page.goto('/admin/error-tracking');
    await expect(page).toHaveURL(/errors\.status=unresolved/);
    await page.getByRole('link', { name: /Cannot read properties/ }).click();

    await expect(page).toHaveURL(
      new RegExp(`/admin/error-tracking/${ISSUE_ID}/stack`)
    );
    await expect(
      page.getByRole('heading', { name: /TypeError: Cannot read/ })
    ).toBeVisible();
    await expect(page.getByText('buildMatrix').first()).toBeVisible();
    // The first application frame opens with its source lines.
    await expect(
      page.getByText('return user.roles.map((role) => toRow(role, granted));')
    ).toBeVisible();
    await page.getByRole('button', { name: 'Hide the source' }).click();
    await expect(
      page.getByText('return user.roles.map((role) => toRow(role, granted));')
    ).toHaveCount(0);

    await page.getByRole('tab', { name: 'Actions before the error' }).click();
    await expect(
      page.getByText('Request req-new in the audit log')
    ).toBeVisible();

    await page.getByRole('tab', { name: 'All events' }).click();
    await page.getByRole('row').nth(2).getByRole('link').click();
    await expect(page).toHaveURL(new RegExp(`event=${OLD_EVENT_ID}`));

    await page.getByRole('tab', { name: 'Actions before the error' }).click();
    await expect(
      page.getByText('Request req-old in the audit log')
    ).toBeVisible();

    await page.getByRole('tab', { name: 'Context' }).click();
    await expect(page.getByText('/admin/users/1/permissions')).toBeVisible();

    await page.getByRole('button', { name: 'Resolve' }).click();
    await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await expect(page.getByText('Status changed')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Reopen' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  });

  test('shows only the regressions when the filter is checked', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await _mockServer.seedErrorIssues([
      issue,
      {
        ...issue,
        id: '00000000-0000-4000-8000-000000000002',
        fingerprint: 'b'.repeat(64),
        message: 'came back after the fix',
        regressedAt: '2026-12-15T10:00:00.000Z'
      }
    ]);

    await page.goto('/admin/error-tracking');
    await expect(page.getByRole('row')).toHaveCount(3);

    await page.getByRole('checkbox', { name: 'Regressions only' }).check();

    await expect(page).toHaveURL(/errors\.regressed=true/);
    await expect(page.getByRole('row')).toHaveCount(2);
    await expect(
      page.getByRole('link', { name: /came back after the fix/ })
    ).toBeVisible();
  });

  test('opens the page from its address before the rename', async ({
    _mockServer,
    page
  }) => {
    await loginViaApi(page, _mockServer.url, { roles: ['admin'] });
    await _mockServer.seedErrorIssues([issue]);

    await page.goto('/admin/error-logs');

    await expect(page).toHaveURL(
      /\/admin\/error-tracking\?.*errors\.status=unresolved/
    );
    await expect(
      page.getByRole('link', { name: /Cannot read properties/ })
    ).toBeVisible();
  });
});
