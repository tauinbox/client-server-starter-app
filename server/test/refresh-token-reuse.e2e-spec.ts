// Integration regression for OAuth 2.0 BCP refresh-token reuse detection.
//
// Wires real AuthService + RefreshTokenService against an in-memory Repository
// stand-in so the full login → rotate → reuse flow runs end-to-end (token
// hashing, transactional revoke + rotate, full session purge on reuse).

import { expect } from '@jest/globals';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { HttpException, HttpStatus } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { repositoryToken } from '../src/common/testing/repository-token';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { OAuthAccountService } from '../src/modules/auth/services/oauth-account.service';
import { RegionRegistryService } from '../src/modules/core/region-registry/region-registry.service';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service';
import { GeoIpService } from '../src/modules/auth/services/geo-ip.service';
import { SessionIssuerService } from '../src/modules/auth/services/session-issuer.service';
import { SessionLimitService } from '../src/modules/auth/services/session-limit.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { TokenGeneratorService } from '../src/modules/auth/services/token-generator.service';
import { PurposeTokenService } from '../src/modules/auth/services/purpose-token.service';
import { MailService } from '../src/modules/mail/mail.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { BreachedPasswordService } from '../src/modules/auth/breached-password/breached-password.service';
import { createMockCache } from '../src/common/testing/cache.mock';
import { User } from '../src/modules/users/entities/user.entity';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import {
  DEFAULT_SESSION_ABSOLUTE_MAX_MS,
  ErrorKeys
} from '@app/shared/constants';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';
import { SCENARIO_CLOCK } from './scenario-clock';

interface InMemoryStore {
  tokens: Map<string, RefreshToken>;
  userRevokedAt: Map<string, Date>;
}

function createStore(): InMemoryStore {
  return { tokens: new Map(), userRevokedAt: new Map() };
}

function makeRefreshTokenRepoMock(
  store: InMemoryStore
): Repository<RefreshToken> {
  let idSeq = 0;
  const repo = {
    create: (data: Partial<RefreshToken>) => {
      const t = new RefreshToken();

      Object.assign(t, data);

      return t;
    },
    save: jest.fn((data: RefreshToken) => {
      // The real repository answers with an entity, and the rotation hands it a
      // plain object. Without this the successor row carries no isExpired().
      const entity =
        data instanceof RefreshToken
          ? data
          : Object.assign(new RefreshToken(), data);

      if (!entity.id) entity.id = `rt-${++idSeq}`;

      if (!entity.createdAt) entity.createdAt = new Date();

      if (entity.revoked === undefined) entity.revoked = false;

      store.tokens.set(entity.id, entity);

      return Promise.resolve(entity);
    }),
    findOne: jest.fn((opts: { where: { token: string } }) => {
      for (const t of store.tokens.values()) {
        if (t.token === opts.where.token) return Promise.resolve(t);
      }

      return Promise.resolve(null);
    }),
    update: jest.fn((id: string, partial: Partial<RefreshToken>) => {
      const existing = store.tokens.get(id);

      if (existing) Object.assign(existing, partial);

      return Promise.resolve({ affected: existing ? 1 : 0 });
    }),
    delete: jest.fn((criteria: { userId?: string; sessionId?: string }) => {
      let n = 0;

      for (const [id, t] of store.tokens.entries()) {
        const matchesUser =
          criteria.userId !== undefined && t.userId === criteria.userId;
        const matchesSession =
          criteria.sessionId !== undefined &&
          t.sessionId === criteria.sessionId;

        if (matchesUser || matchesSession) {
          store.tokens.delete(id);
          n++;
        }
      }

      return Promise.resolve({ affected: n });
    }),
    count: jest.fn(() => Promise.resolve(0)),
    createQueryBuilder: jest.fn(() => ({
      delete: () => ({
        from: () => ({
          where: () => ({ execute: () => Promise.resolve({ affected: 0 }) })
        })
      })
    }))
  };

  // @ts-expect-error - partial RefreshToken repository fake: only used methods
  return repo;
}

