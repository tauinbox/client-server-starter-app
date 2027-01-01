// Real AuthService + RefreshTokenService + SessionLimitService +
// EntitlementService over in-memory repositories, so plan row -> resolver ->
// cache -> limit -> oldest-first pruning runs as one chain. A unit test at
// either end cannot see whether the plan limit actually reaches the prune.

import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { DataSource, Repository } from 'typeorm';
import { repositoryToken } from '../src/common/testing/repository-token';
import { MAX_CONCURRENT_SESSIONS } from '@app/shared/constants';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { OAuthAccountService } from '../src/modules/auth/services/oauth-account.service';
import { RegionRegistryService } from '../src/modules/core/region-registry/region-registry.service';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service';
import { GeoIpService } from '../src/modules/auth/services/geo-ip.service';
import { SessionIssuerService } from '../src/modules/auth/services/session-issuer.service';
import { SessionLimitService } from '../src/modules/auth/services/session-limit.service';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { Customer } from '../src/modules/billing/entities/customer.entity';
import { CustomerGrant } from '../src/modules/billing/entities/customer-grant.entity';
import { CreditBalance } from '../src/modules/billing/entities/credit-balance.entity';
import { Plan } from '../src/modules/billing/entities/plan.entity';
import { Subscription } from '../src/modules/billing/entities/subscription.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { TokenGeneratorService } from '../src/modules/auth/services/token-generator.service';
import { PurposeTokenService } from '../src/modules/auth/services/purpose-token.service';
import { MailService } from '../src/modules/mail/mail.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { BreachedPasswordService } from '../src/modules/auth/breached-password/breached-password.service';
import { User } from '../src/modules/users/entities/user.entity';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';

const USER_ID = 'user-1';

/**
 * Implements the filtered count and the oldest-first bounded delete for real —
 * stubbing either one out would leave the suite unable to observe the bug it
 * exists to catch.
 */
