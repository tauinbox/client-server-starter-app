import { INestApplication, VersioningType } from '@nestjs/common';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { Server } from 'http';
import { DataSource, In, Like } from 'typeorm';
import { settingsDataSourceOf } from './settings-data-source';
import { ErrorKeys } from '@app/shared/constants';
import type { AuditLogResponse } from '@app/shared/types';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { UsersService } from '../src/modules/users/services/users.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { User } from '../src/modules/users/entities/user.entity';
import { Role } from '../src/modules/auth/entities/role.entity';
import { Permission } from '../src/modules/auth/entities/permission.entity';
import { AuditLog } from '../src/modules/audit/entities/audit-log.entity';
import { withPrivateThrottlerStorage } from './private-throttler';

// The audit log list against real Postgres. The seeded rows carry one actor
// email, and every list call searches for it, so the rows that the sign-ups of
// this suite and other suites write do not reach the assertions.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Audit log list (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let settingsDataSource: DataSource;
  const stamp = `al${Date.now()}`;
  const password = 'Lantern-Orchard-47';
  const superEmail = `${stamp}-super@example.com`;
  const auditorEmail = `${stamp}-auditor@example.com`;
  const plainEmail = `${stamp}-plain@example.com`;
  const auditorRoleName = `${stamp}-auditor`;
  const actor = `${stamp}-actor@example.com`;
  const base = Date.parse('2026-12-01T10:00:00.000Z');
  const seeded = [
    { action: AuditAction.ROLE_CREATE, minutes: 0 },
    { action: AuditAction.USER_UPDATE, minutes: 1 },
    { action: AuditAction.ROLE_CREATE, minutes: 2 },
    { action: AuditAction.USER_DELETE, minutes: 3 },
    { action: AuditAction.ROLE_CREATE, minutes: 4 }
  ];

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    const expressApp = moduleRef.createNestApplication<NestExpressApplication>(
      HTTP_BODY_APP_OPTIONS
    );

    applyBodyParsers(expressApp);
    app = expressApp;
    app.useGlobalPipes(new ApiValidationPipe());
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();

    dataSource = app.get(DataSource);
    settingsDataSource = settingsDataSourceOf(app);

    for (const email of [superEmail, auditorEmail, plainEmail]) {
      await request(http())
        .post('/api/v1/auth/register')
        .send({ email, password, name: 'Audit Log', residenceCountry: 'DE' })
        .expect(201);
    }

    const roleService = app.get(RoleService);
    const superRole = await settingsDataSource
      .getRepository(Role)
      .findOneByOrFail({ isSuper: true });

    await roleService.assignRoleToUser(await userId(superEmail), superRole.id, {
      ability: SYSTEM_ABILITY
    });

    const searchAudit = (
      await settingsDataSource.getRepository(Permission).find()
    ).find(
      ({ action, resource }) =>
        action.name === 'search' && resource.subject === 'AuditLog'
    );

    if (!searchAudit) throw new Error('Permission search:AuditLog missing');

    const auditor = await roleService.create(
      { name: auditorRoleName },
      { ability: SYSTEM_ABILITY }
    );

    await roleService.setPermissionsForRole(
      auditor.id,
      [{ permissionId: searchAudit.id, conditions: null }],
      { ability: SYSTEM_ABILITY }
    );
    await roleService.assignRoleToUser(await userId(auditorEmail), auditor.id, {
      ability: SYSTEM_ABILITY
    });

    const repository = dataSource.getRepository(AuditLog);

    for (const [index, { action, minutes }] of seeded.entries()) {
      const { id } = await repository.save(
        repository.create({
          action,
          actorEmail: actor,
          targetId: `${stamp}-target-${index}`,
          targetType: 'User',
          details: { index },
          ipAddress: '203.0.113.7',
          settingsOutcome: index === 0 ? 'applied' : null
        })
      );

      await repository.update(id, {
        createdAt: new Date(base + minutes * 60_000)
      });
    }
  }, 60000);

  afterAll(async () => {
    await dataSource
      ?.getRepository(AuditLog)
      .delete({ actorEmail: Like(`${stamp}%`) });
    await dataSource
      ?.getRepository(User)
      .delete({ email: In([superEmail, auditorEmail, plainEmail]) });
    await settingsDataSource
      ?.getRepository(Role)
      .delete({ name: auditorRoleName });
    await app?.close();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  async function userId(email: string): Promise<string> {
    const found = await dataSource
      .getRepository(User)
      .findOneOrFail({ where: { email } });

    return found.id;
  }

  // Minted through AuthService.login: the login route allows fewer requests a
  // minute than this suite needs.
  async function tokenFor(email: string): Promise<string> {
    const user = await app
      .get(UsersService)
      .findOne(await userId(email), SYSTEM_ABILITY);
    const { tokens } = await app.get(AuthService).login(user, {
      userAgent: 'audit-log-e2e',
      ipAddress: null
    });

    return tokens.access_token;
  }

  function list(token: string, query: string) {
    return request(http())
      .get('/api/v1/admin/audit-logs')
      .query(query)
      .auth(token, { type: 'bearer' });
  }

  /** Every row of a query, one keyset page at a time. */
  async function pages(
    token: string,
    query: string
  ): Promise<AuditLogResponse[]> {
    const rows: AuditLogResponse[] = [];
    let cursor: string | null = null;

    do {
      const res = await list(
        token,
        `${query}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      ).expect(200);
      const body = res.body as {
        data: AuditLogResponse[];
        meta: { nextCursor: string | null };
      };

      rows.push(...body.data);
      ({ nextCursor: cursor } = body.meta);
    } while (cursor);

    return rows;
  }

  it('refuses a caller with no session', async () => {
    await request(http()).get('/api/v1/admin/audit-logs').expect(401);
  });

  it('refuses an account whose roles do not grant search:AuditLog', async () => {
    const res = await list(await tokenFor(plainEmail), `q=${actor}`).expect(
      403
    );

    expect((res.body as { errorKey: string }).errorKey).toBe(
      ErrorKeys.GENERAL.INSUFFICIENT_PERMISSIONS
    );
  });

  it('lists the rows newest first over complete keyset pages', async () => {
    const rows = await pages(await tokenFor(superEmail), `q=${actor}`);

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      `${stamp}-target-4`,
      `${stamp}-target-3`,
      `${stamp}-target-2`,
      `${stamp}-target-1`,
      `${stamp}-target-0`
    ]);
    const oldest = rows.at(-1);

    expect(oldest?.id).toMatch(/^[\da-f-]{36}$/);
    expect(oldest).toEqual({
      id: oldest?.id,
      action: AuditAction.ROLE_CREATE,
      actorId: null,
      actorEmail: actor,
      targetId: `${stamp}-target-0`,
      targetType: 'User',
      details: { index: 0 },
      ipAddress: '203.0.113.7',
      requestId: null,
      createdAt: '2026-12-01T10:00:00.000Z'
    });
  });

  it('lists the rows oldest first on request', async () => {
    const rows = await pages(
      await tokenFor(superEmail),
      `q=${actor}&sortOrder=asc`
    );

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      `${stamp}-target-0`,
      `${stamp}-target-1`,
      `${stamp}-target-2`,
      `${stamp}-target-3`,
      `${stamp}-target-4`
    ]);
  });

  it('filters by action', async () => {
    const rows = await pages(
      await tokenFor(superEmail),
      `q=${actor}&action=${AuditAction.ROLE_CREATE}`
    );

    expect(rows.map(({ targetId }) => targetId)).toEqual([
      `${stamp}-target-4`,
      `${stamp}-target-2`,
      `${stamp}-target-0`
    ]);
  });

  it('refuses an action outside the audit actions', async () => {
    await list(await tokenFor(superEmail), `action=NOT_AN_ACTION`).expect(400);
  });

  it('lists the rows to a role that holds search:AuditLog', async () => {
    const rows = await pages(await tokenFor(auditorEmail), `q=${actor}`);

    expect(rows).toHaveLength(seeded.length);
  });
});
