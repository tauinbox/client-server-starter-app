import { createMongoAbility, ForcedSubject, MongoAbility } from '@casl/ability';
import { packRules } from '@casl/ability/extra';
import { stampedBeforeRevocation } from '@app/shared/utils/token-revocation';
import { capAuditField } from '@app/shared/utils/audit-field';
import { generateSessionId } from './jwt.utils';
import type { AuditContext } from './helpers/audit-context.helpers';
import type {
  AdminUserResponse,
  MockAuditLog,
  MockCreditBalance,
  MockFeatureFlag,
  MockFeatureFlagRule,
  MockPermission,
  MockPlan,
  MockProduct,
  MockSubscription,
  MockInvoice,
  MockPaymentMethod,
  MockUsageRecord,
  MockUser,
  OAuthAccount,
  State,
  UserResponse
} from './types';
import type {
  CreditBalanceResponse,
  FeatureFlagResponse,
  FeatureFlagRuleResponse,
  PermissionResponse,
  PlanResponse,
  ProductResponse,
  SubscriptionResponse,
  InvoiceResponse,
  PaymentMethodResponse,
  UsageResponse,
  ResolvedPermission,
  ResourceResponse,
  ActionResponse,
  RoleResponse,
  RoleAdminResponse,
  SubjectMaps,
  AuditActionName,
  AuditLogResponse
} from '@app/shared/types';
import {
  compileAbilityRules,
  dedupPermissions,
  type AbilityLogger,
  type GrantRow
} from '@app/shared/utils/ability-rules';
import { grantableActionNames } from '@app/shared/utils/grantable-actions';
import { isWithinUserRoleCeiling } from '@app/shared/utils/grant-scope';
import { SYSTEM_ROLES } from '@app/shared/constants';
import type {
  KnownActions,
  KnownSubjects
} from '@app/shared/generated/casl-subjects';
import { currentInstance, freshState } from './instance';

// Each Playwright worker imports this module in its own process, so the
// instances of one worker are not shared with another worker.
export function resetState(instance = currentInstance()): void {
  instance.state = freshState();
}

export function getState(): State {
  return currentInstance().state;
}

/**
 * Binds one refresh token to the session its access token names. Mirrors the
 * `session_id` column of the real server, which the access token carries as the
 * `sid` claim.
 */
export function registerSession(
  refreshToken: string,
  sessionId: string,
  {
    userAgent = null,
    ipAddress = null
  }: { userAgent?: string | null; ipAddress?: string | null } = {}
): void {
  getState().refreshSessions.set(refreshToken, sessionId);
  getState().sessionLastActive.set(sessionId, Date.now());

  // Every row records the address it was issued to, so the list shows the
  // latest one. A refresh without an address keeps the previous one.
  if (ipAddress !== null || !getState().sessionIps.has(sessionId)) {
    getState().sessionIps.set(sessionId, ipAddress);
  }

  // Only a session that is new gets a start and a device. Rotation calls this
  // with the id it replaces a token inside, and re-stamping there would restore
  // the sliding expiry the absolute cap ends.
  if (!getState().sessionStarts.has(sessionId)) {
    getState().sessionStarts.set(sessionId, Date.now());
    getState().sessionUserAgents.set(sessionId, userAgent);
  }
}

/**
 * How long the session of one refresh token has run, in milliseconds. An
 * unknown session reads as 0, so a token the mock does not track is never
 * refused for age.
 */
export function sessionAgeMs(refreshToken: string): number {
  const sessionId = getState().refreshSessions.get(refreshToken);

  if (sessionId === undefined) return 0;

  const startedAt = getState().sessionStarts.get(sessionId);

  if (startedAt === undefined) return 0;

  return Date.now() - startedAt;
}

/**
 * Whether the session started before the last revocation of its account.
 * Mirrors the session-start condition of `LIVE_ROW` in `RefreshTokenService`.
 * The mock deletes and stamps in one step, so no sign-in lands between them;
 * the check keeps one rule on both sides.
 */
