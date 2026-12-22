import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import { Server } from 'http';
import { DataSource, Like } from 'typeorm';
import { ErrorKeys } from '@app/shared/constants';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { configureRouting } from '../src/openapi';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { Role } from '../src/modules/auth/entities/role.entity';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { RoleService } from '../src/modules/auth/services/role.service';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { withPrivateThrottlerStorage } from './private-throttler';
import { settingsDataSourceOf } from './settings-data-source';

const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

// Postgres refuses the character with one code for text and another for jsonb.
runWithInfra('A NUL character in a request (e2e)', () => {
  let app: NestExpressApplication;
  let dataSource: DataSource;
  let token: string;
  const stamp = `nul${Date.now()}`;
  const text = 'a\u0000b';
  const password = 'Lantern-Orchard-47';
  const account = {
    email: `${stamp}@example.com`,
    password,
    name: 'Nul Character',
    residenceCountry: 'DE'
  };

  function http(): Server {
    return app.getHttpServer();
  }

  function post(path: string, body: object) {
    return request(http()).post(`/api/v1${path}`).send(body);
  }

  function expectRefused({ status, body }: Response): void {
    expect(status).toBe(400);
    expect(body).toMatchObject({
      message: 'Invalid input format',
      errorKey: ErrorKeys.DB.INVALID_INPUT
    });
  }

  beforeAll(async () => {
    const moduleRef = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    app = moduleRef.createNestApplication<NestExpressApplication>(
      HTTP_BODY_APP_OPTIONS
    );
    applyBodyParsers(app);
    app.useGlobalPipes(new ApiValidationPipe());
    configureRouting(app);
    await app.init();
    dataSource = app.get(DataSource);

    await post('/auth/register', account).expect(201);

    const { id } = await dataSource
      .getRepository(User)
      .findOneByOrFail({ email: account.email });
    const superRole = await settingsDataSourceOf(app)
      .getRepository(Role)
      .findOneByOrFail({ isSuper: true });

    await app
      .get(RoleService)
      .assignRoleToUser(id, superRole.id, { ability: SYSTEM_ABILITY });

    const user = await app.get(UsersService).findOne(id, SYSTEM_ABILITY);
    const { tokens } = await app
      .get(AuthService)
      .login(user, { userAgent: 'nul-character-e2e', ipAddress: null });

    token = tokens.access_token;
  }, 60000);

  afterAll(async () => {
    await dataSource?.getRepository(User).delete({ email: Like(`${stamp}%`) });
    await app?.close();
  });

  it.each(['q', 'requestId'])(
    'refuses it in the list param %s',
    async (name) => {
      expectRefused(
        await request(http())
          .get(`/api/v1/admin/error-tracking/issues?${name}=a%00b`)
          .auth(token, { type: 'bearer' })
      );
    }
  );

  it('refuses it in the name of a registration', async () => {
    expectRefused(
      await post('/auth/register', {
        ...account,
        email: `${stamp}-name@example.com`,
        name: text
      })
    );
  });

  it('refuses it in the email of a login', async () => {
    expectRefused(
      await post('/auth/login', { email: `${text}@example.com`, password })
    );
  });

  it('refuses it in the payload of a feature flag rule', async () => {
    expectRefused(
      await post('/admin/feature-flags', {
        key: stamp,
        rules: [
          {
            effect: 'include',
            payload: {
              type: 'attribute',
              field: 'email',
              op: 'eq',
              value: text
            }
          }
        ]
      }).auth(token, { type: 'bearer' })
    );
  });

  it('accepts it in a password, which is stored as a hash', async () => {
    await post('/auth/register', {
      ...account,
      email: `${stamp}-password@example.com`,
      password: `${password}${text}`
    }).expect(201);
  });
});
