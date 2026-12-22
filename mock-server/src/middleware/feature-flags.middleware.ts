import { randomUUID } from 'crypto';
import { Router } from 'express';
import type { Request, Response } from 'express';
import {
  anonymousEvaluationNeedsAnonId,
  evaluateFeatureFlag,
  previewFeatureFlag,
  signedInEvaluationNeedsAnonId,
  type EvaluatorRule,
  type FeatureFlagEvaluationContext
} from '@app/shared/utils/feature-flag-evaluator';
import type {
  FeatureFlagAttributeKeysResponse,
  FeatureFlagRulePayload
} from '@app/shared/types';
import {
  ANON_ID_PATTERN,
  APP_ENVIRONMENTS,
  BILLING_CONFIGURED_ATTRIBUTE,
  BILLING_PROVIDER_FLAGS,
  DEFAULT_APP_ENVIRONMENT,
  ErrorKeys,
  FEATURE_FLAG_DESCRIPTION_MAX_LENGTH,
  FEATURE_FLAG_KEY_MAX_LENGTH,
  FEATURE_FLAG_LIST_QUERY,
  FEATURE_FLAG_KEY_MIN_LENGTH,
  FEATURE_FLAG_KEY_PATTERN,
  FEATURE_FLAG_ROLE_NAMES_MAX_ITEMS,
  FEATURE_FLAG_RULES_MAX_ITEMS,
  FEATURE_FLAG_RULE_EFFECTS,
  OAUTH_PROVIDER_FLAGS,
  ROLE_NAME_MAX_LENGTH,
  normalizeEnvironmentList,
  type FeatureFlagRuleEffect
} from '@app/shared/constants';
import {
  listPage,
  listQueryErrors,
  rejectInvalidCursor
} from '../helpers/list-query.helpers';
import { parseFeatureFlagRulePayload } from '@app/shared/utils/feature-flag-rule-payload';
import { changedFields } from '@app/shared/utils/changed-fields';
import { findPreviewAttributesError } from '@app/shared/utils/feature-flag-preview-attributes';
import {
  ifMatchHolds,
  parseIfMatch,
  versionEtag,
  type IfMatchCondition
} from '@app/shared/utils/if-match';
import {
  assertInstancePermission,
  auditActor,
  optionalAuthentication,
  permissionGuard
} from '../helpers/auth.helpers';
import { filterByAbility } from '../helpers/ability-filter.helpers';
import {
  requireUuid,
  sendValidationError
} from '../helpers/validation-error.helpers';
import { sendError } from '../helpers/error-envelope.helpers';
import { refuseSettingsWrite } from '../helpers/region.helpers';
import {
  booleanErrors,
  nestedErrors,
  objectErrors,
  oneOfErrors,
  optionalBodyErrors,
  stringArrayErrors,
  stringErrors,
  unknownPropertyErrors,
  uuidErrors,
  type OptionalMode
} from '../utils/validation';
import { currentInstance } from '../instance';
import { pushToAll } from '../sse-hub';
import { getState, logAudit, toFeatureFlagResponse } from '../state';
import type {
  AuthenticatedRequest,
  MockFeatureFlag,
  MockFeatureFlagRule,
  MockUser
} from '../types';
import { readAnonId, writeAnonId } from '../helpers/anon-id.helpers';

// Mirrors the server's attribute registry. The custom attributes are the
// per-OAuth-provider "configured" signals (registered by the server's
// OAuthProviderFlagAttributesRegistrar) plus the billing per-provider and
// combined "configured" signals (BillingConfiguredAttributesRegistrar). The
// mock environment treats every provider as configured (see
// CONFIGURED_ATTRIBUTES) so the OAuth buttons and billing UI show in dev / E2E.
const BILLING_CONFIGURED_KEYS: readonly string[] = [
  ...BILLING_PROVIDER_FLAGS.map((p) => p.configuredAttribute),
  BILLING_CONFIGURED_ATTRIBUTE
];

const KNOWN_CUSTOM_KEYS: ReadonlySet<string> = new Set([
  ...OAUTH_PROVIDER_FLAGS.map((p) => p.attributeKey),
  ...BILLING_CONFIGURED_KEYS
]);

