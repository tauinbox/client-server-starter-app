import { Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  ErrorKeys,
  OAUTH_ERROR,
  STEP_UP_OPERATION
} from '@app/shared/constants';
import { createMockCache } from '../../../common/testing/cache.mock';
import { isolatedConfig } from '../../../common/testing/isolated-config';
import { AuditService } from '../../audit/audit.service';
import { RegionRegistryService } from '../../core/region-registry/region-registry.service';
import { MailService } from '../../mail/mail.service';
import { UsersService } from '../../users/services/users.service';
import {
  OAUTH_DATA_COOKIE,
  OAUTH_SIGNUP_COOKIE,
  REAUTH_PROOF_COOKIE
} from '../constants/oauth.constants';
import { OAuthProvider } from '../enums/oauth-provider.enum';
import { OAuthFailureAudit } from '../utils/oauth-failure-audit';
import { AuthService } from './auth.service';
import { OAuthAccountService } from './oauth-account.service';
import { OAuthFlowService } from './oauth-flow.service';
import { OAuthService } from './oauth.service';
import { PurposeTokenService } from './purpose-token.service';

const context = { ip: '127.0.0.1' };
const actor = {
  actorId: 'user-1',
  actorEmail: 'user@example.com',
  context
};
const profile = {
  provider: OAuthProvider.GOOGLE,
  providerId: 'google-1',
  email: 'user@example.com',
  name: 'User',
  emailVerified: true
};
const account = {
  id: 'user-1',
  isActive: true,
  isEmailVerified: true,
  tokenRevokedAt: null,
  deletedAt: null
};

