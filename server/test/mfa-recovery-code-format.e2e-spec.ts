import { INestApplication, VersioningType } from '@nestjs/common';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { Server } from 'http';
import { DataSource } from 'typeorm';
import { CoreModule } from '../src/modules/core/core.module';
import {
  applyBodyParsers,
  HTTP_BODY_APP_OPTIONS
} from '../src/modules/core/http-body.config';
import { User } from '../src/modules/users/entities/user.entity';
import { MfaService } from '../src/modules/auth/services/mfa.service';
import { hashToken } from '../src/common/utils/hash-token';
import { withPrivateThrottlerStorage } from './private-throttler';

// A recovery code carries three groups. A two-group code holds 80 bits only,
// which is too few for a plain SHA-256 digest, so the route refuses it even
// when the stored set still holds its digest.
const PATTERN_MESSAGE =
  'recoveryCode must match /^[A-Za-z2-7]{8}-?[A-Za-z2-7]{8}-?[A-Za-z2-7]{8}$/ regular expression';

const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('POST /auth/mfa/recovery code format (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let mfaService: MfaService;
  const email = `mfa-recovery-format-${Date.now()}@example.com`;
  const password = 'Granite-Harbour-83';
  const currentCode = 'ABCDEFGH-IJKLMNOP-QRSTUVWX';
  const twoGroupCode = 'ABCDEFGH-IJKLMNOP';
  const twoGroupDigest = hashToken(twoGroupCode.replaceAll('-', ''));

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
    mfaService = app.get(MfaService);

    await request(http())
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Mfa Recovery', residenceCountry: 'DE' })
      .expect(201);

    // The recovery route never reads the secret, so a stored enrolment is enough.
    await dataSource.getRepository(User).update(
      { email },
      {
        isEmailVerified: true,
        totpSecret: 'v1.not.a.real.secret',
        totpEnabledAt: new Date(),
        totpRecoveryCodes: [
          hashToken(currentCode.replaceAll('-', '')),
          twoGroupDigest
        ]
      }
    );
  }, 60000);

  afterAll(async () => {
    await dataSource?.getRepository(User).delete({ email });
    await app?.close();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  // Minted directly: the login route allows fewer requests a minute than a
  // suite that signs in more than once needs.
  async function pendingToken(): Promise<string> {
    const user = await dataSource
      .getRepository(User)
      .findOneOrFail({ where: { email } });

    return mfaService.issuePendingToken(user).mfaToken;
  }

  async function recover(recoveryCode: string) {
    return request(http())
      .post('/api/v1/auth/mfa/recovery')
      .send({ mfaToken: await pendingToken(), recoveryCode });
  }

  it('signs in with a three-group code', async () => {
    const res = await recover(currentCode.toLowerCase());

    expect(res.status).toBe(200);
  }, 30000);

  it.each([twoGroupCode, twoGroupCode.replaceAll('-', '')])(
    'refuses the stored two-group code %s before it reaches the service',
    async (code) => {
      const res = await recover(code);

      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain(PATTERN_MESSAGE);

      const stored = await dataSource
        .getRepository(User)
        .findOneOrFail({ where: { email } });

      expect(stored.totpRecoveryCodes).toEqual([twoGroupDigest]);
    },
    30000
  );

  it('rejects a third group of the wrong length before it reaches the service', async () => {
    const res = await recover('ABCDEFGH-IJKLMNOP-QRST');

    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).toContain(PATTERN_MESSAGE);
  }, 30000);
});
