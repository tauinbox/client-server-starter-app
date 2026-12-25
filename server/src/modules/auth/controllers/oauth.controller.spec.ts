import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Request as ExpressRequest, Response } from 'express';
import { OAuthController } from './oauth.controller';
import { ApiError } from '../../../common/errors/api-error';
import { CLIENT_URL } from '../providers/client-url.provider';
import { OAuthService } from '../services/oauth.service';
import { OAuthFlowService } from '../services/oauth-flow.service';
import { OAuthAccountService } from '../services/oauth-account.service';
import { PurposeTokenService } from '../services/purpose-token.service';
import { AuditService } from '../../audit/audit.service';
import { MailService } from '../../mail/mail.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { AuthService } from '../services/auth.service';
import { SignInCompletionService } from '../services/sign-in-completion.service';
import { UsersService } from '../../users/services/users.service';
import { OAuthProvider } from '../enums/oauth-provider.enum';
import { JwtAuthRequest } from '../types/auth.request';
import { OAuthUserProfile } from '../types/oauth-profile';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import {
  ErrorKeys,
  OAUTH_ERROR,
  STEP_UP_OPERATION,
  TOKEN_PURPOSE
} from '@app/shared/constants';
import { bindIntent } from '../utils/oauth-flow-intent';
import { createMockCache } from '../../../common/testing/cache.mock';
import { OAuthAuthenticationFailedException } from '../exceptions/oauth-authentication-failed.exception';
import { AccountRefusedException } from '../exceptions/account-refused.exception';
import { AuthCookies } from '../utils/auth-cookies';
import { OAuthFailureAudit } from '../utils/oauth-failure-audit';
import { ErrorCaptureService } from '../../error-tracking/error-capture.service';
import { AccessRefusalService } from '../../audit/access-refusal.service';
import { RegionRegistryService } from '../../core/region-registry/region-registry.service';
import { emailExistsConflict } from '../../users/utils/email-taken';

// Epoch milliseconds, as the `iatMs` of a purpose token is, and the same
// instant in seconds, as its `iat` is.
const LINK_TOKEN_ISSUED_AT_MS = Date.parse('2026-01-01T00:00:00.500Z');
const LINK_TOKEN_IAT = Math.floor(LINK_TOKEN_ISSUED_AT_MS / 1000);

function mockJwtRequest(
  userId: string,
  cookies: Record<string, string> = {}
): {
  user: JwtAuthRequest['user'];
  headers: Record<string, string>;
  cookies: Record<string, string>;
  ip: string;
} {
  return {
    user: {
      userId,
      email: 'test@example.com',
      sessionId: 'session-1'
    },
    headers: {},
    cookies,
    ip: '127.0.0.1'
  };
}

type MockedResponse = {
  redirect: jest.Mock;
  clearCookie: jest.Mock;
  cookie: jest.Mock;
};

function mockResponse(): MockedResponse & Response {
  return {
    redirect: jest.fn(),
    clearCookie: jest.fn(),
    cookie: jest.fn()
  } as MockedResponse & Response;
}

// The state that CookieStateStore minted for the flow under test. The link
// intent is consumable by the flow that carries this state and by no other.
const FLOW_STATE = 'a'.repeat(64);

// What loginWithOAuth resolves for an account with no second factor, and what
// the callback signs for it.
const OAUTH_USER = {
  id: '1',
  email: 'test@example.com',
  isActive: true,
  isEmailVerified: true
};
const SIGN_IN_DATA = { userId: '1', provider: OAuthProvider.GOOGLE };

function mockExpressRequest(
  user: OAuthUserProfile,
  cookies: Record<string, string> = {},
  state: string = FLOW_STATE
): ExpressRequest & { user: OAuthUserProfile } {
  // @ts-expect-error testing mock
  const req: ExpressRequest & { user: OAuthUserProfile } = {
    user,
    cookies,
    query: { state },
    headers: { 'user-agent': 'Mozilla/5.0 Test' },
    ip: '127.0.0.1'
  };

  return req;
}

/** Builds the cookie the store writes once a flow claims the intent. */
function linkCookie(token: string, state: string = FLOW_STATE) {
  return { '__Host-oauth_link': bindIntent(token, state) };
}