export function sessionRevoked(sessionId: string, userId: string): boolean {
  const startedAt = getState().sessionStarts.get(sessionId);
  const user = getState().users.get(userId);

  if (startedAt === undefined || !user) return false;

  return stampedBeforeRevocation(startedAt, user.tokenRevokedAt);
}

/**
 * A session lives as long as one live refresh token points at it and it
 * started after the last revocation. Rotation moves the binding to the
 * successor token, so a refresh does not end the access tokens issued earlier
 * in the same session.
 */
export function isSessionLive(sessionId: string): boolean {
  for (const [token, userId] of getState().refreshTokens.entries()) {
    if (
      getState().refreshSessions.get(token) === sessionId &&
      !sessionRevoked(sessionId, userId)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * The live successor of a rotated token that was never used, at any age, or
 * null. Mirrors `RefreshTokenService.findLostResponseSuccessor`.
 */
export function findLostResponseSuccessor(
  refreshToken: string
): { ageMs: number; ipAddress: string | null } | null {
  const successor = getState().rotatedTo.get(refreshToken);

  if (successor === undefined || !getState().refreshTokens.has(successor)) {
    return null;
  }

  const sessionId = getState().refreshSessions.get(successor);

  if (sessionId === undefined) return null;

  // A live successor is the newest row of its session, so the last-active
  // stamp is its issue time and the session address is its address.
  return {
    ageMs:
      Date.now() - (getState().sessionLastActive.get(sessionId) ?? Date.now()),
    ipAddress: getState().sessionIps.get(sessionId) ?? null
  };
}

/**
 * Ends the session of one refresh token and leaves the other devices of the
 * account alone. Mirrors `AuthService.logoutSession`.
 */
export function endSessionOfToken(refreshToken: string): boolean {
  const sessionId = getState().refreshSessions.get(refreshToken);

  if (sessionId === undefined) return false;

  return endSession(sessionId);
}

function endSession(sessionId: string): boolean {
  let ended = false;

  for (const [token, sid] of getState().refreshSessions.entries()) {
    if (sid !== sessionId) continue;

    if (getState().refreshTokens.delete(token)) ended = true;

    getState().revokedRefreshTokens.delete(token);
    getState().rotatedTo.delete(token);
    getState().refreshSessions.delete(token);
  }

  getState().sessionStarts.delete(sessionId);
  getState().sessionUserAgents.delete(sessionId);
  getState().sessionIps.delete(sessionId);
  getState().sessionLastActive.delete(sessionId);

  return ended;
}

/** The live sessions of one account. Mirrors `findLiveSessions`. */
export function liveSessionIdsOf(userId: string): string[] {
  const ids = new Set<string>();

  for (const [token, uid] of getState().refreshTokens.entries()) {
    if (uid !== userId) continue;

    const sid = getState().refreshSessions.get(token);

    if (sid !== undefined && !sessionRevoked(sid, userId)) ids.add(sid);
  }

  return [...ids].toSorted(
    (a, b) =>
      (getState().sessionLastActive.get(b) ?? 0) -
      (getState().sessionLastActive.get(a) ?? 0)
  );
}

/**
 * Ends one live session of this account. Mirrors `deleteUserSession`: a session
 * of another account reads the same as one that does not exist.
 */
export function endUserSession(userId: string, sessionId: string): boolean {
  if (!liveSessionIdsOf(userId).includes(sessionId)) return false;

  return endSession(sessionId);
}

/** Mirrors `deleteOtherSessions`, and stamps no revocation either. */
export function endOtherUserSessions(
  userId: string,
  keepSessionId: string
): number {
  let ended = 0;

  for (const sid of liveSessionIdsOf(userId)) {
    if (sid !== keepSessionId && endSession(sid)) ended += 1;
  }

  return ended;
}

/**
 * Ends every session of the account and stamps the revocation. Mirrors the
 * server's revocation listeners, which do both: the stamp alone leaves the
 * refresh token working, and the delete alone leaves issued access tokens.
 */
export function revokeUserSessions(userId: string): void {
  for (const [token, uid] of getState().refreshTokens.entries()) {
    if (uid === userId) getState().refreshTokens.delete(token);
  }

  for (const [token, uid] of getState().revokedRefreshTokens.entries()) {
    if (uid === userId) getState().revokedRefreshTokens.delete(token);
  }

  const user = getState().users.get(userId);

  if (user) user.tokenRevokedAt = new Date().toISOString();
}

function moveKey<V>(map: Map<string, V>, from: string, to: string): void {
  const value = map.get(from);

  if (value === undefined) return;

  map.set(to, value);
  map.delete(from);
}

/**
 * Gives each live session of the account a new id, so every access token
 * issued so far fails the session check while the refresh token still works.
 * Unlike a revocation stamp, this does not depend on which second a token was
 * issued in, and it does not end the sessions.
 */
export function rekeyUserSessions(userId: string): void {
  const renamed = new Map<string, string>();

  for (const [token, sid] of getState().refreshSessions.entries()) {
    const owner =
      getState().refreshTokens.get(token) ??
      getState().revokedRefreshTokens.get(token);

    if (owner !== userId) continue;

    let next = renamed.get(sid);

    if (next === undefined) {
      next = generateSessionId();
      renamed.set(sid, next);
      moveKey(getState().sessionStarts, sid, next);
      moveKey(getState().sessionUserAgents, sid, next);
      moveKey(getState().sessionIps, sid, next);
      moveKey(getState().sessionLastActive, sid, next);
    }

    getState().refreshSessions.set(token, next);
  }
}

export function findUserByEmail(email: string): MockUser | undefined {
  for (const user of getState().users.values()) {
    if (user.email === email && !user.deletedAt) return user;
  }

  return undefined;
}

export function findUserByPendingEmail(email: string): MockUser | undefined {
  for (const user of getState().users.values()) {
    if (user.pendingEmail === email && !user.deletedAt) return user;
  }

  return undefined;
}

export function findUserById(id: string): MockUser | undefined {
  const user = getState().users.get(id);

  return user && !user.deletedAt ? user : undefined;
}

export function findUserByIdWithDeleted(id: string): MockUser | undefined {
  return getState().users.get(id);
}

export function toResourceResponse(resource: {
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
  createdAt: string;
}): ResourceResponse {
  return {
    id: resource.id,
    name: resource.name,
    subject: resource.subject,
    displayName: resource.displayName,
    description: resource.description,
    isOrphaned: resource.isOrphaned,
    isRegistered: resource.isRegistered,
    actionNames: resource.actionNames,
    conditionalActionNames: resource.conditionalActionNames,
    allowedActionNames: resource.allowedActionNames,
    createdAt: resource.createdAt
  };
}

export function toActionResponse(action: {
  id: string;
  name: string;
  createdAt: string;
}): ActionResponse {
  return {
    id: action.id,
    name: action.name,
    createdAt: action.createdAt
  };
}

export function toPermissionResponse(
  perm: MockPermission
): PermissionResponse | null {
  const resource = getState().resources.get(perm.resourceId);
  const action = getState().actions.get(perm.actionId);

  if (!resource || !action) return null;

  return {
    id: perm.id,
    resource: toResourceResponse(resource),
    action: toActionResponse(action),
    description: perm.description,
    createdAt: perm.createdAt
  };
}

function toRolePublicResponse(role: {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}): RoleResponse {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt
  };
}

function toRoleAdminResponse(role: {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isSuper: boolean;
  createdAt: string;
  updatedAt: string;
}): RoleAdminResponse {
  return {
    ...toRolePublicResponse(role),
    isSystem: role.isSystem,
    isSuper: role.isSuper
  };
}

export function toUserResponse(user: MockUser): UserResponse {
  const {
    password: _,
    tokenRevokedAt: __,
    failedLoginAttempts: ___,
    lockedUntil: ____,
    pendingEmail: _____,
    pendingEmailToken: ______,
    pendingEmailExpiresAt: _______,
    totpSecret: ________,
    totpEnabledAt: _________,
    totpRecoveryCodes: __________,
    totpLastUsedStep: ___________,
    roles: roleNames,
    ...rest
  } = user;
  // Sorted by name as the server sorts them (attachRoles).
  const roles = roleNames.toSorted().flatMap((name) => {
    const role = getState()
      .roles.values()
      .find((r) => r.name === name);

    return role ? [toRolePublicResponse(role)] : [];
  });

  return {
    ...rest,
    roles,
    hasPassword: user.password !== null,
    mfaEnabled: Boolean(user.totpEnabledAt)
  };
}

export function toAdminUserResponse(user: MockUser): AdminUserResponse {
  const {
    password: _,
    tokenRevokedAt: __,
    failedLoginAttempts: ___,
    pendingEmail: ____,
    pendingEmailToken: _____,
    pendingEmailExpiresAt: ______,
    totpSecret: _______,
    totpEnabledAt: ________,
    totpRecoveryCodes: _________,
    totpLastUsedStep: __________,
    roles: roleNames,
    ...rest
  } = user;
  // Sorted by name as the server sorts them (attachRoles).
  const roles = roleNames.toSorted().flatMap((name) => {
    const role = getState()
      .roles.values()
      .find((r) => r.name === name);

    return role ? [toRoleAdminResponse(role)] : [];
  });

  return {
    ...rest,
    roles,
    hasPassword: user.password !== null,
    mfaEnabled: Boolean(user.totpEnabledAt)
  };
}

export function addOAuthAccounts(
  userId: string,
  accounts: OAuthAccount[]
): void {
  const merged = [...(getState().oauthAccounts.get(userId) || []), ...accounts];
  const providers = new Set(merged.map((a) => a.provider));

  // The server's unique (user_id, provider) refuses the same state.
  if (providers.size !== merged.length) {
    throw new Error(`User ${userId} would hold two accounts of one provider`);
  }

  getState().oauthAccounts.set(userId, merged);
}

/**
 * Account recovery (a password reset, or an administrator who sets a new
 * password or address) removes every linked provider, as the server does: a
 * provider that the previous holder linked must not keep signing in. An owner
 * who replaces the password on the profile can ask for the same.
 */
export function removeLinkedProviders(
  user: Pick<MockUser, 'id' | 'email'>,
  {
    actor,
    source,
    context
  }: {
    actor: { id: string; email: string };
    source: 'password_reset' | 'admin' | 'self';
    context: AuditContext;
  }
): void {
  const removed = getState().oauthAccounts.get(user.id) ?? [];

  getState().oauthAccounts.delete(user.id);

  for (const { provider } of removed) {
    logAudit('OAUTH_UNLINK', {
      actorId: actor.id,
      actorEmail: actor.email,
      targetId: user.id,
      targetType: 'User',
      details: { provider, source },
      context
    });
    console.log(
      `[PROVIDER UNLINKED] To: ${user.email}\n  Provider: ${provider} | IP: ${context.ip}`
    );
  }
}

export function logAudit(
  action: AuditActionName,
  opts: {
    actorId?: string | null;
    actorEmail?: string | null;
    targetId?: string | null;
    targetType?: string | null;
    details?: Record<string, unknown> | null;
    context: AuditContext;
  }
): void {
  const entry: MockAuditLog = {
    id: crypto.randomUUID(),
    action,
    actorId: opts.actorId ?? null,
    actorEmail: capAuditField(opts.actorEmail),
    targetId: capAuditField(opts.targetId),
    targetType: capAuditField(opts.targetType),
    details: opts.details ?? null,
    ipAddress: capAuditField(opts.context.ip),
    requestId: capAuditField(opts.context.requestId),
    createdAt: new Date().toISOString()
  };

  getState().auditLogs.push(entry);
}

export function toAuditLogResponse(entry: MockAuditLog): AuditLogResponse {
  const {
    id,
    action,
    actorId,
    actorEmail,
    targetId,
    targetType,
    details,
    ipAddress,
    requestId,
    createdAt
  } = entry;

  return {
    id,
    action,
    actorId,
    actorEmail,
    targetId,
    targetType,
    details,
    ipAddress,
    requestId,
    createdAt
  };
}

/** Generated from the server decorators, so the mock cannot fall behind. */
export type Actions = KnownActions;

/** Every subject the server registers through `@RegisterResource`. */
export type SubjectNames = KnownSubjects;

/**
 * Branded plain-object subject for instance-level checks, mirroring
 * `AppAbility` on the server. The mapped type distributes over each subject
 * name so CASL resolves the matching brand for `subject('Role', record)`.
 */
type SubjectInstanceMap = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- an interface such as MockUser has no index signature, so `unknown` refuses it
  [K in SubjectNames]: ForcedSubject<K> & Record<PropertyKey, any>;
};
export type SubjectInstance = SubjectInstanceMap[SubjectNames];

export type Subjects = SubjectNames | SubjectInstance | 'all';
export type MockAbility = MongoAbility<[Actions, Subjects]>;

export function getResolvedPermissionsForUser(
  user: MockUser
): ResolvedPermission[] {
  const currentState = getState();

  const grants: GrantRow[] = [];

  for (const [roleId, role] of currentState.roles) {
    if (!user.roles.includes(role.name)) continue;

    for (const rp of currentState.rolePermissions) {
      if (rp.roleId !== roleId) continue;

      const permission = currentState.permissions.get(rp.permissionId);

      if (!permission) continue;

      const resource = currentState.resources.get(permission.resourceId);
      const action = currentState.actions.get(permission.actionId);

      if (!resource || !action) continue;

      const grant = {
        resource: resource.name,
        action: action.name,
        conditions: rp.conditions
      };

      // Mirrors PermissionService: the universal role keeps only the grants
      // of its ceiling, whatever the store holds.
      if (role.name === SYSTEM_ROLES.USER && !isWithinUserRoleCeiling(grant)) {
        continue;
      }

      grants.push(grant);
    }
  }

  return dedupPermissions(grants);
}

/**
 * Mirrors the super-role test of CaslAbilityFactory: the flag lives on the
 * role, so a name is never enough on its own.
 */
export function hasSuperRole(user: MockUser): boolean {
  const currentState = getState();

  return user.roles.some((roleName) => {
    for (const role of currentState.roles.values()) {
      if (role.name === roleName && role.isSuper) return true;
    }

    return false;
  });
}

/**
 * Mirrors MfaPolicyService. The real server also needs MFA_ENCRYPTION_KEY,
 * because enrolment answers `MFA_UNAVAILABLE` without it; the mock stores no
 * secret, so its enrolment is always available and the opt-in flag is the whole
 * condition.
 */
export function isMfaMandatoryFor(user: MockUser): boolean {
  return (
    process.env['MFA_REQUIRED_FOR_ADMINS'] === 'true' && hasSuperRole(user)
  );
}

/** True when the account must enrol before a protected route answers it. */
export function mustEnrolMfa(user: MockUser): boolean {
  return isMfaMandatoryFor(user) && !user.totpEnabledAt;
}

/** The server logs a vetoed condition; the mock has no log to write it to. */
export const SILENT_RESOLVER_LOGGER: AbilityLogger = {
  warn: () => undefined,
  error: () => undefined
};

/**
 * Compiles the caller's CASL ability from the same rules the server's
 * CaslAbilityFactory compiles. Route guards evaluate it directly, so the mock
 * authorizes by permission the way PermissionsGuard does, not by role name.
 */
export function buildAbilityForUser(user: MockUser): MockAbility {
  const subjectMaps: SubjectMaps = {
    active: {},
    orphaned: {},
    grantableActions: {},
    conditionalActions: {}
  };

  for (const resource of getState().resources.values()) {
    const target = resource.isOrphaned
      ? subjectMaps.orphaned
      : subjectMaps.active;

    target[resource.name] = resource.subject;
    subjectMaps.grantableActions[resource.name] =
      grantableActionNames(resource);
    subjectMaps.conditionalActions[resource.name] =
      resource.conditionalActionNames;
  }

  return createMongoAbility<MockAbility>(
    compileAbilityRules<Actions, SubjectNames | 'all'>(user.id, {
      isSuper: hasSuperRole(user),
      permissions: getResolvedPermissionsForUser(user),
      subjectMaps,
      logger: SILENT_RESOLVER_LOGGER
    })
  );
}

export function getPackedRulesForUser(user: MockUser): unknown[][] {
  return packRules(buildAbilityForUser(user).rules);
}

export function toFeatureFlagRuleResponse(
  rule: MockFeatureFlagRule
): FeatureFlagRuleResponse {
  return {
    id: rule.id,
    flagId: rule.flagId,
    effect: rule.effect,
    payload: rule.payload,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt
  };
}

export function toFeatureFlagResponse(
  flag: MockFeatureFlag
): FeatureFlagResponse {
  const rules = getState()
    .featureFlagRules.filter((r) => r.flagId === flag.id)
    .toSorted((a, b) =>
      a.createdAt === b.createdAt
        ? a.id.localeCompare(b.id)
        : a.createdAt.localeCompare(b.createdAt)
    )
    .map(toFeatureFlagRuleResponse);

  return {
    id: flag.id,
    key: flag.key,
    description: flag.description,
    enabled: flag.enabled,
    environments: flag.environments,
    public: flag.public,
    version: flag.version,
    updatedByUserId: flag.updatedByUserId,
    createdAt: flag.createdAt,
    updatedAt: flag.updatedAt,
    rules
  };
}

export function toPlanResponse(plan: MockPlan): PlanResponse {
  return {
    id: plan.id,
    key: plan.key,
    name: plan.name,
    description: plan.description,
    billingMode: plan.billingMode,
    interval: plan.interval,
    entitlements: plan.entitlements,
    limits: plan.limits,
    trialDays: plan.trialDays,
    active: plan.active,
    prices: plan.prices,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt
  };
}

export function toCreditBalanceResponse(
  balance: MockCreditBalance
): CreditBalanceResponse {
  return {
    customerId: balance.customerId,
    balanceUnits: balance.balanceUnits,
    updatedAt: balance.updatedAt
  };
}

export function toProductResponse(product: MockProduct): ProductResponse {
  return {
    id: product.id,
    key: product.key,
    name: product.name,
    description: product.description,
    type: product.type,
    prices: product.prices,
    grant: product.grant,
    active: product.active,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt
  };
}

export function toSubscriptionResponse(
  sub: MockSubscription
): SubscriptionResponse {
  return {
    id: sub.id,
    customerId: sub.customerId,
    planKey: sub.planKey,
    provider: sub.provider,
    billingMode: sub.billingMode,
    status: sub.status,
    lifecycleOwner: sub.lifecycleOwner,
    currentPeriodStart: sub.currentPeriodStart,
    currentPeriodEnd: sub.currentPeriodEnd,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    trialEnd: sub.trialEnd,
    paymentMethodId: sub.paymentMethodId,
    createdAt: sub.createdAt,
    updatedAt: sub.updatedAt
  };
}

export function toInvoiceResponse(invoice: MockInvoice): InvoiceResponse {
  return {
    id: invoice.id,
    customerId: invoice.customerId,
    subscriptionId: invoice.subscriptionId,
    provider: invoice.provider,
    providerInvoiceRef: invoice.providerInvoiceRef,
    amountMinor: invoice.amountMinor,
    currency: invoice.currency,
    status: invoice.status,
    billingMode: invoice.billingMode,
    kind: invoice.kind,
    productId: invoice.productId,
    periodStart: invoice.periodStart,
    periodEnd: invoice.periodEnd,
    paidAt: invoice.paidAt,
    receiptRef: invoice.receiptRef,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt
  };
}

export function toUsageResponse(record: MockUsageRecord): UsageResponse {
  return {
    id: record.id,
    customerId: record.customerId,
    subscriptionId: record.subscriptionId,
    meterKey: record.meterKey,
    quantity: record.quantity,
    occurredAt: record.occurredAt,
    recordedAt: record.recordedAt
  };
}

export function toPaymentMethodResponse(
  method: MockPaymentMethod
): PaymentMethodResponse {
  return {
    id: method.id,
    customerId: method.customerId,
    provider: method.provider,
    brand: method.brand,
    last4: method.last4,
    isDefault: method.isDefault,
    createdAt: method.createdAt,
    updatedAt: method.updatedAt
  };
}