const CONFIGURED_ATTRIBUTES: Record<string, boolean> = Object.fromEntries([
  ...OAUTH_PROVIDER_FLAGS.map((p) => [p.attributeKey, true]),
  ...BILLING_CONFIGURED_KEYS.map((k) => [k, true])
]);

function nowIso(): string {
  return new Date().toISOString();
}

interface CreateFlagBody {
  key?: unknown;
  description?: unknown;
  enabled?: unknown;
  environments?: unknown;
  public?: unknown;
  rules?: unknown;
}

type UpdateFlagBody = Omit<CreateFlagBody, 'key'>;

const UPDATE_BODY_KEYS = [
  'description',
  'enabled',
  'environments',
  'public',
  'rules'
] as const;

const CREATE_BODY_KEYS = ['key', ...UPDATE_BODY_KEYS] as const;

// Mirrors CreateFeatureFlagDto.key: the trim runs first, then the decorators
// report bottom-up, so `@Matches` comes ahead of the length and type rules.
function keyErrors(value: unknown): string[] {
  const key = typeof value === 'string' ? value.trim() : value;
  const errors: string[] = [];

  if (typeof key !== 'string' || !FEATURE_FLAG_KEY_PATTERN.test(key)) {
    errors.push(
      `key must match ${String(FEATURE_FLAG_KEY_PATTERN)} regular expression`
    );
  }

  return [
    ...errors,
    ...stringErrors('key', key, {
      min: FEATURE_FLAG_KEY_MIN_LENGTH,
      max: FEATURE_FLAG_KEY_MAX_LENGTH
    })
  ];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

const ENVIRONMENTS_ONE_OF = `each value in environments must be one of the following values: ${APP_ENVIRONMENTS.join(', ')}`;

// Mirrors `@Transform(normalizeEnvironmentList) @ValidateIf(propertyIsDefined)
// @IsArray() @ArrayMaxSize @IsString({ each: true }) @IsIn({ each: true })`,
// reported bottom-up. An `each` rule validates a non-array as its one element.
function environmentErrors(value: unknown): string[] {
  if (value === undefined) return [];

  const normalized = Array.isArray(value)
    ? normalizeEnvironmentList(value)
    : value;
  const isArray = Array.isArray(normalized);
  const items: unknown[] = isArray ? normalized : [normalized];
  const allowed: readonly unknown[] = APP_ENVIRONMENTS;
  const errors: string[] = [];

  if (items.some((e) => !allowed.includes(e))) errors.push(ENVIRONMENTS_ONE_OF);

  if (items.some((e) => typeof e !== 'string')) {
    errors.push('each value in environments must be a string');
  }

  if (!isArray || items.length > APP_ENVIRONMENTS.length) {
    errors.push(
      `environments must contain no more than ${APP_ENVIRONMENTS.length} elements`
    );
  }

  if (!isArray) errors.push('environments must be an array');

  return errors;
}

// Call it only on a value that environmentErrors accepted.
function normalizedEnvironments(value: unknown): string[] {
  return normalizeEnvironmentList(value as unknown[]).filter(isString);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

const RULE_KEYS = ['effect', 'payload'] as const;

function ruleObjectErrors(path: string, rule: object): string[] {
  const r = rule as Record<string, unknown>;

  return [
    ...unknownPropertyErrors(r, RULE_KEYS),
    ...oneOfErrors('effect', r['effect'], {
      values: FEATURE_FLAG_RULE_EFFECTS
    }),
    ...objectErrors('payload', r['payload'])
  ].map((message) => `${path}.${message}`);
}

// Mirrors `@IsArray() @ArrayMaxSize @ValidateNested({ each: true })
// @Type(() => FeatureFlagRuleDto)`. A plain object is validated as one rule.
function rulesErrors(value: unknown, optional: OptionalMode): string[] {
  if (value === undefined || (optional === 'nullable' && value === null)) {
    return [];
  }

  const isArray = Array.isArray(value);
  const own = [
    ...(!isArray || value.length > FEATURE_FLAG_RULES_MAX_ITEMS
      ? [
          `rules must contain no more than ${FEATURE_FLAG_RULES_MAX_ITEMS} elements`
        ]
      : []),
    ...(isArray ? [] : ['rules must be an array'])
  ];

  return nestedErrors('rules', value, {
    parentPath: '',
    own,
    validate: ruleObjectErrors,
    each: true
  });
}

// The fields that CreateFeatureFlagDto and UpdateFeatureFlagDto share, in
// declaration order.
function flagFieldErrors(body: UpdateFlagBody): string[] {
  return [
    ...stringErrors('description', body.description, {
      max: FEATURE_FLAG_DESCRIPTION_MAX_LENGTH,
      optional: 'nullable'
    }),
    ...booleanErrors('enabled', body.enabled, 'definedOnly'),
    ...environmentErrors(body.environments),
    ...booleanErrors('public', body.public, 'definedOnly'),
    ...rulesErrors(body.rules, 'definedOnly')
  ];
}

type CreateData = {
  key: string;
  description: string | null;
  enabled: boolean;
  environments: string[];
  isPublic: boolean;
};

function validateCreate(
  body: CreateFlagBody
): { ok: true; data: CreateData } | { ok: false; message: string[] } {
  const errors = [
    ...unknownPropertyErrors(body, CREATE_BODY_KEYS),
    ...keyErrors(body.key),
    ...flagFieldErrors(body)
  ];

  if (errors.length > 0) return { ok: false, message: errors };

  return {
    ok: true,
    data: {
      key: (body.key as string).trim(),
      description: (body.description as string | null | undefined) ?? null,
      enabled: (body.enabled as boolean | undefined) ?? false,
      environments:
        body.environments === undefined
          ? []
          : normalizedEnvironments(body.environments),
      isPublic: (body.public as boolean | undefined) ?? false
    }
  };
}

type UpdatePatch = Partial<Omit<CreateData, 'key'>>;

function validateUpdate(
  body: UpdateFlagBody
): { ok: true; patch: UpdatePatch } | { ok: false; message: string[] } {
  const errors = optionalBodyErrors(body, [
    ...unknownPropertyErrors(body, UPDATE_BODY_KEYS),
    ...flagFieldErrors(body)
  ]);

  if (errors.length > 0) return { ok: false, message: errors };

  const patch: UpdatePatch = {};

  if (body.description !== undefined) {
    patch.description = body.description as string | null;
  }

  if (body.enabled !== undefined) patch.enabled = body.enabled as boolean;

  if (body.environments !== undefined) {
    patch.environments = normalizedEnvironments(body.environments);
  }

  if (body.public !== undefined) patch.isPublic = body.public as boolean;

  return { ok: true, patch };
}

interface IncomingRule {
  effect?: unknown;
  payload?: unknown;
}

type ValidatedRule = {
  effect: FeatureFlagRuleEffect;
  payload: FeatureFlagRulePayload;
};

// The server runs the rule-payload validator in the service, after the
// lookups, and answers the first rejected rule with `INVALID_RULE`. Call it
// only on a value that rulesErrors accepted.
function parseRules(
  value: unknown
): { ok: true; rules: ValidatedRule[] } | { ok: false; message: string } {
  const out: ValidatedRule[] = [];

  for (const entry of value as IncomingRule[]) {
    const parsed = parseFeatureFlagRulePayload(
      entry.payload,
      KNOWN_CUSTOM_KEYS
    );

    if (!parsed.ok) {
      return { ok: false, message: parsed.message };
    }

    out.push({
      effect: entry.effect as FeatureFlagRuleEffect,
      payload: parsed.payload
    });
  }

  return { ok: true, rules: out };
}

/** Mirrors `FeatureFlagsAdminController.parseIfMatch`; null once answered. */
function readIfMatch(
  res: Response,
  header: string | undefined
): IfMatchCondition | null {
  const condition = parseIfMatch(header);

  if (condition === 'missing') {
    sendError(
      res,
      ErrorKeys.FEATURE_FLAGS.IF_MATCH_REQUIRED,
      'If-Match header is required for optimistic locking'
    );

    return null;
  }

  if (condition === 'invalid') {
    sendError(
      res,
      ErrorKeys.FEATURE_FLAGS.IF_MATCH_INVALID,
      'If-Match must be "*" or a list of entity tags'
    );

    return null;
  }

  return condition;
}

// Mirrors the real server's coalescing: a burst of flag changes collapses
// into one delayed broadcast instead of one synchronized refetch per change.
const FLAGS_BROADCAST_COALESCE_MS = 500;

function broadcastFlagsUpdated(): void {
  const instance = currentInstance();

  if (instance.flagsBroadcastTimer) return;

  instance.flagsBroadcastTimer = setTimeout(() => {
    instance.flagsBroadcastTimer = null;
    pushToAll({ type: 'feature_flags_updated' });
  }, FLAGS_BROADCAST_COALESCE_MS);
}

// Mirrors FeatureFlagService.rewriteRoleName and RoleRulesListener: replace a
// role name in every role rule, or remove it when newName is null. The order is
// kept, a duplicate is dropped, and each changed flag gets a new version.
export function rewriteRoleNameInRules(
  oldName: string,
  newName: string | null
): void {
  const state = getState();
  const updatedAt = nowIso();
  const changedFlagIds = new Set<string>();

  for (const rule of state.featureFlagRules) {
    const { payload } = rule;

    if (payload.type !== 'role' || !payload.roleNames.includes(oldName)) {
      continue;
    }

    const mapped = payload.roleNames
      .map((name) => (name === oldName ? newName : name))
      .filter((name): name is string => name !== null);

    rule.payload = { type: 'role', roleNames: [...new Set(mapped)] };
    rule.updatedAt = updatedAt;
    changedFlagIds.add(rule.flagId);
  }

  for (const id of changedFlagIds) {
    const flag = state.featureFlags.get(id);

    if (!flag) continue;

    flag.version += 1;
    flag.updatedAt = updatedAt;
  }

  if (changedFlagIds.size > 0) broadcastFlagsUpdated();
}

function findFlagByKey(key: string): MockFeatureFlag | undefined {
  for (const f of getState().featureFlags.values()) {
    if (f.key === key) return f;
  }

  return undefined;
}

function actorIdFromReq(req: Request): string | null {
  return optionalAuthentication(req)?.user.id ?? null;
}

function evaluationEnv(): string {
  return process.env['ENVIRONMENT'] ?? DEFAULT_APP_ENVIRONMENT;
}

function anonymousContext(anonId: string | null): FeatureFlagEvaluationContext {
  return {
    userId: null,
    anonId,
    roles: [],
    attributes: { ...CONFIGURED_ATTRIBUTES },
    env: evaluationEnv()
  };
}

function userContext(
  user: MockUser,
  anonId: string | null
): FeatureFlagEvaluationContext {
  const at = user.email.lastIndexOf('@');
  const emailDomain = at >= 0 ? user.email.slice(at + 1) : undefined;
  const attributes: Record<string, unknown> = {
    ...CONFIGURED_ATTRIBUTES,
    email: user.email
  };

  if (emailDomain) attributes['emailDomain'] = emailDomain;

  // A Date, as the server resolves it: `eq` and `in` must not match it.
  if (user.createdAt) attributes['createdAt'] = new Date(user.createdAt);

  // As the server: only a rule bucketed by device reads `anonId` here.
  return {
    userId: user.id,
    anonId,
    roles: user.roles,
    attributes,
    env: evaluationEnv()
  };
}

// Mirrors FeatureFlagResolverService.evaluateAnonymous / evaluateSignedIn: an
// anonymous caller gets the rollout id only when a public percentage rule
// reads it, a signed-in caller only when a live rule buckets by device.
function resolveAnonId(
  req: Request,
  res: Response,
  signedIn: boolean
): string | null {
  const held = readAnonId(req);

  if (held !== null) return held;

  const state = getState();
  const flags = [...state.featureFlags.values()].map((flag) => ({
    key: flag.key,
    enabled: flag.enabled,
    environments: flag.environments,
    public: flag.public,
    rules: state.featureFlagRules.filter((r) => r.flagId === flag.id)
  }));
  const needed = signedIn
    ? signedInEvaluationNeedsAnonId(flags, evaluationEnv())
    : anonymousEvaluationNeedsAnonId(flags, evaluationEnv());

  if (!needed) return null;

  const issued = randomUUID();

  writeAnonId(res, issued);

  return issued;
}

function evaluateAll(
  ctx: FeatureFlagEvaluationContext,
  publicOnly: boolean
): { flags: Record<string, boolean>; evaluatedAt: string } {
  const result: Record<string, boolean> = {};
  const state = getState();

  for (const flag of state.featureFlags.values()) {
    if (publicOnly && !flag.public) continue;

    const rules: EvaluatorRule[] = state.featureFlagRules
      .filter((r) => r.flagId === flag.id)
      .map((r) => ({
        effect: r.effect,
        payload: r.payload
      }));
    const value = evaluateFeatureFlag(
      { key: flag.key, enabled: flag.enabled, environments: flag.environments },
      rules,
      ctx
    );

    // Mirror server: omit disabled non-public flags from the authenticated
    // response so internal/unfinished feature keys are not enumerable.
    if (!publicOnly && !value && !flag.public) continue;

    result[flag.key] = value;
  }

  return { flags: result, evaluatedAt: nowIso() };
}

// Mirrors FeatureFlagResolverService.isEnabledForUserId: the full evaluation
// with no rollout id; a missing flag is false.
export function isFlagEnabledForUser(user: MockUser, key: string): boolean {
  return evaluateAll(userContext(user, null), false).flags[key] === true;
}

// ── Public router ──────────────────────────────────────────────────────────
const publicRouter = Router();

publicRouter.get('/', (req, res) => {
  const authenticated = optionalAuthentication(req);
  const anonId = resolveAnonId(req, res, authenticated !== null);
  const response = authenticated
    ? evaluateAll(
        userContext(authenticated.user, anonId),
        /* publicOnly */ false
      )
    : evaluateAll(anonymousContext(anonId), true);

  res.json(response);
});

// ── Admin router ───────────────────────────────────────────────────────────
const adminRouter = Router();

adminRouter.get(
  '/cursor',
  permissionGuard('search', 'FeatureFlag'),
  (req, res) => {
    const query = req.query as Record<string, unknown>;
    const errors = listQueryErrors(query, FEATURE_FLAG_LIST_QUERY);

    if (errors.length > 0) {
      sendValidationError(res, 'query', errors);

      return;
    }

    if (rejectInvalidCursor(res, query)) return;

    const page = listPage(
      filterByAbility(
        Array.from(getState().featureFlags.values()),
        (req as AuthenticatedRequest).user,
        { action: 'search', subjectName: 'FeatureFlag' }
      ),
      FEATURE_FLAG_LIST_QUERY,
      query
    );

    res.json({ data: page.data.map(toFeatureFlagResponse), meta: page.meta });
  }
);

// Mirrors GET /admin/feature-flags/attribute-keys. Declared above the /:id
// handler so the literal segment wins, as /cursor is.
adminRouter.get(
  '/attribute-keys',
  permissionGuard('search', 'FeatureFlag'),
  (_req, res) => {
    const body: FeatureFlagAttributeKeysResponse = {
      customKeys: Array.from(KNOWN_CUSTOM_KEYS).toSorted()
    };

    res.json(body);
  }
);

adminRouter.get(
  '/:id',
  permissionGuard('read', 'FeatureFlag'),
  requireUuid('id'),
  (req, res) => {
    const flag = getState().featureFlags.get(
      (req.params['id'] as string) ?? ''
    );

    if (!flag) {
      sendError(
        res,
        ErrorKeys.FEATURE_FLAGS.NOT_FOUND,
        'Feature flag not found'
      );

      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'read',
        subjectName: 'FeatureFlag',
        record: flag
      })
    ) {
      return;
    }

    res.setHeader('ETag', versionEtag(flag.version));
    res.json(toFeatureFlagResponse(flag));
  }
);

