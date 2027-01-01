// Asserted over the wire, not at service level: ClassSerializerInterceptor is
// invisible to a service-level check, and /exchange loads the OAuth user again
// rather than echoing one out of the oauth_data cookie.

import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { INestApplication } from '@nestjs/common';
import { configureRouting } from '../src/openapi';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { DataSource } from 'typeorm';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import type { Server } from 'http';
import { AuthController } from '../src/modules/auth/controllers/auth.controller';
import { RESPONSE_SERIALIZER } from '../src/modules/core/interceptors/response-serializer.provider';
import { OAuthController } from '../src/modules/auth/controllers/oauth.controller';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { OAuthService } from '../src/modules/auth/services/oauth.service';
import { OAuthAccountService } from '../src/modules/auth/services/oauth-account.service';
import { RegionRegistryService } from '../src/modules/core/region-registry/region-registry.service';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { TokenGeneratorService } from '../src/modules/auth/services/token-generator.service';
import { PurposeTokenService } from '../src/modules/auth/services/purpose-token.service';
import { MailService } from '../src/modules/mail/mail.service';
import { PermissionService } from '../src/modules/auth/services/permission.service';
import { CaslAbilityFactory } from '../src/modules/auth/casl/casl-ability.factory';
import { MfaPolicyService } from '../src/modules/auth/services/mfa-policy.service';
import { GoogleOAuthGuard } from '../src/modules/auth/guards/google-oauth.guard';
import { MfaRequiredGuard } from '../src/modules/auth/guards/mfa-required.guard';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { CaptchaRequiredGuard } from '../src/modules/auth/captcha/captcha-required.guard';
import { UsersService } from '../src/modules/users/services/users.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { createMockCache } from '../src/common/testing/cache.mock';
import { BreachedPasswordService } from '../src/modules/auth/breached-password/breached-password.service';
import { SessionIssuerService } from '../src/modules/auth/services/session-issuer.service';
import { SessionLimitService } from '../src/modules/auth/services/session-limit.service';
import { EntitlementService } from '../src/modules/entitlements/entitlement.service';
import { User } from '../src/modules/users/entities/user.entity';
import { Role } from '../src/modules/auth/entities/role.entity';
import { OAuthUserProfile } from '../src/modules/auth/types/oauth-profile';
import { CLIENT_URL } from '../src/modules/auth/providers/client-url.provider';
import { DEFAULT_SESSION_ABSOLUTE_MAX_MS } from '@app/shared/constants';
import { AuthCookies } from '../src/modules/auth/utils/auth-cookies';
import { OAuthFailureAudit } from '../src/modules/auth/utils/oauth-failure-audit';
import { ErrorCaptureService } from '../src/modules/error-tracking/error-capture.service';
import { SignInCompletionService } from '../src/modules/auth/services/sign-in-completion.service';
import { ProfileService } from '../src/modules/auth/services/profile.service';
import { OwnSessionsService } from '../src/modules/auth/services/own-sessions.service';
import { OAuthFlowService } from '../src/modules/auth/services/oauth-flow.service';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';

const PUBLIC_USER_FIELDS = [
  'id',
  'email',
  'name',
  'isActive',
  'roles',
  'isEmailVerified',
  'hasPassword',
  'mfaEnabled',
  'locale',
  'createdAt',
  'updatedAt',
  'deletedAt'
];

const PUBLIC_ROLE_FIELDS = [
  'id',
  'name',
  'description',
  'createdAt',
  'updatedAt'
];

// Every field the User entity hides via @Exclude(), plus lockedUntil, which is
// gated behind the 'privileged' group and must not surface on auth endpoints.
const HIDDEN_USER_FIELDS = [
  'password',
  'failedLoginAttempts',
  'lockedUntil',
  'emailVerificationToken',
  'emailVerificationExpiresAt',
  'passwordResetToken',
  'passwordResetExpiresAt',
  'pendingEmail',
  'pendingEmailToken',
  'pendingEmailExpiresAt',
  'tokenRevokedAt',
  'totpSecret',
  'totpEnabledAt',
  'totpRecoveryCodes'
];

function createUserEntity(): User {
  const role = Object.assign(new Role(), {
    id: 'role-1',
    name: 'user',
    description: null,
    isSystem: true,
    isSuper: false,
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-01-01T00:00:00.000Z')
  });

  return Object.assign(new User(), {
    id: 'user-1',
    email: 'user@example.com',
    name: 'John Doe',
    password: '$2b$10$hashedpassword',
    isActive: true,
    roles: [role],
    failedLoginAttempts: 3,
    lockedUntil: new Date('2025-06-01T00:00:00.000Z'),
    isEmailVerified: true,
    locale: 'en',
    emailVerificationToken: 'hashed-verification-token',
    emailVerificationExpiresAt: new Date('2025-06-02T00:00:00.000Z'),
    passwordResetToken: 'hashed-reset-token',
    passwordResetExpiresAt: new Date('2025-06-03T00:00:00.000Z'),
    pendingEmail: 'new@example.com',
    pendingEmailToken: 'hashed-pending-token',
    pendingEmailExpiresAt: new Date('2025-06-04T00:00:00.000Z'),
    tokenRevokedAt: new Date('2025-05-01T00:00:00.000Z'),
    createdAt: new Date('2025-01-01T00:00:00.000Z'),
    updatedAt: new Date('2025-02-01T00:00:00.000Z'),
    deletedAt: null
  });
}

const tokens = {
  access_token: 'access-token',
  refresh_token: 'refresh-token',
  expires_in: 3600
};

const oauthProfile: OAuthUserProfile = {
  provider: 'google',
  providerId: 'google-123',
  email: 'user@example.com',
  name: 'John Doe',
  emailVerified: true
};

