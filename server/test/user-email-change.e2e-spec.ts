// Integration regression: admin email change must reset isEmailVerified,
// issue a fresh verification token, dispatch the email, and revoke every
// session of the target.

import { expect } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ErrorKeys } from '@app/shared/constants';
import { HttpStatus, HttpException } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { repositoryToken } from '../src/common/testing/repository-token';
import { getDataSourceToken } from '@nestjs/typeorm';
import { SETTINGS_DATA_SOURCE } from '../src/data-sources';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { UsersController } from '../src/modules/users/controllers/users.controller';
import { UserAdminService } from '../src/modules/users/services/user-admin.service';
import { MfaRequiredGuard } from '../src/modules/auth/guards/mfa-required.guard';
import { UsersService } from '../src/modules/users/services/users.service';
import { MailService } from '../src/modules/mail/mail.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { BreachedPasswordService } from '../src/modules/auth/breached-password/breached-password.service';
import { PermissionService } from '../src/modules/auth/services/permission.service';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service';
import { CaslAbilityFactory } from '../src/modules/auth/casl/casl-ability.factory';
import { SessionRevocationListener } from '../src/modules/auth/listeners/session-revocation.listener';
import { User } from '../src/modules/users/entities/user.entity';
import type { JwtAuthRequest } from '../src/modules/auth/types/auth.request';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import type { AppAbility } from '../src/modules/auth/casl/app-ability';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';

interface UserStore {
  rows: Map<string, User>;
}

function createStore(): UserStore {
  return { rows: new Map() };
}

function buildSeedUser(): User {
  const u = new User();

  u.id = 'user-1';
  u.email = 'before@example.com';
  u.name = 'Before User';
  u.password = '$2b$10$hash';
  u.isActive = true;
  u.isEmailVerified = true;
  u.locale = 'en';
  u.emailVerificationToken = null;
  u.emailVerificationExpiresAt = null;
  u.passwordResetToken = null;
  u.passwordResetExpiresAt = null;
  u.pendingEmail = null;
  u.pendingEmailToken = null;
  u.pendingEmailExpiresAt = null;
  u.failedLoginAttempts = 0;
  u.lockedUntil = null;
  u.tokenRevokedAt = null;
  u.roles = [];

  return u;
}

type WhereClause = {
  id?: string;
  email?: string;
  pendingEmail?: string;
};

function matchOne(row: User, where: WhereClause): boolean {
  if (where.id !== undefined && row.id !== where.id) return false;

  if (where.email !== undefined && row.email !== where.email) return false;

  if (
    where.pendingEmail !== undefined &&
    row.pendingEmail !== where.pendingEmail
  )
    return false;

  return true;
}

function makeUserRepoMock(store: UserStore) {
  const findOne = jest.fn(
    (opts: { where: WhereClause | WhereClause[] }): Promise<User | null> => {
      const clauses = Array.isArray(opts.where) ? opts.where : [opts.where];

      for (const row of store.rows.values()) {
        for (const where of clauses) {
          if (matchOne(row, where)) return Promise.resolve(row);
        }
      }

      return Promise.resolve(null);
    }
  );

  return {
    findOne,
    // The roles are read in a second query; no user of this suite holds one.
    manager: {
      findOne: (
        _target: unknown,
        opts: { where: WhereClause | WhereClause[] }
      ): Promise<User | null> => findOne(opts),
      find: (): Promise<never[]> => Promise.resolve([])
    }
  };
}