// The server refuses in the write transaction, when it inserts the member rows
// of a `user` rule: an id with no user row (a soft deleted user counts).
function refuseUnknownRuleUser(res: Response, rules: ValidatedRule[]): boolean {
  const { users } = getState();
  const unknown = rules.some(
    ({ payload }) =>
      payload.type === 'user' && payload.userIds.some((id) => !users.has(id))
  );

  if (unknown) {
    sendError(
      res,
      ErrorKeys.FEATURE_FLAGS.UNKNOWN_RULE_USER,
      'A user rule names a user that does not exist'
    );
  }

  return unknown;
}

function rulesOf(body: {
  rules?: unknown;
}): ReturnType<typeof parseRules> | null {
  return body.rules === undefined || body.rules === null
    ? null
    : parseRules(body.rules);
}

// Staggered createdAt keeps the request order, as clock_timestamp() does on the server.
function writeRules(
  flagId: string,
  rules: ValidatedRule[],
  updatedAt: string
): void {
  const state = getState();

  state.featureFlagRules = state.featureFlagRules.filter(
    (r) => r.flagId !== flagId
  );
  const start = Date.parse(updatedAt);

  rules.forEach((r, i) => {
    const rule: MockFeatureFlagRule = {
      id: randomUUID(),
      flagId,
      effect: r.effect,
      payload: r.payload,
      createdAt: new Date(start + i).toISOString(),
      updatedAt
    };

    state.featureFlagRules.push(rule);
  });
}

