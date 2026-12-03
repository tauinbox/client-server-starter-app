// End-to-end integration coverage for the feature-flags subsystem.
//
// Wires real FeatureFlagService + FeatureFlagResolverService +
// AttributeRegistryService + FeatureFlagChangedListener against in-memory
// repository stand-ins. Exercises the full happy path (create flag → add
// percentage rule → evaluate per user) plus the load-bearing edge cases:
// optimistic-lock 412, deny-overrides, public vs anonymous filtering, SSE
// broadcast on change, and the @RequireFeature guard's 404-on-disabled
// anti-enumeration response.

import { Test } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpStatus,
  Injectable
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import request from 'supertest';
import type { Server } from 'http';
import { DataSource } from 'typeorm';
import { repositoryToken } from '../src/common/testing/repository-token';
import { dataSourceDouble } from '../src/common/testing/data-source.double';
import { getDataSourceToken } from '@nestjs/typeorm';
import { SETTINGS_DATA_SOURCE } from '../src/data-sources';
import { FeatureFlag } from '../src/modules/feature-flags/entities/feature-flag.entity';
import { FeatureFlagRule } from '../src/modules/feature-flags/entities/feature-flag-rule.entity';
import { FeatureFlagService } from '../src/modules/feature-flags/services/feature-flag.service';
import { FeatureFlagResolverService } from '../src/modules/feature-flags/services/feature-flag-resolver.service';
import { AttributeRegistryService } from '../src/modules/feature-flags/services/attribute-registry.service';
import {
  FeatureFlagChangedListener,
  FLAGS_BROADCAST_COALESCE_MS
} from '../src/modules/feature-flags/listeners/feature-flag-changed.listener';
import { FeatureFlagGuard } from '../src/modules/feature-flags/guards/feature-flag.guard';
import { RequireFeature } from '../src/modules/feature-flags/decorators/require-feature.decorator';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { PermissionService } from '../src/modules/auth/services/permission.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { JwtAuthGuard } from '../src/modules/auth/guards/jwt-auth.guard';
import { FeatureFlagsController } from '../src/modules/feature-flags/controllers/feature-flags.controller';
import { RESPONSE_SERIALIZER } from '../src/modules/core/interceptors/response-serializer.provider';
import { ANON_ID_COOKIE } from '../src/modules/feature-flags/utils/anon-id-cookie';
import cookieParser from 'cookie-parser';
import { percentageBucket } from '@app/shared/utils/feature-flag-evaluator';
import type { JwtAuthRequest } from '../src/modules/auth/types/auth.request';
import type { FeatureFlagRulePayload } from '@app/shared/types';
import type { FeatureFlagRuleDto } from '../src/modules/feature-flags/dtos/feature-flag-rule.dto';
import type { FlagAuditActor } from '../src/modules/feature-flags/services/feature-flag.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { fakeSettingsAuditTrail } from './audit-fakes';
import { createMockConfigService } from '../src/common/testing/config-service.mock';
import { flagAuditActor } from './flag-audit-actor';
import type { IfMatchCondition } from '@app/shared/utils/if-match';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';
import { settingsChangedEvent } from '../src/modules/core/settings-change-log/testing/settings-changed-event';
import { SettingsChangeLogService } from '../src/modules/core/settings-change-log/settings-change-log.service';

/**
 * The apply of the settings change log for the in-memory repositories: a
 * flag write reaches the flag listener after its commit, as the triggers and
 * the apply make it reach it on Postgres.
 */
function settingsChangeLogOfFlags() {
  return {
    provide: SettingsChangeLogService,
    inject: [FeatureFlagChangedListener],
    useFactory: (listener: FeatureFlagChangedListener) => ({
      applyPending: () => listener.handleSettingsChanged(flagsChanged()),
      assertWritesSettings: () => undefined
    })
  };
}

/** A change of the flag rows; the apply managers run only the orphan delete. */
function flagsChanged() {
  const noRows = { query: () => Promise.resolve([]) };

  return settingsChangedEvent(
    { tables: ['feature_flags'] },
    // @ts-expect-error - partial managers: the listener calls only `query`
    { managers: { regional: noRows, settings: noRows } }
  );
}

/** The If-Match condition of one strong version tag. */
const version = (v: number): IfMatchCondition => ({
  any: false,
  versions: [v]
});

// Saves a full rule set through the update path at the current version.
async function setRules(
  service: FeatureFlagService,
  id: string,
  { rules, actor }: { rules: FeatureFlagRuleDto[]; actor: FlagAuditActor }
): Promise<FeatureFlag> {
  const current = await service.findOne(id, SYSTEM_ABILITY);

  return service.update(
    id,
    { rules },
    { ifMatch: version(current.version), ability: SYSTEM_ABILITY, actor }
  );
}