function expectPublicUserShape(user: Record<string, unknown>): void {
  expect(Object.keys(user).toSorted()).toEqual(PUBLIC_USER_FIELDS.toSorted());

  for (const field of HIDDEN_USER_FIELDS) {
    expect(user).not.toHaveProperty(field);
  }

  const roles = user['roles'] as Record<string, unknown>[];

  expect(roles).toHaveLength(1);
  expect(Object.keys(roles[0]).toSorted()).toEqual(
    PUBLIC_ROLE_FIELDS.toSorted()
  );
}

describe('Auth response serialization (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let userEntity: User;

  const configValues: Record<string, string> = {
    CLIENT_URL: 'http://localhost:4200',
    JWT_REFRESH_EXPIRATION: '604800',
    SESSION_ABSOLUTE_MAX_MS: String(DEFAULT_SESSION_ABSOLUTE_MAX_MS),
    // The agent below replays cookies over plain HTTP, which is what a local
    // server serves. Each other environment sets Secure and the agent drops
    // the cookie.
    ENVIRONMENT: 'local'
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    userEntity = createUserEntity();

    const moduleRef = await Test.createTestingModule({
      imports: [JwtModule.register({ secret: 'test-secret' })],
      controllers: [AuthController, OAuthController],
      providers: [
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        RESPONSE_SERIALIZER,
        AuthCookies,
        OAuthFailureAudit,
        { provide: ErrorCaptureService, useValue: { captureHttp: jest.fn() } },
        SignInCompletionService,
        ProfileService,
        OwnSessionsService,
        OAuthFlowService,
        { provide: CACHE_MANAGER, useValue: createMockCache() },
        {
          provide: BreachedPasswordService,
          useValue: { assertNotBreached: jest.fn() }
        },
        AuthService,
        PurposeTokenService,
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
        OAuthService,
        SessionIssuerService,
        SessionLimitService,
        {
          provide: EntitlementService,
          useValue: { limitFor: jest.fn().mockResolvedValue(null) }
        },
        { provide: CLIENT_URL, useValue: configValues['CLIENT_URL'] },
        {
          provide: DataSource,
          useValue: {
            transaction: (cb: (manager: unknown) => Promise<unknown>) =>
              cb({
                // Rotation revokes conditionally and reads `affected` to detect
                // the loser of a concurrent rotation, so the fake must report
                // the row it matched.
                update: jest.fn().mockResolvedValue({ affected: 1 }),
                find: jest.fn().mockResolvedValue([]),
                save: jest.fn()
              })
          }
        },
        {
          provide: RefreshTokenService,
          useValue: {
            findByToken: jest.fn().mockResolvedValue({
              id: 'token-1',
              userId: 'user-1',
              revoked: false,
              createdAt: new Date('2025-01-01T00:00:00.000Z'),
              sessionStartedAt: new Date(),
              expiresAt: new Date('2099-01-01T00:00:00.000Z'),
              isExpired: () => false
            }),
            startSession: jest.fn(),
            buildRow: jest.fn((fields: object) => fields),
            rotatedDevice: jest.fn().mockResolvedValue({
              userAgent: null,
              ipAddress: null,
              countryCode: null,
              city: null
            })
          }
        },
        // No test here registers an account.
        { provide: RegionRegistryService, useValue: {} },
        {
          provide: OAuthAccountService,
          useValue: {
            findByProviderAndProviderId: jest.fn().mockResolvedValue({
              id: 'oauth-1',
              provider: 'google',
              providerId: 'google-123',
              userId: 'user-1'
            })
          }
        },
        {
          provide: UsersService,
          useValue: {
            findOne: jest.fn(() => Promise.resolve(userEntity)),
            findById: jest.fn(() => Promise.resolve(userEntity))
          }
        },
        { provide: RoleService, useValue: {} },
        {
          provide: TokenGeneratorService,
          useValue: { generateTokens: jest.fn(() => tokens) }
        },
        { provide: MailService, useValue: {} },
        { provide: PermissionService, useValue: {} },
        { provide: CaslAbilityFactory, useValue: {} },
        {
          provide: MfaPolicyService,
          useValue: { appliesTo: jest.fn().mockResolvedValue(false) }
        },
        {
          provide: AuditService,
          useValue: { log: jest.fn(), logFireAndForget: jest.fn() }
        },
        { provide: MetricsService, useValue: { recordAuthEvent: jest.fn() } },
        AccessRefusalService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => configValues[key]),
            getOrThrow: jest.fn((key: string) => {
              const value = configValues[key];

              if (value === undefined) {
                throw new Error(`unexpected config key ${key}`);
              }

              return value;
            })
          }
        },
        Reflector
      ]
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(CaptchaRequiredGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(GoogleOAuthGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => { getRequest: () => { user: OAuthUserProfile } };
        }) => {
          context.switchToHttp().getRequest().user = oauthProfile;

          return true;
        }
      })
      .overrideGuard(MfaRequiredGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    configureRouting(app);
    app.use(cookieParser());
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterEach(async () => {
    await app.close();
  });

  it('POST /auth/refresh-token returns only the public user fields', async () => {
    const res = await request(server)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', 'refresh_token=some-refresh-token')
      .expect(200);

    const body = res.body as { user: Record<string, unknown> };

    expectPublicUserShape(body.user);
  });

  it('POST /auth/oauth/exchange returns only the public user fields', async () => {
    // The agent carries the oauth_data cookie set by the callback redirect
    // through to the exchange call, exercising the real sign -> verify path.
    const agent = request.agent(server);

    await agent.get('/api/v1/auth/oauth/google/callback').expect(302);

    const res = await agent.post('/api/v1/auth/oauth/exchange').expect(201);

    const body = res.body as { user: Record<string, unknown> };

    expectPublicUserShape(body.user);
  });
});
