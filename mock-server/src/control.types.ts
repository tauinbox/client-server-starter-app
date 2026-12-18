import type { LegalJurisdiction, StepUpOperation } from '@app/shared/constants';
import type {
  BillingProviderId,
  MeteringResponse,
  SubscriptionResponse,
  SubscriptionStatus
} from '@app/shared/types';
import type {
  MockAuditLog,
  MockErrorEvent,
  MockErrorIssue,
  MockFeatureFlag,
  MockPermission,
  MockResource,
  MockRole,
  MockRolePermission,
  MockUser,
  MockUserNotification,
  OAuthAccount,
  State
} from './types';

// Auto-tracks State shape. When State gains a new field, StateSnapshot gains
// it too (as unknown), and buildStateSnapshot in control.routes.ts will fail
// to compile until it covers the new field.
export type StateSnapshot = { readonly [K in keyof State]: unknown };

export type TokensSnapshot = {
  emailVerificationTokens: Record<string, string>;
  passwordResetTokens: Record<string, string>;
  pendingEmailTokens: Record<string, string>;
};

// Single source of truth for the __control API contract.
// When adding a new /__control route:
//   1. Add its method here
//   2. TypeScript will error in base.fixture.ts until the fixture implements it
export type ControlApi = {
  getState(): Promise<StateSnapshot>;
  getTokens(): Promise<TokensSnapshot>;
  // Ages a verification or reset token past its deadline. Both families
  // outlive any test run, so an E2E drives the expiry through the state.
  expireToken(token: string): Promise<void>;
  seedUsers(users: MockUser[]): Promise<void>;
  seedOAuthAccounts(userId: string, accounts: OAuthAccount[]): Promise<void>;
  // Appends audit rows as they are given, so a test controls their number,
  // actions and times without driving each audited flow.
  seedAuditLogs(entries: MockAuditLog[]): Promise<void>;
  // Adds values to the mock breach corpus, so a set-password route refuses
  // them the way the server refuses a value the public range API lists.
  seedBreachedPasswords(passwords: string[]): Promise<void>;
  seedRoles(roles: MockRole[]): Promise<void>;
  seedPermissions(permissions: MockPermission[]): Promise<void>;
  seedRolePermissions(rolePermissions: MockRolePermission[]): Promise<void>;
  // Add or replace rows by id, so a test controls the number of rows of a
  // list without driving the flow that writes each one.
  seedResources(resources: MockResource[]): Promise<void>;
  seedFeatureFlags(flags: MockFeatureFlag[]): Promise<void>;
  seedNotifications(notifications: MockUserNotification[]): Promise<void>;
  // The mock captures no error, so a test adds the issues and the events of
  // error tracking itself.
  seedErrorIssues(issues: MockErrorIssue[]): Promise<void>;
  seedErrorEvents(events: MockErrorEvent[]): Promise<void>;
  // Sets user.tokenRevokedAt = now so existing access tokens fail authentication
  // on the next call. Refresh tokens stay valid — interceptor can recover.
  invalidateAccessTokens(userId: string): Promise<void>;
  // Moves the start of every live session of the user back by `ageMs` (default:
  // the absolute session cap). The next refresh of an aged session answers
  // `SESSION_EXPIRED`, because the cap measures the session start and no test
  // can wait 30 days out.
  ageSession(userId: string, ageMs?: number): Promise<void>;
  // Clears the TOTP replay floor, so the one fixed mock code is accepted
  // again. Stands in for the wait a real authenticator imposes between two
  // codes; a test that presents the code twice needs it.
  clearTotpLedger(userId: string): Promise<void>;
  // Mutates user.roles to `newRoles` (defaults to []) and pushes the
  // `permissions_updated` SSE event. Tokens are NOT revoked, so the client
  // session continues; the next /auth/permissions fetch returns the updated
  // (possibly empty) ability. Use to verify live RBAC reactivity on the
  // client (sidenav admin link disappearing, AdminPanelComponent redirecting
  // to /forbidden).
  changeUserRoles(userId: string, newRoles: string[]): Promise<void>;
  // Replaces a role's permission set with `permissionIds` (empty to revoke all)
  // and pushes a `permissions_updated` SSE event to every connected holder of
  // that role — mirrors the server's RolePermissionsChangedEvent fan-out (no
  // token revocation). Use to verify that a role-permission change refreshes a
  // holder's abilities live, without a reload.
  changeRolePermissions(
    roleName: string,
    permissionIds: string[]
  ): Promise<void>;
  // Toggles captcha enablement and resets the per-IP attempt tracker. Pass
  // `siteKey: null` (or omit) to use the public Turnstile test site key
  // (1x00000000000000000000AA), which always passes the visible challenge.
  setCaptcha(enabled: boolean, siteKey?: string | null): Promise<void>;
  // Sets the admin kill-switch flag of one billing provider. A disabled
  // provider is unavailable, as on a server where it is not configured.
  setBillingProviderEnabled(
    provider: BillingProviderId,
    enabled: boolean
  ): Promise<void>;
  // Publishes the terms of a jurisdiction at `version` (null restores the
  // version of LEGAL_DOCUMENTS), so a checkout and a purchase must accept it.
  setTermsVersion(
    jurisdiction: LegalJurisdiction,
    version: string | null
  ): Promise<void>;
  // Sets the Paddle.js client token that /api/v1/billing/paddle-config
  // advertises. `null` means that the Paddle checkout cannot open.
  setPaddleClientToken(clientToken: string | null): Promise<void>;
  // Simulates a successful checkout + provider webhook for billing E2E: brings
  // the user's subscription to `status` (default 'active') on `planKey` (default
  // 'pro'), attaching a default payment method and a paid invoice. The real flow
  // redirects to an external hosted-checkout page Playwright can't visit.
  activateBillingSubscription(args: {
    userId: string;
    planKey?: string;
    status?: SubscriptionStatus;
    provider?: BillingProviderId;
  }): Promise<SubscriptionResponse>;
  // `POST /admin/billing/usage` for `api_calls`, without an admin session.
  consumeBillingCredits(args: {
    customerId: string;
    quantity: number;
  }): Promise<MeteringResponse>;
  // Mints the payload the real server's provider callback would have signed
  // into the `oauth_data` cookie, and returns its opaque value. The test sets
  // that cookie and loads /oauth/callback to drive POST /oauth/exchange - the
  // provider round trip itself needs a real identity provider and stays a stub.
  issueOAuthData(userId: string): Promise<{ token: string }>;
  // What the provider callback produces for an identity that no account holds:
  // the `oauth_data` value whose exchange asks for the residence, and the
  // `oauth_signup` value that POST /oauth/signup reads.
  issueOAuthSignup(args: {
    email: string;
    name?: string;
  }): Promise<{ token: string; signupToken: string }>;
  /**
   * Stands in for the provider round trip the mock cannot run. The proof binds
   * to one operation, so a test names the change the proof is meant to open.
   */
  issueReauthProof(
    userId: string,
    operation: StepUpOperation
  ): Promise<{ token: string }>;
  // Renewal-clock advance: treats the current period as due NOW and runs one
  // scheduler pass. `success` charges the plan price and advances; `failure`
  // walks the dunning ladder. Returns the subscription after the pass.
  advanceBillingRenewal(args: {
    userId?: string;
    subscriptionId?: string;
    outcome?: 'success' | 'failure';
  }): Promise<SubscriptionResponse>;
  // Renewal notice clock: treats the next renewal boundary as inside the
  // notice lead and runs one pass of the notice scan. `sent` is false for a
  // row that gets no notice or already got one for that boundary.
  sendBillingRenewalNotice(args: {
    userId?: string;
    subscriptionId?: string;
  }): Promise<{ sent: boolean }>;
};
