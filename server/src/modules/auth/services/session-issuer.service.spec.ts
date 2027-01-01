import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { MAX_CONCURRENT_SESSIONS } from '@app/shared/constants';
import { EntitlementService } from '../../entitlements/entitlement.service';
import { RefreshTokenService } from './refresh-token.service';
import { SessionIssuerService } from './session-issuer.service';
import { SessionLimitService } from './session-limit.service';
import { TokenGeneratorService } from './token-generator.service';

describe('SessionIssuerService', () => {
  let service: SessionIssuerService;
  let mockRefreshTokenService: { startSession: jest.Mock };
  let mockTokenGenerator: { generateTokens: jest.Mock };
  let mockEntitlementService: { limitFor: jest.Mock };

  const mockUserRole = {
    id: 'role-uuid-user',
    name: 'user',
    description: null,
    isSystem: true,
    isSuper: false,
    rolePermissions: [],
    users: [],
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-01-01')
  };

  const mockUser = {
    id: 'user-1',
    email: 'test@example.com',
    name: 'John Doe',
    password: '$2b$10$hashedpassword',
    passwordHashVersion: 2,
    hasPassword: true,
    mfaEnabled: false,
    isActive: true,
    isEmailVerified: true,
    locale: 'en',
    residenceCountry: null,
    failedLoginAttempts: 0,
    lockedUntil: null,
    emailVerificationToken: null,
    emailVerificationExpiresAt: null,
    passwordResetToken: null,
    passwordResetExpiresAt: null,
    pendingEmail: null,
    pendingEmailToken: null,
    pendingEmailExpiresAt: null,
    tokenRevokedAt: null,
    totpSecret: null,
    totpEnabledAt: null,
    totpRecoveryCodes: null,
    totpLastUsedStep: null,
    roles: [mockUserRole],
    createdAt: new Date('2025-01-01'),
    updatedAt: new Date('2025-01-01'),
    deletedAt: null
  };

  beforeEach(async () => {
    mockRefreshTokenService = {
      startSession: jest.fn().mockResolvedValue(undefined)
    };

    mockTokenGenerator = {
      generateTokens: jest.fn().mockReturnValue({
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        expires_in: 3600
      })
    };

    // Free tier by default: no plan-specific allowance, so pruning falls back
    // to the constant. Individual tests raise it.
    mockEntitlementService = {
      limitFor: jest.fn().mockResolvedValue(null)
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SessionIssuerService,
        SessionLimitService,
        { provide: EntitlementService, useValue: mockEntitlementService },
        { provide: RefreshTokenService, useValue: mockRefreshTokenService },
        { provide: TokenGeneratorService, useValue: mockTokenGenerator }
      ]
    }).compile();

    service = module.get<SessionIssuerService>(SessionIssuerService);
  });

  it('issues no session when the write of the session fails', async () => {
    mockRefreshTokenService.startSession.mockRejectedValue(
      new Error('insert failed')
    );

    await expect(
      service.issueSession(mockUser, { userAgent: null, ipAddress: null })
    ).rejects.toThrow('insert failed');
  });

  it('prunes to the resolved allowance, never to the pending promise', async () => {
    mockEntitlementService.limitFor.mockResolvedValue(10);

    await service.issueSession(mockUser, { userAgent: null, ipAddress: null });

    // A dropped `await` on the limit lookup would hand the prune a pending
    // promise here, which no numeric expectation can match.
    expect(mockRefreshTokenService.startSession).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ maxSessions: 10 })
    );
  });

  it('issues the session on the default allowance when entitlement resolution throws', async () => {
    mockEntitlementService.limitFor.mockRejectedValue(
      new Error('billing unavailable')
    );

    const result = await service.issueSession(mockUser, {
      userAgent: null,
      ipAddress: null
    });

    expect(result.tokens.access_token).toBe('mock-access-token');
    expect(mockRefreshTokenService.startSession).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ maxSessions: MAX_CONCURRENT_SESSIONS })
    );
  });

  it('signs the JWT and returns the User entity unchanged', async () => {
    const result = await service.issueSession(
      mockUser,
      { userAgent: 'Mozilla/5.0 Test', ipAddress: null },
      'replaced-token'
    );

    expect(mockTokenGenerator.generateTokens).toHaveBeenCalledWith(
      'user-1',
      'test@example.com',
      expect.any(String)
    );
    expect(mockRefreshTokenService.startSession).toHaveBeenCalledWith(
      'user-1',
      {
        token: 'mock-refresh-token',
        sessionId: expect.any(String),
        client: { userAgent: 'Mozilla/5.0 Test', ipAddress: null },
        maxSessions: MAX_CONCURRENT_SESSIONS,
        presentedToken: 'replaced-token'
      }
    );
    expect(result.user).toBe(mockUser);
  });

  it('gives the access token and the refresh row the same session id', async () => {
    await service.issueSession(mockUser, { userAgent: null, ipAddress: null });

    const signedCall = mockTokenGenerator.generateTokens.mock.calls[0] as [
      string,
      string,
      string
    ];
    const storedCall = mockRefreshTokenService.startSession.mock.calls[0] as [
      string,
      { sessionId: string }
    ];

    // A mismatch would leave the access token naming a session that never
    // existed, so JwtStrategy would refuse the caller on its first request.
    expect(signedCall[2]).toBe(storedCall[1].sessionId);
  });

  it('mints a distinct session id per sign-in, so one sign-out cannot end another device', async () => {
    await service.issueSession(mockUser, { userAgent: null, ipAddress: null });
    await service.issueSession(mockUser, { userAgent: null, ipAddress: null });

    const calls = mockTokenGenerator.generateTokens.mock.calls as [
      string,
      string,
      string
    ][];

    expect(calls[0][2]).not.toBe(calls[1][2]);
  });
});
