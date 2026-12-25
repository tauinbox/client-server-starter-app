// Regression guard: PATCH /auth/profile rejects mass-assignment of privileged
// fields. Pins the ValidationPipe options mirrored from main.ts plus the
// narrow UpdateProfileDto; fails if either is widened. Auth (401) is covered
// by check-auth-coverage.

import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { configureRouting } from '../src/openapi';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { Reflector } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { Server } from 'http';
import { AuthController } from '../src/modules/auth/controllers/auth.controller';
import { RESPONSE_SERIALIZER } from '../src/modules/core/interceptors/response-serializer.provider';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { PermissionService } from '../src/modules/auth/services/permission.service';
import { CaslAbilityFactory } from '../src/modules/auth/casl/casl-ability.factory';
import { MfaPolicyService } from '../src/modules/auth/services/mfa-policy.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { MailService } from '../src/modules/mail/mail.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { MfaRequiredGuard } from '../src/modules/auth/guards/mfa-required.guard';
import { CaptchaRequiredGuard } from '../src/modules/auth/captcha/captcha-required.guard';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { AuthCookies } from '../src/modules/auth/utils/auth-cookies';
import { SignInCompletionService } from '../src/modules/auth/services/sign-in-completion.service';
import { ProfileService } from '../src/modules/auth/services/profile.service';
import { OwnSessionsService } from '../src/modules/auth/services/own-sessions.service';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';

describe('Profile mass-assignment protection (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  const usersService = {
    update: jest.fn(),
    findOne: jest.fn()
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        RESPONSE_SERIALIZER,
        AuthCookies,
        SignInCompletionService,
        ProfileService,
        { provide: OwnSessionsService, useValue: {} },
        { provide: AuthService, useValue: {} },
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
        { provide: UsersService, useValue: usersService },
        { provide: PermissionService, useValue: {} },
        { provide: CaslAbilityFactory, useValue: {} },
        {
          provide: MfaPolicyService,
          useValue: { appliesTo: jest.fn().mockResolvedValue(false) }
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
        {
          provide: MailService,
          useValue: { sendPasswordChangedNotification: jest.fn() }
        },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: MetricsService, useValue: { recordAuthEvent: jest.fn() } },
        AccessRefusalService,
        Reflector
      ]
    })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(CaptchaRequiredGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(MfaRequiredGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    configureRouting(app);
    app.useGlobalPipes(new ApiValidationPipe());
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (
        req as Request & {
          user: { userId: string; email: string; roles: string[] };
        }
      ).user = {
        userId: 'user-1',
        email: 'user@example.com',
        roles: ['user']
      };
      next();
    });
    await app.init();
    server = app.getHttpServer() as Server;
  });

  afterEach(async () => {
    await app.close();
  });

  it.each([
    ['isActive', { name: 'x', isActive: true }],
    ['roles', { roles: ['admin'] }],
    ['failedLoginAttempts', { failedLoginAttempts: 0 }]
  ])(
    'rejects a payload containing the privileged field %s (422)',
    async (field, payload) => {
      const res = await request(server)
        .patch('/api/v1/auth/profile')
        .send(payload)
        .expect(422);

      const body = res.body as { message: string[] };

      expect(body.message).toEqual(
        expect.arrayContaining([`property ${field} should not exist`])
      );
      expect(usersService.update).not.toHaveBeenCalled();
    }
  );

  it('refuses a removeLinkedProviders that is not a boolean (422)', async () => {
    const res = await request(server)
      .patch('/api/v1/auth/profile')
      .send({ name: 'x', removeLinkedProviders: 'yes' })
      .expect(422);

    expect((res.body as { message: string[] }).message).toEqual([
      'removeLinkedProviders must be a boolean value'
    ]);
    expect(usersService.update).not.toHaveBeenCalled();
  });

  it('never passes removeLinkedProviders to the user write', async () => {
    usersService.update.mockResolvedValue({ id: 'user-1', name: 'x' });

    await request(server)
      .patch('/api/v1/auth/profile')
      .send({ name: 'x', removeLinkedProviders: true })
      .expect(200);

    expect(usersService.update).toHaveBeenCalledWith(
      'user-1',
      { name: 'x' },
      { ability: SYSTEM_ABILITY, expected: undefined }
    );
  });

  it('accepts a whitelisted payload (200) and dispatches the update', async () => {
    usersService.update.mockResolvedValue({ id: 'user-1', name: 'x' });

    const res = await request(server)
      .patch('/api/v1/auth/profile')
      .send({ name: 'x' })
      .expect(200);

    expect(res.body).toEqual({ id: 'user-1', name: 'x' });
    expect(usersService.update).toHaveBeenCalledWith(
      'user-1',
      { name: 'x' },
      { ability: SYSTEM_ABILITY, expected: undefined }
    );
  });
});
