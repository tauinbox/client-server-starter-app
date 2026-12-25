import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { HttpException, Logger } from '@nestjs/common';
import { ErrorKeys } from '@app/shared/constants';
import { expectApiRejection } from '../../../common/testing/api-error.expect';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Request as ExpressRequest, Response } from 'express';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthController } from './auth.controller';
import { UserUpdatedEvent } from '../../users/events/user-updated.event';
import { MfaService } from '../services/mfa.service';
import { AuthService } from '../services/auth.service';
import { UsersService } from '../../users/services/users.service';
import { MailService } from '../../mail/mail.service';
import { CaslAbilityFactory } from '../casl/casl-ability.factory';
import { MfaPolicyService } from '../services/mfa-policy.service';
import { AuditService } from '../../audit/audit.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { LocalAuthGuard } from '../guards/local-auth.guard';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { CaptchaRequiredGuard } from '../captcha/captcha-required.guard';
import { JwtAuthRequest, LocalAuthRequest } from '../types/auth.request';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { UserResponseDto } from '../../users/dtos/user-response.dto';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import { STEP_UP_OPERATION } from '@app/shared/constants';
import { MfaRequiredGuard } from '../guards/mfa-required.guard';
import { AuthCookies } from '../utils/auth-cookies';
import { SignInCompletionService } from '../services/sign-in-completion.service';
import { ProfileService } from '../services/profile.service';
import { OwnSessionsService } from '../services/own-sessions.service';
import { RefreshTokenService } from '../services/refresh-token.service';
import { AccessRefusalService } from '../../audit/access-refusal.service';

const allowAllGuard = { canActivate: () => true };

// Every request mockJwtRequest builds carries this address and no request id.
const stepUpAuditContext = { ip: '127.0.0.1', requestId: undefined };

function mockJwtRequest(
  userId = 'user-1',
  email = 'admin@example.com',
  cookies: Record<string, string> = {}
): {
  user: JwtAuthRequest['user'];
  ip: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
} {
  return {
    user: { userId, email, sessionId: 'session-1' },
    ip: '127.0.0.1',
    headers: {},
    cookies
  };
}

const mockAdminRole = {
  id: 'role-uuid-admin',
  name: 'admin',
  description: 'Administrator role',
  isSystem: true,
  isSuper: false,
  createdAt: new Date('2024-01-01'),
  updatedAt: new Date('2024-01-01')
};

function mockLocalAuthRequest(
  id = 'user-1',
  email = 'admin@example.com'
): {
  user: UserResponseDto;
  ip: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
} {
  const user: UserResponseDto = {
    id,
    email,
    name: 'Admin User',
    isActive: true,
    roles: [mockAdminRole],
    isEmailVerified: true,
    hasPassword: true,
    mfaEnabled: false,
    residenceCountry: null,
    locale: 'en',
    createdAt: new Date('2024-01-01'),
    updatedAt: new Date('2024-01-01'),
    deletedAt: null
  };

  return { user, ip: '127.0.0.1', headers: {}, cookies: {} };
}

function mockExpressRequest(cookies: Record<string, string> = {}): {
  ip: string;
  headers: Record<string, string>;
  cookies: Record<string, string>;
} {
  return { ip: '127.0.0.1', headers: {}, cookies };
}

type MockedResponse = {
  cookie: jest.Mock;
  clearCookie: jest.Mock;
  setHeader: jest.Mock;
};

function mockResponse(): MockedResponse & Response {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
    setHeader: jest.fn()
  } as MockedResponse & Response;
}

/**
 * The login handler answers with a session or with a second-factor challenge.
 * These cases are the session half, so the challenge shape is an outright
 * failure rather than something to branch on.
 */
function assertSession(
  result: Awaited<ReturnType<AuthController['login']>>
): asserts result is Extract<typeof result, { tokens: unknown }> {
  if ('mfaRequired' in result) {
    throw new Error('Expected a session response, got an MFA challenge');
  }
}

