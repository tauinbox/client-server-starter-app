import { test as base, expect } from '@playwright/test';
import { createApp } from '../../../mock-server/src/app';
import { resetState } from '../../../mock-server/src/state';
import {
  listenOnUnblockedPort,
  portOf
} from '../../../mock-server/src/utils/listen';
import type { ControlApi } from '../../../mock-server/src/control.types';
import type { Server } from 'http';
import { controlCall, routeApiToMockServer } from './helpers';
import {
  pendingRequestReport,
  recordMockServerArrival,
  resetRequestTracking
} from './pending-requests';

// ControlApi is the single source of truth for all __control endpoints.
// TypeScript enforces that every ControlApi method is implemented in the
// api object below. When a new route is added to control.routes.ts, add it
// to ControlApi in mock-server/src/control.types.ts — TS will then error here
// until the fixture implements it.
export type MockServerApi = ControlApi & {
  url: string;
  reset(): void;
};

type WorkerFixtures = {
  _workerMockServer: { port: number; server: Server };
};

type TestFixtures = {
  _mockServer: MockServerApi;
  cspViolations: CspViolation[];
};

type CspViolation = {
  directive: string;
  blockedURI: string;
  sourceFile: string;
};

declare global {
  // Only an interface merges into the global `Window` declaration.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface Window {
    /** The binding of `cspViolations`, in each page of the context. */
    __reportCspViolation(violation: CspViolation): void;
  }
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  _workerMockServer: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const app = createApp();
      const server = await listenOnUnblockedPort(app);
      const port = portOf(server);

      console.log(`[Worker] Mock server started on port ${port}`);
      // Express rewrites `req.url` while it routes, so read it first.
      server.prependListener('request', (req) =>
        recordMockServerArrival(req.url ?? '')
      );
      await use({ port, server });
      server.close();
    },
    { scope: 'worker' }
  ],

  // The e2e server sends the CSP of nginx.conf. A refused eval, inline script
  // or origin often breaks no assertion, so each violation fails the test.
  cspViolations: [
    async ({ context }, use) => {
      const violations: CspViolation[] = [];

      await context.exposeBinding(
        '__reportCspViolation',
        (_source, violation: CspViolation) => {
          violations.push(violation);
        }
      );
      await context.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          window.__reportCspViolation({
            directive: event.effectiveDirective,
            blockedURI: event.blockedURI,
            sourceFile: event.sourceFile
          });
        });
      });
      await use(violations);
      expect(violations, 'Content-Security-Policy violations').toEqual([]);
    },
    { auto: true }
  ],

  _mockServer: async ({ _workerMockServer, page }, use, testInfo) => {
    const { port } = _workerMockServer;
    const baseUrl = `http://localhost:${port}`;

    resetState();
    resetRequestTracking();

    // Redirect all /api requests to worker's mock-server and stub the SSE stream
    await routeApiToMockServer(page, baseUrl);

    const control = <T>(path: string, body?: unknown): Promise<T> =>
      controlCall<T>(baseUrl, { path, body });

    const api: MockServerApi = {
      url: baseUrl,
      reset() {
        resetState();
      },
      getState: () => control('state'),
      getTokens: () => control('tokens'),
      async expireToken(token) {
        await control('expire-token', { token });
      },
      async seedUsers(users) {
        await control('users', users);
      },
      async seedAuditLogs(entries) {
        await control('audit-logs', entries);
      },
      async seedOAuthAccounts(userId, accounts) {
        await control('oauth-accounts', { userId, accounts });
      },
      issueOAuthData: (userId) => control('oauth-data', { userId }),
      issueOAuthSignup: (args) => control('oauth-signup', args),
      issueReauthProof: (userId, operation) =>
        control('reauth-proof', { userId, operation }),
      async seedBreachedPasswords(passwords) {
        await control('breached-passwords', passwords);
      },
      async seedRoles(roles) {
        await control('roles', roles);
      },
      async seedPermissions(permissions) {
        await control('permissions', permissions);
      },
      async seedRolePermissions(rolePermissions) {
        await control('role-permissions', rolePermissions);
      },
      async seedResources(resources) {
        await control('resources', resources);
      },
      async seedFeatureFlags(flags) {
        await control('feature-flags', flags);
      },
      async seedNotifications(notifications) {
        await control('notifications', notifications);
      },
      async seedErrorIssues(issues) {
        await control('error-issues', issues);
      },
      async seedErrorEvents(events) {
        await control('error-events', events);
      },
      async invalidateAccessTokens(userId) {
        await control('invalidate-access-tokens', { userId });
      },
      async ageSession(userId, ageMs) {
        await control('age-session', { userId, ageMs });
      },
      async clearTotpLedger(userId) {
        await control('totp-ledger', { userId });
      },
      async changeUserRoles(userId, newRoles) {
        await control('change-user-roles', { userId, newRoles });
      },
      async changeRolePermissions(roleName, permissionIds) {
        await control('change-role-permissions', { roleName, permissionIds });
      },
      async setCaptcha(enabled, siteKey) {
        await control('captcha', { enabled, siteKey: siteKey ?? null });
      },
      async setBillingProviderEnabled(provider, enabled) {
        await control('billing/provider-enabled', { provider, enabled });
      },
      async setTermsVersion(jurisdiction, version) {
        await control('billing/terms', { jurisdiction, version });
      },
      async setPaddleClientToken(clientToken) {
        await control('billing/paddle-config', { clientToken });
      },
      activateBillingSubscription: (args) =>
        control('billing/activate-subscription', args),
      consumeBillingCredits: (args) => control('billing/consume-credits', args),
      advanceBillingRenewal: (args) => control('billing/advance-renewal', args),
      sendBillingRenewalNotice: (args) =>
        control('billing/renewal-notice', args)
    };

    await use(api);

    if (testInfo.status !== testInfo.expectedStatus) {
      await testInfo.attach('pending-api-requests.json', {
        body: JSON.stringify(await pendingRequestReport(), null, 2),
        contentType: 'application/json'
      });
    }
  }
});

export { expect };

export { createValidJwt } from './jwt.utils';

export { defaultUser } from './mock-data';

export {
  chooseOption,
  loginViaApi,
  loginViaUiKeepSse,
  markOAuthRoundTripStarted,
  expectAuthRedirect,
  expectForbiddenRedirect,
  expectNoSidewaysScroll,
  expectNoSnackbar,
  isListResponse,
  listResponse,
  openAdminSection,
  openedDialog,
  pauseClockSoon,
  recordApiCalls,
  resizeTo,
  routeApiToMockServer,
  runningAnimations,
  sidewaysOverflow
} from './helpers';