adminRouter.post('/', permissionGuard('create', 'FeatureFlag'), (req, res) => {
  const body = req.body as CreateFlagBody;
  const validation = validateCreate(body);

  if (!validation.ok) {
    sendValidationError(res, 'body', validation.message);

    return;
  }

  const rules = rulesOf(body);

  // The record as the server writes it, defaults included.
  if (
    !assertInstancePermission(req, res, {
      action: 'create',
      subjectName: 'FeatureFlag',
      record: {
        key: validation.data.key,
        description: validation.data.description,
        enabled: validation.data.enabled,
        environments: validation.data.environments,
        public: validation.data.isPublic
      }
    })
  ) {
    return;
  }

  if (findFlagByKey(validation.data.key)) {
    sendError(
      res,
      ErrorKeys.FEATURE_FLAGS.KEY_EXISTS,
      'Feature flag with this key already exists'
    );

    return;
  }

  if (rules && !rules.ok) {
    sendError(res, ErrorKeys.FEATURE_FLAGS.INVALID_RULE, rules.message);

    return;
  }

  if (refuseSettingsWrite(res)) return;

  if (rules && refuseUnknownRuleUser(res, rules.rules)) return;

  const now = nowIso();
  const flag: MockFeatureFlag = {
    id: randomUUID(),
    key: validation.data.key,
    description: validation.data.description,
    enabled: validation.data.enabled,
    environments: validation.data.environments,
    public: validation.data.isPublic,
    version: 1,
    updatedByUserId: actorIdFromReq(req),
    createdAt: now,
    updatedAt: now
  };

  getState().featureFlags.set(flag.id, flag);

  if (rules) writeRules(flag.id, rules.rules, now);

  logAudit('FEATURE_FLAG_CREATE', {
    ...auditActor(req),
    targetId: flag.id,
    targetType: 'FeatureFlag',
    details: {
      key: flag.key,
      flagId: flag.id,
      ...(rules ? { ruleCount: rules.rules.length } : {})
    }
  });
  broadcastFlagsUpdated();
  res.setHeader('ETag', versionEtag(flag.version));
  res.status(201).json(toFeatureFlagResponse(flag));
});