function makeDataSourceMock(
  store: InMemoryStore,
  rtRepo: Repository<RefreshToken>
): DataSource {
  // The transactional manager mirrors the operations AuthService uses: update +
  // save against RefreshToken. Both delegate to the same in-memory store so a
  // committed transaction is observable to subsequent findByToken calls.
  // The update honours the `revoked` condition in the criteria, because the
  // rotation revokes conditionally and reads `affected` to detect the loser of
  // a concurrent rotation.
  const manager = {
    update: jest.fn(
      (
        _entity: typeof RefreshToken,
        criteria: { id: string; revoked?: boolean },
        partial: Partial<RefreshToken>
      ) => {
        const existing = store.tokens.get(criteria.id);

        if (!existing) return Promise.resolve({ affected: 0 });

        if (
          criteria.revoked !== undefined &&
          existing.revoked !== criteria.revoked
        ) {
          return Promise.resolve({ affected: 0 });
        }

        Object.assign(existing, partial);

        return Promise.resolve({ affected: 1 });
      }
    ),
    save: jest.fn((_entity: typeof RefreshToken, data: RefreshToken) =>
      rtRepo.save(data)
    )
  };

  // The User repository only needs update(userId, { tokenRevokedAt }) — no
  // schema enforcement, just a journal of the most recent value.
  const userRepo = {
    update: jest.fn((userId: string, partial: { tokenRevokedAt: Date }) => {
      store.userRevokedAt.set(userId, partial.tokenRevokedAt);

      return Promise.resolve({ affected: 1 });
    })
  };

  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => Promise<unknown>) =>
      cb(manager)
    ),
    getRepository: jest.fn((entity: unknown) => {
      if (entity === User) return userRepo;

      return rtRepo;
    })
  };

  // @ts-expect-error - partial DataSource fake: only transaction/getRepository
  return dataSource;
}

