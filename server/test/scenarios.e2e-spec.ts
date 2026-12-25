import {
  CanActivate,
  ExecutionContext,
  INestApplication
} from '@nestjs/common';
import { configureRouting } from '../src/openapi';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { randomBytes, randomUUID } from 'crypto';
import { Server } from 'http';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { getDataSourceToken } from '@nestjs/typeorm';
import { SETTINGS_DATA_SOURCE } from '../src/data-sources';
import { generateSync } from 'otplib';
import {
  BILLING_PROVIDER_FLAGS,
  LEGAL_DOCUMENTS,
  LEGAL_JURISDICTIONS,
  MAX_FAILED_ATTEMPTS,
  requiresSecureCookies
} from '@app/shared/constants';
import { normalizeOtpCode } from '@app/shared/utils/otp-code';
import {
  AccountState,
  ACTOR_FIXTURES,
  ActorFixture,
  expectedAnswers,
  auditRowOriginProblems,
  expectedAuditRows,
  loadScenarioFiles,
  RequestScenario,
  resolvePlaceholders,
  SCENARIO_NEW_PASSWORD,
  SCENARIO_PASSWORD,
  SCENARIO_RECOVERY_CODE,
  ScenarioPlaceholder,
  PUBLISHED_SCENARIO_TERMS,
  scenarioMethod,
  scenarioPath,
  StateFixture,
  writtenAuditRows
} from '@app/shared/utils/request-scenarios';
import { ACCOUNT_STATE_SETUP } from './account-states';
import {
  holdRegionRegistryLock,
  REGION_REGISTRY_LOCK_TIMEOUT_MS
} from './region-registry-lock';
import { SCENARIO_CLOCK } from './scenario-clock';
import { trackAuditWrites } from './audit-writes';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { SecretEncryptionService } from '../src/common/crypto/secret-encryption.service';
import { hashPassword } from '../src/common/utils/password-hash';
import { hashToken } from '../src/common/utils/hash-token';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { GoogleOAuthGuard } from '../src/modules/auth/guards/google-oauth.guard';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { MailService } from '../src/modules/mail/mail.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { User } from '../src/modules/users/entities/user.entity';
import { addUserRole } from '../src/modules/users/utils/user-roles';
import { Role } from '../src/modules/auth/entities/role.entity';
import { Permission } from '../src/modules/auth/entities/permission.entity';
import { RolePermission } from '../src/modules/auth/entities/role-permission.entity';
import { OAuthAccount } from '../src/modules/auth/entities/oauth-account.entity';
import { Resource } from '../src/modules/auth/entities/resource.entity';
import { ResourceRegistryService } from '../src/modules/auth/services/resource-registry.service';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { FeatureFlag } from '../src/modules/feature-flags/entities/feature-flag.entity';
import { BillingService } from '../src/modules/billing/billing.service';
import { BillingConsent } from '../src/modules/billing/entities/billing-consent.entity';
import { UserNotification } from '../src/modules/notifications/entities/user-notification.entity';
import { ErrorIssue } from '../src/modules/error-tracking/entities/error-issue.entity';
import { ErrorEvent } from '../src/modules/error-tracking/entities/error-event.entity';
import {
  LEGAL_DOCUMENT_VERSIONS,
  type LegalDocumentVersions
} from '../src/modules/billing/services/billing-consent.service';
import { CreditBalance } from '../src/modules/billing/entities/credit-balance.entity';
import { CreditLedger } from '../src/modules/billing/entities/credit-ledger.entity';
import { Customer } from '../src/modules/billing/entities/customer.entity';
import { Invoice } from '../src/modules/billing/entities/invoice.entity';
import { PaymentMethod } from '../src/modules/billing/entities/payment-method.entity';
import { Plan } from '../src/modules/billing/entities/plan.entity';
import { Product } from '../src/modules/billing/entities/product.entity';
import { Subscription } from '../src/modules/billing/entities/subscription.entity';
import { UsageRecord } from '../src/modules/billing/entities/usage-record.entity';
import { WebhookEvent } from '../src/modules/billing/entities/webhook-event.entity';
import { BillingConfigService } from '../src/modules/billing/config/billing-config.service';
import { PADDLE_CLIENT } from '../src/modules/billing/providers/paddle.client';
import { YOOKASSA_CLIENT } from '../src/modules/billing/providers/yookassa.client';
import { FeatureFlagResolverService } from '../src/modules/feature-flags/services/feature-flag-resolver.service';
import { Money } from '@app/shared/utils/money';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import type { OAuthUserProfile } from '../src/modules/auth/types/oauth-profile';
import { MemoryThrottlerStorage } from '../src/modules/core/memory-throttler.storage';
import type { DecrementableThrottlerStorage } from '../src/modules/core/throttler-storage.interface';