// ── In-memory repository stand-ins ─────────────────────────────────────────

interface Stores {
  flags: Map<string, FeatureFlag>;
  rules: Map<string, FeatureFlagRule>;
}

function createStores(): Stores {
  return { flags: new Map(), rules: new Map() };
}

function nowDate(): Date {
  return new Date();
}

function makeFlagRepoMock(stores: Stores) {
  return {
    find: jest.fn((opts?: { order?: unknown; relations?: string[] }) => {
      const list = Array.from(stores.flags.values()).map((f) => ({
        ...f,
        rules:
          opts?.relations?.includes('rules') === true
            ? Array.from(stores.rules.values()).filter((r) => r.flagId === f.id)
            : []
      }));

      list.sort((a, b) => a.key.localeCompare(b.key));

      return Promise.resolve(list);
    }),
    findOne: jest.fn((opts: { where: { id?: string; key?: string } }) => {
      for (const f of stores.flags.values()) {
        if (opts.where.id !== undefined && f.id === opts.where.id) {
          return Promise.resolve({
            ...f,
            rules: Array.from(stores.rules.values()).filter(
              (r) => r.flagId === f.id
            )
          });
        }

        if (opts.where.key !== undefined && f.key === opts.where.key) {
          return Promise.resolve({ ...f, rules: [] });
        }
      }

      return Promise.resolve(null);
    }),
    create: (data: Partial<FeatureFlag>): FeatureFlag => {
      const f = new FeatureFlag();

      Object.assign(f, data);

      return f;
    },
    save: jest.fn((entity: FeatureFlag) => {
      if (!entity.id) entity.id = `flag-${stores.flags.size + 1}`;

      if (!entity.createdAt) entity.createdAt = nowDate();

      entity.updatedAt = nowDate();
      stores.flags.set(entity.id, entity);

      return Promise.resolve(entity);
    }),
    update: jest.fn(
      (id: string, patch: Partial<FeatureFlag> & { version?: unknown }) => {
        const existing = stores.flags.get(id);

        if (!existing) return Promise.resolve({ affected: 0 });

        const versionExpr = patch.version;
        const versionValue =
          typeof versionExpr === 'function'
            ? existing.version + 1
            : typeof versionExpr === 'number'
              ? versionExpr
              : existing.version;

        Object.assign(existing, patch, {
          version: versionValue,
          updatedAt: nowDate()
        });

        return Promise.resolve({ affected: 1 });
      }
    ),
    remove: jest.fn((entity: FeatureFlag) => {
      stores.flags.delete(entity.id);

      for (const r of Array.from(stores.rules.values())) {
        if (r.flagId === entity.id) stores.rules.delete(r.id);
      }

      return Promise.resolve(entity);
    }),
    createQueryBuilder: () => {
      let pendingPatch: Partial<FeatureFlag> & { version?: unknown } = {};
      let whereId = '';
      let whereExpectedVersion = 0;

      return {
        update() {
          return this;
        },
        set(patch: Partial<FeatureFlag> & { version?: unknown }) {
          pendingPatch = patch;

          return this;
        },
        where(_clause: string, params: { id: string; expected: number }) {
          whereId = params.id;
          whereExpectedVersion = params.expected;

          return this;
        },
        execute(): Promise<{ affected: number }> {
          const existing = stores.flags.get(whereId);

          if (!existing || existing.version !== whereExpectedVersion) {
            return Promise.resolve({ affected: 0 });
          }

          const versionExpr = pendingPatch.version;
          const versionValue =
            typeof versionExpr === 'function'
              ? existing.version + 1
              : typeof versionExpr === 'number'
                ? versionExpr
                : existing.version;
          const next = { ...existing, ...pendingPatch, version: versionValue };

          next.updatedAt = nowDate();
          stores.flags.set(whereId, next);

          return Promise.resolve({ affected: 1 });
        }
      };
    }
  };
}

function makeRuleRepoMock(stores: Stores) {
  return {
    find: jest.fn(
      (opts?: {
        where?: { flagId?: { _type?: string; _value?: unknown } | string };
      }) => {
        const flagId = opts?.where?.flagId;
        const list = Array.from(stores.rules.values()).filter((r) => {
          if (flagId === undefined) return true;

          if (typeof flagId === 'string') return r.flagId === flagId;

          // typeorm In() shape: object with internal markers; for tests treat as union
          const v = flagId as { _value?: unknown };

          if (Array.isArray(v._value)) return v._value.includes(r.flagId);

          return true;
        });

        return Promise.resolve(list);
      }
    ),
    // No member rows: the payload keeps the ids of a user rule, and the read
    // keeps them. The rows are covered in feature-flag-rule-users.e2e-spec.ts.
    manager: { find: () => Promise.resolve([]) }
  };
}

