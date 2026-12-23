import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { instanceToPlain } from 'class-transformer';
import { OAuthService } from './oauth.service';
import { UsersService } from '../../users/services/users.service';
import { OAuthAccountService } from './oauth-account.service';
import { RoleService } from './role.service';
import { AuditService } from '../../audit/audit.service';
import { MailService } from '../../mail/mail.service';
import { MfaService } from './mfa.service';
import { MetricsService } from '../../core/metrics/metrics.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserCreatedEvent } from '../../users/events/user-created.event';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { OAuthUserProfile } from '../types/oauth-profile';
import { User } from '../../users/entities/user.entity';
import { OAuthAuthenticationFailedException } from '../exceptions/oauth-authentication-failed.exception';
import { AccountRefusedException } from '../exceptions/account-refused.exception';
import { ErrorKeys, OAUTH_ERROR } from '@app/shared/constants';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import { AccessRefusalService } from '../../audit/access-refusal.service';

describe('OAuthService', () => {
  let service: OAuthService;
  let mockRelationQb: {
    relation: jest.Mock;
    of: jest.Mock;
    add: jest.Mock;
  };
  let mockManager: {
    findOne: jest.Mock;
    save: jest.Mock;
    insert: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let mockUserRepository: { exists: jest.Mock };
  let mockDataSource: {
    transaction: jest.Mock;
    getRepository: jest.Mock;
  };
  let mockUsersService: {
    findOne: jest.Mock;
    findById: jest.Mock;
    markEmailVerified: jest.Mock;
  };
  let mockOAuthAccountService: {
    findByProviderAndProviderId: jest.Mock;
  };
  let mockRoleService: {
    findRoleByName: jest.Mock;
  };
  let mockAuditService: {
    logFireAndForget: jest.Mock;
  };
  let mockMfaService: {
    issuePendingToken: jest.Mock;
  };
  let mockMetricsService: {
    recordAuthEvent: jest.Mock;
  };
  let mockEventEmitter: { emit: jest.Mock };
  let mockMailService: {
    sendEmailVerification: jest.Mock;
    sendOAuthLinkedNotification: jest.Mock;
  };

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
    isActive: true,
    isEmailVerified: true,
    locale: 'en',
    failedLoginAttempts: 0,
    lockedUntil: null,
    roles: [mockUserRole]
  };

  beforeEach(async () => {
    mockRelationQb = {
      relation: jest.fn().mockReturnThis(),
      of: jest.fn().mockReturnThis(),
      add: jest.fn().mockResolvedValue(undefined)
    };

    mockManager = {
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn(),
      insert: jest.fn().mockResolvedValue(undefined),
      createQueryBuilder: jest.fn().mockReturnValue(mockRelationQb)
    };

    mockUserRepository = { exists: jest.fn().mockResolvedValue(false) };

    mockDataSource = {
      transaction: jest
        .fn()
        .mockImplementation(
          (callback: (manager: typeof mockManager) => Promise<unknown>) =>
            callback(mockManager)
        ),
      getRepository: jest.fn().mockReturnValue(mockUserRepository)
    };

    mockUsersService = {
      findOne: jest.fn(),
      findById: jest.fn(),
      markEmailVerified: jest.fn().mockResolvedValue(true)
    };

    mockOAuthAccountService = {
      findByProviderAndProviderId: jest.fn()
    };

    mockRoleService = {
      findRoleByName: jest
        .fn()
        .mockResolvedValue({ id: 'role-uuid', name: 'user' })
    };

    mockAuditService = {
      logFireAndForget: jest.fn()
    };

    mockMetricsService = { recordAuthEvent: jest.fn() };
    mockEventEmitter = { emit: jest.fn() };

    mockMailService = {
      sendEmailVerification: jest.fn().mockResolvedValue(undefined),
      sendOAuthLinkedNotification: jest.fn().mockResolvedValue(undefined)
    };

    mockMfaService = {
      issuePendingToken: jest
        .fn()
        .mockReturnValue({ mfaToken: 'mock-mfa-token', expiresIn: 300 })
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OAuthService,
        { provide: DataSource, useValue: mockDataSource },
        { provide: UsersService, useValue: mockUsersService },
        { provide: OAuthAccountService, useValue: mockOAuthAccountService },
        { provide: RoleService, useValue: mockRoleService },
        { provide: AuditService, useValue: mockAuditService },
        { provide: MailService, useValue: mockMailService },
        { provide: MfaService, useValue: mockMfaService },
        { provide: MetricsService, useValue: mockMetricsService },
        AccessRefusalService,
        { provide: EventEmitter2, useValue: mockEventEmitter }
      ]
    }).compile();

    service = module.get<OAuthService>(OAuthService);
  });

  /**
   * Narrows away the two-factor branch. Every case that reads the user signs
   * in an account with no factor, so a challenge there is a failure and not a
   * shape to handle.
   */
  const loginExpectingUser = async (profile: OAuthUserProfile) => {
    const result = await service.loginWithOAuth(profile);

    if ('mfaRequired' in result || 'signupProfile' in result) {
      throw new Error('Expected a user, received another outcome');
    }

    return result;
  };

  const createUser = (
    profile: OAuthUserProfile,
    auditContext?: { ip: string; requestId: string }
  ) =>
    service.createOAuthUser(profile, {
      residenceCountry: 'DE',
      auditContext
    });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('loginWithOAuth', () => {
    const oauthProfile: OAuthUserProfile = {
      provider: 'google',
      providerId: 'google-123',
      email: 'oauth@example.com',
      name: 'OAuth User',
      emailVerified: true
    };

    const oauthUser = {
      ...mockUser,
      id: 'oauth-user-1',
      email: 'oauth@example.com',
      name: 'OAuth User',
      password: null,
      isEmailVerified: true
    };

    it('should login returning OAuth user', async () => {
      const existingOAuth = {
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        existingOAuth
      );
      mockUsersService.findById.mockResolvedValue(oauthUser);

      const result = await loginExpectingUser(oauthProfile);

      expect(result.email).toBe('oauth@example.com');
      // The exchange issues the session from this user, and the access token
      // carries its role names.
      expect(result.roles).toEqual([mockUserRole]);
    });

    // A provider proves one credential. An enrolled account is therefore not
    // signed in yet: it answers with a challenge.
    it('answers with a challenge when the account carries a second factor', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        totpEnabledAt: new Date()
      });

      const result = await service.loginWithOAuth(oauthProfile);

      expect(result).toEqual({
        mfaRequired: true,
        mfaToken: 'mock-mfa-token',
        expiresIn: 300
      });
      expect(mockMfaService.issuePendingToken).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'oauth-user-1' }),
        { provider: 'google' }
      );
    });

    it('should return the User entity instance so @Exclude() fields can be stripped downstream', async () => {
      const entity = Object.assign(new User(), oauthUser, {
        emailVerificationToken: 'hashed-verification-token'
      });

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(entity);

      const result = await loginExpectingUser(oauthProfile);

      expect(result).toBe(entity);
      expect(instanceToPlain(result)).not.toHaveProperty(
        'emailVerificationToken'
      );
    });

    it('should auto-verify email for returning OAuth user', async () => {
      const unverifiedOauthUser = {
        ...oauthUser,
        isEmailVerified: false
      };
      const existingOAuth = {
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        existingOAuth
      );
      mockUsersService.findById.mockResolvedValue(unverifiedOauthUser);

      const result = await loginExpectingUser(oauthProfile);

      expect(mockUsersService.markEmailVerified).toHaveBeenCalledWith(
        'oauth-user-1',
        { email: 'oauth@example.com' }
      );
      expect(result.isEmailVerified).toBe(true);
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMAIL_VERIFIED,
          actorId: 'oauth-user-1',
          targetId: 'oauth-user-1',
          targetType: 'User',
          details: { source: 'oauth', provider: 'google' }
        })
      );
    });

    it('writes no EMAIL_VERIFIED row when the verification write changes nothing', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false
      });
      mockUsersService.markEmailVerified.mockResolvedValueOnce(false);

      await expect(service.loginWithOAuth(oauthProfile)).rejects.toThrow(
        OAuthAuthenticationFailedException
      );

      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.EMAIL_VERIFIED })
      );
    });

    // Regression: the write was keyed on the id only, so an administrator
    // email change that landed after the read got the provider's verification
    it('refuses a returning OAuth user whose address changed after the read', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false
      });
      mockUsersService.markEmailVerified.mockResolvedValueOnce(false);

      await expect(service.loginWithOAuth(oauthProfile)).rejects.toMatchObject({
        constructor: OAuthAuthenticationFailedException,
        oauthError: OAUTH_ERROR.EMAIL_NOT_VERIFIED,
        accountId: 'oauth-user-1'
      });
    });

    // The gate of the password sign-in: a provider that asserts nothing (VK,
    // Facebook) does not sign in an account whose address nobody proved.
    it('refuses a linked Facebook account whose address is not verified', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'facebook',
        providerId: 'fb-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false
      });

      await expect(
        service.loginWithOAuth({
          ...oauthProfile,
          provider: 'facebook',
          providerId: 'fb-123',
          emailVerified: false
        })
      ).rejects.toMatchObject({
        constructor: OAuthAuthenticationFailedException,
        oauthError: OAUTH_ERROR.EMAIL_NOT_VERIFIED,
        accountId: 'oauth-user-1'
      });
    });

    // Before the challenge: a second factor does not replace the proof of
    // the address.
    it('refuses an unverified account that carries a second factor before the challenge', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'facebook',
        providerId: 'fb-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false,
        totpEnabledAt: new Date()
      });

      await expect(
        service.loginWithOAuth({
          ...oauthProfile,
          provider: 'facebook',
          providerId: 'fb-123',
          emailVerified: false
        })
      ).rejects.toMatchObject({
        oauthError: OAUTH_ERROR.EMAIL_NOT_VERIFIED
      });
      expect(mockMfaService.issuePendingToken).not.toHaveBeenCalled();
    });

    it('should not verify a returning OAuth user when the provider asserts nothing', async () => {
      const unverifiedOauthUser = {
        ...oauthUser,
        isEmailVerified: false
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'vkontakte',
        providerId: 'vk-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(unverifiedOauthUser);

      await expect(
        service.loginWithOAuth({
          ...oauthProfile,
          provider: 'vkontakte',
          providerId: 'vk-123',
          emailVerified: false
        })
      ).rejects.toMatchObject({
        oauthError: OAUTH_ERROR.EMAIL_NOT_VERIFIED
      });

      expect(mockUsersService.markEmailVerified).not.toHaveBeenCalled();
    });

    it('should not verify a returning OAuth user when the provider vouches for a different address', async () => {
      const unverifiedOauthUser = {
        ...oauthUser,
        isEmailVerified: false
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(unverifiedOauthUser);

      await expect(
        service.loginWithOAuth({
          ...oauthProfile,
          email: 'someone-else@example.com'
        })
      ).rejects.toMatchObject({
        oauthError: OAUTH_ERROR.EMAIL_NOT_VERIFIED
      });

      expect(mockUsersService.markEmailVerified).not.toHaveBeenCalled();
    });

    it('should verify a returning OAuth user whose asserted address differs only in case', async () => {
      const unverifiedOauthUser = {
        ...oauthUser,
        isEmailVerified: false
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(unverifiedOauthUser);

      await service.loginWithOAuth({
        ...oauthProfile,
        email: 'OAuth@Example.com'
      });

      expect(mockUsersService.markEmailVerified).toHaveBeenCalledWith(
        'oauth-user-1',
        { email: 'oauth@example.com' }
      );
    });

    it('should throw when returning OAuth user is deactivated', async () => {
      const existingOAuth = {
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      };

      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        existingOAuth
      );
      mockUsersService.findById.mockResolvedValue({
        ...oauthUser,
        isActive: false
      });

      await expect(service.loginWithOAuth(oauthProfile)).rejects.toThrow(
        new AccountRefusedException('oauth-user-1', 'account_deactivated')
      );
    });

    it('refuses a soft-deleted owner of a linked identity and names it', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'google',
        providerId: 'google-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(null);

      await expect(service.loginWithOAuth(oauthProfile)).rejects.toMatchObject({
        userId: 'oauth-user-1',
        refusal: 'account_not_found'
      });
    });

    // Auto-link is disabled. When a local account already exists for the
    // OAuth-asserted email but no OAuth row matches, we MUST throw and
    // refuse to create the link silently.
    it('signs in a linked account whose provider sends no email', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        id: '1',
        provider: 'facebook',
        providerId: 'fb-123',
        userId: 'oauth-user-1'
      });
      mockUsersService.findById.mockResolvedValue(oauthUser);

      const result = await loginExpectingUser({
        ...oauthProfile,
        provider: 'facebook',
        providerId: 'fb-123',
        email: '',
        emailVerified: false
      });

      expect(result.id).toBe('oauth-user-1');
    });

    it.each([
      ['no email', ''],
      ['an email that the mailer refuses', 'us\u200ber@example.com']
    ])(
      'refuses to create an account when the provider sends %s',
      async (_case, email) => {
        mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
          null
        );

        await expect(
          service.loginWithOAuth({
            ...oauthProfile,
            email,
            emailVerified: false
          })
        ).rejects.toMatchObject({
          constructor: OAuthAuthenticationFailedException,
          oauthError: OAUTH_ERROR.NO_EMAIL
        });

        expect(mockDataSource.transaction).not.toHaveBeenCalled();
        expect(mockManager.save).not.toHaveBeenCalled();
      }
    );

    it('should refuse with email_already_registered when local account exists for the email', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        null
      );
      mockUserRepository.exists.mockResolvedValue(true);

      await expect(service.loginWithOAuth(oauthProfile)).rejects.toMatchObject({
        constructor: OAuthAuthenticationFailedException,
        oauthError: OAUTH_ERROR.EMAIL_ALREADY_REGISTERED
      });

      // Side-effect assertion: NO OAuth account row created.
      expect(mockManager.insert).not.toHaveBeenCalled();
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    // The duplicate check is an exact-match lookup, so a provider-cased
    // address has to be canonicalized before it can find the local account.
    it('canonicalizes a provider-cased email before the duplicate check', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        null
      );
      mockUserRepository.exists.mockResolvedValue(true);

      await expect(
        service.loginWithOAuth({
          ...oauthProfile,
          email: ' OAuth@Example.COM '
        })
      ).rejects.toMatchObject({
        constructor: OAuthAuthenticationFailedException,
        oauthError: OAUTH_ERROR.EMAIL_ALREADY_REGISTERED
      });

      // The address is reserved while another account is changing to it:
      // taking it would make that owner's confirmation fail with a conflict.
      expect(mockUserRepository.exists).toHaveBeenCalledWith({
        where: [
          { email: 'oauth@example.com' },
          { pendingEmail: 'oauth@example.com' }
        ]
      });
    });

    // The account waits for the declared country, so the callback creates
    // nothing and writes no row; the profile goes into the signup cookie.
    it('creates nothing for a new identity and hands back the canonical profile', async () => {
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        null
      );

      const result = await service.loginWithOAuth({
        ...oauthProfile,
        email: ' OAuth@Example.COM '
      });

      expect(result).toEqual({
        signupProfile: { ...oauthProfile, email: 'oauth@example.com' }
      });
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
      expect(mockMetricsService.recordAuthEvent).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe('createOAuthUser', () => {
    const oauthProfile: OAuthUserProfile = {
      provider: 'google',
      providerId: 'google-123',
      email: 'oauth@example.com',
      name: 'OAuth User',
      emailVerified: true
    };

    const oauthUser = {
      ...mockUser,
      id: 'oauth-user-1',
      email: 'oauth@example.com',
      name: 'OAuth User',
      password: null,
      isEmailVerified: true
    };

    // The address can be taken between the callback and the declaration.
    it('refuses with emailExists when the address was taken after the callback', async () => {
      mockManager.findOne.mockResolvedValue({
        ...mockUser,
        email: 'oauth@example.com'
      });

      await expect(createUser(oauthProfile)).rejects.toMatchObject({
        errorKey: ErrorKeys.USERS.EMAIL_EXISTS
      });
      expect(mockManager.findOne).toHaveBeenCalledWith(User, {
        where: [
          { email: 'oauth@example.com' },
          { pendingEmail: 'oauth@example.com' }
        ]
      });
      expect(mockManager.save).not.toHaveBeenCalled();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    // A concurrent sign-up for the same address, or for the same provider
    // identity, passes the check and loses on a unique index; that must
    // answer as a conflict, not as a 500.
    it.each([
      ['the user insert', 'save'],
      ['the provider link insert', 'insert']
    ] as const)(
      'refuses with emailExists when %s hits a unique violation',
      async (_label, method) => {
        if (method === 'insert') {
          mockManager.save.mockResolvedValueOnce(oauthUser);
        }

        mockManager[method].mockRejectedValueOnce(
          Object.assign(new Error('duplicate key'), { code: '23505' })
        );

        await expect(createUser(oauthProfile)).rejects.toMatchObject({
          errorKey: ErrorKeys.USERS.EMAIL_EXISTS
        });
        expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
      }
    );

    it('should rethrow a user insert failure that is not a unique violation', async () => {
      const failure = new Error('connection lost');

      mockManager.save.mockRejectedValueOnce(failure);

      await expect(createUser(oauthProfile)).rejects.toBe(failure);
    });

    it('stores the declared country of residence', async () => {
      mockManager.save.mockResolvedValueOnce(oauthUser);
      mockUsersService.findOne.mockResolvedValue(oauthUser);

      await createUser(oauthProfile);

      expect(mockManager.save).toHaveBeenCalledWith(
        User,
        expect.objectContaining({ residenceCountry: 'DE' })
      );
    });

    it('names a new account after the email local part when the provider sends no name', async () => {
      mockManager.save.mockResolvedValueOnce(oauthUser);
      mockUsersService.findOne.mockResolvedValue(oauthUser);

      await createUser({ ...oauthProfile, name: '' });

      expect(mockManager.save).toHaveBeenCalledWith(
        User,
        expect.objectContaining({ name: 'oauth' })
      );
    });

    it('should create new verified user when provider asserts emailVerified=true', async () => {
      mockManager.save.mockResolvedValueOnce(oauthUser);
      // After the transaction, oauth.service re-reads the user with
      // `roles` relation hydrated so the response carries RoleResponse[].
      mockUsersService.findOne.mockResolvedValue(oauthUser);

      const result = await createUser(oauthProfile);

      expect(mockDataSource.transaction).toHaveBeenCalled();
      expect(mockManager.save).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          email: 'oauth@example.com',
          name: 'OAuth User',
          password: null,
          isEmailVerified: true,
          emailVerificationToken: null,
          emailVerificationExpiresAt: null
        })
      );
      expect(mockManager.insert).toHaveBeenCalledWith(expect.anything(), {
        userId: 'oauth-user-1',
        provider: 'google',
        providerId: 'google-123'
      });
      expect(mockUsersService.findOne).toHaveBeenCalledWith(
        'oauth-user-1',
        SYSTEM_ABILITY
      );
      // Verification email is NOT sent when provider already verified.
      expect(mockMailService.sendEmailVerification).not.toHaveBeenCalled();
      // The new user carries its roles, which the exchange signs into the
      // access token.
      expect(result.roles).toEqual([mockUserRole]);
    });

    it('records a registration row and metric for an account the provider creates', async () => {
      mockManager.save.mockResolvedValueOnce(oauthUser);
      mockUsersService.findOne.mockResolvedValue(oauthUser);
      const context = { ip: '203.0.113.7', requestId: 'req-1' };

      await createUser(oauthProfile, context);

      expect(mockAuditService.logFireAndForget).toHaveBeenCalledTimes(1);
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith({
        action: AuditAction.USER_REGISTER,
        actorId: 'oauth-user-1',
        actorEmail: 'oauth@example.com',
        targetId: 'oauth-user-1',
        targetType: 'User',
        details: { provider: 'google' },
        context
      });
      expect(mockMetricsService.recordAuthEvent).toHaveBeenCalledWith(
        'register'
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        UserCreatedEvent.name,
        new UserCreatedEvent('oauth-user-1')
      );
    });

    // When the provider does NOT assert email verification (e.g. VK, or
    // Google/Facebook returning verified=false), we create the user with
    // isEmailVerified=false and trigger a verification email. Otherwise an
    // attacker controlling an unverified provider profile could be granted
    // a verified-status local account.
    it('should create unverified user and send verification email when provider asserts emailVerified=false', async () => {
      const unverifiedProfile: OAuthUserProfile = {
        ...oauthProfile,
        emailVerified: false
      };

      mockManager.save.mockResolvedValueOnce({
        ...oauthUser,
        isEmailVerified: false
      });
      mockUsersService.findOne.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false
      });

      await createUser(unverifiedProfile);

      expect(mockManager.save).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          email: 'oauth@example.com',
          isEmailVerified: false,
          emailVerificationToken: expect.any(String),
          emailVerificationExpiresAt: expect.any(Date)
        })
      );
      expect(mockMailService.sendEmailVerification).toHaveBeenCalledTimes(1);
      const callArgs = mockMailService.sendEmailVerification.mock.calls[0] as [
        string,
        string
      ];

      expect(callArgs[0]).toBe('oauth@example.com');
      // Token passed to mail is the RAW token, not the hashed one stored.
      expect(typeof callArgs[1]).toBe('string');
      expect(callArgs[1]).toHaveLength(64); // 32 bytes hex
    });

    it('should mask the address when the verification email fails', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      mockManager.save.mockResolvedValueOnce({
        ...oauthUser,
        isEmailVerified: false
      });
      mockUsersService.findOne.mockResolvedValue({
        ...oauthUser,
        isEmailVerified: false
      });
      mockMailService.sendEmailVerification.mockRejectedValueOnce(
        new Error('smtp down')
      );

      await createUser({ ...oauthProfile, emailVerified: false });
      await new Promise((resolve) => setImmediate(resolve));

      expect(loggerError).toHaveBeenCalledWith(
        'Failed to send OAuth verification email to o***h@example.com',
        expect.any(Error)
      );
      expect(JSON.stringify(loggerError.mock.calls)).not.toContain(
        'oauth@example.com'
      );
      loggerError.mockRestore();
    });
  });

  describe('linkOAuthToUser', () => {
    // Epoch milliseconds, as the `iatMs` of a link token is. The middle of a
    // second, so a revocation can fall on either side of it in that second.
    const LINK_TOKEN_ISSUED_AT_MS = Date.parse('2026-01-01T00:00:00.500Z');

    const LINK_ROW = {
      userId: 'user-1',
      provider: 'google',
      providerId: 'google-123'
    };
    const uniqueViolation = { code: '23505' };

    beforeEach(() => {
      mockManager.findOne.mockResolvedValue(mockUser);
    });

    it('should link OAuth account to active user', async () => {
      await service.linkOAuthToUser(
        'user-1',
        { provider: 'google', providerId: 'google-123' },
        { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
      );

      expect(mockManager.findOne).toHaveBeenCalledWith(User, {
        where: { id: 'user-1' },
        lock: { mode: 'pessimistic_read' }
      });
      expect(mockManager.insert).toHaveBeenCalledWith(
        expect.anything(),
        LINK_ROW
      );
      expect(mockAuditService.logFireAndForget).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.OAUTH_LINK,
          targetId: 'user-1',
          details: { provider: 'google' }
        })
      );
    });

    // A linked provider is a permanent extra credential on the account, so
    // the owner is told which provider was added and when.
    it('should notify the account owner that a provider was linked', async () => {
      await service.linkOAuthToUser(
        'user-1',
        { provider: 'google', providerId: 'google-123' },
        {
          linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS,
          auditContext: { ip: '198.51.100.7' }
        }
      );

      expect(mockMailService.sendOAuthLinkedNotification).toHaveBeenCalledWith(
        mockUser.email,
        'google',
        { locale: mockUser.locale, ip: '198.51.100.7' }
      );
    });

    it('should complete the link when the notification fails', async () => {
      const loggerError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      mockMailService.sendOAuthLinkedNotification.mockRejectedValueOnce(
        new Error('smtp down')
      );

      await service.linkOAuthToUser(
        'user-1',
        { provider: 'google', providerId: 'google-123' },
        { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
      );
      await new Promise((resolve) => setImmediate(resolve));

      expect(mockManager.insert).toHaveBeenCalled();
      expect(loggerError).toHaveBeenCalled();
    });

    it('should throw when user is deactivated', async () => {
      const inactiveUser = { ...mockUser, isActive: false };

      mockManager.findOne.mockResolvedValue(inactiveUser);

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toMatchObject({
        userId: 'user-1',
        refusal: 'account_deactivated'
      });
      expect(mockManager.insert).not.toHaveBeenCalled();
    });

    it('should refuse a link for an account that no longer exists', async () => {
      mockManager.findOne.mockResolvedValue(null);

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toMatchObject({
        userId: 'user-1',
        refusal: 'account_not_found'
      });
      expect(mockManager.insert).not.toHaveBeenCalled();
    });

    it('should throw HttpException when OAuth account linked to another user', async () => {
      mockManager.insert.mockRejectedValue(uniqueViolation);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        userId: 'other-user-id',
        provider: 'google',
        providerId: 'google-123'
      });

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toThrow(HttpException);
    });

    it('should silently succeed when OAuth account already linked to same user', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);
      mockManager.insert.mockRejectedValue(uniqueViolation);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        LINK_ROW
      );

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).resolves.toBeUndefined();
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
      expect(
        mockMailService.sendOAuthLinkedNotification
      ).not.toHaveBeenCalled();
    });

    it('should refuse a second identity of a provider the user already linked', async () => {
      mockManager.insert.mockRejectedValue(uniqueViolation);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        null
      );

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-456' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toMatchObject({
        status: HttpStatus.CONFLICT,
        response: { errorKey: ErrorKeys.AUTH.OAUTH_PROVIDER_ALREADY_LINKED }
      });
      expect(mockAuditService.logFireAndForget).not.toHaveBeenCalled();
    });

    it('should recognise the unique violation when TypeORM wraps the driver error', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);
      mockManager.insert.mockRejectedValue({ driverError: uniqueViolation });
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        LINK_ROW
      );

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).resolves.toBeUndefined();
    });

    // Regression: the link cookie can outlive the session that minted it, so a
    // token older than the last revocation must link nothing.
    it('should refuse a link token issued before the last session revocation', async () => {
      mockManager.findOne.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(LINK_TOKEN_ISSUED_AT_MS + 60_000)
      });

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toThrow(HttpException);
      expect(mockManager.insert).not.toHaveBeenCalled();
    });

    // Regression: no session guards a link token, so a revocation later in the
    // second the token was minted must end it too.
    it('should refuse a link token issued earlier in the second of the last revocation', async () => {
      mockManager.findOne.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(LINK_TOKEN_ISSUED_AT_MS + 200)
      });

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toMatchObject({ userId: 'user-1', refusal: 'session_revoked' });
      expect(mockManager.insert).not.toHaveBeenCalled();
    });

    it('should link when the token was issued later in the second of the last revocation', async () => {
      mockManager.findOne.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(LINK_TOKEN_ISSUED_AT_MS - 200)
      });

      await service.linkOAuthToUser(
        'user-1',
        { provider: 'google', providerId: 'google-123' },
        { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
      );

      expect(mockManager.insert).toHaveBeenCalled();
    });

    it('should link when the token was issued after the last revocation', async () => {
      mockManager.findOne.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(LINK_TOKEN_ISSUED_AT_MS - 60_000)
      });

      await service.linkOAuthToUser(
        'user-1',
        { provider: 'google', providerId: 'google-123' },
        { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
      );

      expect(mockManager.insert).toHaveBeenCalledWith(
        expect.anything(),
        LINK_ROW
      );
    });

    it('should rethrow non-unique-violation errors', async () => {
      const dbError = new Error('Connection lost');

      mockManager.insert.mockRejectedValue(dbError);

      await expect(
        service.linkOAuthToUser(
          'user-1',
          { provider: 'google', providerId: 'google-123' },
          { linkTokenIssuedAtMs: LINK_TOKEN_ISSUED_AT_MS }
        )
      ).rejects.toThrow('Connection lost');
    });
  });

  describe('assertReauthenticated', () => {
    // Epoch milliseconds, in the middle of a second.
    const ISSUED_AT_MS = Date.parse('2026-01-01T00:00:00.500Z');

    it('accepts an identity that already belongs to the account', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        userId: mockUser.id,
        provider: 'google',
        providerId: 'google-123'
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-123' },
          ISSUED_AT_MS
        )
      ).resolves.toBeUndefined();
    });

    it('refuses an identity linked to a different account', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        userId: 'somebody-else',
        provider: 'google',
        providerId: 'google-999'
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-999' },
          ISSUED_AT_MS
        )
      ).rejects.toMatchObject({
        response: { errorKey: ErrorKeys.AUTH.REAUTH_REQUIRED }
      });
    });

    it('refuses an identity that is linked to nobody', async () => {
      mockUsersService.findById.mockResolvedValue(mockUser);
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue(
        null
      );

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-unknown' },
          ISSUED_AT_MS
        )
      ).rejects.toMatchObject({
        response: { errorKey: ErrorKeys.AUTH.REAUTH_REQUIRED }
      });
    });

    it('refuses an intent minted before the last session revocation', async () => {
      mockUsersService.findById.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(ISSUED_AT_MS + 60_000)
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-123' },
          ISSUED_AT_MS
        )
      ).rejects.toMatchObject({
        userId: mockUser.id,
        refusal: 'session_revoked',
        response: { errorKey: ErrorKeys.AUTH.TOKEN_REVOKED }
      });
      expect(
        mockOAuthAccountService.findByProviderAndProviderId
      ).not.toHaveBeenCalled();
    });

    // Regression: no session guards the intent, so a revocation later in the
    // second it was minted must end it too.
    it('refuses an intent minted earlier in the second of the last session revocation', async () => {
      mockUsersService.findById.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(ISSUED_AT_MS + 200)
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-123' },
          ISSUED_AT_MS
        )
      ).rejects.toMatchObject({
        userId: mockUser.id,
        refusal: 'session_revoked'
      });
    });

    it('accepts an intent minted later in the second of the last session revocation', async () => {
      mockUsersService.findById.mockResolvedValue({
        ...mockUser,
        tokenRevokedAt: new Date(ISSUED_AT_MS - 200)
      });
      mockOAuthAccountService.findByProviderAndProviderId.mockResolvedValue({
        userId: mockUser.id,
        provider: 'google',
        providerId: 'google-123'
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-123' },
          ISSUED_AT_MS
        )
      ).resolves.toBeUndefined();
    });

    it('refuses a deactivated account', async () => {
      mockUsersService.findById.mockResolvedValue({
        ...mockUser,
        isActive: false
      });

      await expect(
        service.assertReauthenticated(
          mockUser.id,
          { provider: 'google', providerId: 'google-123' },
          ISSUED_AT_MS
        )
      ).rejects.toMatchObject({
        userId: mockUser.id,
        refusal: 'account_deactivated',
        response: {
          errorKey: ErrorKeys.AUTH.USER_NOT_FOUND_OR_DEACTIVATED
        }
      });
    });
  });
});