adminRouter.patch(
  '/:id',
  permissionGuard('update', 'FeatureFlag'),
  requireUuid('id'),
  (req, res) => {
    // Order mirrors the server: the global ValidationPipe rejects the body
    // before the handler reads If-Match, and both precede the service lookup.
    const body = req.body as UpdateFlagBody;
    const validation = validateUpdate(body);

    if (!validation.ok) {
      sendValidationError(res, 'body', validation.message);

      return;
    }

    const rules = rulesOf(body);
    const ifMatch = readIfMatch(res, req.header('if-match') ?? undefined);

    if (!ifMatch) return;

    const flag = getState().featureFlags.get(
      (req.params['id'] as string) ?? ''
    );

    if (!flag) {
      sendError(
        res,
        ErrorKeys.FEATURE_FLAGS.NOT_FOUND,
        'Feature flag not found'
      );

      return;
    }

    // The record after the write is checked too, as on the server.
    const after = {
      ...flag,
      ...(validation.patch.description !== undefined
        ? { description: validation.patch.description }
        : {}),
      ...(validation.patch.enabled !== undefined
        ? { enabled: validation.patch.enabled }
        : {}),
      ...(validation.patch.environments !== undefined
        ? { environments: validation.patch.environments }
        : {}),
      ...(validation.patch.isPublic !== undefined
        ? { public: validation.patch.isPublic }
        : {})
    };

    if (
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'FeatureFlag',
        record: flag
      }) ||
      !assertInstancePermission(req, res, {
        action: 'update',
        subjectName: 'FeatureFlag',
        record: after
      })
    ) {
      return;
    }

    if (rules && !rules.ok) {
      sendError(res, ErrorKeys.FEATURE_FLAGS.INVALID_RULE, rules.message);

      return;
    }

    if (!ifMatchHolds(ifMatch, flag.version)) {
      sendError(
        res,
        ErrorKeys.FEATURE_FLAGS.VERSION_CONFLICT,
        'Feature flag was modified by another request — reload and retry'
      );

      return;
    }

    if (refuseSettingsWrite(res)) return;

    if (rules && refuseUnknownRuleUser(res, rules.rules)) return;

    const changed = changedFields(flag, {
      description: validation.patch.description,
      enabled: validation.patch.enabled,
      environments: validation.patch.environments,
      public: validation.patch.isPublic
    });

    if (validation.patch.description !== undefined) {
      flag.description = validation.patch.description;
    }

    if (validation.patch.enabled !== undefined)
      flag.enabled = validation.patch.enabled;

    if (validation.patch.environments !== undefined) {
      flag.environments = validation.patch.environments;
    }

    if (validation.patch.isPublic !== undefined)
      flag.public = validation.patch.isPublic;

    flag.version += 1;
    flag.updatedAt = nowIso();
    flag.updatedByUserId = actorIdFromReq(req);

    if (rules) writeRules(flag.id, rules.rules, flag.updatedAt);

    logAudit('FEATURE_FLAG_UPDATE', {
      ...auditActor(req),
      targetId: flag.id,
      targetType: 'FeatureFlag',
      details: {
        changedFields: changed,
        ...(rules ? { ruleCount: rules.rules.length } : {})
      }
    });
    broadcastFlagsUpdated();
    res.setHeader('ETag', versionEtag(flag.version));
    res.json(toFeatureFlagResponse(flag));
  }
);