// The stand-in has no rollback: atomicity is covered on real Postgres in
// feature-flag-atomic-rules.e2e-spec.ts.
function makeDataSourceMock(
  stores: Stores,
  flagRepo: ReturnType<typeof makeFlagRepoMock>
): DataSource {
  const em = {
    // The settings log lock, and the member insert of a user rule: every id
    // is a user in this stand-in.
    query: (sql: string, params?: unknown[]): Promise<unknown[]> =>
      Promise.resolve(
        sql.includes('feature_flag_rule_users')
          ? (params?.[1] as string[]).map((id) => ({ user_id: id }))
          : []
      ),
    delete(
      _entity: unknown,
      where: { flagId: string }
    ): Promise<{ affected: number }> {
      let affected = 0;

      for (const r of Array.from(stores.rules.values())) {
        if (r.flagId === where.flagId) {
          stores.rules.delete(r.id);
          affected++;
        }
      }

      return Promise.resolve({ affected });
    },
    create(
      entity: unknown,
      data: Partial<FeatureFlag> & Partial<FeatureFlagRule>
    ): FeatureFlag | FeatureFlagRule {
      if (entity === FeatureFlag) return flagRepo.create(data);

      const r = new FeatureFlagRule();

      Object.assign(r, data);

      return r;
    },
    save(
      entity: unknown,
      record: FeatureFlag | FeatureFlagRule
    ): Promise<FeatureFlag | FeatureFlagRule> {
      if (record instanceof FeatureFlag) return flagRepo.save(record);

      if (!record.id) record.id = `rule-${stores.rules.size + 1}`;

      if (!record.createdAt) record.createdAt = nowDate();

      record.updatedAt = nowDate();
      stores.rules.set(record.id, record);

      return Promise.resolve(record);
    },
    createQueryBuilder: () => flagRepo.createQueryBuilder()
  };
  // The regional and the settings transaction of a flag write share `em`.
  const dataSource = {
    ...dataSourceDouble(em),
    // No member rows of a `user` rule are stored in this stand-in.
    manager: { find: () => Promise.resolve([]) }
  };

  // @ts-expect-error - partial DataSource fake: transactions and query runners only
  return dataSource;
}

function makeCacheMock(): {
  store: Map<string, unknown>;
  manager: { get: jest.Mock; set: jest.Mock; del: jest.Mock };
} {
  const store = new Map<string, unknown>();

  return {
    store,
    manager: {
      get: jest.fn((k: string) => Promise.resolve(store.get(k))),
      set: jest.fn((k: string, v: unknown) => {
        store.set(k, v);

        return Promise.resolve();
      }),
      del: jest.fn((k: string) => {
        store.delete(k);

        return Promise.resolve();
      })
    }
  };
}