describe('OAuthFlowService', () => {
  let service: OAuthFlowService;
  let oauthService: {
    loginWithOAuth: jest.Mock;
    linkOAuthToUser: jest.Mock;
    assertReauthenticated: jest.Mock;
    createOAuthUser: jest.Mock;
  };
  let failureAudit: Record<
    'loginFailure' | 'linkFailure' | 'stepUpFailure' | 'replayedExchange',
    jest.Mock
  >;
  let assertStepUpForUser: jest.Mock;
  let unlinkProvider: jest.Mock;
  let assertServesCountry: jest.Mock;

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();

    oauthService = {
      loginWithOAuth: jest.fn().mockResolvedValue(account),
      linkOAuthToUser: jest.fn().mockResolvedValue(undefined),
      assertReauthenticated: jest.fn().mockResolvedValue(undefined),
      createOAuthUser: jest.fn().mockResolvedValue(account)
    };
    failureAudit = {
      loginFailure: jest.fn(),
      linkFailure: jest.fn(),
      stepUpFailure: jest.fn(),
      replayedExchange: jest.fn()
    };
    assertStepUpForUser = jest.fn().mockResolvedValue(undefined);
    unlinkProvider = jest
      .fn()
      .mockResolvedValue({ email: 'user@example.com', locale: 'en' });
    assertServesCountry = jest.fn().mockResolvedValue(undefined);

    const module = await Test.createTestingModule({
      providers: [
        OAuthFlowService,
        PurposeTokenService,
        { provide: ConfigService, useValue: isolatedConfig() },
        {
          provide: JwtService,
          useValue: new JwtService({ secret: 'test-secret' })
        },
        { provide: OAuthService, useValue: oauthService },
        { provide: OAuthAccountService, useValue: { unlinkProvider } },
        { provide: AuthService, useValue: { assertStepUpForUser } },
        {
          provide: UsersService,
          useValue: { findById: jest.fn().mockResolvedValue(account) }
        },
        { provide: RegionRegistryService, useValue: { assertServesCountry } },
        { provide: OAuthFailureAudit, useValue: failureAudit },
        { provide: AuditService, useValue: { logFireAndForget: jest.fn() } },
        {
          provide: MailService,
          useValue: {
            sendOAuthUnlinkedNotification: jest
              .fn()
              .mockResolvedValue(undefined)
          }
        },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: CACHE_MANAGER, useValue: createMockCache() }
      ]
    }).compile();

    service = module.get(OAuthFlowService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function callbackCookie(base: string): Promise<string> {
    const { cookies } = await service.completeCallback(profile, {
      flow: { kind: 'login' },
      context
    });
    const cookie = cookies.find((candidate) => candidate.base === base);

    if (!cookie) throw new Error(`The callback set no ${base} cookie`);

    return cookie.value;
  }

  describe('sign-in', () => {
    it('hands the account to the exchange once', async () => {
      const cookie = await callbackCookie(OAUTH_DATA_COOKIE);

      await expect(service.exchange(cookie, context)).resolves.toEqual({
        user: account,
        provider: OAuthProvider.GOOGLE
      });
      await expect(service.exchange(cookie, context)).rejects.toMatchObject({
        errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA
      });
      expect(failureAudit.replayedExchange).toHaveBeenCalledTimes(1);
    });

    it('answers a failed callback with the login page and no cookie', async () => {
      oauthService.loginWithOAuth.mockRejectedValue(new Error('db'));

      await expect(
        service.completeCallback(profile, { flow: { kind: 'login' }, context })
      ).resolves.toEqual({
        path: `/login?oauth_error=${OAUTH_ERROR.AUTH_FAILED}`,
        cookies: []
      });
      expect(failureAudit.loginFailure).toHaveBeenCalledTimes(1);
    });
  });

  describe('sign-up', () => {
    beforeEach(() => {
      oauthService.loginWithOAuth.mockResolvedValue({ signupProfile: profile });
    });

    it('keeps the cookie when the country is refused', async () => {
      const cookie = await callbackCookie(OAUTH_SIGNUP_COOKIE);
      const onCookieSpent = jest.fn();
      const options = {
        residenceCountry: 'DE',
        context,
        onCookieSpent
      } as const;

      assertServesCountry.mockRejectedValueOnce(new Error('not served'));

      await expect(service.signUp(cookie, options)).rejects.toThrow(
        'not served'
      );
      expect(onCookieSpent).not.toHaveBeenCalled();

      await expect(service.signUp(cookie, options)).resolves.toEqual({
        user: account,
        provider: OAuthProvider.GOOGLE
      });
      expect(onCookieSpent).toHaveBeenCalledTimes(1);
    });

    it('creates one account for one cookie', async () => {
      const cookie = await callbackCookie(OAUTH_SIGNUP_COOKIE);
      const options = {
        residenceCountry: 'DE',
        context,
        onCookieSpent: jest.fn()
      } as const;

      await service.signUp(cookie, options);
      await expect(service.signUp(cookie, options)).rejects.toMatchObject({
        errorKey: ErrorKeys.AUTH.INVALID_OAUTH_DATA
      });

      expect(oauthService.createOAuthUser).toHaveBeenCalledTimes(1);
    });
  });

  describe('link, re-authentication and unlink', () => {
    it('mints no link intent when the step-up refuses', async () => {
      assertStepUpForUser.mockRejectedValue(new Error('refused'));

      await expect(service.startLink(actor, {})).rejects.toThrow('refused');
    });

    it('links the provider to the account of the intent', async () => {
      const { value: token } = await service.startLink(actor, {});

      await expect(
        service.completeCallback(profile, {
          flow: { kind: 'link', token },
          context
        })
      ).resolves.toEqual({
        path: `/profile?oauth_linked=${OAuthProvider.GOOGLE}`,
        cookies: []
      });
      expect(oauthService.linkOAuthToUser).toHaveBeenCalledWith(
        'user-1',
        { provider: OAuthProvider.GOOGLE, providerId: 'google-1' },
        expect.objectContaining({ auditContext: context })
      );
    });

    it('refuses a re-authentication intent as a link intent', async () => {
      const { value: token } = service.startReauth(
        actor,
        STEP_UP_OPERATION.EMAIL_CHANGE
      );

      await expect(
        service.completeCallback(profile, {
          flow: { kind: 'link', token },
          context
        })
      ).resolves.toEqual({
        path: `/profile?oauth_error=${OAUTH_ERROR.LINK_FAILED}`,
        cookies: []
      });
      expect(oauthService.linkOAuthToUser).not.toHaveBeenCalled();
      expect(failureAudit.linkFailure).toHaveBeenCalledTimes(1);
    });

    it('answers a completed re-authentication with the proof', async () => {
      const { value: token } = service.startReauth(
        actor,
        STEP_UP_OPERATION.EMAIL_CHANGE
      );
      const { path, cookies } = await service.completeCallback(profile, {
        flow: { kind: 'reauth', token },
        context
      });

      expect(path).toBe('/profile?reauth=ok');
      expect(cookies.map(({ base }) => base)).toEqual([REAUTH_PROOF_COOKIE]);
    });

    it('unlinks nothing when the step-up refuses', async () => {
      assertStepUpForUser.mockRejectedValue(new Error('refused'));

      await expect(
        service.unlink(OAuthProvider.GOOGLE, { actor, stepUp: {} })
      ).rejects.toThrow('refused');

      expect(unlinkProvider).not.toHaveBeenCalled();
    });
  });
});
