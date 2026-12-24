// Each change of a credential or a sign-in method stores one notice for the
// changed account, through the real routes, the real emitter and PostgreSQL.

import { randomBytes } from 'crypto';
import { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { Server } from 'http';
import { generateSync } from 'otplib';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import type { SecurityNoticeContent } from '@app/shared/types';
import { SecretEncryptionService } from '../src/common/crypto/secret-encryption.service';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { hashToken } from '../src/common/utils/hash-token';
import { OAuthAccount } from '../src/modules/auth/entities/oauth-account.entity';
import { Role } from '../src/modules/auth/entities/role.entity';
import { AccountSecurityChangedEvent } from '../src/modules/auth/events/account-security-changed.event';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { OAuthService } from '../src/modules/auth/services/oauth.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { CoreModule } from '../src/modules/core/core.module';
import { MailService } from '../src/modules/mail/mail.service';
import { UserNotification } from '../src/modules/notifications/entities/user-notification.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { configureRouting } from '../src/openapi';
import { eventually } from './eventually';
import { withPrivateThrottlerStorage } from './private-throttler';
import { settingsDataSourceOf } from './settings-data-source';

// Skips without DB_HOST (bare local run); CI provides a migrated Postgres.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

const PASSWORD = 'Lantern-Orchard-47';
const NEW_PASSWORD = 'Quartz-Meadow-77';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const HOUR_MS = 60 * 60 * 1000;

runWithInfra('Notices of account security changes (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let billingNoticeMail: jest.SpyInstance;
  const previousKey = process.env['MFA_ENCRYPTION_KEY'];
  const stamp = Date.now();
  const adminEmail = `security-notices-admin-${stamp}@example.com`;
  const userIds: string[] = [];
  let adminId: string;
  let ownerId: string;
  let ownerEmail: string;
  let sequence = 0;

  beforeAll(async () => {
    process.env['MFA_ENCRYPTION_KEY'] = randomBytes(32).toString('base64');

    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ApiValidationPipe());
    configureRouting(app);
    await app.init();

    dataSource = app.get(DataSource);
    billingNoticeMail = jest.spyOn(app.get(MailService), 'sendUserNotice');

    adminId = await createAccount(adminEmail);
    const superRole = await settingsDataSourceOf(app)
      .getRepository(Role)
      .findOneByOrFail({ isSuper: true });

    await app.get(RoleService).assignRoleToUser(adminId, superRole.id, {
      ability: SYSTEM_ABILITY
    });
  }, 60000);

  beforeEach(async () => {
    ownerEmail = `security-notices-${stamp}-${++sequence}@example.com`;
    ownerId = await createAccount(ownerEmail);
  });

  afterAll(async () => {
    if (previousKey === undefined) delete process.env['MFA_ENCRYPTION_KEY'];
    else process.env['MFA_ENCRYPTION_KEY'] = previousKey;

    // The notices go with their users (ON DELETE CASCADE).
    if (userIds.length > 0) {
      await dataSource?.getRepository(User).delete({ id: In(userIds) });
    }

    await app?.close();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  // Through the service: the register route allows fewer calls a minute.
  async function createAccount(email: string): Promise<string> {
    await app.get(AuthService).register({
      email,
      password: PASSWORD,
      name: 'Notice Owner',
      residenceCountry: 'DE'
    });
    const users = dataSource.getRepository(User);
    const { id } = await users.findOneByOrFail({ email });

    userIds.push(id);
    await users.update(id, { isEmailVerified: true });

    return id;
  }

  async function tokenOf(id: string): Promise<string> {
    const user = await app.get(UsersService).findOne(id, SYSTEM_ABILITY);
    const { tokens } = await app.get(AuthService).login(user, {
      userAgent: 'security-notices-e2e',
      ipAddress: null
    });

    return tokens.access_token;
  }

  async function call(
    method: 'post' | 'patch' | 'delete',
    path: string,
    { as, body }: { as?: string; body: object }
  ): Promise<void> {
    const req = request(http())[method](`/api/v1${path}`).send(body);

    if (as) req.auth(await tokenOf(as), { type: 'bearer' });

    const res = await req;

    expect({ status: res.status, body: res.body as unknown }).toMatchObject({
      status: 200
    });
  }

  async function linkGoogle(): Promise<void> {
    await dataSource.getRepository(OAuthAccount).save({
      userId: ownerId,
      provider: 'google',
      providerId: `google-${ownerId}`
    });
  }

  async function enrol(): Promise<void> {
    await dataSource.getRepository(User).update(ownerId, {
      totpSecret: app.get(SecretEncryptionService).encrypt(SECRET),
      totpEnabledAt: new Date(),
      totpRecoveryCodes: ['spent-hash']
    });
  }

  /**
   * Waits for the rows, then compares kind and payload as a whole: an address,
   * an IP or a secret in a payload fails here. The listener runs beside the
   * response, so two notices of one change have no fixed order.
   */
  async function expectNotices(
    ...expected: SecurityNoticeContent[]
  ): Promise<void> {
    let rows: UserNotification[] = [];

    await eventually(async () => {
      rows = await dataSource
        .getRepository(UserNotification)
        .findBy({ userId: ownerId });

      return rows.length >= expected.length ? rows : null;
    });

    expect(rows).toHaveLength(expected.length);
    expect(rows.map(({ kind, payload }) => ({ kind, payload }))).toEqual(
      expect.arrayContaining(expected)
    );
    expect(rows.every(({ readAt }) => readAt === null)).toBe(true);
    await expect(
      dataSource.getRepository(UserNotification).countBy({ userId: adminId })
    ).resolves.toBe(0);
    // The change has a mail of its own, so the notice sends none.
    expect(billingNoticeMail).not.toHaveBeenCalled();
  }

  it('a password change on the profile', async () => {
    await call('patch', '/auth/profile', {
      as: ownerId,
      body: { password: NEW_PASSWORD, currentPassword: PASSWORD }
    });

    await expectNotices({
      kind: 'password_changed',
      payload: { source: 'self' }
    });
  });

  it('a password reset, which also removes the linked provider', async () => {
    const token = randomBytes(32).toString('hex');

    await linkGoogle();
    await app.get(UsersService).setPasswordResetToken(ownerId, {
      email: ownerEmail,
      hashedToken: hashToken(token),
      expiresAt: new Date(Date.now() + HOUR_MS)
    });
    await call('post', '/auth/reset-password', {
      body: { token, password: NEW_PASSWORD }
    });

    await expectNotices(
      { kind: 'password_changed', payload: { source: 'reset' } },
      {
        kind: 'provider_unlinked',
        payload: { provider: 'google', source: 'reset' }
      }
    );
  });

  it('an email change that the owner confirms', async () => {
    const token = randomBytes(32).toString('hex');

    await dataSource.getRepository(User).update(ownerId, {
      pendingEmail: `moved-${ownerEmail}`,
      pendingEmailToken: hashToken(token),
      pendingEmailExpiresAt: new Date(Date.now() + HOUR_MS)
    });
    await call('post', '/auth/profile/email/confirm', { body: { token } });

    await expectNotices({ kind: 'email_changed', payload: { source: 'self' } });
  });

  it('a password and an email that an administrator sets', async () => {
    await linkGoogle();
    await call('patch', `/users/${ownerId}`, {
      as: adminId,
      body: {
        password: NEW_PASSWORD,
        email: `recovered-${ownerEmail}`,
        currentPassword: PASSWORD
      }
    });

    await expectNotices(
      { kind: 'password_changed', payload: { source: 'admin' } },
      { kind: 'email_changed', payload: { source: 'admin' } },
      {
        kind: 'provider_unlinked',
        payload: { provider: 'google', source: 'admin' }
      }
    );
  });

  it('a linked provider, once for a repeated link', async () => {
    const link = () =>
      app
        .get(OAuthService)
        .linkOAuthToUser(
          ownerId,
          { provider: 'google', providerId: `google-${ownerId}` },
          { linkTokenIssuedAtMs: Date.now() }
        );

    await link();

    const emit = jest.spyOn(app.get(EventEmitter2), 'emit');

    await link();
    expect(emit).not.toHaveBeenCalledWith(
      AccountSecurityChangedEvent.name,
      expect.anything()
    );
    emit.mockRestore();

    await expectNotices({
      kind: 'provider_linked',
      payload: { provider: 'google' }
    });
  });

  it('a provider that the owner removes', async () => {
    await linkGoogle();
    await call('delete', '/auth/oauth/accounts/google', {
      as: ownerId,
      body: { currentPassword: PASSWORD }
    });

    await expectNotices({
      kind: 'provider_unlinked',
      payload: { provider: 'google', source: 'self' }
    });
  });

  it('two-factor turned on', async () => {
    await dataSource.getRepository(User).update(ownerId, {
      totpSecret: app.get(SecretEncryptionService).encrypt(SECRET)
    });
    await call('post', '/auth/mfa/enable', {
      as: ownerId,
      body: { code: generateSync({ secret: SECRET }) }
    });

    await expectNotices({ kind: 'mfa_enabled', payload: {} });
  });

  it('two-factor turned off by the owner', async () => {
    await enrol();
    await call('post', '/auth/mfa/disable', {
      as: ownerId,
      body: { currentPassword: PASSWORD }
    });

    await expectNotices({ kind: 'mfa_disabled', payload: { source: 'self' } });
  });

  it('two-factor reset by an administrator', async () => {
    await enrol();
    await call('post', `/users/${ownerId}/mfa/reset`, {
      as: adminId,
      body: { currentPassword: PASSWORD }
    });

    await expectNotices({ kind: 'mfa_disabled', payload: { source: 'admin' } });
  });

  it('replaced recovery codes', async () => {
    await enrol();
    await call('post', '/auth/mfa/recovery-codes', {
      as: ownerId,
      body: { currentPassword: PASSWORD }
    });

    await expectNotices({ kind: 'mfa_recovery_codes_replaced', payload: {} });
  });

  it('a changed country of residence', async () => {
    await call('patch', '/auth/profile/residence', {
      as: ownerId,
      body: { residenceCountry: 'FR', currentPassword: PASSWORD }
    });

    await expectNotices({ kind: 'residence_changed', payload: {} });
  });
});