// Runs every scenario of contracts/scenarios against the real server and the
// real database. The mock server runs the same files, so a difference in a
// status, an error key or an audit row fails one of the two runs.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const WRONG_CODE = '000000';
const DAY_MS = 24 * 3600_000;

// Each scenario starts with a full rate-limit budget. Rate limiting is an
// allowed difference from the mock, so no scenario may depend on a 429.
class PerScenarioThrottlerStorage implements DecrementableThrottlerStorage {
  private inner = new MemoryThrottlerStorage();

  reset(): void {
    this.inner.onApplicationShutdown();
    this.inner = new MemoryThrottlerStorage();
  }

  increment(...args: Parameters<MemoryThrottlerStorage['increment']>) {
    return this.inner.increment(...args);
  }

  decrement(key: string): Promise<void> {
    return this.inner.decrement(key);
  }

  onApplicationShutdown(): void {
    this.inner.onApplicationShutdown();
  }
}

interface Account {
  user: User;
  email: string;
}

interface Answer {
  status: number;
  errorKey: string | null;
}

runWithInfra('Request scenarios (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let settingsDataSource: DataSource;
  let releaseRegionRegistryLock: (() => Promise<void>) | undefined;
  let auditWrites: ReturnType<typeof trackAuditWrites>;
  let refreshCookieName: string;
  let oauthDataCookieName: string;
  let oauthSignupCookieName: string;
  let userRole: Role;
  let superRole: Role;
  let permissionId: string;
  const previousKey = process.env['MFA_ENCRYPTION_KEY'];
  const previousPaddleSecret = process.env['PADDLE_WEBHOOK_SECRET'];
  // The mock seeds every provider kill switch on; `providers-disabled` turns
  // them off for one scenario.
  let providersEnabled = true;
  // The server reads the versions at each request; `published-terms` changes
  // them for one scenario.
  const legalDocuments: LegalDocumentVersions =
    structuredClone(LEGAL_DOCUMENTS);
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const emailPrefix = `scenario-${stamp}-`;
  let sequence = 0;
  let oauthProfile: OAuthUserProfile | undefined;
  const throttlerStorage = new PerScenarioThrottlerStorage();
  // The registry holds the names that the bootstrap sync found. A scenario
  // resource has no controller, so the runner registers it here.
  const registeredResources = new Set<string>();

  const stubGoogleGuard: CanActivate = {
    canActivate: (context: ExecutionContext): boolean => {
      if (!oauthProfile) return false;

      context.switchToHttp().getRequest<{ user: OAuthUserProfile }>().user =
        oauthProfile;

      return true;
    }
  };

  beforeAll(async () => {
    // A scenario asserts the refusal of a region that is not public.
    releaseRegionRegistryLock = await holdRegionRegistryLock('reader');
    process.env['MFA_ENCRYPTION_KEY'] = randomBytes(32).toString('base64');
    process.env['PADDLE_WEBHOOK_SECRET'] = 'scenario-webhook-secret';

    // CI has no provider account. The fake clients replace only the calls to
    // the provider: the HMAC check of the Paddle SDK, which no static
    // scenario can sign, and the YooKassa re-fetch of the payment. The checks
    // of the providers before those calls stay real.
    const paddleClient = {
      webhooks: {
        isSignatureValid: () => Promise.resolve(true),
        unmarshal: () =>
          Promise.resolve({
            eventId: 'scenario-event',
            eventType: 'customer.created',
            data: {}
          })
      }
    };
    const yooKassaClient = {
      getPayment: (id: string) =>
        Promise.resolve({ id, status: 'pending', metadata: {} })
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    })
      .overrideProvider(ThrottlerStorage)
      .useValue(throttlerStorage)
      .overrideGuard(GoogleOAuthGuard)
      .useValue(stubGoogleGuard)
      .overrideProvider(PADDLE_CLIENT)
      .useValue(paddleClient)
      .overrideProvider(YOOKASSA_CLIENT)
      .useValue(yooKassaClient)
      .overrideProvider(LEGAL_DOCUMENT_VERSIONS)
      .useValue(legalDocuments)
      .compile();

    const expressApp = moduleRef.createNestApplication<NestExpressApplication>(
      HTTP_BODY_APP_OPTIONS
    );

    applyBodyParsers(expressApp);
    app = expressApp;
    app.use(cookieParser());
    app.useGlobalPipes(new ApiValidationPipe());
    configureRouting(app);
    await app.init();

    dataSource = app.get(DataSource);
    settingsDataSource = app.get(getDataSourceToken(SETTINGS_DATA_SOURCE));
    auditWrites = trackAuditWrites(app);
    const secure = requiresSecureCookies(
      app.get(ConfigService).get<string>('ENVIRONMENT')
    );

    refreshCookieName = secure ? '__Host-refresh_token' : 'refresh_token';
    oauthDataCookieName = secure ? '__Host-oauth_data' : 'oauth_data';
    oauthSignupCookieName = secure ? '__Host-oauth_signup' : 'oauth_signup';
    const roles = settingsDataSource.getRepository(Role);

    userRole = await roles.findOneByOrFail({ name: 'user' });
    superRole = await roles.findOneByOrFail({ isSuper: true });
    // The resource sync of the bootstrap creates it, also on CI.
    permissionId = (
      await settingsDataSource.getRepository(Permission).findOneOrFail({
        where: { resource: { name: 'roles' }, action: { name: 'read' } }
      })
    ).id;
    const registry = app.get(ResourceRegistryService);
    const isRegistered = registry.isRegistered.bind(registry);

    jest
      .spyOn(registry, 'isRegistered')
      .mockImplementation(
        (name) => registeredResources.has(name) || isRegistered(name)
      );
    // The mock counts every provider as configured, and seeds the kill
    // switches on. The flags of the database are shared with the other
    // workers, so the runner answers them here instead of writing them.
    jest
      .spyOn(app.get(BillingConfigService), 'isConfigured')
      .mockReturnValue(true);
    const resolver = app.get(FeatureFlagResolverService);
    const isEnabled = resolver.isEnabledForUserId.bind(resolver);
    const providerFlags = new Set<string>(
      BILLING_PROVIDER_FLAGS.map((p) => p.enabledFlagKey)
    );

    jest
      .spyOn(resolver, 'isEnabledForUserId')
      .mockImplementation((userId, key) =>
        providerFlags.has(key)
          ? Promise.resolve(providersEnabled)
          : isEnabled(userId, key)
      );
    // A provider call is an allowed difference from the mock, and CI has no
    // provider account: the runner answers each provider call that a
    // scenario reaches.
    const yookassa = app.get(BillingService).getProviderById('yookassa');
    const session = {
      url: 'https://provider.invalid/session',
      sessionRef: 'scenario-session'
    };

    jest.spyOn(yookassa, 'refund').mockResolvedValue(undefined);
    jest.spyOn(yookassa, 'startCheckout').mockResolvedValue(session);
    jest.spyOn(yookassa, 'createOneTimePayment').mockResolvedValue(session);
    jest.spyOn(yookassa, 'updatePaymentMethod').mockResolvedValue(session);
    jest.spyOn(yookassa, 'chargeOffSession').mockImplementation(() =>
      Promise.resolve({
        providerInvoiceRef: `${emailPrefix}charge-${randomBytes(4).toString('hex')}`,
        status: 'captured'
      })
    );
  }, REGION_REGISTRY_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    if (previousKey === undefined) delete process.env['MFA_ENCRYPTION_KEY'];
    else process.env['MFA_ENCRYPTION_KEY'] = previousKey;

    if (previousPaddleSecret === undefined) {
      delete process.env['PADDLE_WEBHOOK_SECRET'];
    } else {
      process.env['PADDLE_WEBHOOK_SECRET'] = previousPaddleSecret;
    }

    if (dataSource) {
      const ids = (
        await dataSource
          .getRepository(User)
          .createQueryBuilder('u')
          .withDeleted()
          .where('u.email LIKE :prefix', { prefix: `${emailPrefix}%` })
          .getMany()
      ).map((u) => u.id);

      if (ids.length > 0) {
        await dataSource.getRepository(AuditLog).delete({ actorId: In(ids) });
        // A consent row keeps its user, and an invoice and a ledger row keep
        // their customer (RESTRICT); the rest cascades.
        await dataSource
          .getRepository(BillingConsent)
          .delete({ userId: In(ids) });
        const customerIds = (
          await dataSource.getRepository(Customer).findBy({ userId: In(ids) })
        ).map((c) => c.id);

        if (customerIds.length > 0) {
          await dataSource
            .getRepository(Invoice)
            .delete({ customerId: In(customerIds) });
          await dataSource
            .getRepository(CreditLedger)
            .delete({ customerId: In(customerIds) });
        }

        await dataSource.getRepository(User).delete({ id: In(ids) });
      }

      for (const [source, entity, column] of [
        [settingsDataSource, Plan, 'key'],
        [settingsDataSource, Product, 'key'],
        [dataSource, WebhookEvent, 'provider_event_id'],
        // The events of an issue go by ON DELETE CASCADE.
        [dataSource, ErrorIssue, 'message']
      ] as const) {
        await source
          .getRepository(entity)
          .createQueryBuilder()
          .delete()
          .where(`${column} LIKE :prefix`, { prefix: `${emailPrefix}%` })
          .execute();
      }

      await settingsDataSource
        .getRepository(Role)
        .createQueryBuilder()
        .delete()
        .where('name LIKE :prefix', { prefix: `${emailPrefix}%` })
        .execute();
      await settingsDataSource
        .getRepository(Resource)
        .createQueryBuilder()
        .delete()
        .where('name LIKE :prefix', { prefix: `${emailPrefix}%` })
        .execute();
      await settingsDataSource
        .getRepository(FeatureFlag)
        .createQueryBuilder()
        .delete()
        .where('key LIKE :prefix', { prefix: `${emailPrefix}%` })
        .execute();
    }

    await app?.close();
    await releaseRegionRegistryLock?.();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  function freshEmail(): string {
    sequence += 1;

    return `${emailPrefix}${sequence}@example.com`;
  }

  function freshRoleName(): string {
    sequence += 1;

    return `${emailPrefix}role-${sequence}`;
  }

  function freshFlagKey(): string {
    sequence += 1;

    return `${emailPrefix}flag-${sequence}`;
  }

  function freshKey(kind: string): string {
    sequence += 1;

    return `${emailPrefix}${kind}-${sequence}`;
  }

  function fixedPlan(key: string): Partial<Plan> {
    return {
      key,
      name: 'Scenario plan',
      description: null,
      billingMode: 'fixed',
      interval: 'month',
      entitlements: [],
      limits: null,
      trialDays: 0,
      active: true,
      prices: { yookassa: { currency: 'RUB', amountMinor: 1000 } }
    };
  }

  // Each account starts as `user`: the default role, a password and a
  // verified address. The `admin` and `user` roles come from the migrations,
  // so this works on the unseeded database of CI.
  const ACTORS: Record<ActorFixture, (user: Partial<User>) => void> = {
    admin: (u) => {
      u.roles = [superRole];
    },
    user: () => undefined,
    'user-no-roles': (u) => {
      u.roles = [];
    },
    'user-mfa': (u) => {
      u.totpSecret = app.get(SecretEncryptionService).encrypt(TOTP_SECRET);
      u.totpEnabledAt = new Date();
      u.totpRecoveryCodes = [
        hashToken(normalizeOtpCode(SCENARIO_RECOVERY_CODE))
      ];
    },
    'oauth-only': (u) => {
      u.password = null;
    }
  };

  it('builds every actor fixture', () => {
    expect(Object.keys(ACTORS).toSorted()).toEqual(ACTOR_FIXTURES.toSorted());
  });

  async function createAccount(fixture: ActorFixture): Promise<Account> {
    const email = freshEmail();
    const users = dataSource.getRepository(User);
    const { hash, version } = await hashPassword(SCENARIO_PASSWORD);
    const draft: Partial<User> = {
      email,
      name: 'Scenario Owner',
      password: hash,
      passwordHashVersion: version,
      isEmailVerified: true,
      roles: [userRole]
    };

    ACTORS[fixture](draft);
    const user = await users.save(users.create(draft));

    // `roles` is not a relation: a save writes no membership row.
    for (const role of draft.roles ?? []) {
      await addUserRole(dataSource.manager, {
        userId: user.id,
        roleId: role.id
      });
    }

    if (fixture === 'oauth-only') {
      await dataSource.getRepository(OAuthAccount).save({
        userId: user.id,
        provider: 'google',
        providerId: `google-${user.id}`
      });
    }

    return { user, email };
  }

  /** A session of the account, as a bearer and a refresh cookie. */
  async function signIn(account: Account) {
    const user = await app
      .get(UsersService)
      .findOne(account.user.id, SYSTEM_ABILITY);
    const { tokens } = await app.get(AuthService).login(user, {
      userAgent: `scenario-${sequence}`,
      ipAddress: null
    });

    return {
      bearer: tokens.access_token,
      cookie: `${refreshCookieName}=${tokens.refresh_token}`
    };
  }

  /** The raw token of the next mail that `method` sends. */
  async function mailedToken(
    method:
      | 'sendEmailVerification'
      | 'sendPasswordReset'
      | 'sendEmailChangeConfirmation',
    trigger: () => Promise<unknown>
  ): Promise<string> {
    const spy = jest
      .spyOn(app.get(MailService), method)
      .mockResolvedValue(undefined);

    try {
      await trigger();
      expect(spy).toHaveBeenCalledTimes(1);

      return spy.mock.calls[0][1];
    } finally {
      spy.mockRestore();
    }
  }

  function cookieOf(res: request.Response, name: string): string {
    const header = res.headers['set-cookie'] as string[] | string | undefined;
    const lines = Array.isArray(header) ? header : [header ?? ''];
    const line = lines.find((l) => l.startsWith(`${name}=`));

    if (!line) throw new Error(`the response set no ${name} cookie`);

    return line.split(';')[0];
  }

  interface Context {
    actor?: Account;
    target?: Account;
    bearer?: string;
    cookies: string[];
    values: Partial<Record<ScenarioPlaceholder, string>>;
    resourceName?: string;
  }

  /** The `oauth_signup` cookie of a callback for an identity that no account holds. */
  async function signupCookie(
    ctx: Context,
    { emailVerified }: { emailVerified: boolean }
  ): Promise<void> {
    oauthProfile = {
      provider: 'google',
      providerId: `google-${randomBytes(6).toString('hex')}`,
      email: ctx.values.$newEmail!,
      name: 'Scenario Owner',
      emailVerified
    };
    const res = await request(http())
      .get('/api/v1/auth/oauth/google/callback')
      .expect(302);

    oauthProfile = undefined;
    ctx.cookies.push(cookieOf(res, oauthSignupCookieName));
  }

  const actorState = (state: AccountState) => async (ctx: Context) => {
    await ACCOUNT_STATE_SETUP[state](app, ctx.actor!.user.id);
  };

  const STATES: Record<StateFixture, (ctx: Context) => Promise<void>> = {
    'refresh-cookie': async (ctx) => {
      const session = await signIn(ctx.actor!);

      ctx.bearer = session.bearer;
      ctx.cookies.push(session.cookie);
    },
    'second-session': async (ctx) => {
      await signIn(ctx.actor!);
      const res = await request(http())
        .get('/api/v1/auth/sessions')
        .auth(ctx.bearer!, { type: 'bearer' })
        .expect(200);
      const sessions = res.body as Array<{ id: string; current: boolean }>;

      ctx.values.$otherSessionId = sessions.find((s) => !s.current)!.id;
      ctx.values.$currentSessionId = sessions.find((s) => s.current)!.id;
    },
    'verification-token': async (ctx) => {
      ctx.values.$verificationToken = await mailedToken(
        'sendEmailVerification',
        () => app.get(AuthService).resendVerificationEmail(ctx.actor!.email)
      );
    },
    'reset-token': async (ctx) => {
      ctx.values.$resetToken = await mailedToken('sendPasswordReset', () =>
        app.get(AuthService).forgotPassword(ctx.actor!.email)
      );
    },
    'email-change-token': async (ctx) => {
      ctx.values.$emailChangeToken = await mailedToken(
        'sendEmailChangeConfirmation',
        () =>
          app.get(AuthService).initiateEmailChange(ctx.actor!.user.id, {
            newEmail: ctx.values.$newEmail!,
            currentPassword: SCENARIO_PASSWORD
          })
      );
    },
    'mfa-setup': async (ctx) => {
      const res = await request(http())
        .post('/api/v1/auth/mfa/setup')
        .auth(ctx.bearer!, { type: 'bearer' })
        .send({ currentPassword: SCENARIO_PASSWORD })
        .expect(200);

      ctx.values.$setupCode = generateSync({
        secret: (res.body as { secret: string }).secret
      });
    },
    'mfa-challenge': async (ctx) => {
      const user = await dataSource
        .getRepository(User)
        .findOneByOrFail({ id: ctx.actor!.user.id });

      ctx.values.$mfaToken = app
        .get(MfaService)
        .issuePendingToken(user).mfaToken;
    },
    'oauth-data': async (ctx) => {
      oauthProfile = {
        provider: 'google',
        providerId: `google-${ctx.actor!.user.id}`,
        email: ctx.actor!.email,
        name: 'Scenario Owner',
        emailVerified: true
      };
      const res = await request(http())
        .get('/api/v1/auth/oauth/google/callback')
        .expect(302);

      oauthProfile = undefined;
      ctx.cookies.push(cookieOf(res, oauthDataCookieName));
    },
    'oauth-data-spent': async (ctx) => {
      await request(http())
        .post('/api/v1/auth/oauth/exchange')
        .set('Cookie', ctx.cookies)
        .expect(201);
    },
    'oauth-signup': (ctx) => signupCookie(ctx, { emailVerified: true }),
    'oauth-signup-unverified': (ctx) =>
      signupCookie(ctx, { emailVerified: false }),
    'step-up-code-failures': async (ctx) => {
      const user = await dataSource
        .getRepository(User)
        .findOneByOrFail({ id: ctx.actor!.user.id });

      for (let i = 1; i < MAX_FAILED_ATTEMPTS; i++) {
        await app.get(MfaService).isValidStepUpCode(user, WRONG_CODE);
      }
    },
    'vk-linked': async (ctx) => {
      await dataSource.getRepository(OAuthAccount).save({
        userId: ctx.actor!.user.id,
        provider: 'vk',
        providerId: `vk-${ctx.actor!.user.id}`
      });
    },
    'residence-declared': async (ctx) => {
      await dataSource
        .getRepository(User)
        .update(ctx.actor!.user.id, { residenceCountry: 'DE' });
    },
    'custom-role': async (ctx) => {
      const role = await settingsDataSource
        .getRepository(Role)
        .save({ name: ctx.values.$roleName!, description: null });

      ctx.values.$roleId = role.id;
    },
    'role-permission': async (ctx) => {
      await settingsDataSource.getRepository(RolePermission).save({
        roleId: ctx.values.$roleId!,
        permissionId,
        conditions: null
      });
    },
    'target-role': async (ctx) => {
      await addUserRole(dataSource.manager, {
        userId: ctx.target!.user.id,
        roleId: ctx.values.$roleId!
      });
    },
    resource: async (ctx) => {
      sequence += 1;
      const name = `${emailPrefix}resource-${sequence}`;
      const resource = await settingsDataSource.getRepository(Resource).save({
        name,
        subject: `Scenario${stamp.replaceAll(/\W/g, '')}R${sequence}`,
        displayName: 'Scenario resource',
        description: null,
        actionNames: ['read', 'update'],
        conditionalActionNames: [],
        allowedActionNames: null
      });

      registeredResources.add(name);
      ctx.resourceName = name;
      ctx.values.$resourceId = resource.id;
    },
    'orphaned-resource': async (ctx) => {
      await settingsDataSource
        .getRepository(Resource)
        .update(ctx.values.$resourceId!, { isOrphaned: true });
    },
    'unregistered-resource': (ctx) => {
      registeredResources.delete(ctx.resourceName!);

      return Promise.resolve();
    },
    'deleted-target': async (ctx) => {
      await dataSource.getRepository(User).softDelete(ctx.target!.user.id);
    },
    'deactivated-actor': actorState('deactivated-actor'),
    'deleted-actor': actorState('deleted-actor'),
    'revoked-actor': actorState('revoked-actor'),
    'locked-actor': actorState('locked-actor'),
    'unverified-actor': actorState('unverified-actor'),
    'passwordless-actor': actorState('passwordless-actor'),
    'feature-flag': async (ctx) => {
      const flag = await settingsDataSource.getRepository(FeatureFlag).save({
        key: ctx.values.$flagKey!,
        description: null,
        enabled: false,
        environments: [],
        public: false,
        version: 1,
        updatedByUserId: null
      });

      ctx.values.$flagId = flag.id;
    },
    customer: async (ctx) => {
      const customer = await dataSource.getRepository(Customer).save({
        userId: ctx.actor!.user.id,
        provider: 'yookassa',
        providerOverride: null,
        providerCustomerId: null,
        country: 'RU',
        currency: 'RUB',
        defaultPaymentMethodId: null
      });

      ctx.values.$customerId = customer.id;
    },
    subscription: async (ctx) => {
      if (!ctx.values.$customerId) await STATES.customer(ctx);

      const now = Date.now();
      const subscription = await dataSource.getRepository(Subscription).save({
        customerId: ctx.values.$customerId!,
        planKey: ctx.values.$fixedPlanKey!,
        provider: 'yookassa',
        billingMode: 'fixed',
        status: 'active',
        lifecycleOwner: 'self',
        currentPeriodStart: new Date(now - DAY_MS),
        currentPeriodEnd: new Date(now + 29 * DAY_MS),
        cancelAtPeriodEnd: false,
        providerSubscriptionId: null
      });

      ctx.values.$subscriptionId = subscription.id;
    },
    'saved-card': async (ctx) => {
      if (!ctx.values.$customerId) await STATES.customer(ctx);

      const method = await dataSource.getRepository(PaymentMethod).save({
        customerId: ctx.values.$customerId!,
        provider: 'yookassa',
        providerMethodRef: `${emailPrefix}card-${sequence}`,
        brand: 'Visa',
        last4: '4242',
        isDefault: true
      });

      await dataSource
        .getRepository(Customer)
        .update(
          { id: ctx.values.$customerId! },
          { defaultPaymentMethodId: method.id }
        );
    },
    'paid-invoice': async (ctx) => {
      const now = Date.now();
      const invoice = await dataSource.getRepository(Invoice).save({
        customerId: ctx.values.$customerId!,
        subscriptionId: ctx.values.$subscriptionId!,
        provider: 'yookassa',
        providerEventId: null,
        providerInvoiceRef: `${emailPrefix}payment-${sequence}`,
        amountMinor: Money.fromMinor(1000),
        refundedMinor: Money.fromMinor(0),
        currency: 'RUB',
        status: 'paid',
        billingMode: 'fixed',
        kind: 'subscription',
        productId: null,
        periodStart: new Date(now - DAY_MS),
        periodEnd: new Date(now + 29 * DAY_MS),
        paidAt: new Date(now)
      });

      ctx.values.$invoiceId = invoice.id;
    },
    'api-access-plan': async (ctx) => {
      await settingsDataSource.getRepository(Plan).save({
        ...fixedPlan(ctx.values.$fixedPlanKey!),
        entitlements: ['api-access']
      });
    },
    credits: async (ctx) => {
      if (!ctx.values.$customerId) await STATES.customer(ctx);

      await dataSource.getRepository(CreditBalance).insert({
        customerId: ctx.values.$customerId!,
        balanceUnits: Money.fromMinor(10)
      });
    },
    'usage-record': async (ctx) => {
      await dataSource.getRepository(UsageRecord).save({
        customerId: ctx.values.$customerId!,
        subscriptionId: null,
        meterKey: 'api_calls',
        quantity: Money.fromMinor(5),
        occurredAt: new Date(),
        idempotencyKey: 'scenario-usage'
      });
    },
    'fixed-plan': async (ctx) => {
      await settingsDataSource
        .getRepository(Plan)
        .save(fixedPlan(ctx.values.$fixedPlanKey!));
    },
    'other-plan': async (ctx) => {
      await settingsDataSource
        .getRepository(Plan)
        .save(fixedPlan(ctx.values.$planKey!));
    },
    product: async (ctx) => {
      await settingsDataSource.getRepository(Product).save({
        key: ctx.values.$productKey!,
        name: 'Scenario product',
        description: null,
        type: 'sku',
        prices: { yookassa: { currency: 'RUB', amountMinor: 500 } },
        grant: null,
        active: true
      });
    },
    'providers-disabled': () => {
      providersEnabled = false;

      return Promise.resolve();
    },
    'published-terms': () => {
      for (const jurisdiction of LEGAL_JURISDICTIONS) {
        legalDocuments[jurisdiction].terms = PUBLISHED_SCENARIO_TERMS;
      }

      return Promise.resolve();
    },
    'dead-letter-webhook-event': async (ctx) => {
      const event = await dataSource.getRepository(WebhookEvent).save({
        provider: 'yookassa',
        providerEventId: `${emailPrefix}event-${sequence}`,
        type: 'payment.succeeded',
        status: 'dead_letter',
        attempts: 5,
        lastError: 'scenario',
        payload: null
      });

      ctx.values.$webhookEventId = event.id;
    },
    notification: async (ctx) => {
      const notice = await dataSource.getRepository(UserNotification).save({
        userId: ctx.actor!.user.id,
        kind: 'invoice_paid',
        payload: {
          invoiceId: randomUUID(),
          amountMinor: 1000,
          currency: 'RUB'
        }
      });

      ctx.values.$notificationId = notice.id;
    },
    'error-issue': async (ctx) => {
      const now = new Date();
      const issue = await dataSource.getRepository(ErrorIssue).save({
        fingerprint: randomBytes(32).toString('hex'),
        source: 'server_background',
        level: 'error',
        type: 'Error',
        message: `${emailPrefix}issue-${sequence}`,
        culprit: null,
        status: 'unresolved',
        eventCount: 1,
        createdAt: now,
        lastSeen: now,
        lastRelease: null,
        regressedAt: null
      });

      await dataSource.getRepository(ErrorEvent).save({
        issueId: issue.id,
        createdAt: now,
        release: null,
        requestId: null,
        userId: null,
        payload: { stack: null }
      });
      ctx.values.$errorIssueId = issue.id;
    }
  };

  /** The audit rows that name one of the accounts, oldest first. */
  async function auditRows(ids: string[], emails: string[]) {
    if (ids.length === 0) ids = ['00000000-0000-0000-0000-000000000000'];

    return dataSource
      .getRepository(AuditLog)
      .createQueryBuilder('a')
      .where('a.actorId IN (:...ids)', { ids })
      .orWhere('a.targetId IN (:...ids)', { ids })
      .orWhere('a.actorEmail IN (:...emails)', { emails })
      .orderBy('a.createdAt', 'ASC')
      .getMany();
  }

  async function idsOf(emails: string[]): Promise<string[]> {
    const rows = await dataSource
      .getRepository(User)
      .find({ where: { email: In(emails) }, withDeleted: true });

    return rows.map((r) => r.id);
  }

  /** The rows of the request, once every audit write it started has ended. */
  async function newAuditRows(
    emails: string[],
    seen: Set<string>
  ): Promise<AuditLog[]> {
    await auditWrites.settled();
    const rows = await auditRows(await idsOf(emails), emails);

    return rows.filter((r) => !seen.has(r.id));
  }

  /** The ids of the rows that exist once the fixture writes have ended. */
  async function settledAuditIds(emails: string[]): Promise<Set<string>> {
    await auditWrites.settled();
    const rows = await auditRows(await idsOf(emails), emails);

    return new Set(rows.map((r) => r.id));
  }

  async function run(scenario: RequestScenario) {
    throttlerStorage.reset();
    const ctx: Context = { cookies: [], values: {} };
    const emails: string[] = [];

    ctx.values.$password = SCENARIO_PASSWORD;
    ctx.values.$newPassword = SCENARIO_NEW_PASSWORD;
    ctx.values.$recoveryCode = SCENARIO_RECOVERY_CODE;
    ctx.values.$newEmail = freshEmail();
    ctx.values.$roleName = freshRoleName();
    ctx.values.$flagKey = freshFlagKey();
    ctx.values.$meterKey = freshKey('meter');
    ctx.values.$fixedPlanKey = freshKey('fixed-plan');
    ctx.values.$planKey = freshKey('plan');
    ctx.values.$productKey = freshKey('product');
    ctx.values.$permissionId = permissionId;
    providersEnabled = true;
    Object.assign(legalDocuments, structuredClone(LEGAL_DOCUMENTS));
    emails.push(ctx.values.$newEmail);

    if (scenario.actor) {
      ctx.actor = await createAccount(scenario.actor);
      ctx.values.$email = ctx.actor.email;
      ctx.values.$actorId = ctx.actor.user.id;
      emails.push(ctx.actor.email);
    }

    if (scenario.target) {
      ctx.target = await createAccount(scenario.target);
      ctx.values.$targetId = ctx.target.user.id;
      emails.push(ctx.target.email);
    }

    const states = scenario.state ?? [];

    if (states.includes('revoked-actor')) SCENARIO_CLOCK.freeze();

    try {
      if (scenario.auth === 'bearer' && !states.includes('refresh-cookie')) {
        ctx.bearer = (await signIn(ctx.actor!)).bearer;
      }

      for (const state of states) {
        await STATES[state](ctx);
      }
    } finally {
      SCENARIO_CLOCK.release();
    }

    if (ctx.actor && scenario.actor === 'user-mfa') {
      // A code is single use: the fixtures above may have spent this step.
      await dataSource
        .getRepository(User)
        .update(ctx.actor.user.id, { totpLastUsedStep: null });
      ctx.values.$code = generateSync({ secret: TOTP_SECRET });
    }

    const seen = await settledAuditIds(emails);

    const method = scenarioMethod(scenario).toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    const path = scenarioPath(scenario, ctx.values);
    const body = resolvePlaceholders(scenario.body ?? {}, ctx.values);
    const headers = resolvePlaceholders(scenario.headers ?? {}, ctx.values);
    const answers: Answer[] = [];
    const requestIds: string[] = [];

    for (let i = 0; i < (scenario.repeat ?? 1); i++) {
      let req = request(http())[method](path).set(headers);

      if (scenario.auth === 'bearer') {
        req = req.auth(ctx.bearer!, { type: 'bearer' });
      }

      if (ctx.cookies.length > 0) req = req.set('Cookie', ctx.cookies);

      const res = await req.send(body);

      answers.push({
        status: res.status,
        errorKey: (res.body as { errorKey?: string }).errorKey ?? null
      });
      requestIds.push(res.get('X-Request-Id') ?? '');
    }

    const rows = await newAuditRows(emails, seen);

    return {
      answers,
      audit: writtenAuditRows(scenario, {
        rows,
        actorId: ctx.actor?.user.id
      }),
      origin: auditRowOriginProblems(rows, requestIds)
    };
  }

  for (const { file, scenarios } of loadScenarioFiles()) {
    describe(file, () => {
      it.each(scenarios.map((s) => [s.name, s] as const))(
        '%s',
        async (_name, scenario) => {
          // Fire-and-forget writes land in any order, so both lists are sorted.
          expect(await run(scenario)).toEqual({
            answers: expectedAnswers(scenario),
            audit: expectedAuditRows(scenario),
            origin: []
          });
        },
        30000
      );
    });
  }
});