adminRouter.delete(
  '/:id',
  permissionGuard('delete', 'FeatureFlag'),
  requireUuid('id'),
  (req, res) => {
    const id = (req.params['id'] as string) ?? '';
    const flag = getState().featureFlags.get(id);

    if (!flag) {
      sendError(
        res,
        ErrorKeys.FEATURE_FLAGS.NOT_FOUND,
        'Feature flag not found'
      );

      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'delete',
        subjectName: 'FeatureFlag',
        record: flag
      })
    ) {
      return;
    }

    if (refuseSettingsWrite(res)) return;

    const state = getState();

    state.featureFlags.delete(id);
    state.featureFlagRules = state.featureFlagRules.filter(
      (r) => r.flagId !== id
    );
    logAudit('FEATURE_FLAG_DELETE', {
      ...auditActor(req),
      targetId: flag.id,
      targetType: 'FeatureFlag',
      details: { key: flag.key }
    });
    broadcastFlagsUpdated();
    res.status(204).end();
  }
);

const PREVIEW_BODY_KEYS = [
  'userId',
  'roles',
  'attributes',
  'env',
  'anonId',
  'rules',
  'enabled',
  'environments'
];

/**
 * Mirrors the context half of `PreviewFlagContextDto` under the global
 * ValidationPipe. class-validator whitelists before it validates and reports
 * the properties in declaration order, so the unknown-property errors lead and
 * the context fields follow in the order the DTO declares them. Every field is
 * `@IsOptional()`, which skips an explicit `null` as well as an omitted key.
 *
 * `userId` takes the body UUID pattern, not the looser one `ParseUUIDPipe`
 * applies to the `:id` route param.
 */