describe('AuthController', () => {
  let controller: AuthController;
  let authServiceMock: {
    register: jest.Mock;
    login: jest.Mock;
    refreshTokens: jest.Mock;
    revokeAllUserSessions: jest.Mock;
    logoutSession: jest.Mock;
    endPresentedSession: jest.Mock;
    verifyEmail: jest.Mock;
    resendVerificationEmail: jest.Mock;
    forgotPassword: jest.Mock;
    resetPassword: jest.Mock;
    assertStepUpForUser: jest.Mock;
    removeLinkedProviders: jest.Mock;
    linkedProviders: jest.Mock;
  };
  let mfaServiceMock: {
    issuePendingToken: jest.Mock;
  };
  let userServiceMock: {
    findOne: jest.Mock;
    update: jest.Mock;
  };
  let eventEmitterMock: { emit: jest.Mock };
  let caslAbilityFactoryMock: {
    resolveForUser: jest.Mock;
  };
  let mfaPolicyMock: {
    appliesTo: jest.Mock;
  };
  let auditServiceMock: {
    logFireAndForget: jest.Mock;
  };
  let mailServiceMock: { sendPasswordChangedNotification: jest.Mock };
  let configValues: Record<string, string | undefined>;

  const mockAuthResult = {
    tokens: {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_in: 3600
    },
    user: {
      id: 'user-1',
      email: 'admin@example.com',
      name: 'Admin User',
      isActive: true,
      roles: [mockAdminRole],
      isEmailVerified: true,
      locale: 'en',
      createdAt: new Date('2024-01-01'),
      updatedAt: new Date('2024-01-01'),
      deletedAt: null
    }
  };

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();

    authServiceMock = {
      register: jest.fn().mockResolvedValue({ id: 'user-1' }),
      login: jest.fn().mockResolvedValue(mockAuthResult),
      refreshTokens: jest.fn().mockResolvedValue(mockAuthResult),
      revokeAllUserSessions: jest.fn().mockResolvedValue(undefined),
      logoutSession: jest.fn().mockResolvedValue(true),
      endPresentedSession: jest.fn().mockResolvedValue(undefined),
      verifyEmail: jest.fn().mockResolvedValue({ message: 'verified' }),
      resendVerificationEmail: jest.fn().mockResolvedValue({ message: 'sent' }),
      forgotPassword: jest.fn().mockResolvedValue({ message: 'sent' }),
      resetPassword: jest.fn().mockResolvedValue({ message: 'reset' }),
      assertStepUpForUser: jest
        .fn()
        .mockResolvedValue({ id: 'user-1', password: 'verified-hash' }),
      removeLinkedProviders: jest.fn().mockResolvedValue(undefined),
      linkedProviders: jest.fn().mockResolvedValue([])
    };

    mfaServiceMock = {
      issuePendingToken: jest
        .fn()
        .mockReturnValue({ mfaToken: 'mfa-token', expiresIn: 300 })
    };

    userServiceMock = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 'user-1', email: 'admin@example.com' }),
      update: jest
        .fn()
        .mockResolvedValue({ id: 'user-1', email: 'admin@example.com' })
    };

    eventEmitterMock = { emit: jest.fn() };

    caslAbilityFactoryMock = {
      resolveForUser: jest.fn().mockResolvedValue({
        ability: { rules: [] },
        roles: [{ name: 'admin' }],
        permissions: []
      })
    };

    mfaPolicyMock = {
      appliesTo: jest.fn().mockResolvedValue(false)
    };

    auditServiceMock = {
      logFireAndForget: jest.fn()
    };

    mailServiceMock = {
      sendPasswordChangedNotification: jest.fn().mockResolvedValue(undefined)
    };

    configValues = {
      JWT_REFRESH_EXPIRATION: '604800',
      ENVIRONMENT: 'development'
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        AuthCookies,
        SignInCompletionService,
        ProfileService,
        OwnSessionsService,
        { provide: RefreshTokenService, useValue: {} },
        { provide: AuthService, useValue: authServiceMock },
        { provide: MfaService, useValue: mfaServiceMock },
        { provide: UsersService, useValue: userServiceMock },
        { provide: CaslAbilityFactory, useValue: caslAbilityFactoryMock },
        { provide: MfaPolicyService, useValue: mfaPolicyMock },
        { provide: AuditService, useValue: auditServiceMock },
        { provide: MailService, useValue: mailServiceMock },
        { provide: EventEmitter2, useValue: eventEmitterMock },
        {
          provide: MetricsService,
          useValue: { recordAuthEvent: jest.fn() }
        },
        AccessRefusalService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockImplementation((key: string) => {
              return configValues[key];
            }),
            getOrThrow: jest.fn().mockImplementation((key: string) => {
              const value = configValues[key];

              if (value === undefined) {
                throw new TypeError(
                  `Configuration key "${key}" does not exist`
                );
              }

              return value;
            })
          }
        }
      ]
    })
      .overrideGuard(LocalAuthGuard)
      .useValue(allowAllGuard)
      .overrideGuard(JwtAuthGuard)
      .useValue(allowAllGuard)
      .overrideGuard(CaptchaRequiredGuard)
      .useValue(allowAllGuard)
      .overrideGuard(MfaRequiredGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<AuthController>(AuthController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  // ── register ──────────────────────────────────────────────────────

  describe('register', () => {
    it('should delegate to authService.register and return result', async () => {
      const dto = {
        email: 'new@example.com',
        password: 'Password1',
        name: 'New User',
        residenceCountry: 'DE' as const
      };
      const req = mockExpressRequest() as ExpressRequest;

      const result = await controller.register(dto, req);

      expect(authServiceMock.register).toHaveBeenCalledWith(
        dto,
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result).toEqual({ id: 'user-1' });
    });
  });

  // ── login ─────────────────────────────────────────────────────────

  describe('login', () => {
    it('should return tokens (without refresh_token) and user', async () => {
      const req = mockLocalAuthRequest() as LocalAuthRequest;
      const res = mockResponse();

      const result = await controller.login(req, res);

      assertSession(result);

      expect(result).toEqual({
        tokens: { access_token: 'access-token', expires_in: 3600 },
        user: mockAuthResult.user
      });
    });

    it('should answer with a challenge, not a session, when the account carries a second factor', async () => {
      const req = mockLocalAuthRequest() as LocalAuthRequest;

      req.user.totpEnabledAt = new Date('2026-01-01');
      const res = mockResponse();

      const result = await controller.login(req, res);

      expect(result).toEqual({
        mfaRequired: true,
        mfaToken: 'mfa-token',
        expiresIn: 300
      });
      // No session is owed yet: no cookie, no success entry, no metric.
      expect(res.cookie).not.toHaveBeenCalled();
      expect(authServiceMock.login).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
      // The browser keeps its cookie until the second factor is met.
      expect(authServiceMock.endPresentedSession).not.toHaveBeenCalled();
    });

    // The browser overwrites its refresh cookie with the new one, so the
    // session behind the old value must not outlive it on the server.
    it('ends the session of the refresh cookie the browser presented, before the new one exists', async () => {
      const req = mockLocalAuthRequest() as LocalAuthRequest;

      req.cookies['__Host-refresh_token'] = 'previous-refresh-token';
      const res = mockResponse();

      await controller.login(req, res);

      expect(authServiceMock.endPresentedSession).toHaveBeenCalledWith(
        'previous-refresh-token'
      );
      expect(
        authServiceMock.endPresentedSession.mock.invocationCallOrder[0]
      ).toBeLessThan(authServiceMock.login.mock.invocationCallOrder[0]);
    });

    it('should set refresh_token cookie', async () => {
      const req = mockLocalAuthRequest() as LocalAuthRequest;
      const res = mockResponse();

      await controller.login(req, res);

      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-refresh_token',
        'refresh-token',
        expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/',
          maxAge: 604800 * 1000
        })
      );
    });

    // Regression: the attribute came from an === 'production' comparison, so
    // a staging deployment put the refresh token on the wire without Secure.
    it.each<[string, boolean]>([
      ['staging', true],
      ['development', true],
      ['production', true],
      ['local', false]
    ])(
      'sets Secure on the refresh cookie in %s',
      async (environment, secure) => {
        configValues['ENVIRONMENT'] = environment;
        const req = mockLocalAuthRequest() as LocalAuthRequest;
        const res = mockResponse();

        await controller.login(req, res);

        expect(res.cookie).toHaveBeenCalledWith(
          secure ? '__Host-refresh_token' : 'refresh_token',
          'refresh-token',
          expect.objectContaining({ secure, path: '/' })
        );
      }
    );

    // Regression: a missing JWT_REFRESH_EXPIRATION must fail loudly. The
    // pre-fix code computed a NaN maxAge and silently set a session cookie.
    it('should fail loudly and set no cookie when JWT_REFRESH_EXPIRATION is missing', async () => {
      delete configValues['JWT_REFRESH_EXPIRATION'];
      const req = mockLocalAuthRequest() as LocalAuthRequest;
      const res = mockResponse();

      await expect(controller.login(req, res)).rejects.toThrow(
        'JWT_REFRESH_EXPIRATION'
      );
      expect(res.cookie).not.toHaveBeenCalled();
    });

    // Login response.user.roles must be RoleResponse[] objects — the client
    // relies on this to decide the admin badge without a reload. A regression
    // to `string[]` here would resurrect a fixed bug.
    it('should return user.roles as RoleResponse[] objects', async () => {
      const req = mockLocalAuthRequest() as LocalAuthRequest;
      const res = mockResponse();

      const result = await controller.login(req, res);

      assertSession(result);

      expect(Array.isArray(result.user.roles)).toBe(true);
      expect(result.user.roles).toHaveLength(1);
      const [role] = result.user.roles;

      expect(role).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          name: 'admin',
          isSystem: expect.any(Boolean),
          isSuper: expect.any(Boolean)
        })
      );
      // Must not regress to the legacy string[] shape.
      expect(typeof role).not.toBe('string');
    });

    it('should log USER_LOGIN_SUCCESS audit event', async () => {
      const req = mockLocalAuthRequest(
        'user-42',
        'user@example.com'
      ) as LocalAuthRequest;
      const res = mockResponse();

      await controller.login(req, res);

      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_SUCCESS,
          actorId: 'user-42',
          actorEmail: 'user@example.com',
          targetId: 'user-42',
          targetType: 'User'
        })
      );
    });
  });

  // ── refreshToken ──────────────────────────────────────────────────

  describe('refreshToken', () => {
    it('refuses with REFRESH_TOKEN_REQUIRED when no refresh cookie', async () => {
      const req = mockExpressRequest({}) as ExpressRequest;
      const res = mockResponse();

      await expectApiRejection(
        controller.refreshToken(req, res),
        ErrorKeys.AUTH.REFRESH_TOKEN_REQUIRED
      );
    });

    it('should return new tokens and set cookie on success', async () => {
      const req = mockExpressRequest({
        '__Host-refresh_token': 'old-refresh'
      }) as ExpressRequest;
      const res = mockResponse();

      const result = await controller.refreshToken(req, res);

      expect(authServiceMock.refreshTokens).toHaveBeenCalledWith(
        'old-refresh',
        { ip: '127.0.0.1' }
      );
      expect(result.tokens).not.toHaveProperty('refresh_token');
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-refresh_token',
        'refresh-token',
        expect.objectContaining({ httpOnly: true, secure: true, path: '/' })
      );
    });

    // A sibling host of the registrable domain can plant the bare name, but
    // never the prefixed one. Accepting the bare name signs the victim in to
    // an account of the attacker's choice.
    it('should refuse a bare refresh cookie outside local', async () => {
      const req = mockExpressRequest({
        refresh_token: 'planted-refresh'
      }) as ExpressRequest;
      const res = mockResponse();

      await expectApiRejection(
        controller.refreshToken(req, res),
        ErrorKeys.AUTH.REFRESH_TOKEN_REQUIRED
      );
      expect(authServiceMock.refreshTokens).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('should read the prefixed cookie when a bare one arrives beside it', async () => {
      const req = mockExpressRequest({
        refresh_token: 'planted-refresh',
        '__Host-refresh_token': 'current-refresh'
      }) as ExpressRequest;
      const res = mockResponse();

      await controller.refreshToken(req, res);

      expect(authServiceMock.refreshTokens).toHaveBeenCalledWith(
        'current-refresh',
        { ip: '127.0.0.1' }
      );
    });

    // Refresh-token response.user.roles must be RoleResponse[] objects so
    // the client keeps the admin badge after a silent refresh.
    it('should return user.roles as RoleResponse[] objects', async () => {
      const req = mockExpressRequest({
        '__Host-refresh_token': 'old-refresh'
      }) as ExpressRequest;
      const res = mockResponse();

      const result = await controller.refreshToken(req, res);

      expect(Array.isArray(result.user.roles)).toBe(true);
      expect(result.user.roles[0]).toEqual(
        expect.objectContaining({ name: 'admin' })
      );
      expect(typeof result.user.roles[0]).not.toBe('string');
    });
  });

  // ── logout ────────────────────────────────────────────────────────

  describe('logout', () => {
    it('should end the presented session only, clear the cookie and return a success message', async () => {
      const req = mockJwtRequest('user-1', 'user@example.com', {
        '__Host-refresh_token': 'this-device'
      }) as JwtAuthRequest;
      const res = mockResponse();

      const result = await controller.logout(req, res);

      expect(authServiceMock.logoutSession).toHaveBeenCalledWith(
        'user-1',
        'this-device'
      );
      // The account-wide teardown belongs to the password change. Calling it
      // here evicts every other device the plan pays for.
      expect(authServiceMock.revokeAllUserSessions).not.toHaveBeenCalled();
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-refresh_token', {
        secure: true,
        path: '/'
      });
      expect(res.clearCookie).not.toHaveBeenCalledWith(
        'refresh_token',
        expect.anything()
      );
      expect(result).toEqual({ message: 'Successfully logged out' });
    });

    it('should end no session for a bare cookie outside local', async () => {
      const req = mockJwtRequest('user-1', 'user@example.com', {
        refresh_token: 'planted-device'
      }) as JwtAuthRequest;
      const res = mockResponse();

      authServiceMock.logoutSession.mockResolvedValue(false);

      await controller.logout(req, res);

      expect(authServiceMock.logoutSession).toHaveBeenCalledWith(
        'user-1',
        undefined
      );
    });

    it('should revoke nothing when the request carries no refresh cookie', async () => {
      const req = mockJwtRequest(
        'user-1',
        'user@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();

      authServiceMock.logoutSession.mockResolvedValue(false);

      const result = await controller.logout(req, res);

      expect(authServiceMock.logoutSession).toHaveBeenCalledWith(
        'user-1',
        undefined
      );
      expect(authServiceMock.revokeAllUserSessions).not.toHaveBeenCalled();
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-refresh_token', {
        secure: true,
        path: '/'
      });
      expect(result).toEqual({ message: 'Successfully logged out' });
    });

    it('should ask the browser to drop the cached resources and cookies of the origin', async () => {
      const req = mockJwtRequest('user-1', 'user@example.com', {
        '__Host-refresh_token': 'this-device'
      }) as JwtAuthRequest;
      const res = mockResponse();

      await controller.logout(req, res);

      // "storage" is deliberately absent: auth_user in localStorage is the
      // cross-tab sign-out signal and the store owns its removal.
      expect(res.setHeader).toHaveBeenCalledWith(
        'Clear-Site-Data',
        '"cache", "cookies"'
      );
    });

    // Regression: the refresh clear does not remove the link cookie. Left
    // behind, it makes the next provider sign-in in this browser link that
    // identity to the account that just signed out.
    it('should clear the OAuth link cookie', async () => {
      const req = mockJwtRequest(
        'user-1',
        'user@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();

      await controller.logout(req, res);

      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_link', {
        secure: true,
        path: '/'
      });
    });

    it('should log USER_LOGOUT audit event', async () => {
      const req = mockJwtRequest(
        'user-99',
        'logout@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();

      await controller.logout(req, res);

      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGOUT,
          actorId: 'user-99',
          actorEmail: 'logout@example.com',
          details: { scope: 'session' }
        })
      );
    });

    it('should audit the absent-cookie sign-out apart from the ordinary one', async () => {
      const req = mockJwtRequest(
        'user-99',
        'logout@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();

      authServiceMock.logoutSession.mockResolvedValue(false);

      await controller.logout(req, res);

      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGOUT,
          details: { scope: 'none' }
        })
      );
    });
  });

  // ── getProfile ────────────────────────────────────────────────────

  describe('getProfile', () => {
    it('should delegate to userService.findOne with the userId from token', async () => {
      const req = mockJwtRequest('user-5') as JwtAuthRequest;

      const result = await controller.getProfile(req);

      expect(userServiceMock.findOne).toHaveBeenCalledWith(
        'user-5',
        SYSTEM_ABILITY
      );
      expect(result).toEqual({ id: 'user-1', email: 'admin@example.com' });
    });
  });

  // ── updateProfile ─────────────────────────────────────────────────

  describe('updateProfile', () => {
    it('should update user profile and return updated user without logout when no password change', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();
      const dto = { name: 'Updated' };

      const result = await controller.updateProfile(req, dto, res);

      expect(userServiceMock.update).toHaveBeenCalledWith('user-1', dto, {
        ability: SYSTEM_ABILITY,
        expected: undefined
      });
      expect(authServiceMock.assertStepUpForUser).not.toHaveBeenCalled();
      expect(authServiceMock.revokeAllUserSessions).not.toHaveBeenCalled();
      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
      expect(result).toEqual({ id: 'user-1', email: 'admin@example.com' });
    });

    it('announces a name change with the record before the write', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const previous = { id: 'user-1', name: 'Old Name' };

      userServiceMock.findOne.mockResolvedValueOnce(previous);
      userServiceMock.update.mockResolvedValueOnce({
        ...previous,
        name: 'New'
      });

      await controller.updateProfile(req, { name: 'New' }, mockResponse());

      expect(eventEmitterMock.emit).toHaveBeenCalledWith(
        UserUpdatedEvent.name,
        expect.objectContaining({ userId: 'user-1', previous })
      );
    });

    it('announces nothing when the name does not change', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const previous = { id: 'user-1', name: 'Same Name' };

      userServiceMock.findOne.mockResolvedValueOnce(previous);
      userServiceMock.update.mockResolvedValueOnce(previous);

      await controller.updateProfile(
        req,
        { name: 'Same', locale: 'ru' },
        mockResponse()
      );

      expect(eventEmitterMock.emit).not.toHaveBeenCalled();
    });

    it('reads no previous record for a change without a name', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;

      await controller.updateProfile(req, { locale: 'ru' }, mockResponse());

      expect(userServiceMock.findOne).not.toHaveBeenCalled();
      expect(eventEmitterMock.emit).not.toHaveBeenCalled();
    });

    it('should call logout, clear cookie, and log PASSWORD_CHANGE when password is updated', async () => {
      const req = mockJwtRequest(
        'user-1',
        'changer@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();
      const dto = { password: 'NewPassword1', currentPassword: 'CurrentPass1' };

      await controller.updateProfile(req, dto, res);

      expect(authServiceMock.assertStepUpForUser).toHaveBeenCalledWith(
        'user-1',
        {
          currentPassword: 'CurrentPass1',
          operation: STEP_UP_OPERATION.PASSWORD_SET,
          auditContext: stepUpAuditContext
        }
      );
      expect(authServiceMock.revokeAllUserSessions).toHaveBeenCalledWith(
        'user-1'
      );
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-refresh_token', {
        secure: true,
        path: '/'
      });
      // A password change revokes the sessions, thus it also cancels a link
      // attempt that the previous session started.
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_link', {
        secure: true,
        path: '/'
      });
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.PASSWORD_CHANGE,
          actorId: 'user-1',
          actorEmail: 'changer@example.com',
          targetId: 'user-1',
          targetType: 'User',
          details: { source: 'self' }
        })
      );
    });

    it('should notify the account owner about a self-service password change', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();

      userServiceMock.update.mockResolvedValueOnce({
        id: 'user-1',
        email: 'owner@example.com',
        locale: 'ru'
      });

      await controller.updateProfile(
        req,
        { password: 'NewPassword1', currentPassword: 'CurrentPass1' },
        res
      );

      expect(
        mailServiceMock.sendPasswordChangedNotification
      ).toHaveBeenCalledWith('owner@example.com', 'self', {
        locale: 'ru',
        ip: '127.0.0.1',
        stillLinked: []
      });
    });

    // A provider that someone else linked keeps signing in after the change,
    // so the notice names every provider that still works.
    it('names the providers that still sign in, read after the change', async () => {
      authServiceMock.linkedProviders.mockResolvedValueOnce(['google', 'vk']);
      userServiceMock.update.mockResolvedValueOnce({
        id: 'user-1',
        email: 'owner@example.com',
        locale: 'en'
      });

      await controller.updateProfile(
        mockJwtRequest('user-1') as JwtAuthRequest,
        { password: 'NewPassword1', currentPassword: 'CurrentPass1' },
        mockResponse()
      );

      expect(authServiceMock.removeLinkedProviders).not.toHaveBeenCalled();
      expect(
        mailServiceMock.sendPasswordChangedNotification
      ).toHaveBeenCalledWith(
        'owner@example.com',
        'self',
        expect.objectContaining({ stillLinked: ['google', 'vk'] })
      );
    });

    it('completes the change when the read of the providers fails', async () => {
      authServiceMock.linkedProviders.mockRejectedValueOnce(new Error('db'));

      const result = await controller.updateProfile(
        mockJwtRequest('user-1') as JwtAuthRequest,
        { password: 'NewPassword1', currentPassword: 'CurrentPass1' },
        mockResponse()
      );

      expect(result).toBeDefined();
      expect(
        mailServiceMock.sendPasswordChangedNotification
      ).toHaveBeenCalledWith(
        expect.anything(),
        'self',
        expect.objectContaining({ stillLinked: [] })
      );
    });

    it('removes the linked providers before the notice when the owner asks', async () => {
      const req = mockJwtRequest(
        'user-1',
        'owner@example.com'
      ) as JwtAuthRequest;
      const updated = {
        id: 'user-1',
        email: 'owner@example.com',
        locale: 'en'
      };

      userServiceMock.update.mockResolvedValueOnce(updated);

      await controller.updateProfile(
        req,
        {
          password: 'NewPassword1',
          currentPassword: 'CurrentPass1',
          removeLinkedProviders: true
        },
        mockResponse()
      );

      expect(authServiceMock.removeLinkedProviders).toHaveBeenCalledWith(
        updated,
        expect.objectContaining({
          source: 'self',
          actor: { actorId: 'user-1', actorEmail: 'owner@example.com' }
        })
      );
      expect(
        authServiceMock.revokeAllUserSessions.mock.invocationCallOrder[0]
      ).toBeLessThan(
        authServiceMock.removeLinkedProviders.mock.invocationCallOrder[0]
      );
      expect(
        authServiceMock.removeLinkedProviders.mock.invocationCallOrder[0]
      ).toBeLessThan(
        authServiceMock.linkedProviders.mock.invocationCallOrder[0]
      );
      expect(userServiceMock.update).toHaveBeenCalledWith(
        'user-1',
        { password: 'NewPassword1' },
        expect.anything()
      );
    });

    // The sessions are over at that time, so the browser must not keep them.
    it('clears the cookies when the removal of the providers fails', async () => {
      const res = mockResponse();

      authServiceMock.removeLinkedProviders.mockRejectedValueOnce(
        new Error('db')
      );

      await expect(
        controller.updateProfile(
          mockJwtRequest('user-1') as JwtAuthRequest,
          {
            password: 'NewPassword1',
            currentPassword: 'CurrentPass1',
            removeLinkedProviders: true
          },
          res
        )
      ).rejects.toThrow('db');

      expect(res.clearCookie).toHaveBeenCalledWith('__Host-refresh_token', {
        secure: true,
        path: '/'
      });
    });

    // The provider is the way in that an account with no password has used, so
    // its first password must not take that away.
    it('keeps the providers on a first password even when asked', async () => {
      authServiceMock.assertStepUpForUser.mockResolvedValueOnce({
        id: 'user-1',
        password: null
      });

      await controller.updateProfile(
        mockJwtRequest('user-1') as JwtAuthRequest,
        { password: 'NewPassword1', removeLinkedProviders: true },
        mockResponse()
      );

      expect(authServiceMock.removeLinkedProviders).not.toHaveBeenCalled();
    });

    it('ignores the request to remove providers without a new password', async () => {
      await controller.updateProfile(
        mockJwtRequest('user-1') as JwtAuthRequest,
        { name: 'Updated', removeLinkedProviders: true },
        mockResponse()
      );

      expect(authServiceMock.removeLinkedProviders).not.toHaveBeenCalled();
      expect(userServiceMock.update).toHaveBeenCalledWith(
        'user-1',
        { name: 'Updated' },
        expect.anything()
      );
    });

    it('should not notify when the profile update carries no password', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();

      await controller.updateProfile(req, { name: 'Updated' }, res);

      expect(
        mailServiceMock.sendPasswordChangedNotification
      ).not.toHaveBeenCalled();
    });

    it('should update the profile when the notification fails', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      mailServiceMock.sendPasswordChangedNotification.mockRejectedValueOnce(
        new Error('smtp down')
      );
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();

      const result = await controller.updateProfile(
        req,
        { password: 'NewPassword1', currentPassword: 'CurrentPass1' },
        res
      );

      await new Promise((resolve) => setImmediate(resolve));

      expect(result).toBeDefined();
      expect(loggerError).toHaveBeenCalled();
    });

    it('should strip currentPassword before delegating to userService.update', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();
      const dto = { password: 'NewPassword1', currentPassword: 'CurrentPass1' };

      await controller.updateProfile(req, dto, res);

      expect(userServiceMock.update).toHaveBeenCalledWith(
        'user-1',
        { password: 'NewPassword1' },
        { ability: SYSTEM_ABILITY, expected: { password: 'verified-hash' } }
      );
    });

    it('passes the code to the step-up and strips it before userService.update', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();

      await controller.updateProfile(
        req,
        { password: 'NewPassword1', code: '123456' },
        res
      );

      expect(authServiceMock.assertStepUpForUser).toHaveBeenCalledWith(
        'user-1',
        {
          operation: STEP_UP_OPERATION.PASSWORD_SET,
          totpCode: '123456',
          auditContext: expect.anything()
        }
      );
      expect(userServiceMock.update).toHaveBeenCalledWith(
        'user-1',
        { password: 'NewPassword1' },
        { ability: SYSTEM_ABILITY, expected: { password: 'verified-hash' } }
      );
    });

    it('should propagate INVALID_CURRENT_PASSWORD when the step-up throws', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;
      const res = mockResponse();
      const dto = { password: 'NewPassword1', currentPassword: 'WrongPass1' };
      const httpErr = new HttpException(
        { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD },
        400
      );

      authServiceMock.assertStepUpForUser.mockRejectedValueOnce(httpErr);

      await expect(controller.updateProfile(req, dto, res)).rejects.toBe(
        httpErr
      );

      expect(userServiceMock.update).not.toHaveBeenCalled();
      expect(authServiceMock.revokeAllUserSessions).not.toHaveBeenCalled();
    });

    it('hands the re-authentication proof cookie to the step-up', async () => {
      // An account created through a provider holds no password, so the proof
      // is the only factor it can present before it binds one.
      const req = mockJwtRequest('user-1', 'admin@example.com', {
        '__Host-reauth_proof': 'proof'
      }) as JwtAuthRequest;
      const res = mockResponse();

      await controller.updateProfile(req, { password: 'NewPassword1' }, res);

      expect(authServiceMock.assertStepUpForUser).toHaveBeenCalledWith(
        'user-1',
        {
          reauthProof: 'proof',
          operation: STEP_UP_OPERATION.PASSWORD_SET,
          auditContext: stepUpAuditContext
        }
      );
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-reauth_proof', {
        secure: true,
        path: '/'
      });
    });

    it('clears each cookie once on a password change', async () => {
      const req = mockJwtRequest(
        'user-1',
        'admin@example.com'
      ) as JwtAuthRequest;
      const res = mockResponse();

      await controller.updateProfile(req, { password: 'NewPassword1' }, res);

      const cleared = res.clearCookie.mock.calls.map(
        ([name]: [string]) => name
      );

      expect(cleared).toEqual([...new Set(cleared)]);
      expect(cleared).toContain('__Host-reauth_proof');
    });

    it('keeps the proof cookie when the step-up refuses the request', async () => {
      const req = mockJwtRequest('user-1', 'admin@example.com', {
        '__Host-reauth_proof': 'proof'
      }) as JwtAuthRequest;
      const res = mockResponse();

      authServiceMock.assertStepUpForUser.mockRejectedValueOnce(
        new HttpException({ errorKey: ErrorKeys.AUTH.REAUTH_REQUIRED }, 400)
      );

      await expect(
        controller.updateProfile(req, { password: 'NewPassword1' }, res)
      ).rejects.toBeInstanceOf(HttpException);

      expect(res.clearCookie).not.toHaveBeenCalled();
    });
  });

  // ── getPermissions ────────────────────────────────────────────────

  describe('getPermissions', () => {
    it('should return packed rules and role names', async () => {
      const req = mockJwtRequest('user-1') as JwtAuthRequest;

      const result = await controller.getPermissions(req);

      expect(caslAbilityFactoryMock.resolveForUser).toHaveBeenCalledWith(
        'user-1'
      );
      expect(result).toEqual({
        roles: ['admin'],
        rules: [],
        mfaMandatory: false
      });
    });

    it('should report the two-factor demand the policy resolves', async () => {
      mfaPolicyMock.appliesTo.mockResolvedValue(true);
      const req = mockJwtRequest('user-1') as JwtAuthRequest;

      const result = await controller.getPermissions(req);

      expect(mfaPolicyMock.appliesTo).toHaveBeenCalledWith('user-1');
      expect(result.mfaMandatory).toBe(true);
    });
  });

  // ── verifyEmail ───────────────────────────────────────────────────

  describe('verifyEmail', () => {
    it('should delegate to authService.verifyEmail with the token and audit context', async () => {
      const dto = { token: 'verify-token-123' };
      const req = mockExpressRequest() as ExpressRequest;

      const result = await controller.verifyEmail(dto, req);

      expect(authServiceMock.verifyEmail).toHaveBeenCalledWith(
        'verify-token-123',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result).toEqual({ message: 'verified' });
    });
  });

  // ── resendVerification ────────────────────────────────────────────

  describe('resendVerification', () => {
    it('should delegate to authService.resendVerificationEmail with email and audit context', async () => {
      const dto = { email: 'resend@example.com' };
      const req = mockExpressRequest() as ExpressRequest;

      const result = await controller.resendVerification(dto, req);

      expect(authServiceMock.resendVerificationEmail).toHaveBeenCalledWith(
        'resend@example.com',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result).toEqual({ message: 'sent' });
    });

    // The route mails a caller-named address and rotates the stored token on
    // every call, so it carries the same soft captcha gate as its two mailing
    // siblings. Descriptor lookup instead of a direct method reference: the
    // handler is only a Reflect metadata target here, never invoked.
    it('carries the captcha gate, like register and forgot-password', () => {
      const guardsOf = (method: string): unknown[] =>
        (Reflect.getMetadata(
          GUARDS_METADATA,
          Object.getOwnPropertyDescriptor(AuthController.prototype, method)!
            .value as object
        ) as unknown[]) ?? [];

      expect(guardsOf('resendVerification')).toContain(CaptchaRequiredGuard);
      expect(guardsOf('register')).toContain(CaptchaRequiredGuard);
      expect(guardsOf('forgotPassword')).toContain(CaptchaRequiredGuard);
    });
  });

  // ── forgotPassword ────────────────────────────────────────────────

  describe('forgotPassword', () => {
    it('should delegate to authService.forgotPassword with email and audit context', async () => {
      const dto = { email: 'forgot@example.com' };
      const req = mockExpressRequest() as ExpressRequest;

      const result = await controller.forgotPassword(dto, req);

      expect(authServiceMock.forgotPassword).toHaveBeenCalledWith(
        'forgot@example.com',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result).toEqual({ message: 'sent' });
    });
  });

  // ── resetPassword ─────────────────────────────────────────────────

  describe('resetPassword', () => {
    it('should delegate to authService.resetPassword with token, password, and audit context', async () => {
      const dto = { token: 'reset-token-abc', password: 'NewPassword1' };
      const req = mockExpressRequest() as ExpressRequest;

      const result = await controller.resetPassword(dto, req);

      expect(authServiceMock.resetPassword).toHaveBeenCalledWith(
        'reset-token-abc',
        'NewPassword1',
        expect.objectContaining({ ip: '127.0.0.1' })
      );
      expect(result).toEqual({ message: 'reset' });
    });
  });
});
