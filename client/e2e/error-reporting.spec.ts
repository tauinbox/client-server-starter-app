import { CLIENT_ERROR_REPORT_PATH } from '@app/shared/constants';
import type {
  MockErrorEvent,
  MockErrorIssue
} from '../../mock-server/src/types';
import { expect, test, type MockServerApi } from './fixtures/base.fixture';

const MESSAGE = 'e2e probe failure';

async function capturedErrors(
  mockServer: MockServerApi
): Promise<{ issues: MockErrorIssue[]; events: MockErrorEvent[] }> {
  const { errorIssues, errorEvents } = await mockServer.getState();
  // The seed holds other issues.
  const issues = (errorIssues as MockErrorIssue[]).filter(
    ({ message }) => message === MESSAGE
  );

  return {
    issues,
    events: (errorEvents as MockErrorEvent[]).filter(({ issueId }) =>
      issues.some(({ id }) => id === issueId)
    )
  };
}

test.describe('error reporting', () => {
  test('an uncaught error of a browser with no session becomes one client issue', async ({
    _mockServer,
    page
  }) => {
    const posts: string[] = [];

    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === CLIENT_ERROR_REPORT_PATH
      ) {
        posts.push(request.postData() ?? '');
      }
    });

    await page.goto('/login');
    await expect(page.getByLabel('Email')).toBeVisible();

    // One site throws two times: the second is a repeat inside the window.
    const throwOnce = (message: string): Promise<void> =>
      page.evaluate((text) => {
        setTimeout(() => {
          throw new TypeError(text);
        });
      }, message);

    await throwOnce(MESSAGE);
    await throwOnce(MESSAGE);

    await expect
      .poll(async () => (await capturedErrors(_mockServer)).issues.length)
      .toBe(1);

    const {
      issues: [issue],
      events: [event]
    } = await capturedErrors(_mockServer);

    expect(issue).toMatchObject({
      source: 'client',
      type: 'TypeError',
      message: MESSAGE,
      eventCount: 1
    });
    expect(event).toMatchObject({
      userId: null,
      payload: {
        page: '/login',
        breadcrumbs: expect.arrayContaining([
          expect.objectContaining({ kind: 'navigation', message: '/login' })
        ]),
        windowWidth: page.viewportSize()?.width,
        windowHeight: page.viewportSize()?.height,
        online: true,
        userAgent: await page.evaluate(() => navigator.userAgent),
        language: await page.evaluate(() => navigator.language)
      }
    });
    expect(posts).toHaveLength(1);
  });
});