function previewContextErrors(body: Record<string, unknown>): string[] {
  return [
    ...unknownPropertyErrors(body, PREVIEW_BODY_KEYS),
    ...uuidErrors('userId', body['userId'], 'nullable'),
    ...stringArrayErrors('roles', body['roles'], {
      maxItems: FEATURE_FLAG_ROLE_NAMES_MAX_ITEMS,
      maxItemLength: ROLE_NAME_MAX_LENGTH,
      optional: 'nullable'
    }),
    ...previewAttributesErrors(body['attributes']),
    ...oneOfErrors('env', body['env'], {
      values: APP_ENVIRONMENTS,
      optional: 'nullable'
    }),
    ...anonIdErrors(body['anonId'])
  ];
}

/** Mirrors `@IsOptional() @IsObject() @Validate(PreviewAttributesConstraint)`. */
function previewAttributesErrors(value: unknown): string[] {
  const shapeError = findPreviewAttributesError(value);

  return [
    ...(shapeError === null ? [] : [shapeError]),
    ...objectErrors('attributes', value, 'nullable')
  ];
}

/** Mirrors `@IsOptional() @Matches(ANON_ID_PATTERN)` with its own message. */
function anonIdErrors(value: unknown): string[] {
  if (value === undefined || value === null) return [];

  return typeof value === 'string' && ANON_ID_PATTERN.test(value)
    ? []
    : ['anonId must be a UUID'];
}