describe('Feature flags end-to-end', () => {
  let stores: Stores;
  let flagService: FeatureFlagService;
  let resolver: FeatureFlagResolverService;
  let listener: FeatureFlagChangedListener;
  let notifications: { pushToAll: jest.Mock };
  let cache: ReturnType<typeof makeCacheMock>;

  beforeEach(async () => {
    stores = createStores();
    cache = makeCacheMock();
    notifications = { pushToAll: jest.fn() };

    const flagRepo = makeFlagRepoMock(stores);
    const ruleRepo = makeRuleRepoMock(stores);
    const dataSource = makeDataSourceMock(stores, flagRepo);

    const moduleRef = await Test.createTestingModule({
      providers: [
        FeatureFlagService,
        FeatureFlagResolverService,
        AttributeRegistryService,
        FeatureFlagChangedListener,
        settingsChangeLogOfFlags(),
        { provide: repositoryToken(FeatureFlag), useValue: flagRepo },
        { provide: repositoryToken(FeatureFlagRule), useValue: ruleRepo },
        { provide: DataSource, useValue: dataSource },
        {
          provide: getDataSourceToken(SETTINGS_DATA_SOURCE),
          useValue: dataSource
        },
        { provide: CACHE_MANAGER, useValue: cache.manager },
        { provide: NotificationsService, useValue: notifications },
        {
          provide: ConfigService,
          useValue: createMockConfigService({ ENVIRONMENT: 'production' })
        },
        {
          provide: PermissionService,
          useValue: { getRoleNamesForUser: jest.fn().mockResolvedValue([]) }
        },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue(null) }
        },
        {
          provide: MetricsService,
          useValue: { recordCacheAccess: jest.fn() }
        },
        AccessRefusalService,
        {
          provide: AuditService,
          useValue: {
            log: jest.fn().mockResolvedValue(undefined),
            ...fakeSettingsAuditTrail()
          }
        }
      ]
    }).compile();

    flagService = moduleRef.get(FeatureFlagService);
    resolver = moduleRef.get(FeatureFlagResolverService);
    listener = moduleRef.get(FeatureFlagChangedListener);
  });

  it('happy path: admin creates flag, adds 10% rule, bucketed user sees true after bump to 100%', async () => {
    const flag = await flagService.create(
      { key: 'beta-export', enabled: true, public: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    const user = {
      userId: 'user-7',
      email: 'u7@example.com',
      createdAt: null,
      roles: []
    };
    const fakeReq = {} as Parameters<typeof resolver.evaluateForUser>[1];

    // No rules → enabled flag returns true for any user.
    const evaluated = await resolver.evaluateForUser(user, fakeReq);

    expect(evaluated.flags['beta-export']).toBe(true);

    // Add 10% include rule. Pick a userId that lands ABOVE the 10 bucket.
    const aboveBucketId = (() => {
      for (let i = 0; i < 200; i++) {
        if (percentageBucket(`u-${i}`, 'beta-export') >= 10) return `u-${i}`;
      }

      throw new Error('expected at least one id above bucket 10');
    })();
    const belowBucketId = (() => {
      for (let i = 0; i < 200; i++) {
        if (percentageBucket(`u-${i}`, 'beta-export') < 10) return `u-${i}`;
      }

      throw new Error('expected at least one id below bucket 10');
    })();

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'percentage', percent: 10 }
        }
      ],
      actor: flagAuditActor('actor-1')
    });
    await resolver.invalidateAll();

    const insider = await resolver.evaluateForUser(
      { ...user, userId: belowBucketId },
      fakeReq
    );

    expect(insider.flags['beta-export']).toBe(true);

    const outsider = await resolver.evaluateForUser(
      { ...user, userId: aboveBucketId },
      fakeReq
    );

    // Non-public flag that resolves false for this user is omitted (absent ⇒ off).
    expect('beta-export' in outsider.flags).toBe(false);

    // Bump to 100% — everyone gets true.
    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'percentage', percent: 100 }
        }
      ],
      actor: flagAuditActor('actor-1')
    });
    await resolver.invalidateAll();

    const all = await resolver.evaluateForUser(
      { ...user, userId: aboveBucketId },
      fakeReq
    );

    expect(all.flags['beta-export']).toBe(true);
  });

  it('deny-overrides: exclude rule beats include rule for the same user', async () => {
    const flag = await flagService.create(
      { key: 'risky-feature', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'role', roleNames: ['beta'] }
        },
        {
          effect: 'exclude',
          payload: { type: 'role', roleNames: ['banned'] }
        }
      ],
      actor: flagAuditActor('actor-1')
    });
    await resolver.invalidateAll();

    const beta = await resolver.evaluateForUser(
      { userId: 'u-1', email: null, createdAt: null, roles: ['beta'] },
      {} as Parameters<typeof resolver.evaluateForUser>[1]
    );

    expect(beta.flags['risky-feature']).toBe(true);

    const banned = await resolver.evaluateForUser(
      {
        userId: 'u-2',
        email: null,
        createdAt: null,
        roles: ['beta', 'banned']
      },
      {} as Parameters<typeof resolver.evaluateForUser>[1]
    );

    // Excluded user resolves false on a non-public flag → key omitted (absent ⇒ off).
    expect('risky-feature' in banned.flags).toBe(false);
  });

  it('PATCH /:id rejects a stale version with HTTP 412', async () => {
    const flag = await flagService.create(
      { key: 'v-lock', enabled: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    expect(flag.version).toBe(1);

    // Concurrent edit from another caller — bumps version to 2.
    const next = await flagService.update(
      flag.id,
      { enabled: true },
      {
        ifMatch: version(1),
        ability: SYSTEM_ABILITY,
        actor: flagAuditActor('actor-2')
      }
    );

    expect(next.version).toBe(2);

    // A stale PATCH at v1 answers 412 (RFC 9110 13.1.1).
    await expect(
      flagService.update(
        flag.id,
        { enabled: false },
        {
          ifMatch: version(1),
          ability: SYSTEM_ABILITY,
          actor: flagAuditActor('actor-3')
        }
      )
    ).rejects.toMatchObject({ status: 412 });
  });

  it('a flag change invalidates cache and broadcasts SSE', async () => {
    // Prime cache.
    await resolver.evaluateForUser(
      { userId: 'u-1', email: null, createdAt: null, roles: [] },
      {} as Parameters<typeof resolver.evaluateForUser>[1]
    );
    const flagsKey = (): string =>
      `featureflags:all:v${String(cache.store.get('featureflags:version'))}`;

    expect(cache.store.has(flagsKey())).toBe(true);

    await listener.handleSettingsChanged(flagsChanged());

    expect(cache.store.has(flagsKey())).toBe(false);
    // The broadcast is coalesced: nothing is pushed until the window elapses.
    expect(notifications.pushToAll).not.toHaveBeenCalled();
    await new Promise((resolve) =>
      setTimeout(resolve, FLAGS_BROADCAST_COALESCE_MS + 100)
    );
    expect(notifications.pushToAll).toHaveBeenCalledTimes(1);
    expect(notifications.pushToAll).toHaveBeenCalledWith({
      type: 'feature_flags_updated'
    });
  });

  it('preview() returns included-by-rule with matchedRule index for a synthetic role context', async () => {
    const flag = await flagService.create(
      { key: 'beta-preview', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'percentage', percent: 0 }
        },
        {
          effect: 'include',
          payload: { type: 'role', roleNames: ['beta-tester'] }
        }
      ],
      actor: flagAuditActor('actor-1')
    });

    const result = flagService.preview(
      await flagService.findOne(flag.id, SYSTEM_ABILITY),
      {
        roles: ['beta-tester']
      }
    );

    expect(result).toEqual({
      result: true,
      reason: 'included-by-rule',
      matchedRule: { index: 1, type: 'role', effect: 'include' }
    });
  });

  it('preview() returns excluded when an exclude rule fires before any include', async () => {
    const flag = await flagService.create(
      { key: 'gated-preview', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'role', roleNames: ['beta'] }
        },
        {
          effect: 'exclude',
          payload: { type: 'role', roleNames: ['banned'] }
        }
      ],
      actor: flagAuditActor('actor-1')
    });

    const result = flagService.preview(
      await flagService.findOne(flag.id, SYSTEM_ABILITY),
      {
        roles: ['beta', 'banned']
      }
    );

    expect(result.result).toBe(false);
    expect(result.reason).toBe('excluded');
    expect(result.matchedRule).toEqual({
      index: 1,
      type: 'role',
      effect: 'exclude'
    });
  });

  it('preview() reports not-included when no include rule matched', async () => {
    const flag = await flagService.create(
      { key: 'unmatched-preview', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'role', roleNames: ['beta'] }
        }
      ],
      actor: flagAuditActor('actor-1')
    });

    const result = flagService.preview(
      await flagService.findOne(flag.id, SYSTEM_ABILITY),
      {
        roles: ['plain']
      }
    );

    expect(result).toEqual({
      result: false,
      reason: 'not-included',
      matchedRule: null
    });
  });

  it('rejects a createdAt rule with an operator that can never match', async () => {
    const flag = await flagService.create(
      { key: 'created-eq', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await expect(
      setRules(flagService, flag.id, {
        rules: [
          {
            effect: 'include',
            payload: {
              type: 'attribute',
              field: 'createdAt',
              op: 'eq',
              value: '2026-01-01T00:00:00.000Z'
            }
          }
        ],
        actor: flagAuditActor('actor-1')
      })
    ).rejects.toMatchObject({
      status: 422,
      message: 'attribute rule with field=createdAt does not support op=eq'
    });
  });

  it.each<[string, FeatureFlagRulePayload, string]>([
    [
      'a fractional percent',
      { type: 'percentage', percent: 0.5 },
      'percentage rule requires percent: an integer in [0, 100]'
    ],
    [
      'a non-UUID user id',
      { type: 'user', userIds: ['not-a-uuid', ''] },
      'user rule requires userIds: an array of up to 100 UUIDs'
    ],
    [
      'a role name over the cap',
      { type: 'role', roleNames: ['x'.repeat(20000)] },
      'role rule requires roleNames: an array of up to 32 names of 1-100 characters'
    ]
  ])('rejects a rule with %s', async (_label, payload, message) => {
    const flag = await flagService.create(
      { key: `bad-payload-${payload.type}`, enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await expect(
      setRules(flagService, flag.id, {
        rules: [{ effect: 'include', payload }],
        actor: flagAuditActor('actor-1')
      })
    ).rejects.toMatchObject({ status: 422, message });
    await expect(
      flagService.findOne(flag.id, SYSTEM_ABILITY)
    ).resolves.toMatchObject({
      rules: []
    });
  });

  it('a createdAt after rule matches in the preview and in the real evaluation', async () => {
    const createdAt = new Date('2026-03-01T12:00:00.000Z');
    const dayBefore = new Date(createdAt.getTime() - 24 * 60 * 60 * 1000);
    const flag = await flagService.create(
      { key: 'new-accounts', enabled: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [
        {
          effect: 'include',
          payload: {
            type: 'attribute',
            field: 'createdAt',
            op: 'after',
            value: dayBefore.toISOString()
          }
        }
      ],
      actor: flagAuditActor('actor-1')
    });
    await resolver.invalidateAll();

    const preview = flagService.preview(
      await flagService.findOne(flag.id, SYSTEM_ABILITY),
      {
        attributes: { createdAt: createdAt.toISOString() }
      }
    );

    expect(preview.result).toBe(true);

    const evaluated = await resolver.evaluateForUser(
      { userId: 'u-new', email: null, createdAt, roles: [] },
      {} as Parameters<typeof resolver.evaluateForUser>[1]
    );

    expect(evaluated.flags['new-accounts']).toBe(true);
  });

  it('preview() reports disabled when the flag itself is off', async () => {
    const flag = await flagService.create(
      { key: 'off-preview', enabled: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );
    const result = flagService.preview(
      await flagService.findOne(flag.id, SYSTEM_ABILITY),
      {
        roles: ['anyone']
      }
    );

    expect(result).toEqual({
      result: false,
      reason: 'disabled',
      matchedRule: null
    });
  });

  it('authenticated evaluation omits disabled non-public flag keys', async () => {
    await flagService.create(
      { key: 'unreleased-internal', enabled: false, public: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );
    await flagService.create(
      { key: 'shipped-internal', enabled: true, public: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    const evaluated = await resolver.evaluateForUser(
      { userId: 'user-1', email: 'u1@example.com', createdAt: null, roles: [] },
      {} as Parameters<typeof resolver.evaluateForUser>[1]
    );

    // A disabled non-public flag must not leak its key to a non-admin caller.
    expect('unreleased-internal' in evaluated.flags).toBe(false);
    expect(evaluated.flags['shipped-internal']).toBe(true);
  });

  it('anonymous evaluation filters to public flags only', async () => {
    await flagService.create(
      { key: 'public-banner', enabled: true, public: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );
    await flagService.create(
      { key: 'private-tool', enabled: true, public: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    const { result: anon } = await resolver.evaluateAnonymous(
      'anon-cookie-1',
      {} as Parameters<typeof resolver.evaluateAnonymous>[1]
    );

    expect(anon.flags['public-banner']).toBe(true);
    expect('private-tool' in anon.flags).toBe(false);
  });
});

// ── @RequireFeature guard HTTP integration ─────────────────────────────────

@Controller('test-feature')
class TestFeatureController {
  @Get('beta')
  @RequireFeature('beta')
  getBeta(): { ok: boolean } {
    return { ok: true };
  }
}

@Injectable()
class PassThroughJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<JwtAuthRequest>();

    req.user = {
      userId: 'caller-1',
      email: 'caller@example.com',
      sessionId: 'session-1'
    };

    return true;
  }
}

describe('@RequireFeature guard', () => {
  let app: INestApplication;
  let server: Server;
  let resolverIsEnabled: jest.Mock;

  beforeEach(async () => {
    resolverIsEnabled = jest.fn();
    const moduleRef = await Test.createTestingModule({
      controllers: [TestFeatureController],
      providers: [
        Reflector,
        FeatureFlagGuard,
        { provide: APP_GUARD, useClass: PassThroughJwtGuard },
        {
          provide: FeatureFlagResolverService,
          useValue: {
            buildResolverUser: jest.fn().mockResolvedValue({
              userId: 'caller',
              email: 'caller@example.com',
              createdAt: new Date(),
              roles: []
            }),
            isEnabledForUser: resolverIsEnabled
          }
        }
      ]
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns 200 when the flag is enabled for the caller', async () => {
    resolverIsEnabled.mockResolvedValue(true);
    await request(server)
      .get('/test-feature/beta')
      .expect(HttpStatus.OK)
      .expect({ ok: true });
  });

  it('returns 404 (anti-enumeration) when the flag is disabled', async () => {
    resolverIsEnabled.mockResolvedValue(false);
    await request(server)
      .get('/test-feature/beta')
      .expect(HttpStatus.NOT_FOUND);
  });
});

// -- Anonymous rollout id over the wire -------------------------------------

// The id is a one-year identifier, so it is issued only when an anonymous
// evaluation reads it, and only a value the server could have issued is used.
describe('GET /feature-flags anonymous rollout id', () => {
  const HOST_ANON_ID_COOKIE = `__Host-${ANON_ID_COOKIE}`;
  const VALID_ANON_ID = '3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f';
  const SIGNED_IN_HEADER = 'x-test-user-id';
  const USER_ID = 'user-1';

  let app: INestApplication;
  let server: Server;
  let flagService: FeatureFlagService;
  let resolver: FeatureFlagResolverService;

  beforeEach(async () => {
    const stores = createStores();
    const flagRepo = makeFlagRepoMock(stores);
    const flagSource = makeDataSourceMock(stores, flagRepo);
    const moduleRef = await Test.createTestingModule({
      controllers: [FeatureFlagsController, TestFeatureController],
      providers: [
        RESPONSE_SERIALIZER,
        FeatureFlagService,
        FeatureFlagResolverService,
        AttributeRegistryService,
        FeatureFlagGuard,
        {
          provide: SettingsChangeLogService,
          useValue: {
            applyPending: jest.fn().mockResolvedValue(undefined),
            assertWritesSettings: jest.fn()
          }
        },
        { provide: repositoryToken(FeatureFlag), useValue: flagRepo },
        {
          provide: repositoryToken(FeatureFlagRule),
          useValue: makeRuleRepoMock(stores)
        },
        { provide: DataSource, useValue: flagSource },
        {
          provide: getDataSourceToken(SETTINGS_DATA_SOURCE),
          useValue: flagSource
        },
        { provide: CACHE_MANAGER, useValue: makeCacheMock().manager },
        {
          provide: ConfigService,
          useValue: createMockConfigService({ ENVIRONMENT: 'production' })
        },
        {
          provide: PermissionService,
          useValue: { getRoleNamesForUser: jest.fn().mockResolvedValue([]) }
        },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue(null) }
        },
        {
          provide: MetricsService,
          useValue: { recordCacheAccess: jest.fn() }
        },
        AccessRefusalService,
        {
          provide: AuditService,
          useValue: {
            log: jest.fn().mockResolvedValue(undefined),
            ...fakeSettingsAuditTrail()
          }
        }
      ]
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    // Stands in for the JWT guard: a request that names a user is signed in.
    app.use((req: JwtAuthRequest, _res: unknown, next: () => void) => {
      const userId = req.headers[SIGNED_IN_HEADER];

      if (typeof userId === 'string') {
        req.user = {
          userId,
          email: 'u@example.com',
          sessionId: 's'
        };
      }

      next();
    });
    await app.init();
    server = app.getHttpServer() as Server;
    flagService = moduleRef.get(FeatureFlagService);
    resolver = moduleRef.get(FeatureFlagResolverService);
  });

  afterEach(async () => {
    await app.close();
  });

  function anonIdCookieOf(res: request.Response): string | undefined {
    return ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith(`${HOST_ANON_ID_COOKIE}=`));
  }

  async function addPublicPercentageFlag(): Promise<void> {
    await addPercentageFlag('public-rollout', true, {
      type: 'percentage',
      percent: 100
    });
  }

  async function addPercentageFlag(
    key: string,
    isPublic: boolean,
    payload: FeatureFlagRulePayload
  ): Promise<void> {
    const flag = await flagService.create(
      { key, enabled: true, public: isPublic },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, flag.id, {
      rules: [{ effect: 'include', payload }],
      actor: flagAuditActor('actor-1')
    });
    await resolver.invalidateAll();
  }

  function flagsOf(res: request.Response): Record<string, boolean> {
    return (res.body as { flags: Record<string, boolean> }).flags;
  }

  // A UUID on the chosen side of a 50 % split for `flagKey`.
  function anonIdWhere(flagKey: string, inside: boolean): string {
    for (let i = 0; ; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

      if (percentageBucket(id, flagKey) < 50 === inside) return id;
    }
  }

  it('issues no cookie while no public flag has a percentage rule', async () => {
    await flagService.create(
      { key: 'public-banner', enabled: true, public: true },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );
    const hidden = await flagService.create(
      { key: 'private-rollout', enabled: true, public: false },
      SYSTEM_ABILITY,
      flagAuditActor('actor-1')
    );

    await setRules(flagService, hidden.id, {
      rules: [
        {
          effect: 'include',
          payload: { type: 'percentage', percent: 50 }
        }
      ],
      actor: flagAuditActor('actor-1')
    });

    const res = await request(server).get('/feature-flags').expect(200);

    expect(res.headers['set-cookie']).toBeUndefined();
    expect(res.body).toEqual(
      expect.objectContaining({ flags: { 'public-banner': true } })
    );
  });

  it('issues a prefixed httpOnly UUID cookie once a public percentage flag exists', async () => {
    await addPublicPercentageFlag();

    const res = await request(server).get('/feature-flags').expect(200);

    const cookie = anonIdCookieOf(res);

    expect(cookie).toMatch(
      new RegExp(
        `^${HOST_ANON_ID_COOKIE}=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12};`
      )
    );
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    // percent 100: true only if the evaluation used the id it just issued.
    expect((res.body as { flags: Record<string, boolean> }).flags).toEqual({
      'public-rollout': true
    });
  });

  it('keeps a valid cookie without re-issuing it', async () => {
    await addPublicPercentageFlag();

    const res = await request(server)
      .get('/feature-flags')
      .set('Cookie', `${HOST_ANON_ID_COOKIE}=${VALID_ANON_ID}`)
      .expect(200);

    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('replaces a cookie that is not a UUID when an id is needed', async () => {
    await addPublicPercentageFlag();

    const res = await request(server)
      .get('/feature-flags')
      .set('Cookie', `${HOST_ANON_ID_COOKIE}=${'x'.repeat(3000)}`)
      .expect(200);

    const cookie = anonIdCookieOf(res);

    expect(cookie).toBeDefined();
    expect(cookie).not.toContain('xxx');
  });

  it('ignores a cookie that is not a UUID when no id is needed', async () => {
    const res = await request(server)
      .get('/feature-flags')
      .set('Cookie', `${HOST_ANON_ID_COOKIE}=x`)
      .expect(200);

    expect(res.headers['set-cookie']).toBeUndefined();
  });

  describe('rule bucketed by device', () => {
    const device = (percent: number): FeatureFlagRulePayload => ({
      type: 'percentage',
      percent,
      bucketBy: 'device'
    });

    it('keeps the guest bucket after sign-in with the same cookie', async () => {
      await addPercentageFlag('device-rollout', true, device(50));
      // The cookie sits on the other side of the split from the user id, so a
      // user-keyed bucket would flip the result at sign-in.
      const userIsIn = percentageBucket(USER_ID, 'device-rollout') < 50;
      const cookie = `${HOST_ANON_ID_COOKIE}=${anonIdWhere('device-rollout', !userIsIn)}`;

      const guest = await request(server)
        .get('/feature-flags')
        .set('Cookie', cookie)
        .expect(200);
      const signedIn = await request(server)
        .get('/feature-flags')
        .set('Cookie', cookie)
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(200);

      expect(flagsOf(guest)['device-rollout']).toBe(!userIsIn);
      expect(flagsOf(signedIn)['device-rollout']).toBe(!userIsIn);
      expect(signedIn.headers['set-cookie']).toBeUndefined();
    });

    it('issues the cookie to a signed-in caller for a flag that is not public', async () => {
      await addPercentageFlag('device-private', false, device(100));

      const res = await request(server)
        .get('/feature-flags')
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(200);

      expect(anonIdCookieOf(res)).toMatch(
        new RegExp(`^${HOST_ANON_ID_COOKIE}=[0-9a-f-]{36};`)
      );
      expect(flagsOf(res)['device-private']).toBe(true);
    });

    it('issues no cookie to a signed-in caller while every rule keys on the user', async () => {
      await addPublicPercentageFlag();

      const res = await request(server)
        .get('/feature-flags')
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(200);

      expect(res.headers['set-cookie']).toBeUndefined();
    });

    it('does not share one cached map between two devices of one user', async () => {
      await addPercentageFlag('device-private', false, device(50));

      const inside = await request(server)
        .get('/feature-flags')
        .set(
          'Cookie',
          `${HOST_ANON_ID_COOKIE}=${anonIdWhere('device-private', true)}`
        )
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(200);
      const outside = await request(server)
        .get('/feature-flags')
        .set(
          'Cookie',
          `${HOST_ANON_ID_COOKIE}=${anonIdWhere('device-private', false)}`
        )
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(200);

      expect(flagsOf(inside)['device-private']).toBe(true);
      // A disabled private flag is omitted from the signed-in response.
      expect(flagsOf(outside)['device-private']).toBeUndefined();
    });

    // Control for the case below: the same route and wiring opens for a rule
    // keyed on the user.
    it('opens a @RequireFeature route for a 100 % user rule', async () => {
      await addPercentageFlag('beta', false, {
        type: 'percentage',
        percent: 100
      });

      await request(server)
        .get('/test-feature/beta')
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(HttpStatus.OK);
    });

    it('never opens a @RequireFeature route', async () => {
      await addPercentageFlag('beta', false, device(100));

      await request(server)
        .get('/test-feature/beta')
        .set('Cookie', `${HOST_ANON_ID_COOKIE}=${VALID_ANON_ID}`)
        .set(SIGNED_IN_HEADER, USER_ID)
        .expect(HttpStatus.NOT_FOUND);
    });
  });
});
