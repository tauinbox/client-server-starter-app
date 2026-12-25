import type { Request } from 'express';
import type {
  CountryCode,
  DataRegion,
  LegalDocumentVersion,
  LegalJurisdiction,
  StepUpOperation
} from '@app/shared/constants';
import type {
  CaptchaConfigResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  MfaRequiredResponse,
  PaddleClientConfigResponse,
  UserNotificationResponse
} from '@app/shared/types';

/** A row of `error_issues`, in its wire form. */
export type MockErrorIssue = ErrorIssueResponse;

/** A row of `error_events`, in its wire form. */
export type MockErrorEvent = ErrorEventResponse;

export type {
  AdminUserResponse,
  UserResponse,
  OAuthAccountResponse,
  TokensResponse,
  AuthResponse
} from '@app/shared/types';

export interface MockUser {
  id: string;
  email: string;
  name: string;
  /** Null for an account created through a provider, which holds no password. */
  password: string | null;
  isActive: boolean;
  roles: string[];
  isEmailVerified: boolean;
  locale: string;
  /** Null for an account created before the column or by an administrator. */
  residenceCountry: CountryCode | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  tokenRevokedAt: string | null;
  /**
   * The mock keeps a fixed secret rather than a real one: a time-based code
   * would make every end-to-end run depend on the clock.
   */
  totpSecret: string | null;
  totpEnabledAt: string | null;
  totpRecoveryCodes: string[] | null;
  /**
   * The 30-second step at which this account last spent a code. The server
   * records the RFC 6238 step the code matched at and refuses anything at or
   * below it; the mock has one fixed code, so it records the step the
   * acceptance happened in and mirrors the same refusal.
   */
  totpLastUsedStep: number | null;
  pendingEmail: string | null;
  pendingEmailToken: string | null;
  pendingEmailExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface OAuthAccount {
  provider: string;
  providerId: string;
  createdAt: string;
}

export interface MockResource {
  id: string;
  name: string;
  subject: string;
  displayName: string;
  description: string | null;
  isOrphaned: boolean;
  isRegistered: boolean;
  actionNames: string[];
  conditionalActionNames: string[];
  allowedActionNames: string[] | null;
  lastSyncedAt: string;
  createdAt: string;
}

export interface MockAction {
  id: string;
  name: string;
  createdAt: string;
}

export interface MockRole {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isSuper: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MockPermission {
  id: string;
  resourceId: string;
  actionId: string;
  description: string | null;
  createdAt: string;
}

export interface MockRolePermission {
  id: string;
  roleId: string;
  permissionId: string;
  conditions: import('@app/shared/types').PermissionCondition | null;
}

export interface MockAuditLog {
  id: string;
  action: import('@app/shared/types').AuditActionName;
  actorId: string | null;
  actorEmail: string | null;
  targetId: string | null;
  targetType: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: string;
}

export interface MockFeatureFlag {
  id: string;
  key: string;
  description: string | null;
  enabled: boolean;
  environments: string[];
  public: boolean;
  version: number;
  updatedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MockFeatureFlagRule {
  id: string;
  flagId: string;
  effect: import('@app/shared/constants').FeatureFlagRuleEffect;
  payload: import('@app/shared/types').FeatureFlagRulePayload;
  createdAt: string;
  updatedAt: string;
}

export interface MockPlan {
  id: string;
  key: string;
  name: string;
  description: string | null;
  billingMode: import('@app/shared/types').BillingMode;
  interval: import('@app/shared/types').PlanInterval;
  entitlements: string[];
  limits: import('@app/shared/types').EntitlementLimits | null;
  trialDays: number;
  active: boolean;
  prices: Partial<
    Record<
      import('@app/shared/types').BillingProviderId,
      import('@app/shared/types').PlanPrice
    >
  >;
  createdAt: string;
  updatedAt: string;
}

export interface MockCustomer {
  id: string;
  userId: string;
  provider: import('@app/shared/types').BillingProviderId;
  providerOverride: import('@app/shared/types').BillingProviderId | null;
  country: string;
  currency: string;
  defaultPaymentMethodId: string | null;
  /** Server: `Customer.trialUsedAt`, `@Exclude()`-d from the wire format. */
  trialUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MockSubscription {
  id: string;
  customerId: string;
  planKey: string;
  provider: import('@app/shared/types').BillingProviderId;
  billingMode: import('@app/shared/types').BillingMode;
  status: import('@app/shared/types').SubscriptionStatus;
  lifecycleOwner: 'provider' | 'self';
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  trialEnd: string | null;
  paymentMethodId: string | null;
  providerSubscriptionId: string | null;
  /**
   * Internal dunning counter for the /__control renewal simulation — mirrors
   * the server's @Exclude'd column and is never serialized on the wire.
   */
  dunningAttempts?: number;
  /**
   * The billing day every boundary is restored to — mirrors the server's
   * @Exclude'd `billing_anchor_at` and is never serialized on the wire. Absent
   * on provider-managed rows, whose boundaries come from the provider.
   */
  billingAnchorAt?: string;
  /**
   * The renewal boundary of the last renewal notice - mirrors the server's
   * @Exclude'd `renewal_notice_for` and is never serialized on the wire.
   */
  renewalNoticeFor?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MockProduct {
  id: string;
  key: string;
  name: string;
  description: string | null;
  type: import('@app/shared/types').ProductType;
  prices: Partial<
    Record<
      import('@app/shared/types').BillingProviderId,
      import('@app/shared/types').ProductPrice
    >
  >;
  grant: import('@app/shared/types').ProductGrant | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A row of the webhook ledger of the server, with the fields replay reads. */
export interface MockWebhookEvent {
  id: string;
  provider: import('@app/shared/types').BillingProviderId;
  providerEventId: string;
  type: string;
  status: 'received' | 'processed' | 'dead_letter';
  attempts: number;
  lastError: string | null;
  receivedAt: string;
}

/** A row of `billing_consents`: one accepted version of a document. */
export interface MockBillingConsent {
  id: string;
  userId: string;
  kind: 'terms';
  jurisdiction: LegalJurisdiction;
  documentVersion: string;
  acceptedAt: string;
}

export interface MockCreditBalance {
  customerId: string;
  balanceUnits: number;
  updatedAt: string;
}

export interface MockCustomerGrant {
  id: string;
  customerId: string;
  entitlement: string;
  sourceInvoiceId: string;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

/**
 * A one-time purchase opened against the provider but not yet paid. The server
 * keeps no such row — the provider session is the pending state and the paid
 * webhook materializes the invoice. The mock needs the handle so the
 * /__control purchase settlement can replay exactly what the webhook would.
 */
export interface MockPurchaseSession {
  sessionRef: string;
  customerId: string;
  productId: string;
  provider: import('@app/shared/types').BillingProviderId;
  amountMinor: number;
  currency: string;
  createdAt: string;
}

/**
 * A plan checkout or a payment-method update opened on the mock checkout page.
 * The server keeps no such row: the provider holds the session.
 */
export type MockCheckoutSession = {
  sessionRef: string;
  customerId: string;
  provider: import('@app/shared/types').BillingProviderId;
  createdAt: string;
} & (
  | {
      kind: 'plan';
      planKey: string;
      /** A trial checkout pays zero, as the YooKassa card binding does. */
      trial: boolean;
    }
  | { kind: 'method' }
);

export interface MockInvoice {
  id: string;
  customerId: string;
  subscriptionId: string | null;
  provider: import('@app/shared/types').BillingProviderId;
  providerInvoiceRef: string;
  amountMinor: number;
  /** Cumulative refunded minor units; server-DB-only, off the wire. */
  refundedMinor?: number;
  currency: string;
  status: import('@app/shared/types').InvoiceStatus;
  billingMode: import('@app/shared/types').BillingMode;
  kind: import('@app/shared/types').InvoiceKind;
  productId: string | null;
  periodStart: string;
  periodEnd: string;
  paidAt: string | null;
  receiptRef: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MockPaymentMethod {
  id: string;
  customerId: string;
  provider: import('@app/shared/types').BillingProviderId;
  providerMethodRef: string;
  brand: string;
  last4: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MockUsageRecord {
  id: string;
  customerId: string;
  // Null for a use paid from credits, which belongs to no subscription.
  subscriptionId: string | null;
  meterKey: string;
  quantity: number;
  occurredAt: string;
  // Idempotency anchor (server: unique column). Never serialized to the wire.
  idempotencyKey: string;
  recordedAt: string;
}

export interface CaptchaAttemptWindow {
  // Sliding-window timestamps (epoch ms) of recent attempts within the route's TTL.
  timestamps: number[];
}

export interface FailedAttemptWindow {
  // Failures counted since the window opened.
  count: number;
  // Epoch ms at which the window closes. It is set when the window opens and
  // never extended, mirroring the fixed window of the server counter.
  expiresAt: number;
}

interface MockOAuthDataBase {
  userId: string;
  /** Epoch milliseconds, like the `iatMs` of the real cookie. */
  issuedAtMs: number;
  expiresAt: number;
}

/**
 * The provider round trip proved the account. The exchange issues the
 * session, because only it carries the cookie of the session it replaces.
 */
export interface MockOAuthSessionData extends MockOAuthDataBase {
  provider: string;
}

/**
 * The account carries a second factor, so the round trip bought only the right
 * to present a code. No session was minted, exactly as on the password path.
 */
export interface MockOAuthChallengeData extends MockOAuthDataBase {
  provider: string;
  challenge: MfaRequiredResponse;
}

/**
 * No account holds the provider identity yet. The profile waits in
 * `oauthSignupTokens` until the user declares the country of residence.
 */
export interface MockOAuthResidenceData {
  residenceRequired: true;
  issuedAtMs: number;
  expiresAt: number;
}

/** `spent` marks a value that an exchange already took. */
export type MockOAuthData = (
  MockOAuthSessionData | MockOAuthChallengeData | MockOAuthResidenceData
) & { spent?: true };

/** The provider profile that the real server signs into `oauth_signup`. */
export interface MockOAuthSignup {
  provider: string;
  providerId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  expiresAt: number;
}

export interface MockReauthProof {
  userId: string;
  /** Epoch milliseconds, like the `iatMs` the real proof carries. */
  issuedAtMs: number;
  expiresAt: number;
  /** The sensitive operation the proof was minted for, like the real one. */
  operation: StepUpOperation;
}

// A single-use mailed token. The server bounds both families by a deadline it
// stores on the user row; the mock keeps the deadline beside the token itself.
export interface MockIssuedToken {
  userId: string;
  expiresAt: string;
}

export interface State {
  users: Map<string, MockUser>;
  oauthAccounts: Map<string, OAuthAccount[]>;
  // Keyed by the opaque value of the `oauth_data` cookie. The real server
  // signs the payload into the cookie itself; keeping it server-side here is
  // observably identical and needs no signing key.
  oauthDataTokens: Map<string, MockOAuthData>;
  // Keyed by the opaque value of the `oauth_signup` cookie, as above.
  oauthSignupTokens: Map<string, MockOAuthSignup>;
  // Keyed by the opaque value of the `reauth_proof` cookie. The real server
  // signs a JWT; the mock has no provider round trip to mint one, so a control
  // route seeds this instead.
  reauthProofs: Map<string, MockReauthProof>;
  refreshTokens: Map<string, string>;
  // Refresh token -> session id. The access token carries the same id, so a
  // session ends when no live refresh token points at it any more. Mirrors the
  // `session_id` column the real server keeps on `refresh_tokens`.
  refreshSessions: Map<string, string>;
  // Session id -> the epoch milliseconds the session started. Rotation keeps
  // the entry, so it bounds the whole chain. Mirrors the `session_started_at`
  // column the real server keeps on `refresh_tokens`.
  sessionStarts: Map<string, number>;
  // Session id -> the User-Agent the device sent when it signed in. Mirrors the
  // `user_agent` column the real server keeps on `refresh_tokens`.
  sessionUserAgents: Map<string, string | null>;
  // Session id -> the address of its latest refresh token. Mirrors the
  // `ip_address` column the real server keeps on `refresh_tokens`.
  sessionIps: Map<string, string | null>;
  // Session id -> the epoch milliseconds of its latest refresh token. Mirrors
  // the `created_at` of the live row, which the server reports as last active.
  sessionLastActive: Map<string, number>;
  // Revoked refresh tokens — kept around to detect token reuse (OAuth 2.0 BCP).
  // If a token was rotated (moved to this map) and is presented again before
  // it would naturally expire, treat as a possible compromise: revoke all
  // sessions for the user.
  revokedRefreshTokens: Map<string, string>; // token -> userId
  // Rotated refresh token -> its successor. The server reads the same link from
  // `created_at` order inside one `session_id`, to tell a lost rotation
  // response from a replayed theft.
  rotatedTo: Map<string, string>;
  emailVerificationTokens: Map<string, MockIssuedToken>;
  passwordResetTokens: Map<string, MockIssuedToken>;
  pendingEmailTokens: Map<string, string>; // token -> userId
  resources: Map<string, MockResource>;
  actions: Map<string, MockAction>;
  roles: Map<string, MockRole>;
  permissions: Map<string, MockPermission>;
  rolePermissions: MockRolePermission[];
  auditLogs: MockAuditLog[];
  featureFlags: Map<string, MockFeatureFlag>;
  featureFlagRules: MockFeatureFlagRule[];
  // Billing plan catalog — mirrors the server's plan seeder. The `usage` plan is
  // seeded inactive (hidden from GET /billing/plans until the usage subsystem).
  plans: Map<string, MockPlan>;
  // One-time purchase catalog — mirrors the server's product seeder
  // (report-pack sku + bounded donation custom).
  billingProducts: Map<string, MockProduct>;
  // Billing customers/subscriptions/invoices/payment methods — created on demand
  // by checkout / region changes, mirroring the server's per-user scoping.
  billingCustomers: Map<string, MockCustomer>;
  billingSubscriptions: Map<string, MockSubscription>;
  billingInvoices: Map<string, MockInvoice>;
  billingPaymentMethods: Map<string, MockPaymentMethod>;
  billingUsageRecords: Map<string, MockUsageRecord>;
  // Entitlement grants from paid one-time sku purchases.
  billingCustomerGrants: Map<string, MockCustomerGrant>;
  // Purchases opened but not yet paid on the mock checkout page or settled by
  // /__control/billing/complete-purchase.
  billingPurchaseSessions: Map<string, MockPurchaseSession>;
  // Plan checkouts and payment-method updates open on the mock checkout page.
  billingCheckoutSessions: Map<string, MockCheckoutSession>;
  // Prepaid credit balances keyed by customer id — topped up by paid credit
  // pack purchases, mirroring the server's balance row.
  billingCreditBalances: Map<string, MockCreditBalance>;
  // The webhook ledger, keyed by id. The mock receiver writes no row, so only
  // a test adds one, to reach the admin replay route.
  billingWebhookEvents: Map<string, MockWebhookEvent>;
  // Accepted versions of the terms, mirroring the append-only table.
  billingConsents: MockBillingConsent[];
  // Stored notices, keyed by id, mirroring `user_notifications`.
  userNotifications: Map<string, MockUserNotification>;
  // The error issues and events, keyed by id, mirroring `error_issues` and `error_events`.
  // The mock captures only the browser reports; the other rows come from the seed or a test.
  errorIssues: Map<string, MockErrorIssue>;
  errorEvents: Map<string, MockErrorEvent>;
  // The terms versions that replace LEGAL_DOCUMENTS. Default: none. Tests set
  // one through /__control/billing/terms to reach a published version.
  legalTermsOverrides: Partial<Record<LegalJurisdiction, LegalDocumentVersion>>;
  // Paddle.js public configuration advertised via /api/v1/billing/paddle-config.
  // Default: no client token. E2E sets one via /__control/billing/paddle-config.
  paddleClientConfig: PaddleClientConfigResponse;
  // CAPTCHA — public configuration advertised via /api/v1/auth/captcha-config.
  // Default: disabled. Tests can flip via /__control/captcha to exercise the
  // soft-trigger flow without an external Turnstile dependency.
  captchaConfig: CaptchaConfigResponse;
  // The public status of each region (the settings registry of the server).
  // A region with no value is not public; the home region is public in code.
  regionRegistry: Partial<Record<DataRegion, boolean>>;
  // Per-route + per-IP attempt tracker for captcha soft-trigger. Keyed
  // `${routeName}:${ip}`.
  captchaAttempts: Map<string, CaptchaAttemptWindow>;
  // Per-account counter of refused authenticator codes, keyed by user id. The
  // route throttles bound one caller, so this is the brake the source address
  // cannot move. Mirrors the server counter in `FailedAttemptCounter`.
  mfaChallengeFailures: Map<string, FailedAttemptWindow>;
  // The same brake for the step-up code, in its own namespace. A caller who
  // holds a stolen session must not be able to bar the owner out of the
  // sign-in code step by firing wrong codes at a step-up route.
  mfaStepUpFailures: Map<string, FailedAttemptWindow>;
  // The same brake for the step-up password, in a third namespace. A caller
  // who holds a stolen session must not be able to guess the password at the
  // route throttle rate, one fresh budget per source address.
  stepUpPasswordFailures: Map<string, FailedAttemptWindow>;
  // Sample of the public breach corpus the server checks a new password
  // against. Seeded from `seedBreachedPasswords`; a test adds more through
  // `POST /__control/breached-passwords`.
  breachedPasswords: Set<string>;
}

/** A stored notice: the wire shape plus its owner, which the wire omits. */
export type MockUserNotification = UserNotificationResponse & {
  userId: string;
};

export interface AuthenticatedRequest extends Request {
  user: MockUser;
  sessionId: string;
}