function makeRefreshTokenRepoMock(store: Map<string, RefreshToken>): {
  repo: Repository<RefreshToken>;
  excessSeen: number[];
} {
  let idSeq = 0;
  let clock = 0;
  const excessSeen: number[] = [];

  function activeTokensOf(userId: string): RefreshToken[] {
    return [...store.values()]
      .filter((t) => t.userId === userId && !t.revoked)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  const manager = {
    transaction: (operation: (m: unknown) => Promise<unknown>) =>
      operation(manager),
    // The lock of the user row.
    find: () => Promise.resolve([]),
    save: jest.fn((_entity: typeof RefreshToken, row: RefreshToken) => {
      const entity = Object.assign(new RefreshToken(), row);

      if (!entity.id) entity.id = `rt-${++idSeq}`;

      // Monotonic created_at: a same-millisecond tie would make oldest-first
      // ordering arbitrary and the eviction assertions meaningless.
      if (!entity.createdAt) entity.createdAt = new Date(++clock);

      if (entity.revoked === undefined) entity.revoked = false;

      store.set(entity.id, entity);

      return Promise.resolve(entity);
    }),
    count: jest.fn(
      (_entity: typeof RefreshToken, opts: { where: { userId: string } }) =>
        Promise.resolve(activeTokensOf(opts.where.userId).length)
    ),
    createQueryBuilder: jest.fn(() => ({
      delete: () => ({
        from: () => ({
          where: (
            _sql: string,
            params: { userId: string; excess: number }
          ) => ({
            execute: () => {
              excessSeen.push(params.excess);
              const doomed = activeTokensOf(params.userId).slice(
                0,
                params.excess
              );

              for (const token of doomed) store.delete(token.id);

              return Promise.resolve({ affected: doomed.length });
            }
          })
        })
      })
    }))
  };

  // @ts-expect-error - partial RefreshToken repository fake: only used methods
  return { repo: { manager }, excessSeen };
}

describe('Plan-driven concurrent-session allowance (e2e)', () => {
  // @ts-expect-error - partial User fixture: only the fields login reads
  const userRecord: User = {
    id: USER_ID,
    email: 'alice@example.com',
    name: 'Alice Doe',
    isActive: true,
    isEmailVerified: true,
    roles: [
      {
        id: 'role-1',
        name: 'user',
        description: null,
        isSystem: true,
        isSuper: false,
        rolePermissions: [],
        createdAt: new Date(),
        updatedAt: new Date()
      }
    ]
  };

  let auth: AuthService;
  let entitlements: EntitlementService;
  let tokens: Map<string, RefreshToken>;
  let excessSeen: number[];
  let customers: { findOne: jest.Mock };
  let subscriptions: { findOne: jest.Mock };
  let plans: { findOne: jest.Mock };

  function activeTokenCount(): number {
    return [...tokens.values()].filter(
      (t) => t.userId === USER_ID && !t.revoked
    ).length;
  }

  function onPlan(key: string, limits: Plan['limits']): void {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: USER_ID });
    subscriptions.findOne.mockResolvedValue({
      id: 'sub-1',
      customerId: 'cust-1',
      planKey: key,
      status: 'active'
    });
    plans.findOne.mockResolvedValue({ key, entitlements: [], limits });
  }

  async function signIn(times: number): Promise<void> {
    for (let i = 0; i < times; i++)
      await auth.login(userRecord, { userAgent: null, ipAddress: null });
  }

  beforeEach(async () => {
    tokens = new Map();
    const rt = makeRefreshTokenRepoMock(tokens);

    excessSeen = rt.excessSeen;

    // No customer row by default — the Free-tier path, which must fall back.
    customers = { findOne: jest.fn().mockResolvedValue(null) };
    subscriptions = { findOne: jest.fn().mockResolvedValue(null) };
    plans = { findOne: jest.fn().mockResolvedValue(null) };

    const cacheStore = new Map<string, unknown>();
    const cache = {
      get: jest.fn((k: string) => Promise.resolve(cacheStore.get(k))),
      set: jest.fn((k: string, v: unknown) => {
        cacheStore.set(k, v);

        return Promise.resolve();
      }),
      del: jest.fn((k: string) => {
        cacheStore.delete(k);

        return Promise.resolve();
      })
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: BreachedPasswordService,
          useValue: { assertNotBreached: jest.fn() }
        },
        AuthService,
        PurposeTokenService,
        // No suite here resets a password, so no provider row is removed.
        { provide: OAuthAccountService, useValue: {} },
        // No suite here registers an account.
        { provide: RegionRegistryService, useValue: {} },
        {
          // These suites never present a second factor. The mock answers the two
          // members AuthService and AuthController read, so the branch is simply
          // never taken.
          provide: MfaService,
          useValue: {
            isValidStepUpCode: jest
              .fn()
              .mockResolvedValue({ kind: 'not_offered' }),
            issuePendingToken: jest
              .fn()
              .mockReturnValue({ mfaToken: 'mfa', expiresIn: 300 })
          }
        },
        RefreshTokenService,
        GeoIpService,
        SessionIssuerService,
        SessionLimitService,
        EntitlementService,
        { provide: repositoryToken(RefreshToken), useValue: rt.repo },
        { provide: repositoryToken(Customer), useValue: customers },
        { provide: repositoryToken(Subscription), useValue: subscriptions },
        {
          provide: repositoryToken(Plan),
          useValue: plans
        },
        {
          provide: repositoryToken(CustomerGrant),
          useValue: { find: jest.fn().mockResolvedValue([]) }
        },
        {
          provide: repositoryToken(CreditBalance),
          useValue: { findOne: jest.fn().mockResolvedValue(null) }
        },
        { provide: CACHE_MANAGER, useValue: cache },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
            getOrThrow: jest.fn((key: string) => {
              if (key === 'JWT_REFRESH_EXPIRATION') return '604800';

              throw new Error(`unexpected config key ${key}`);
            })
          }
        },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue(userRecord) }
        },
        { provide: RoleService, useValue: {} },
        {
          provide: JwtService,
          useValue: { sign: jest.fn(), verify: jest.fn() }
        },
        {
          provide: TokenGeneratorService,
          useValue: {
            generateTokens: jest.fn(() => ({
              access_token: `access-${Math.random()}`,
              refresh_token: `refresh-${Math.random()}`,
              expires_in: 3600
            }))
          }
        },
        { provide: MailService, useValue: {} },
        {
          provide: AuditService,
          useValue: { log: jest.fn(), logFireAndForget: jest.fn() }
        },
        {
          provide: MetricsService,
          useValue: {
            recordAuthEvent: jest.fn(),
            recordCacheAccess: jest.fn()
          }
        },
        AccessRefusalService
      ]
    }).compile();

    auth = moduleRef.get(AuthService);
    entitlements = moduleRef.get(EntitlementService);
  });

  it('caps a plan without a sessions limit at the built-in constant', async () => {
    await signIn(MAX_CONCURRENT_SESSIONS + 3);

    expect(activeTokenCount()).toBe(MAX_CONCURRENT_SESSIONS);
  });

  it('raises the cap to the plan limit for a paying user', async () => {
    onPlan('pro', { sessions: 10 });

    await signIn(12);

    expect(activeTokenCount()).toBe(10);
  });

  it('never rejects a sign-in past the allowance - it evicts the oldest device', async () => {
    onPlan('pro', { sessions: 10 });
    await signIn(10);
    const [oldest] = [...tokens.values()].toSorted(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
    );

    const result = await auth.login(userRecord, {
      userAgent: null,
      ipAddress: null
    });

    expect(typeof result.tokens.refresh_token).toBe('string');
    expect(activeTokenCount()).toBe(10);
    expect(tokens.has(oldest.id)).toBe(false);
    // Exactly one row per over-limit sign-in, never a bulk purge.
    expect(excessSeen.every((n) => n === 1)).toBe(true);
  });

  it('a downgrade trims at the next sign-in, not at plan-change time', async () => {
    onPlan('business', { sessions: 25 });
    await signIn(12);
    expect(activeTokenCount()).toBe(12);

    onPlan('pro', { sessions: 10 });
    await entitlements.invalidateUser(USER_ID);

    // Deferring the trim to the user's own next sign-in is what keeps a
    // catalog edit from logging an entire tier out at once.
    expect(activeTokenCount()).toBe(12);

    await signIn(1);
    expect(activeTokenCount()).toBe(10);
  });

  it('keeps login working when entitlement resolution fails outright', async () => {
    customers.findOne.mockRejectedValue(new Error('billing database is down'));

    // A billing outage must never become a login outage.
    const result = await auth.login(userRecord, {
      userAgent: null,
      ipAddress: null
    });

    expect(typeof result.tokens.access_token).toBe('string');

    await signIn(MAX_CONCURRENT_SESSIONS + 2);
    expect(activeTokenCount()).toBe(MAX_CONCURRENT_SESSIONS);
  });
});