describe('Refresh token reuse detection (e2e)', () => {
  // @ts-expect-error - partial User fixture: only the fields the flow reads
  const userRecord: User = {
    id: 'user-1',
    email: 'alice@example.com',
    name: 'Alice Doe',
    password: 'hash',
    isActive: true,
    isEmailVerified: true,
    failedLoginAttempts: 0,
    lockedUntil: null,
    tokenRevokedAt: null,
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
  let store: InMemoryStore;
  let auditLog: jest.Mock;
  let recordAuthEvent: jest.Mock;
  let absoluteMaxMs: number;

  beforeEach(async () => {
    store = createStore();
    auditLog = jest.fn();
    recordAuthEvent = jest.fn();
    absoluteMaxMs = DEFAULT_SESSION_ABSOLUTE_MAX_MS;

    const rtRepo = makeRefreshTokenRepoMock(store);
    const ds = makeDataSourceMock(store, rtRepo);

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: BreachedPasswordService,
          useValue: { assertNotBreached: jest.fn() }
        },
        { provide: CACHE_MANAGER, useValue: createMockCache() },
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
        // Real resolver over a plan carrying no `sessions` limit, so pruning
        // falls back to MAX_CONCURRENT_SESSIONS exactly as Free tier does.
        SessionIssuerService,
        SessionLimitService,
        {
          provide: EntitlementService,
          useValue: { limitFor: jest.fn().mockResolvedValue(null) }
        },
        { provide: repositoryToken(RefreshToken), useValue: rtRepo },
        { provide: DataSource, useValue: ds },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn(),
            getOrThrow: jest.fn((k: string) => {
              if (k === 'JWT_REFRESH_EXPIRATION') return '604800';

              if (k === 'SESSION_ABSOLUTE_MAX_MS') return String(absoluteMaxMs);

              throw new Error(`unexpected config key ${k}`);
            })
          }
        },
        {
          provide: UsersService,
          useValue: {
            findOne: jest.fn().mockResolvedValue(userRecord),
            findById: jest.fn().mockResolvedValue(userRecord)
          }
        },
        { provide: RoleService, useValue: {} },
        {
          provide: JwtService,
          useValue: { sign: jest.fn(), verify: jest.fn() }
        },
        {
          provide: TokenGeneratorService,
          useValue: {
            generateTokens: jest.fn((userId: string) => ({
              access_token: `access-${userId}-${Date.now()}-${Math.random()}`,
              refresh_token: `refresh-${userId}-${Date.now()}-${Math.random()}`,
              expires_in: 3600
            }))
          }
        },
        { provide: MailService, useValue: {} },
        {
          provide: AuditService,
          useValue: { log: jest.fn(), logFireAndForget: auditLog }
        },
        { provide: MetricsService, useValue: { recordAuthEvent } },
        AccessRefusalService
      ]
    }).compile();

    auth = moduleRef.get(AuthService);

    // The real query orders rows in SQL, which this fake cannot run. The same
    // rule over the store; the SQL itself is covered against real Postgres in
    // refresh-token-lost-response.e2e-spec.ts.
    jest
      .spyOn(moduleRef.get(RefreshTokenService), 'findLostResponseSuccessor')
      .mockImplementation((token) => {
        const later = Array.from(store.tokens.values()).filter(
          (t) =>
            t.sessionId === token.sessionId &&
            t.createdAt.getTime() > token.createdAt.getTime()
        );

        return Promise.resolve(
          later.length === 1 && !later[0].revoked
            ? {
                ageMs: Date.now() - later[0].createdAt.getTime(),
                ipAddress: later[0].ipAddress
              }
            : null
        );
      });
  });

  // Rows created in one millisecond would tie on createdAt in this fake, so
  // the clock is frozen and moved by hand.
  beforeEach(() => SCENARIO_CLOCK.freeze());
  afterEach(() => SCENARIO_CLOCK.release());

  function nextMillisecond(): void {
    SCENARIO_CLOCK.advance(1);
  }

  it('revokes ALL sessions when the original token is replayed after its successor was used', async () => {
    // Login — issues an initial refresh token.
    const loginResult = await auth.login(userRecord, {
      userAgent: null,
      ipAddress: null
    });
    const originalToken = loginResult.tokens.refresh_token;

    expect(store.tokens.size).toBe(1);

    nextMillisecond();
    // First refresh — original token rotates out, a fresh pair is issued.
    const firstRefresh = await auth.refreshTokens(originalToken, null);

    expect(firstRefresh.tokens.access_token).toBeDefined();
    expect(firstRefresh.tokens.refresh_token).not.toBe(originalToken);

    // The store now holds two RefreshToken rows: the original (revoked) and the new one.
    const rows = Array.from(store.tokens.values());

    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.revoked)).toBeDefined();
    expect(rows.find((r) => !r.revoked)).toBeDefined();

    // The owner uses the successor, so a replay of the original can no longer
    // be a lost response: this is the theft shape.
    nextMillisecond();
    const secondRefresh = await auth.refreshTokens(
      firstRefresh.tokens.refresh_token,
      null
    );

    // Refresh with the SAME original token — reuse detection trips.
    await expect(auth.refreshTokens(originalToken, null)).rejects.toMatchObject(
      {
        response: { errorKey: ErrorKeys.AUTH.INVALID_REFRESH_TOKEN }
      }
    );

    // All refresh tokens for the user are gone (deleteByUserId), and the user
    // has tokenRevokedAt set so their access token is invalidated too.
    expect(store.tokens.size).toBe(0);
    expect(store.userRevokedAt.get('user-1')).toBeInstanceOf(Date);

    // Audit row + metric are recorded.
    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.TOKEN_REUSE_DETECTED,
        actorId: 'user-1',
        targetId: 'user-1',
        targetType: 'User'
      })
    );
    expect(recordAuthEvent).toHaveBeenCalledWith('token_reuse_detected');

    // A subsequent attempt with the new (post-rotation) token now fails too
    // because all sessions were purged.
    await expect(
      auth.refreshTokens(secondRefresh.tokens.refresh_token, null)
    ).rejects.toThrow(HttpException);
  });

  it('ends only its own session when a just-rotated token is replayed before its successor is used', async () => {
    const deviceA = await auth.login(userRecord, {
      userAgent: null,
      ipAddress: null
    });
    const deviceB = await auth.login(userRecord, {
      userAgent: null,
      ipAddress: null
    });

    nextMillisecond();
    // Device A rotates, but the response never reaches its browser.
    await auth.refreshTokens(deviceA.tokens.refresh_token, null);

    await expect(
      auth.refreshTokens(deviceA.tokens.refresh_token, null)
    ).rejects.toMatchObject({
      response: { errorKey: ErrorKeys.AUTH.INVALID_REFRESH_TOKEN }
    });

    // Device A's whole chain is gone; device B is untouched.
    const remaining = Array.from(store.tokens.values());

    expect(remaining).toHaveLength(1);
    expect(remaining[0].revoked).toBe(false);
    expect(store.userRevokedAt.has('user-1')).toBe(false);

    expect(auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.TOKEN_REFRESH_FAILURE,
        details: expect.objectContaining({ reason: 'lost_response_replay' })
      })
    );
    expect(auditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.TOKEN_REUSE_DETECTED })
    );
    expect(recordAuthEvent).not.toHaveBeenCalledWith('token_reuse_detected');

    const refreshedB = await auth.refreshTokens(
      deviceB.tokens.refresh_token,
      null
    );

    expect(refreshedB.tokens.access_token).toBeDefined();
  });

  it('returns plain 401 (no panic-revoke) for revoked-AND-expired tokens', async () => {
    await auth.login(userRecord, { userAgent: null, ipAddress: null });
    const allRows = Array.from(store.tokens.values());
    const [row] = allRows;

    row.revoked = true;
    // Expire the row in the past so isExpired() returns true.
    row.expiresAt = new Date(Date.now() - 60_000);

    // Find the original raw token by looking up the same hash AuthService uses;
    // we can't reverse the hash, so re-issue a known one via direct insert.
    // Simpler: insert a fresh revoked-and-expired token tied to a known raw value.
    const { hashToken } = await import('../src/common/utils/hash-token');
    const raw = 'stale-raw-token';

    row.token = hashToken(raw);

    let caught: unknown;

    try {
      await auth.refreshTokens(raw, null);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.UNAUTHORIZED);

    // No reuse-detection side effects.
    expect(auditLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.TOKEN_REUSE_DETECTED })
    );
    expect(recordAuthEvent).not.toHaveBeenCalledWith('token_reuse_detected');
    expect(store.userRevokedAt.has('user-1')).toBe(false);
  });

  describe('absolute session lifetime', () => {
    function ageSession(offsetMs: number): void {
      for (const row of store.tokens.values()) {
        row.sessionStartedAt = new Date(
          row.sessionStartedAt.getTime() - offsetMs
        );
      }
    }

    it('stamps the session start at login and carries it over a rotation', async () => {
      const loginResult = await auth.login(userRecord, {
        userAgent: null,
        ipAddress: null
      });
      const startedAt = Array.from(store.tokens.values())[0].sessionStartedAt;

      expect(startedAt).toBeInstanceOf(Date);

      ageSession(absoluteMaxMs / 2);
      const aged = Array.from(store.tokens.values())[0].sessionStartedAt;

      const refreshed = await auth.refreshTokens(
        loginResult.tokens.refresh_token,
        null
      );

      expect(refreshed.tokens.access_token).toBeDefined();

      const live = Array.from(store.tokens.values()).filter((r) => !r.revoked);

      expect(live).toHaveLength(1);
      // Re-stamping here would restore the sliding expiry the cap ends.
      expect(live[0].sessionStartedAt.getTime()).toBe(aged.getTime());
    });

    it('refuses a refresh past the cap and deletes the whole session', async () => {
      const loginResult = await auth.login(userRecord, {
        userAgent: null,
        ipAddress: null
      });
      const [{ sessionId }] = Array.from(store.tokens.values());

      const firstRefresh = await auth.refreshTokens(
        loginResult.tokens.refresh_token,
        null
      );

      expect(store.tokens.size).toBe(2);

      ageSession(absoluteMaxMs);

      await expect(
        auth.refreshTokens(firstRefresh.tokens.refresh_token, null)
      ).rejects.toMatchObject({
        status: HttpStatus.UNAUTHORIZED,
        response: { errorKey: ErrorKeys.AUTH.SESSION_EXPIRED }
      });

      // The revoked ancestor goes too: it would otherwise keep answering the
      // reuse detector for a session that no longer exists.
      const remaining = Array.from(store.tokens.values()).filter(
        (r) => r.sessionId === sessionId
      );

      expect(remaining).toHaveLength(0);

      expect(auditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.TOKEN_REFRESH_FAILURE,
          actorId: 'user-1',
          details: { reason: 'session_absolute_lifetime_exceeded' }
        })
      );
      expect(recordAuthEvent).toHaveBeenCalledWith('token_refresh_failure');
      // Age is not a compromise signal, so no panic revoke of the account.
      expect(store.userRevokedAt.has('user-1')).toBe(false);
    });

    it('rotates an aged session when the cap is disabled with 0', async () => {
      absoluteMaxMs = 0;

      const loginResult = await auth.login(userRecord, {
        userAgent: null,
        ipAddress: null
      });

      ageSession(DEFAULT_SESSION_ABSOLUTE_MAX_MS * 4);

      const refreshed = await auth.refreshTokens(
        loginResult.tokens.refresh_token,
        null
      );

      expect(refreshed.tokens.access_token).toBeDefined();
      expect(
        Array.from(store.tokens.values()).filter((r) => !r.revoked)
      ).toHaveLength(1);
    });
  });
});