// The update writes and audits in one transaction; its manager writes to the
// same in-memory store as the repository. The soft-delete key of the update is
// not modelled: every row of the store is live.
function transactionOver(store: UserStore) {
  const manager = {
    update: (_target: unknown, where: { id: string }, set: Partial<User>) => {
      const row = store.rows.get(where.id);

      if (row) Object.assign(row, set);

      return Promise.resolve({ affected: row ? 1 : 0 });
    },
    exists: (_target: unknown, options: { where: { id: string } }) =>
      Promise.resolve(store.rows.has(options.where.id)),
    // The row lock of the instance check is not modelled.
    findOne: (_target: unknown, options: { where: { id: string } }) =>
      Promise.resolve(store.rows.get(options.where.id) ?? null),
    findOneOrFail: (_target: unknown, options: { where: { id: string } }) => {
      const row = store.rows.get(options.where.id);

      return row ? Promise.resolve(row) : Promise.reject(new Error('no row'));
    },
    // The roles are read in a second query; no user of this suite holds one.
    find: (): Promise<never[]> => Promise.resolve([])
  };

  return {
    transaction: (run: (m: typeof manager) => Promise<unknown>) => run(manager)
  };
}

describe('UsersService.update — email change side effects', () => {
  let usersService: UsersService;
  let store: UserStore;
  let mailService: { sendEmailVerification: jest.Mock };

  beforeEach(async () => {
    store = createStore();
    store.rows.set('user-1', buildSeedUser());
    mailService = {
      sendEmailVerification: jest.fn().mockResolvedValue(undefined)
    };

    const repo = makeUserRepoMock(store);

    const moduleRef = await Test.createTestingModule({
      providers: [
        {
          provide: BreachedPasswordService,
          useValue: { assertNotBreached: jest.fn() }
        },
        UsersService,
        { provide: repositoryToken(User), useValue: repo },
        { provide: DataSource, useValue: transactionOver(store) },
        // No user of this suite holds a role, so no role is read.
        { provide: getDataSourceToken(SETTINGS_DATA_SOURCE), useValue: {} },
        { provide: AuditService, useValue: { logFireAndForget: jest.fn() } },
        {
          provide: MetricsService,
          useValue: { recordPermissionDenied: jest.fn() }
        },
        AccessRefusalService,
        { provide: MailService, useValue: mailService }
      ]
    })
      .overrideGuard(MfaRequiredGuard)
      .useValue({ canActivate: () => true })
      .compile();

    usersService = moduleRef.get(UsersService);
  });

  it('resets isEmailVerified, persists a hashed verification token and triggers MailService', async () => {
    const updated = await usersService.update(
      'user-1',
      {
        email: 'after@example.com'
      },
      { ability: SYSTEM_ABILITY }
    );

    expect(updated.email).toBe('after@example.com');
    expect(updated.isEmailVerified).toBe(false);

    const persisted = store.rows.get('user-1');

    expect(persisted?.isEmailVerified).toBe(false);
    expect(persisted?.emailVerificationToken).toEqual(expect.any(String));
    expect(persisted?.emailVerificationToken?.length).toBeGreaterThan(0);
    expect(persisted?.emailVerificationExpiresAt).toBeInstanceOf(Date);

    expect(mailService.sendEmailVerification).toHaveBeenCalledTimes(1);
    expect(mailService.sendEmailVerification).toHaveBeenCalledWith(
      'after@example.com',
      expect.any(String),
      'en'
    );
  });

  it('does not touch verification fields when email is unchanged', async () => {
    const updated = await usersService.update(
      'user-1',
      {
        email: 'before@example.com',
        name: 'Updated'
      },
      { ability: SYSTEM_ABILITY }
    );

    expect(updated.isEmailVerified).toBe(true);
    expect(updated.emailVerificationToken).toBeNull();
    expect(mailService.sendEmailVerification).not.toHaveBeenCalled();
  });

  it('clears self-service pending email fields when admin sets a new email', async () => {
    const u = store.rows.get('user-1')!;

    u.pendingEmail = 'self-service@example.com';
    u.pendingEmailToken = 'hashed-self-service-token';
    u.pendingEmailExpiresAt = new Date(Date.now() + 3600_000);

    await usersService.update(
      'user-1',
      { email: 'admin-set@example.com' },
      { ability: SYSTEM_ABILITY }
    );

    const persisted = store.rows.get('user-1');

    expect(persisted?.pendingEmail).toBeNull();
    expect(persisted?.pendingEmailToken).toBeNull();
    expect(persisted?.pendingEmailExpiresAt).toBeNull();
  });

  it('rejects when another user holds the address as a pending email change', async () => {
    const dupe = buildSeedUser();

    dupe.id = 'user-3';
    dupe.email = 'other@example.com';
    dupe.pendingEmail = 'reserved@example.com';
    store.rows.set('user-3', dupe);

    let caught: unknown;

    try {
      await usersService.update(
        'user-1',
        { email: 'reserved@example.com' },
        { ability: SYSTEM_ABILITY }
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.CONFLICT);
  });

  it('throws 409 with EMAIL_EXISTS errorKey on duplicate (no MailService side effect)', async () => {
    const dupe = buildSeedUser();

    dupe.id = 'user-2';
    dupe.email = 'taken@example.com';
    store.rows.set('user-2', dupe);

    let caught: unknown;

    try {
      await usersService.update(
        'user-1',
        { email: 'taken@example.com' },
        { ability: SYSTEM_ABILITY }
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(HttpException);
    expect((caught as HttpException).getStatus()).toBe(HttpStatus.CONFLICT);
    expect((caught as HttpException).getResponse()).toMatchObject({
      errorKey: ErrorKeys.USERS.EMAIL_EXISTS
    });
    expect(mailService.sendEmailVerification).not.toHaveBeenCalled();

    // Original record untouched
    expect(store.rows.get('user-1')?.email).toBe('before@example.com');
    expect(store.rows.get('user-1')?.isEmailVerified).toBe(true);
  });
});

// The revocation runs through the real event bus and the real listener, so
// this covers the whole chain the endpoint depends on: an admin email change
// must leave the previous holder with neither a usable access token nor a
// refresh token.
describe('Admin email change - session revocation through the real event bus', () => {
  let module: TestingModule;
  let controller: UsersController;
  let store: UserStore;
  let refreshTokenService: { deleteByUserId: jest.Mock };
  let auditService: { log: jest.Mock; logFireAndForget: jest.Mock };
  let userUpdate: jest.Mock;
  let sendEmailChangeCompletedNotification: jest.Mock;

  // @ts-expect-error partial mock - the update path reads only user/ip/headers
  const adminRequest: JwtAuthRequest = {
    user: {
      userId: 'admin-1',
      email: 'admin@example.com',
      sessionId: 'session-1'
    },
    ip: '127.0.0.1',
    headers: {}
  };

  // @ts-expect-error partial mock - only `can` is exercised by the update path
  const ability: AppAbility = { can: jest.fn().mockReturnValue(true) };

  beforeEach(async () => {
    store = createStore();
    store.rows.set('user-1', buildSeedUser());
    // The step-up of an email change loads the caller.
    store.rows.set(
      'admin-1',
      Object.assign(buildSeedUser(), {
        id: 'admin-1',
        email: 'admin@example.com'
      })
    );

    refreshTokenService = {
      deleteByUserId: jest.fn().mockResolvedValue(undefined)
    };
    sendEmailChangeCompletedNotification = jest
      .fn()
      .mockResolvedValue(undefined);
    auditService = {
      log: jest.fn().mockResolvedValue(undefined),
      logFireAndForget: jest.fn()
    };
    userUpdate = jest.fn((id: string, patch: Partial<User>) => {
      const row = store.rows.get(id);

      if (row) Object.assign(row, patch);

      return Promise.resolve({});
    });
    const userRepo = makeUserRepoMock(store);
    const dataSource = {
      ...transactionOver(store),
      getRepository: jest.fn().mockReturnValue({ update: userUpdate })
    };

    module = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      controllers: [UsersController],
      providers: [
        // Stubbed: the step-up has its own suite, user-credential-step-up.
        // The revocation runs the real method body against this suite's
        // doubles, so the whole chain stays under test.
        {
          provide: AuthService,
          useValue: {
            assertStepUp: jest.fn(),
            removeLinkedProviders: jest.fn().mockResolvedValue(undefined),
            revokeAllUserSessions: (userId: string) =>
              AuthService.prototype.revokeAllUserSessions.call(
                { refreshTokenService, dataSource },
                userId
              )
          }
        },
        { provide: MfaService, useValue: {} },
        {
          provide: BreachedPasswordService,
          useValue: { assertNotBreached: jest.fn() }
        },
        UsersService,
        UserAdminService,
        SessionRevocationListener,
        { provide: repositoryToken(User), useValue: userRepo },
        { provide: DataSource, useValue: dataSource },
        { provide: getDataSourceToken(SETTINGS_DATA_SOURCE), useValue: {} },
        { provide: RefreshTokenService, useValue: refreshTokenService },
        { provide: AuditService, useValue: auditService },
        {
          provide: MetricsService,
          useValue: { recordPermissionDenied: jest.fn() }
        },
        AccessRefusalService,
        {
          provide: MailService,
          useValue: {
            sendEmailVerification: jest.fn().mockResolvedValue(undefined),
            sendEmailChangeCompletedNotification
          }
        },
        { provide: PermissionService, useValue: {} },
        { provide: CaslAbilityFactory, useValue: {} }
      ]
    })
      .overrideGuard(MfaRequiredGuard)
      .useValue({ canActivate: () => true })
      .compile();

    await module.init();
    controller = module.get(UsersController);
  });

  afterEach(async () => {
    await module.close();
  });

  it('stamps tokenRevokedAt and deletes the refresh tokens of the target', async () => {
    await controller.update(
      'user-1',
      { email: 'after@example.com' },
      adminRequest,
      ability
    );

    expect(store.rows.get('user-1')?.email).toBe('after@example.com');
    expect(refreshTokenService.deleteByUserId).toHaveBeenCalledWith('user-1');
    expect(userUpdate).toHaveBeenCalledWith('user-1', {
      tokenRevokedAt: expect.any(Date)
    });
    expect(store.rows.get('user-1')?.tokenRevokedAt).toBeInstanceOf(Date);
  });

  it('audits the move with both addresses, beside the value-free USER_UPDATE row', async () => {
    await controller.update(
      'user-1',
      { email: 'after@example.com' },
      adminRequest,
      ability
    );

    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.USER_EMAIL_CHANGE_COMPLETE,
        actorId: 'admin-1',
        actorEmail: 'admin@example.com',
        targetId: 'user-1',
        targetType: 'User',
        details: {
          oldEmail: 'before@example.com',
          newEmail: 'after@example.com',
          source: 'admin'
        }
      }),
      // The manager of the transaction of the write.
      expect.anything()
    );

    // The request record stays value-free; the credential change is the new row.
    expect(auditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.USER_UPDATE,
        details: { changedFields: ['email'] }
      }),
      expect.anything()
    );
  });

  it('tells the old address of the move, with the new address masked', async () => {
    await controller.update(
      'user-1',
      { email: 'after@example.com' },
      adminRequest,
      ability
    );

    expect(sendEmailChangeCompletedNotification).toHaveBeenCalledTimes(1);
    expect(sendEmailChangeCompletedNotification).toHaveBeenCalledWith(
      'before@example.com',
      'a***r@example.com',
      expect.any(String)
    );
  });

  it('writes no email-change row when the submitted email is unchanged', async () => {
    await controller.update(
      'user-1',
      { email: 'before@example.com', name: 'Updated' },
      adminRequest,
      ability
    );

    expect(auditService.log).not.toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.USER_EMAIL_CHANGE_COMPLETE
      }),
      expect.anything()
    );
  });

  it('leaves sessions alone when the submitted email is unchanged', async () => {
    await controller.update(
      'user-1',
      { email: 'before@example.com', name: 'Updated' },
      adminRequest,
      ability
    );

    expect(refreshTokenService.deleteByUserId).not.toHaveBeenCalled();
    expect(store.rows.get('user-1')?.tokenRevokedAt).toBeNull();
    expect(sendEmailChangeCompletedNotification).not.toHaveBeenCalled();
  });
});
