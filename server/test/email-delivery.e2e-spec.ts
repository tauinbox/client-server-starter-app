import { INestApplication, VersioningType } from '@nestjs/common';
import { ApiValidationPipe } from '../src/common/pipes/api-validation.pipe';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { Server } from 'http';
import { CoreModule } from '../src/modules/core/core.module';
import { mailLink, waitForMailHtml } from './mailpit';
import { withPrivateThrottlerStorage } from './private-throttler';

// Boots the full application and exercises register → verification email →
// verify-email → login against a real Postgres and a Mailpit SMTP sink. Without
// SMTP_HOST the app posts nowhere, so the suite would wait out the delivery
// timeout instead of skipping.
const runWithInfra =
  process.env['DB_HOST'] && process.env['SMTP_HOST'] ? describe : describe.skip;

/** The token of the verification link in a mail. */
function verificationToken(html: string): string | null {
  const link = mailLink(html);

  expect(link.pathname).toBe('/verify-email');

  return link.searchParams.get('token');
}

runWithInfra('Email delivery (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ApiValidationPipe());
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  }, 60000);

  afterAll(async () => {
    await app?.close();
  });

  function http(): Server {
    return app.getHttpServer() as Server;
  }

  it('delivers a verification email whose token unblocks login', async () => {
    const email = `delivery-${Date.now()}@example.com`;
    const password = 'Sunrise-Kettle-19';

    await request(http())
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Del Ivery', residenceCountry: 'DE' })
      .expect(201);

    // Login is blocked until the address is verified.
    await request(http())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(403);

    await request(http())
      .post('/api/v1/auth/verify-email')
      .send({ token: verificationToken(await waitForMailHtml(email)) })
      .expect(200);

    // Verified — login now succeeds and returns an access token.
    const login = await request(http())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);
    const loginBody = login.body as {
      tokens?: { access_token?: string };
    };

    expect(loginBody.tokens?.access_token).toBeTruthy();
  }, 60000);

  // The notice is the only signal the owner of the account gets, so it is
  // proved against a real SMTP sink and not only against a mocked mailer.
  it('delivers a password-changed notice after a self-service change', async () => {
    const email = `pwd-notice-${Date.now()}@example.com`;
    const password = 'Sunrise-Kettle-19';

    await request(http())
      .post('/api/v1/auth/register')
      .send({ email, password, name: 'Del Ivery', residenceCountry: 'DE' })
      .expect(201);

    await request(http())
      .post('/api/v1/auth/verify-email')
      .send({ token: verificationToken(await waitForMailHtml(email)) })
      .expect(200);

    const login = await request(http())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);
    const accessToken = (login.body as { tokens: { access_token: string } })
      .tokens.access_token;

    await request(http())
      .patch('/api/v1/auth/profile')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ password: 'Quartz-Meadow-77', currentPassword: password })
      .expect(200);

    const notice = await waitForMailHtml(email, 'Your password was changed');

    expect(notice).toContain('profile page');
    expect(notice).toContain('UTC');
    // A notice must carry no action link at all.
    expect(notice).not.toContain('<a href');
  }, 60000);
});