adminRouter.post(
  '/:id/preview',
  permissionGuard('read', 'FeatureFlag'),
  requireUuid('id'),
  (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // The server resolves the body through the ValidationPipe before the
    // handler runs, so every DTO-level rejection precedes `NOT_FOUND`, and the
    // pipe reports all of them together. Only the rule-payload validator lives
    // in the service, below the lookup.
    const errors = optionalBodyErrors(body, [
      ...previewContextErrors(body),
      ...rulesErrors(body['rules'], 'nullable'),
      ...booleanErrors('enabled', body['enabled'], 'definedOnly'),
      ...environmentErrors(body['environments'])
    ]);

    if (errors.length > 0) {
      sendValidationError(res, 'body', errors);

      return;
    }

    const flag = getState().featureFlags.get(
      (req.params['id'] as string) ?? ''
    );

    if (!flag) {
      sendError(
        res,
        ErrorKeys.FEATURE_FLAGS.NOT_FOUND,
        'Feature flag not found'
      );

      return;
    }

    if (
      !assertInstancePermission(req, res, {
        action: 'read',
        subjectName: 'FeatureFlag',
        record: flag
      })
    ) {
      return;
    }

    const draftRules = rulesOf(body);

    if (draftRules && !draftRules.ok) {
      sendError(res, ErrorKeys.FEATURE_FLAGS.INVALID_RULE, draftRules.message);

      return;
    }

    const draftEnvironments =
      body['environments'] === undefined
        ? undefined
        : normalizedEnvironments(body['environments']);
    // Every field passed the checks above, so the reads below only pick the
    // default for an omitted or explicitly null value.
    const userId = typeof body['userId'] === 'string' ? body['userId'] : null;
    const roles = isStringArray(body['roles']) ? body['roles'] : [];
    const attributes = (body['attributes'] ?? {}) as Record<string, unknown>;
    const env = typeof body['env'] === 'string' ? body['env'] : evaluationEnv();
    const anonId = typeof body['anonId'] === 'string' ? body['anonId'] : null;
    const rules: EvaluatorRule[] = draftRules?.ok
      ? draftRules.rules.map((r) => ({
          effect: r.effect,
          payload: r.payload
        }))
      : getState()
          .featureFlagRules.filter((r) => r.flagId === flag.id)
          .map((r) => ({ effect: r.effect, payload: r.payload }));
    const result = previewFeatureFlag(
      {
        key: flag.key,
        enabled: (body['enabled'] as boolean | undefined) ?? flag.enabled,
        environments: draftEnvironments ?? flag.environments
      },
      rules,
      { userId, anonId, roles, attributes, env }
    );

    res.json(result);
  }
);

export {
  publicRouter as featureFlagsRouter,
  adminRouter as featureFlagsAdminRouter
};