describe('OAuthController', () => {
  let controller: OAuthController;
  let jwtServiceMock: {
    sign: jest.Mock;
    verify: jest.Mock;
  };
  let oauthServiceMock: {
    loginWithOAuth: jest.Mock;
    linkOAuthToUser: jest.Mock;
    assertReauthenticated: jest.Mock;
    createOAuthUser: jest.Mock;
  };
  let oauthAccountServiceMock: {
    findByUserId: jest.Mock;
    unlinkProvider: jest.Mock;
  };
  let auditServiceMock: {
    logFireAndForget: jest.Mock;
  };
  let metricsServiceMock: { recordAuthEvent: jest.Mock };
  let mailServiceMock: { sendOAuthUnlinkedNotification: jest.Mock };
  let authServiceMock: {
    assertStepUpForUser: jest.Mock;
    endPresentedSession: jest.Mock;
    login: jest.Mock;
  };
  let usersServiceMock: { findById: jest.Mock };
  let configValues: Record<string, string | undefined>;

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    jwtServiceMock = {
      sign: jest.fn().mockReturnValue('signed-link-token'),
      verify: jest.fn().mockReturnValue({
        sub: 'user-1',
        email: 'test@example.com',
        purpose: TOKEN_PURPOSE.OAUTH_LINK,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS
      })
    };

    oauthServiceMock = {
      loginWithOAuth: jest.fn(),
      linkOAuthToUser: jest.fn().mockResolvedValue(undefined),
      assertReauthenticated: jest.fn().mockResolvedValue(undefined),
      createOAuthUser: jest.fn().mockResolvedValue(OAUTH_USER)
    };

    oauthAccountServiceMock = {
      findByUserId: jest.fn(),
      unlinkProvider: jest
        .fn()
        .mockResolvedValue({ email: 'owner@example.com', locale: 'ru' })
    };

    mailServiceMock = {
      sendOAuthUnlinkedNotification: jest.fn().mockResolvedValue(undefined)
    };

    auditServiceMock = {
      logFireAndForget: jest.fn()
    };

    metricsServiceMock = { recordAuthEvent: jest.fn() };

    authServiceMock = {
      assertStepUpForUser: jest.fn().mockResolvedValue(undefined),
      endPresentedSession: jest.fn().mockResolvedValue(undefined),
      login: jest.fn().mockResolvedValue({
        tokens: {
          access_token: 'token',
          refresh_token: 'refresh',
          expires_in: 3600
        },
        user: OAUTH_USER
      })
    };

    usersServiceMock = {
      findById: jest.fn().mockResolvedValue(OAUTH_USER)
    };

    configValues = {
      CLIENT_URL: 'http://localhost:4200',
      JWT_REFRESH_EXPIRATION: '604800',
      ENVIRONMENT: 'production',
      DATA_REGION: 'intl'
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OAuthController],
      providers: [
        PurposeTokenService,
        AuthCookies,
        OAuthFailureAudit,
        OAuthFlowService,
        { provide: ErrorCaptureService, useValue: { captureHttp: jest.fn() } },
        SignInCompletionService,
        { provide: UsersService, useValue: usersServiceMock },
        { provide: CLIENT_URL, useValue: configValues['CLIENT_URL'] },
        { provide: JwtService, useValue: jwtServiceMock },
        { provide: OAuthService, useValue: oauthServiceMock },
        { provide: OAuthAccountService, useValue: oauthAccountServiceMock },
        { provide: AuditService, useValue: auditServiceMock },
        { provide: MetricsService, useValue: metricsServiceMock },
        AccessRefusalService,
        { provide: MailService, useValue: mailServiceMock },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: AuthService, useValue: authServiceMock },
        {
          provide: RegionRegistryService,
          // An intl pool while no other region is public.
          useValue: {
            assertServesCountry: jest.fn((country: string) =>
              country === 'RU'
                ? Promise.reject(
                    new ApiError(
                      ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED,
                      'Accounts for this country are not available yet'
                    )
                  )
                : Promise.resolve()
            )
          } satisfies Pick<RegionRegistryService, 'assertServesCountry'>
        },
        { provide: CACHE_MANAGER, useValue: createMockCache() },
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
    }).compile();

    controller = module.get<OAuthController>(OAuthController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('getOAuthAccounts', () => {
    it('should return mapped OAuth accounts for user', async () => {
      const mockAccounts = [
        {
          id: '1',
          provider: 'google',
          providerId: '123',
          userId: 'user-1',
          createdAt: new Date('2024-01-01')
        }
      ];

      oauthAccountServiceMock.findByUserId.mockResolvedValue(mockAccounts);

      const result = await controller.getOAuthAccounts(
        mockJwtRequest('user-1') as JwtAuthRequest
      );

      expect(result).toEqual([
        { provider: 'google', createdAt: new Date('2024-01-01') }
      ]);
    });
  });

  describe('unlinkOAuth', () => {
    // The address comes from the row the service read under the row lock, not
    // from the request, and the send runs after that transaction commits.
    it('should notify the account owner that a provider was unlinked', async () => {
      await controller.unlinkOAuth(
        'google',
        mockJwtRequest('user-1') as JwtAuthRequest,
        {},
        mockResponse()
      );

      expect(
        mailServiceMock.sendOAuthUnlinkedNotification
      ).toHaveBeenCalledWith('owner@example.com', 'google', {
        locale: 'ru',
        ip: '127.0.0.1'
      });
    });

    it('should not notify when the unlink is rejected', async () => {
      oauthAccountServiceMock.unlinkProvider.mockRejectedValueOnce(
        new Error('last provider')
      );

      await expect(
        controller.unlinkOAuth(
          'google',
          mockJwtRequest('user-1') as JwtAuthRequest,
          {},
          mockResponse()
        )
      ).rejects.toThrow('last provider');

      expect(
        mailServiceMock.sendOAuthUnlinkedNotification
      ).not.toHaveBeenCalled();
    });

    it('should unlink successfully when the notification fails', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      mailServiceMock.sendOAuthUnlinkedNotification.mockRejectedValueOnce(
        new Error('smtp down')
      );

      const result = await controller.unlinkOAuth(
        'google',
        mockJwtRequest('user-1') as JwtAuthRequest,
        {},
        mockResponse()
      );

      await new Promise((resolve) => setImmediate(resolve));

      expect(result.message).toContain('unlinked');
      expect(loggerError).toHaveBeenCalled();
    });

    it('should delegate to the service and audit the unlink', async () => {
      const result = await controller.unlinkOAuth(
        'google',
        mockJwtRequest('user-1') as JwtAuthRequest,
        {},
        mockResponse()
      );

      expect(oauthAccountServiceMock.unlinkProvider).toHaveBeenCalledWith(
        'user-1',
        'google'
      );
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.OAUTH_UNLINK,
          details: { provider: 'google' }
        })
      );
      expect(result.message).toContain('unlinked');
    });

    it('should not write an audit row when the unlink is rejected', async () => {
      oauthAccountServiceMock.unlinkProvider.mockRejectedValue(
        new ApiError(
          ErrorKeys.AUTH.OAUTH_PROVIDER_NOT_LINKED,
          'No linked google account found'
        )
      );

      await expect(
        controller.unlinkOAuth(
          'google',
          mockJwtRequest('user-1') as JwtAuthRequest,
          {},
          mockResponse()
        )
      ).rejects.toThrow('No linked google account found');
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
    });

    it('demands a step-up bound to the unlink operation', async () => {
      const req = mockJwtRequest('user-1', {
        '__Host-reauth_proof': 'proof-token'
      });

      await controller.unlinkOAuth(
        'google',
        req as JwtAuthRequest,
        { currentPassword: 'CurrentPassword123' },
        mockResponse()
      );

      expect(authServiceMock.assertStepUpForUser).toHaveBeenCalledWith(
        'user-1',
        {
          currentPassword: 'CurrentPassword123',
          reauthProof: 'proof-token',
          operation: STEP_UP_OPERATION.OAUTH_UNLINK,
          auditContext: expect.anything()
        }
      );
    });

    it('clears the provider proof once the provider is removed', async () => {
      const res = mockResponse();

      await controller.unlinkOAuth(
        'google',
        mockJwtRequest('user-1', {
          '__Host-reauth_proof': 'proof-token'
        }) as JwtAuthRequest,
        {},
        res
      );

      expect(res.clearCookie).toHaveBeenCalledWith('__Host-reauth_proof', {
        secure: true,
        path: '/'
      });
    });

    it('keeps the provider proof when the unlink is rejected', async () => {
      oauthAccountServiceMock.unlinkProvider.mockRejectedValueOnce(
        new Error('last provider')
      );
      const res = mockResponse();

      await expect(
        controller.unlinkOAuth(
          'google',
          mockJwtRequest('user-1') as JwtAuthRequest,
          {},
          res
        )
      ).rejects.toThrow('last provider');

      expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('removes nothing when the step-up refuses the caller', async () => {
      authServiceMock.assertStepUpForUser.mockRejectedValue(
        new ApiError(
          ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD,
          'Current password is incorrect'
        )
      );

      await expect(
        controller.unlinkOAuth(
          'google',
          mockJwtRequest('user-1') as JwtAuthRequest,
          {},
          mockResponse()
        )
      ).rejects.toBeInstanceOf(HttpException);

      expect(oauthAccountServiceMock.unlinkProvider).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
      expect(
        mailServiceMock.sendOAuthUnlinkedNotification
      ).not.toHaveBeenCalled();
    });

    it('should throw when provider is invalid', async () => {
      await expect(
        controller.unlinkOAuth(
          'invalid-provider',
          mockJwtRequest('user-1') as JwtAuthRequest,
          {},
          mockResponse()
        )
      ).rejects.toThrow('Invalid OAuth provider');
      expect(oauthAccountServiceMock.unlinkProvider).not.toHaveBeenCalled();
    });
  });

  describe('initOAuthReauth', () => {
    it('signs the operation and the email of the caller into the intent', () => {
      const res = mockResponse();

      controller.initOAuthReauth(
        mockJwtRequest('user-1') as JwtAuthRequest,
        { operation: STEP_UP_OPERATION.EMAIL_CHANGE },
        res
      );

      expect(jwtServiceMock.sign).toHaveBeenCalledWith(
        {
          sub: 'user-1',
          email: 'test@example.com',
          purpose: TOKEN_PURPOSE.OAUTH_REAUTH,
          operation: STEP_UP_OPERATION.EMAIL_CHANGE,
          iatMs: expect.any(Number)
        },
        { expiresIn: 300 }
      );
    });
  });

  describe('initOAuthLink', () => {
    it('should set oauth_link cookie and return message', async () => {
      const res = mockResponse();
      const req = mockJwtRequest('user-1');

      const result = await controller.initOAuthLink(
        req as JwtAuthRequest,
        { currentPassword: 'CurrentPassword123' },
        res
      );

      expect(jwtServiceMock.sign).toHaveBeenCalledWith(
        {
          sub: 'user-1',
          email: 'test@example.com',
          purpose: TOKEN_PURPOSE.OAUTH_LINK,
          iatMs: expect.any(Number)
        },
        { expiresIn: 300 }
      );
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-oauth_link',
        'signed-link-token',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'lax',
          path: '/'
        })
      );
      expect(result).toEqual({ message: 'Link initiated' });
    });

    // A linked provider signs the account in and no recovery path removes it,
    // so a stolen session must not be able to plant one.
    it('demands a step-up bound to the link operation', async () => {
      const res = mockResponse();
      const req = mockJwtRequest('user-1', {
        '__Host-reauth_proof': 'proof-token'
      });

      await controller.initOAuthLink(
        req as JwtAuthRequest,
        { currentPassword: 'CurrentPassword123' },
        res
      );

      expect(authServiceMock.assertStepUpForUser).toHaveBeenCalledWith(
        'user-1',
        {
          currentPassword: 'CurrentPassword123',
          reauthProof: 'proof-token',
          operation: STEP_UP_OPERATION.OAUTH_LINK,
          auditContext: expect.anything()
        }
      );
    });

    it('mints no intent when the step-up refuses the caller', async () => {
      const res = mockResponse();
      const req = mockJwtRequest('user-1');

      authServiceMock.assertStepUpForUser.mockRejectedValue(
        new ApiError(
          ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD,
          'Current password is incorrect'
        )
      );

      await expect(
        controller.initOAuthLink(req as JwtAuthRequest, {}, res)
      ).rejects.toBeInstanceOf(HttpException);

      expect(jwtServiceMock.sign).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
      expect(res.clearCookie).not.toHaveBeenCalled();
    });

    it('clears the provider proof once the intent is minted', async () => {
      const res = mockResponse();
      const req = mockJwtRequest('user-1', {
        '__Host-reauth_proof': 'proof-token'
      });

      await controller.initOAuthLink(req as JwtAuthRequest, {}, res);

      expect(res.clearCookie).toHaveBeenCalledWith('__Host-reauth_proof', {
        secure: true,
        path: '/'
      });
    });
  });

  describe('handleOAuthCallback', () => {
    // The callback carries no refresh cookie, so it cannot end the session the
    // browser replaces. It signs who signed in and leaves the session to the
    // exchange.
    it('should sign the account into the oauth_data cookie and redirect without fragment on success', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue(OAUTH_USER);

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(mockExpressRequest(profile), res);

      // The id is what the exchange records, so a payload without one cannot
      // be tracked and a replay of it cannot be refused.
      const [signedPayload, signOptions] = jwtServiceMock.sign.mock
        .calls[0] as [
        { data: unknown; purpose: string; jti: string },
        { expiresIn: number }
      ];

      expect(signedPayload.data).toEqual(SIGN_IN_DATA);
      expect(authServiceMock.login).not.toHaveBeenCalled();
      expect(signedPayload.purpose).toBe(TOKEN_PURPOSE.OAUTH_DATA);
      expect(signedPayload.jti).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
      );
      expect(signOptions).toEqual({ expiresIn: 60 });
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-oauth_data',
        'signed-link-token',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'lax',
          path: '/'
        })
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/oauth/callback'
      );
    });

    // No account exists for the identity: the profile waits in its own cookie
    // until the user declares the country, and the exchange answers so.
    it('holds the profile of a new identity in the signup cookie and creates nothing', async () => {
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'new@example.com',
        name: 'New User',
        emailVerified: true
      };

      oauthServiceMock.loginWithOAuth.mockResolvedValue({
        signupProfile: profile
      });
      const res = mockResponse();

      await controller.googleCallback(mockExpressRequest(profile), res);

      const calls = jwtServiceMock.sign.mock.calls as [
        { purpose: string; jti: string; profile?: unknown; data?: unknown },
        { expiresIn: number }
      ][];
      const signup = calls.find(
        ([payload]) => payload.purpose === TOKEN_PURPOSE.OAUTH_SIGNUP
      );
      const data = calls.find(
        ([payload]) => payload.purpose === TOKEN_PURPOSE.OAUTH_DATA
      );

      expect(signup?.[0].profile).toEqual(profile);
      expect(signup?.[0].jti).toEqual(expect.any(String));
      expect(signup?.[1]).toEqual({ expiresIn: 600 });
      expect(data?.[0].data).toEqual({ residenceRequired: true });
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-oauth_signup',
        'signed-link-token',
        expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' })
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/oauth/callback'
      );
      expect(oauthServiceMock.createOAuthUser).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
    });

    // The provider proved one credential only. An enrolled account gets the
    // challenge in the cookie instead of a session, and no session is minted.
    it('should sign a challenge into the cookie when the account carries a second factor', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue({
        mfaRequired: true,
        mfaToken: 'pending-token',
        expiresIn: 300
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(mockExpressRequest(profile), res);

      const [signedPayload] = jwtServiceMock.sign.mock.calls[0] as [
        { data: unknown; purpose: string }
      ];

      expect(signedPayload.data).toEqual({
        mfaRequired: true,
        mfaToken: 'pending-token',
        expiresIn: 300
      });
      expect(signedPayload.purpose).toBe(TOKEN_PURPOSE.OAUTH_DATA);
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-oauth_data',
        'signed-link-token',
        expect.objectContaining({ path: '/' })
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/oauth/callback'
      );
    });

    it('should leave a missing email to the service, which signs a linked account in', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue({
        id: '1',
        email: 'linked@example.com'
      });
      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.VK,
        providerId: '123',
        email: '',
        name: 'Test User',
        emailVerified: false
      };

      await controller.vkCallback(mockExpressRequest(profile), res);

      expect(oauthServiceMock.loginWithOAuth).toHaveBeenCalledWith(
        profile,
        expect.anything()
      );
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/oauth/callback'
      );
    });

    it('should redirect to login with error when the service refuses a missing email', async () => {
      oauthServiceMock.loginWithOAuth.mockRejectedValue(
        new OAuthAuthenticationFailedException(OAUTH_ERROR.NO_EMAIL)
      );
      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.VK,
        providerId: '123',
        email: '',
        name: 'Test User',
        emailVerified: false
      };

      await controller.vkCallback(mockExpressRequest(profile), res);

      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/login?oauth_error=no_email'
      );
    });

    it('should redirect with email_already_registered when the service refuses a taken email', async () => {
      oauthServiceMock.loginWithOAuth.mockRejectedValue(
        new OAuthAuthenticationFailedException(
          OAUTH_ERROR.EMAIL_ALREADY_REGISTERED
        )
      );

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '999',
        email: 'taken@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(mockExpressRequest(profile), res);

      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/login?oauth_error=email_already_registered'
      );
      // Must NOT set the oauth_data cookie when login was rejected.
      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('redirects with email_not_verified and names the linked account in the row', async () => {
      oauthServiceMock.loginWithOAuth.mockRejectedValue(
        new OAuthAuthenticationFailedException(OAUTH_ERROR.EMAIL_NOT_VERIFIED, {
          accountId: 'user-1'
        })
      );
      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.FACEBOOK,
        providerId: 'fb-1',
        email: 'unverified@example.com',
        name: 'Test User',
        emailVerified: false
      };

      await controller.facebookCallback(mockExpressRequest(profile), res);

      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/login?oauth_error=email_not_verified'
      );
      expect(res.cookie).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_FAILURE,
          targetId: 'user-1',
          targetType: 'User',
          details: {
            method: 'oauth',
            provider: OAuthProvider.FACEBOOK,
            reason: OAUTH_ERROR.EMAIL_NOT_VERIFIED
          }
        })
      );
    });

    it('should redirect to login with error on exception', async () => {
      oauthServiceMock.loginWithOAuth.mockRejectedValue(new Error('DB error'));

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(mockExpressRequest(profile), res);

      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/login?oauth_error=auth_failed'
      );
    });

    describe('log level', () => {
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };
      const reauthIntent = {
        '__Host-oauth_reauth': bindIntent('reauth-token', FLOW_STATE)
      };

      function expectWarnOnly() {
        expect(Logger.prototype.warn).toHaveBeenCalledTimes(1);
        expect(Logger.prototype.error).not.toHaveBeenCalled();
      }

      it.each([
        [
          'an account refusal',
          new AccountRefusedException('1', 'account_deactivated')
        ],
        [
          'a provider failure',
          new OAuthAuthenticationFailedException(OAUTH_ERROR.NO_EMAIL)
        ]
      ])('logs %s of the sign-in at warn', async (_name, error) => {
        oauthServiceMock.loginWithOAuth.mockRejectedValue(error);

        await controller.googleCallback(
          mockExpressRequest(profile),
          mockResponse()
        );

        expectWarnOnly();
      });

      it('logs a refused link at warn', async () => {
        oauthServiceMock.linkOAuthToUser.mockRejectedValue(
          new AccountRefusedException('user-1', 'session_revoked')
        );

        await controller.googleCallback(
          mockExpressRequest(profile, linkCookie('valid-link-token')),
          mockResponse()
        );

        expectWarnOnly();
      });

      it('logs a link intent that does not verify at warn', async () => {
        jwtServiceMock.verify.mockImplementation(() => {
          throw new Error('invalid token');
        });

        await controller.googleCallback(
          mockExpressRequest(profile, linkCookie('expired-link-token')),
          mockResponse()
        );

        expectWarnOnly();
      });

      it('logs a refused re-authentication at warn', async () => {
        jwtServiceMock.verify.mockReturnValue({
          sub: 'user-1',
          purpose: TOKEN_PURPOSE.OAUTH_REAUTH,
          operation: STEP_UP_OPERATION.EMAIL_CHANGE,
          iat: LINK_TOKEN_IAT,
          iatMs: LINK_TOKEN_ISSUED_AT_MS
        });
        oauthServiceMock.assertReauthenticated.mockRejectedValue(
          new ApiError(
            ErrorKeys.AUTH.REAUTH_REQUIRED,
            'Re-authentication required'
          )
        );

        await controller.googleCallback(
          mockExpressRequest(profile, reauthIntent),
          mockResponse()
        );

        expectWarnOnly();
      });

      it('logs a fault at error with its stack', async () => {
        const fault = new Error('DB error');

        oauthServiceMock.linkOAuthToUser.mockRejectedValue(fault);

        await controller.googleCallback(
          mockExpressRequest(profile, linkCookie('valid-link-token')),
          mockResponse()
        );

        expect(Logger.prototype.error).toHaveBeenCalledWith(
          'OAuth link error via google',
          fault
        );
        expect(Logger.prototype.warn).not.toHaveBeenCalled();
      });
    });

    describe('audit trail', () => {
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'provider-claim@example.com',
        name: 'Test User',
        emailVerified: true
      };

      // The sign-in is not complete until the exchange issues the session,
      // which writes the success row.
      it('records no success row for an account the callback resolves', async () => {
        oauthServiceMock.loginWithOAuth.mockResolvedValue(OAUTH_USER);

        await controller.googleCallback(
          mockExpressRequest(profile),
          mockResponse()
        );

        expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
        expect(metricsServiceMock.recordAuthEvent).not.toHaveBeenCalled();
      });

      it('records no success row when the answer is a second-factor challenge', async () => {
        oauthServiceMock.loginWithOAuth.mockResolvedValue({
          mfaRequired: true,
          mfaToken: 'pending-token',
          expiresIn: 300
        });

        await controller.googleCallback(
          mockExpressRequest(profile),
          mockResponse()
        );

        expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
        expect(metricsServiceMock.recordAuthEvent).not.toHaveBeenCalled();
      });

      it.each([
        [
          'a refused provider profile',
          new OAuthAuthenticationFailedException(OAUTH_ERROR.NO_EMAIL),
          OAUTH_ERROR.NO_EMAIL
        ],
        ['an unexpected error', new Error('DB error'), 'unexpected_error']
      ])(
        'records a failure row for %s without the provider address',
        async (_label, error, reason) => {
          oauthServiceMock.loginWithOAuth.mockRejectedValue(error);

          await controller.googleCallback(
            mockExpressRequest(profile),
            mockResponse()
          );

          expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
            action: AuditAction.USER_LOGIN_FAILURE,
            details: {
              method: 'oauth',
              provider: OAuthProvider.GOOGLE,
              reason
            },
            context: { ip: '127.0.0.1', requestId: undefined }
          });
          expect(metricsServiceMock.recordAuthEvent).toHaveBeenCalledWith(
            'login_failure'
          );
        }
      );

      it.each(['account_deactivated', 'account_not_found'] as const)(
        'names the account and writes the reason %s for a refused account',
        async (refusal) => {
          oauthServiceMock.loginWithOAuth.mockRejectedValue(
            new AccountRefusedException('user-1', refusal)
          );

          await controller.googleCallback(
            mockExpressRequest(profile),
            mockResponse()
          );

          expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
            action: AuditAction.USER_LOGIN_FAILURE,
            targetId: 'user-1',
            targetType: 'User',
            details: {
              method: 'oauth',
              provider: OAuthProvider.GOOGLE,
              reason: refusal
            },
            context: { ip: '127.0.0.1', requestId: undefined }
          });
        }
      );
    });

    it('should link OAuth account when oauth_link cookie is present', async () => {
      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '456',
        email: 'different@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(
        mockExpressRequest(profile, linkCookie('valid-link-token')),
        res
      );

      expect(jwtServiceMock.verify).toHaveBeenCalledWith('valid-link-token');
      expect(oauthServiceMock.linkOAuthToUser).toHaveBeenCalledWith(
        'user-1',
        { provider: OAuthProvider.GOOGLE, providerId: '456' },
        {
          linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS,
          auditContext: expect.objectContaining({ ip: '127.0.0.1' })
        }
      );
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_link', {
        secure: true,
        path: '/'
      });
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/profile?oauth_linked=google'
      );
    });

    // The service compares the issue time against the last session revocation,
    // so a token that carries none must be refused, never linked on trust.
    it('should not link the account when the token carries no issue time', async () => {
      jwtServiceMock.verify.mockReturnValue({
        sub: 'user-1',
        purpose: TOKEN_PURPOSE.OAUTH_LINK
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '456',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(
        mockExpressRequest(profile, linkCookie('link-token-without-iat')),
        res
      );

      expect(oauthServiceMock.linkOAuthToUser).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/profile?oauth_error=link_failed'
      );
    });

    // Regression: every token is signed with the same key, so the link flow
    // must reject one minted for a different purpose rather than trusting `sub`
    it('should not link the account when the token was minted for another purpose', async () => {
      jwtServiceMock.verify.mockReturnValue({
        sub: 'user-1',
        purpose: TOKEN_PURPOSE.ACCESS
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '456',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(
        mockExpressRequest(profile, linkCookie('access-token')),
        res
      );

      expect(oauthServiceMock.linkOAuthToUser).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/profile?oauth_error=link_failed'
      );
    });

    it('should redirect to profile with an actor-less row when link token is invalid', async () => {
      jwtServiceMock.verify.mockImplementation(() => {
        throw new Error('invalid token');
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '456',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(
        mockExpressRequest(profile, linkCookie('bad-token')),
        res
      );

      expect(res.clearCookie).toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/profile?oauth_error=link_failed'
      );
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledTimes(1);
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
        action: AuditAction.OAUTH_LINK_FAILURE,
        details: { provider: OAuthProvider.GOOGLE, reason: 'intent_invalid' },
        context: { ip: '127.0.0.1', requestId: undefined }
      });
    });

    it.each([
      [
        new ApiError(ErrorKeys.AUTH.OAUTH_ALREADY_LINKED, 'Already linked'),
        'identity_linked_elsewhere'
      ],
      [
        new ApiError(
          ErrorKeys.AUTH.OAUTH_PROVIDER_ALREADY_LINKED,
          'Provider already linked'
        ),
        'provider_already_linked'
      ],
      [
        new AccountRefusedException('user-1', 'session_revoked'),
        'session_revoked'
      ]
    ])(
      'should audit a link that the service refuses with %s',
      async (error, reason) => {
        oauthServiceMock.linkOAuthToUser.mockRejectedValue(error);

        const res = mockResponse();
        const profile: OAuthUserProfile = {
          provider: OAuthProvider.GOOGLE,
          providerId: '456',
          email: 'other@example.com',
          name: 'Other User',
          emailVerified: true
        };

        await controller.googleCallback(
          mockExpressRequest(profile, linkCookie('valid-link-token')),
          res
        );

        expect(res.redirect).toHaveBeenCalledWith(
          'http://localhost:4200/profile?oauth_error=link_failed'
        );
        expect(auditServiceMock.logFireAndForget).toHaveBeenCalledTimes(1);
        expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
          action: AuditAction.OAUTH_LINK_FAILURE,
          actorId: 'user-1',
          actorEmail: 'test@example.com',
          targetId: 'user-1',
          targetType: 'User',
          details: { provider: OAuthProvider.GOOGLE, reason },
          context: { ip: '127.0.0.1', requestId: undefined }
        });
      }
    );

    describe('re-authentication', () => {
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '789',
        email: 'other@example.com',
        name: 'Other User',
        emailVerified: true
      };

      function reauthCookie(token: string) {
        return { '__Host-oauth_reauth': bindIntent(token, FLOW_STATE) };
      }

      beforeEach(() => {
        jwtServiceMock.verify.mockReturnValue({
          sub: 'user-1',
          email: 'test@example.com',
          purpose: TOKEN_PURPOSE.OAUTH_REAUTH,
          operation: STEP_UP_OPERATION.EMAIL_CHANGE,
          iat: LINK_TOKEN_IAT,
          iatMs: LINK_TOKEN_ISSUED_AT_MS
        });
      });

      it.each([
        [
          new ApiError(
            ErrorKeys.AUTH.REAUTH_REQUIRED,
            'Re-authentication required'
          ),
          'identity_not_linked'
        ],
        [
          new AccountRefusedException('user-1', 'session_revoked'),
          'session_revoked'
        ]
      ])(
        'should audit a re-authentication that the service refuses with %s',
        async (error, reason) => {
          oauthServiceMock.assertReauthenticated.mockRejectedValue(error);
          const res = mockResponse();

          await controller.googleCallback(
            mockExpressRequest(profile, reauthCookie('reauth-token')),
            res
          );

          expect(res.redirect).toHaveBeenCalledWith(
            'http://localhost:4200/profile?oauth_error=reauth_failed'
          );
          expect(auditServiceMock.logFireAndForget).toHaveBeenCalledTimes(1);
          expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
            action: AuditAction.STEP_UP_FAILURE,
            actorId: 'user-1',
            actorEmail: 'test@example.com',
            targetId: 'user-1',
            targetType: 'User',
            details: {
              operation: STEP_UP_OPERATION.EMAIL_CHANGE,
              factor: 'reauth_proof',
              provider: OAuthProvider.GOOGLE,
              reason
            },
            context: { ip: '127.0.0.1', requestId: undefined }
          });
        }
      );

      it('should write an actor-less row when the intent does not verify', async () => {
        jwtServiceMock.verify.mockImplementation(() => {
          throw new Error('invalid token');
        });
        const res = mockResponse();

        await controller.googleCallback(
          mockExpressRequest(profile, reauthCookie('bad-token')),
          res
        );

        expect(res.redirect).toHaveBeenCalledWith(
          'http://localhost:4200/profile?oauth_error=reauth_failed'
        );
        expect(auditServiceMock.logFireAndForget).toHaveBeenCalledTimes(1);
        expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
          action: AuditAction.STEP_UP_FAILURE,
          details: {
            factor: 'reauth_proof',
            provider: OAuthProvider.GOOGLE,
            reason: 'intent_invalid'
          },
          context: { ip: '127.0.0.1', requestId: undefined }
        });
      });

      it('should write no audit row when the re-authentication succeeds', async () => {
        const res = mockResponse();

        await controller.googleCallback(
          mockExpressRequest(profile, reauthCookie('reauth-token')),
          res
        );

        expect(res.redirect).toHaveBeenCalledWith(
          'http://localhost:4200/profile?reauth=ok'
        );
        expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
      });
    });

    it('should use loginWithOAuth when no link cookie present', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue(OAUTH_USER);

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '123',
        email: 'test@example.com',
        name: 'Test User',
        emailVerified: true
      };

      await controller.googleCallback(mockExpressRequest(profile), res);

      expect(oauthServiceMock.loginWithOAuth).toHaveBeenCalledWith(profile, {
        ip: '127.0.0.1',
        requestId: undefined
      });
      expect(oauthServiceMock.linkOAuthToUser).not.toHaveBeenCalled();
    });

    // The link cookie names a user, never a flow. Somebody who signs in at an
    // abandoned browser starts their own flow, so their callback must stay a
    // sign-in rather than hand their identity to the account that walked away.
    it('should sign in, not link, when the intent belongs to another flow', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue({
        id: '2',
        email: 'stranger@example.com'
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: 'stranger-456',
        email: 'stranger@example.com',
        name: 'Stranger Person',
        emailVerified: true
      };

      const abandonedState = 'b'.repeat(64);

      await controller.googleCallback(
        mockExpressRequest(
          profile,
          linkCookie('valid-link-token', abandonedState)
        ),
        res
      );

      expect(oauthServiceMock.linkOAuthToUser).not.toHaveBeenCalled();
      expect(oauthServiceMock.loginWithOAuth).toHaveBeenCalledWith(profile, {
        ip: '127.0.0.1',
        requestId: undefined
      });
      // The abandoned flow may still finish, so its intent is left in place.
      expect(res.clearCookie).not.toHaveBeenCalled();
    });

    // An intent that reaches a callback without passing through the store
    // belongs to no flow, so nothing may consume it.
    it('should sign in, not link, when the intent is bound to no flow', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue({
        id: '2',
        email: 'stranger@example.com'
      });

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: 'stranger-456',
        email: 'stranger@example.com',
        name: 'Stranger Person',
        emailVerified: true
      };

      await controller.googleCallback(
        mockExpressRequest(profile, {
          '__Host-oauth_link': 'valid-link-token'
        }),
        res
      );

      expect(oauthServiceMock.linkOAuthToUser).not.toHaveBeenCalled();
      expect(oauthServiceMock.loginWithOAuth).toHaveBeenCalledWith(profile, {
        ip: '127.0.0.1',
        requestId: undefined
      });
    });
  });

  describe('signUpWithOAuth', () => {
    const PROFILE: OAuthUserProfile = {
      provider: OAuthProvider.GOOGLE,
      providerId: '123',
      email: 'new@example.com',
      name: 'New User',
      emailVerified: true
    };
    const SIGNUP_COOKIE = { '__Host-oauth_signup': 'signed-signup' };

    const signupRequest = (cookies: Record<string, string> = SIGNUP_COOKIE) =>
      mockExpressRequest({} as OAuthUserProfile, cookies);

    beforeEach(() => {
      jwtServiceMock.verify.mockReturnValue({
        profile: PROFILE,
        purpose: TOKEN_PURPOSE.OAUTH_SIGNUP,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'signup-id'
      });
    });

    it('creates the account with the declared country and signs it in', async () => {
      const res = mockResponse();

      const result = await controller.signUpWithOAuth(
        signupRequest(),
        { residenceCountry: 'DE' },
        res
      );

      expect(jwtServiceMock.verify).toHaveBeenCalledWith('signed-signup');
      expect(oauthServiceMock.createOAuthUser).toHaveBeenCalledWith(PROFILE, {
        residenceCountry: 'DE',
        auditContext: { ip: '127.0.0.1', requestId: undefined }
      });
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_signup', {
        secure: true,
        path: '/'
      });
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_SUCCESS,
          details: { method: 'oauth', provider: OAuthProvider.GOOGLE }
        })
      );
      expect(result).toEqual({
        tokens: { access_token: 'token', expires_in: 3600 },
        user: OAUTH_USER
      });
    });

    it('refuses with missingOauthData when the request has no signup cookie', async () => {
      await expect(
        controller.signUpWithOAuth(
          signupRequest({}),
          { residenceCountry: 'DE' },
          mockResponse()
        )
      ).rejects.toMatchObject({ errorKey: ErrorKeys.AUTH.MISSING_OAUTH_DATA });
      expect(oauthServiceMock.createOAuthUser).not.toHaveBeenCalled();
    });

    const stamp = { iat: LINK_TOKEN_IAT, iatMs: LINK_TOKEN_ISSUED_AT_MS };

    it.each([
      ['does not verify', null],
      [
        'has no token id',
        { profile: PROFILE, purpose: TOKEN_PURPOSE.OAUTH_SIGNUP, ...stamp }
      ],
      // A signed token of another flow, such as the oauth_data handoff, is
      // not a signup profile.
      [
        'carries another purpose',
        {
          profile: PROFILE,
          jti: 'signup-id',
          purpose: TOKEN_PURPOSE.OAUTH_DATA,
          ...stamp
        }
      ]
    ])(
      'refuses with invalidOauthData when the cookie %s',
      async (_label, payload) => {
        jwtServiceMock.verify.mockReturnValue(payload);
        const res = mockResponse();

        await expect(
          controller.signUpWithOAuth(
            signupRequest(),
            { residenceCountry: 'DE' },
            res
          )
        ).rejects.toMatchObject({
          errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA
        });
        expect(res.clearCookie).toHaveBeenCalledWith(
          '__Host-oauth_signup',
          expect.anything()
        );
        expect(oauthServiceMock.createOAuthUser).not.toHaveBeenCalled();
      }
    );

    // The cookie stays, so the user can correct the country without a second
    // provider round trip; nothing is created and no row is written.
    it('refuses a country of a region with no cell and keeps the cookie', async () => {
      const res = mockResponse();

      await expect(
        controller.signUpWithOAuth(
          signupRequest(),
          { residenceCountry: 'RU' },
          res
        )
      ).rejects.toMatchObject({
        errorKey: ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED
      });
      expect(res.clearCookie).not.toHaveBeenCalled();
      expect(oauthServiceMock.createOAuthUser).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();

      await controller.signUpWithOAuth(
        signupRequest(),
        { residenceCountry: 'DE' },
        mockResponse()
      );
      expect(oauthServiceMock.createOAuthUser).toHaveBeenCalledTimes(1);
    });

    // Clearing the cookie spends it in one browser only; a captured value is
    // refused by the server once it was used.
    it('refuses a second use of the same signup cookie', async () => {
      await controller.signUpWithOAuth(
        signupRequest(),
        { residenceCountry: 'DE' },
        mockResponse()
      );

      await expect(
        controller.signUpWithOAuth(
          signupRequest(),
          { residenceCountry: 'DE' },
          mockResponse()
        )
      ).rejects.toMatchObject({ errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA });
      expect(oauthServiceMock.createOAuthUser).toHaveBeenCalledTimes(1);
    });

    it('writes the row of a taken address when the address was taken after the callback', async () => {
      oauthServiceMock.createOAuthUser.mockRejectedValueOnce(
        emailExistsConflict()
      );

      await expect(
        controller.signUpWithOAuth(
          signupRequest(),
          { residenceCountry: 'DE' },
          mockResponse()
        )
      ).rejects.toMatchObject({ errorKey: ErrorKeys.USERS.EMAIL_EXISTS });
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
        action: AuditAction.USER_LOGIN_FAILURE,
        details: {
          method: 'oauth',
          provider: OAuthProvider.GOOGLE,
          reason: OAUTH_ERROR.EMAIL_ALREADY_REGISTERED
        },
        context: { ip: '127.0.0.1', requestId: undefined }
      });
      expect(authServiceMock.login).not.toHaveBeenCalled();
    });

    // The gate of the password sign-in: the account exists and the mail is
    // sent, but no session until the owner of the mailbox opens the link.
    it('refuses the session of a new account whose address the provider did not assert', async () => {
      oauthServiceMock.createOAuthUser.mockResolvedValueOnce({
        ...OAUTH_USER,
        isEmailVerified: false
      });
      const res = mockResponse();

      await expect(
        controller.signUpWithOAuth(
          signupRequest(),
          { residenceCountry: 'DE' },
          res
        )
      ).rejects.toMatchObject({
        errorKey: ErrorKeys.AUTH.EMAIL_NOT_VERIFIED
      });
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
        action: AuditAction.USER_LOGIN_FAILURE,
        targetId: '1',
        targetType: 'User',
        details: {
          method: 'oauth',
          provider: OAuthProvider.GOOGLE,
          reason: OAUTH_ERROR.EMAIL_NOT_VERIFIED
        },
        context: { ip: '127.0.0.1', requestId: undefined }
      });
      expect(authServiceMock.login).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
    });
  });

  describe('exchangeOAuthData', () => {
    it('answers that the residence is required, with no session, for a new identity', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: { residenceRequired: true },
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });
      const res = mockResponse();

      const result = await controller.exchangeOAuthData(
        mockExpressRequest({} as OAuthUserProfile, {
          '__Host-oauth_data': 'signed-jwt'
        }),
        res
      );

      expect(result).toEqual({ residenceRequired: true });
      expect(usersServiceMock.findById).not.toHaveBeenCalled();
      expect(authServiceMock.login).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
    });

    it('should set refresh_token cookie and return auth data without refresh_token', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });
      const res = mockResponse();

      const result = await controller.exchangeOAuthData(req, res);

      expect(jwtServiceMock.verify).toHaveBeenCalledWith('signed-jwt');
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_data', {
        secure: true,
        path: '/'
      });
      expect(res.cookie).toHaveBeenCalledWith(
        '__Host-refresh_token',
        'refresh',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'strict',
          path: '/'
        })
      );
      expect(usersServiceMock.findById).toHaveBeenCalledWith('1');
      expect(authServiceMock.login).toHaveBeenCalledWith(OAUTH_USER, {
        userAgent: 'Mozilla/5.0 Test',
        ipAddress: '127.0.0.1'
      });
      expect(result).toEqual({
        tokens: { access_token: 'token', expires_in: 3600 },
        user: OAUTH_USER
      });
    });

    it('records the success row and metric once the session is issued', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });

      await controller.exchangeOAuthData(
        mockExpressRequest({} as OAuthUserProfile, {
          '__Host-oauth_data': 'signed-jwt'
        }),
        mockResponse()
      );

      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith({
        action: AuditAction.USER_LOGIN_SUCCESS,
        actorId: '1',
        actorEmail: 'test@example.com',
        targetId: '1',
        targetType: 'User',
        details: { method: 'oauth', provider: OAuthProvider.GOOGLE },
        context: { ip: '127.0.0.1', requestId: undefined }
      });
      expect(metricsServiceMock.recordAuthEvent).toHaveBeenCalledWith(
        'login_success'
      );
    });

    // Deactivated, deleted or recovered between the callback and the exchange.
    // The refusal is the one a bad cookie gets, so it tells nothing about the
    // account.
    it.each([
      ['deactivated', { ...OAUTH_USER, isActive: false }],
      ['gone', null],
      [
        'recovered',
        {
          ...OAUTH_USER,
          tokenRevokedAt: new Date((LINK_TOKEN_IAT + 1) * 1000)
        }
      ],
      // Regression: a whole-second floor accepted the cookie here.
      [
        'signed out everywhere later in the second of the cookie',
        {
          ...OAUTH_USER,
          tokenRevokedAt: new Date(LINK_TOKEN_ISSUED_AT_MS + 200)
        }
      ]
    ])(
      'issues no session when the account is %s by the exchange',
      async (_label, user) => {
        usersServiceMock.findById.mockResolvedValue(user);
        jwtServiceMock.verify.mockReturnValue({
          data: SIGN_IN_DATA,
          purpose: TOKEN_PURPOSE.OAUTH_DATA,
          iat: LINK_TOKEN_IAT,
          iatMs: LINK_TOKEN_ISSUED_AT_MS,
          jti: 'token-id'
        });
        const res = mockResponse();

        await expect(
          controller.exchangeOAuthData(
            mockExpressRequest({} as OAuthUserProfile, {
              '__Host-oauth_data': 'signed-jwt',
              '__Host-refresh_token': 'previous-refresh-token'
            }),
            res
          )
        ).rejects.toMatchObject({
          status: HttpStatus.UNAUTHORIZED,
          response: { errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA }
        });
        expect(authServiceMock.login).not.toHaveBeenCalled();
        expect(authServiceMock.endPresentedSession).not.toHaveBeenCalled();
        expect(res.cookie).not.toHaveBeenCalled();
      }
    );

    // No session exists behind a challenge, so the exchange must hand the
    // challenge through and plant no refresh cookie.
    it('should return the challenge and set no refresh cookie', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: { mfaRequired: true, mfaToken: 'pending-token', expiresIn: 300 },
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });
      const res = mockResponse();

      const result = await controller.exchangeOAuthData(req, res);

      expect(result).toEqual({
        mfaRequired: true,
        mfaToken: 'pending-token',
        expiresIn: 300
      });
      expect(res.clearCookie).toHaveBeenCalledWith('__Host-oauth_data', {
        secure: true,
        path: '/'
      });
      expect(res.cookie).not.toHaveBeenCalled();
      // The browser keeps its cookie until the second factor is met.
      expect(authServiceMock.endPresentedSession).not.toHaveBeenCalled();
      expect(authServiceMock.login).not.toHaveBeenCalled();
    });

    // The provider redirect carries no refresh cookie, so this request is where
    // the old session ends, and it must end before the new one is counted
    // against the session limit.
    it('ends the session of the refresh cookie the browser presented before it issues the new one', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt',
        '__Host-refresh_token': 'previous-refresh-token'
      });
      const res = mockResponse();

      await controller.exchangeOAuthData(req, res);

      expect(authServiceMock.endPresentedSession).toHaveBeenCalledWith(
        'previous-refresh-token'
      );
      expect(
        authServiceMock.endPresentedSession.mock.invocationCallOrder[0]
      ).toBeLessThan(authServiceMock.login.mock.invocationCallOrder[0]);
    });

    it('ends no session when the OAuth data is refused', async () => {
      jwtServiceMock.verify.mockImplementation(() => {
        throw new Error('invalid signature');
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'forged-jwt',
        '__Host-refresh_token': 'previous-refresh-token'
      });
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        HttpException
      );
      expect(authServiceMock.endPresentedSession).not.toHaveBeenCalled();
      expect(authServiceMock.login).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when cookie is missing', async () => {
      const req = mockExpressRequest({} as OAuthUserProfile, {});
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        'Missing OAuth data'
      );
    });

    // Regression: clearing the cookie only spends the credential in the
    // caller's browser. A value captured before the exchange used to mint a
    // second independent session inside the 60-second lifetime of the token.
    it('should refuse a replayed payload and set no second refresh cookie', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'replayed-token-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });

      const first = mockResponse();

      await controller.exchangeOAuthData(req, first);
      expect(first.cookie).toHaveBeenCalledWith(
        '__Host-refresh_token',
        'refresh',
        expect.any(Object)
      );

      const replay = mockResponse();

      await expect(controller.exchangeOAuthData(req, replay)).rejects.toThrow(
        'Invalid or expired OAuth data'
      );
      expect(replay.cookie).not.toHaveBeenCalled();
      expect(auditServiceMock.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.USER_LOGIN_FAILURE,
          targetId: SIGN_IN_DATA.userId,
          details: {
            method: 'oauth',
            provider: SIGN_IN_DATA.provider,
            reason: 'oauth_data_replay'
          }
        })
      );
    });

    // The handoff of a sign-up names no account, so there is none to audit.
    it('writes no row for a replayed cookie of a sign-up', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: { residenceRequired: true },
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'replayed-signup-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });

      await controller.exchangeOAuthData(req, mockResponse());
      await expect(
        controller.exchangeOAuthData(req, mockResponse())
      ).rejects.toMatchObject({ errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA });
      expect(auditServiceMock.logFireAndForget).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when the payload carries no token id', async () => {
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        'Invalid or expired OAuth data'
      );
      expect(res.cookie).not.toHaveBeenCalled();
    });

    // Regression: a missing JWT_REFRESH_EXPIRATION must fail loudly. The
    // pre-fix code computed a NaN maxAge and silently set a session cookie.
    it('should throw a configuration error and set no cookie when JWT_REFRESH_EXPIRATION is missing', async () => {
      delete configValues['JWT_REFRESH_EXPIRATION'];
      jwtServiceMock.verify.mockReturnValue({
        data: SIGN_IN_DATA,
        purpose: TOKEN_PURPOSE.OAUTH_DATA,
        iat: LINK_TOKEN_IAT,
        iatMs: LINK_TOKEN_ISSUED_AT_MS,
        jti: 'token-id'
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'signed-jwt'
      });
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        'JWT_REFRESH_EXPIRATION'
      );
      expect(res.cookie).not.toHaveBeenCalled();
    });

    // A sibling host can plant the bare name for the parent domain.
    it('should ignore a bare oauth_data cookie outside local', async () => {
      const req = mockExpressRequest({} as OAuthUserProfile, {
        oauth_data: 'signed-jwt'
      });
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        'Missing OAuth data'
      );
      expect(jwtServiceMock.verify).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when JWT is expired', async () => {
      jwtServiceMock.verify.mockImplementation(() => {
        throw new Error('jwt expired');
      });

      const req = mockExpressRequest({} as OAuthUserProfile, {
        '__Host-oauth_data': 'expired-jwt'
      });
      const res = mockResponse();

      await expect(controller.exchangeOAuthData(req, res)).rejects.toThrow(
        'Invalid or expired OAuth data'
      );
    });
  });

  describe('facebookCallback', () => {
    it('should delegate to handleOAuthCallback and redirect on success', async () => {
      oauthServiceMock.loginWithOAuth.mockResolvedValue(OAUTH_USER);

      const res = mockResponse();
      const profile: OAuthUserProfile = {
        provider: OAuthProvider.GOOGLE,
        providerId: '789',
        email: 'fb@example.com',
        name: 'Face Book',
        emailVerified: true
      };

      await controller.facebookCallback(mockExpressRequest(profile), res);

      expect(res.redirect).toHaveBeenCalledWith(
        'http://localhost:4200/oauth/callback'
      );
    });
  });
});
