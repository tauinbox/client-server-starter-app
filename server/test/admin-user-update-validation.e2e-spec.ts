// Regression guard: isActive/unlockAccount once had no class-validator
// decorators, so the forbidNonWhitelisted pipe refused every admin
// deactivate/unlock request. Pipe options mirror main.ts.

import { expect } from '@jest/globals';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { configureRouting } from '../src/openapi';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { Server } from 'http';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { UsersController } from '../src/modules/users/controllers/users.controller';
import { RESPONSE_SERIALIZER } from '../src/modules/core/interceptors/response-serializer.provider';
import { UsersService } from '../src/modules/users/services/users.service';
import { UserAdminService } from '../src/modules/users/services/user-admin.service';
import { PermissionService } from '../src/modules/auth/services/permission.service';
import { CaslAbilityFactory } from '../src/modules/auth/casl/casl-ability.factory';
import { AuditService } from '../src/modules/audit/audit.service';
import { MailService } from '../src/modules/mail/mail.service';
import { MetricsService } from '../src/modules/core/metrics/metrics.service';
import { PermissionsGuard } from '../src/modules/auth/guards/permissions.guard';
import { MfaRequiredGuard } from '../src/modules/auth/guards/mfa-required.guard';
import { AccessRefusalService } from '../src/modules/audit/access-refusal.service';

const TARGET_ID = '4f9d38f6-6c67-4a54-9d5e-111111111111';

describe('Admin user update DTO validation (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  const usersService = {
    findOne: jest.fn(),
    update: jest.fn()
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        RESPONSE_SERIALIZER,
        // Stubbed: the step-up has its own suite, user-credential-step-up.
        { provide: AuthService, useValue: { assertStepUp: jest.fn() } },
        { provide: MfaService, useValue: {} },
        UserAdminService,
        { provide: UsersService, useValue: usersService },
        { provide: PermissionService, useValue: {} },
        { provide: CaslAbilityFactory, useValue: {} },
        { provide: AuditService, useValue: { log: jest.fn() } },
        {
          provide: MailService,
          useValue: { sendPasswordChangedNotification: jest.fn() }
        },
        { provide: MetricsService, useValue: {} },
        AccessRefusalService,
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn(), emitAsync: jest.fn() }
        }
      ]
    })
      .overrideGuard(PermissionsGuard)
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
        userId: 'admin-1',
        email: 'admin@example.com',
        roles: ['admin']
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
    ['isActive', { isActive: false }],
    ['unlockAccount', { unlockAccount: true }]
  ])('accepts %s (200) and dispatches the update', async (_field, payload) => {
    usersService.findOne.mockResolvedValue({
      id: TARGET_ID,
      email: 'target@example.com',
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null
    });
    usersService.update.mockResolvedValue({ id: TARGET_ID });

    await request(server)
      .patch(`/api/v1/users/${TARGET_ID}`)
      .send(payload)
      .expect(200);

    expect(usersService.update).toHaveBeenCalledWith(TARGET_ID, payload, {
      actorId: 'admin-1',
      audit: expect.any(Function)
    });
  });

  it.each([
    ['isActive', { isActive: 'nope' }],
    ['unlockAccount', { unlockAccount: 'yes' }]
  ])('rejects a non-boolean %s (422)', async (field, payload) => {
    const res = await request(server)
      .patch(`/api/v1/users/${TARGET_ID}`)
      .send(payload)
      .expect(422);

    const body = res.body as { message: string[] };

    expect(body.message).toEqual(
      expect.arrayContaining([`${field} must be a boolean value`])
    );
    expect(usersService.update).not.toHaveBeenCalled();
  });

  it('still rejects an unknown property (422)', async () => {
    await request(server)
      .patch(`/api/v1/users/${TARGET_ID}`)
      .send({ tokenRevokedAt: new Date().toISOString() })
      .expect(422);

    expect(usersService.update).not.toHaveBeenCalled();
  });
});
