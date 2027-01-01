import { randomUUID } from 'crypto';
import { Server } from 'http';
import { HttpException, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { decode } from 'jsonwebtoken';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import type { EntitySubscriberInterface } from 'typeorm';
import { ErrorKeys, MAX_CONCURRENT_SESSIONS } from '@app/shared/constants';
import { configureRouting } from '../src/openapi';
import { cookieName } from '../src/common/utils/host-cookie';
import { CoreModule } from '../src/modules/core/core.module';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { RefreshToken } from '../src/modules/auth/entities/refresh-token.entity';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service';
import { AuthCookies } from '../src/modules/auth/utils/auth-cookies';
import { withSessionLock } from '../src/modules/auth/utils/session-lock.util';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { waitsOnLock } from './lock-wait';
import { withPrivateThrottlerStorage } from './private-throttler';

// Only a real Postgres under READ COMMITTED produces these interleavings. Each
// race is forced: one side is held inside its transaction until the other waits.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

const SESSION_LOCK = '%FOR NO KEY UPDATE%';
const CLIENT = { userAgent: 'Session-End', ipAddress: '203.0.113.9' };

interface Session {
  access: string;
  refresh: string;
  sessionId: string;
}

runWithInfra('Each end of a session ends exactly what it names (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let authService: AuthService;
  let refreshTokens: RefreshTokenService;
  let owner: User;
  let other: User;
  let insideInsert: (() => Promise<void>) | null = null;
  const stamp = `${Date.now()}-${randomUUID().slice(0, 6)}`;

  // Runs once, inside the transaction that inserts the next refresh row.
  const subscriber: EntitySubscriberInterface<RefreshToken> = {
    listenTo: () => RefreshToken,
    async afterInsert() {
      const run = insideInsert;

      insideInsert = null;
      await run?.();
    }
  };

  beforeAll(async () => {
    const moduleRef: TestingModule = await withPrivateThrottlerStorage(
      Test.createTestingModule({ imports: [CoreModule.forRoot()] })
    ).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    configureRouting(app);
    await app.init();

    dataSource = app.get(DataSource);
    authService = app.get(AuthService);
    refreshTokens = app.get(RefreshTokenService);
    dataSource.subscribers.push(subscriber);

    owner = await seedUser('owner');
    other = await seedUser('other');
  }, 60000);

  beforeEach(async () => {
    const userId = In([owner.id, other.id]);

    insideInsert = null;
    await dataSource.getRepository(RefreshToken).delete({ userId });
    await dataSource
      .getRepository(User)
      .update({ id: userId }, { tokenRevokedAt: null });
  });

  afterAll(async () => {
    if (dataSource) {
      const index = dataSource.subscribers.indexOf(subscriber);

      if (index !== -1) dataSource.subscribers.splice(index, 1);

      await dataSource
        .getRepository(User)
        .delete({ email: In([emailOf('owner'), emailOf('other')]) });
    }

    await app?.close();
  });

  function emailOf(name: string): string {
    return `session-end-${name}-${stamp}@example.com`;
  }

  async function seedUser(name: string): Promise<User> {
    const { id } = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: emailOf(name),
        name: 'Session End',
        password: null,
        isEmailVerified: true
      })
    );

    return app.get(UsersService).findOne(id, SYSTEM_ABILITY);
  }

  function sessionOf(tokens: {
    access_token: string;
    refresh_token: string;
  }): Session {
    const { sid } = decode(tokens.access_token) as { sid: string };

    return {
      access: tokens.access_token,
      refresh: tokens.refresh_token,
      sessionId: sid
    };
  }

  async function signIn(user = owner, replaced?: Session): Promise<Session> {
    const { tokens } = await authService.login(user, CLIENT, replaced?.refresh);

    return sessionOf(tokens);
  }

  async function rotate({ refresh }: Session): Promise<Session> {
    return sessionOf((await authService.refreshTokens(refresh, {})).tokens);
  }

  async function accessStatus({ access }: Session): Promise<number> {
    const res = await request(app.getHttpServer() as Server)
      .get('/api/v1/auth/profile')
      .auth(access, { type: 'bearer' });

    return res.status;
  }

  async function refreshError(session: Session): Promise<unknown> {
    try {
      await rotate(session);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;

      return (error.getResponse() as { errorKey?: string }).errorKey;
    }

    return null;
  }

  async function signOut({ access }: Session, cookie?: Session): Promise<void> {
    const req = request(app.getHttpServer() as Server)
      .post('/api/v1/auth/logout')
      .auth(access, { type: 'bearer' });

    if (cookie) {
      const name = cookieName('refresh_token', app.get(AuthCookies).secure);

      void req.set('Cookie', `${name}=${cookie.refresh}`);
    }

    await req.expect(200);
  }

  describe('a sign-out', () => {
    it('ends the session of the access token when it carries no cookie', async () => {
      const current = await signIn();
      const device = await signIn();

      await signOut(current);

      expect(await accessStatus(current)).toBe(401);
      expect(await accessStatus(device)).toBe(200);
    }, 30000);

    it('ends the other session of the same user that the cookie names too', async () => {
      const current = await signIn();
      const named = await signIn();
      const device = await signIn();

      await signOut(current, named);

      expect(await accessStatus(current)).toBe(401);
      expect(await accessStatus(named)).toBe(401);
      expect(await accessStatus(device)).toBe(200);
    }, 30000);

    it('never ends the session of another user', async () => {
      const current = await signIn();
      const foreign = await signIn(other);

      await signOut(current, foreign);

      expect(await accessStatus(current)).toBe(401);
      expect(await accessStatus(foreign)).toBe(200);
    }, 30000);
  });

  describe('beside a rotation that holds its transaction', () => {
    const ends: {
      name: string;
      end: (session: Session, kept: Session) => Promise<unknown>;
      reported: unknown;
    }[] = [
      {
        name: 'a sign-out',
        end: ({ sessionId }) =>
          authService.logoutSession(owner.id, { currentSessionId: sessionId }),
        reported: true
      },
      {
        name: 'the end of one session',
        end: ({ sessionId }) =>
          refreshTokens.deleteUserSession(owner.id, sessionId),
        reported: true
      },
      {
        name: 'the end of the other sessions',
        end: (_session, { sessionId }) =>
          refreshTokens.deleteOtherSessions(owner.id, sessionId),
        reported: 1
      },
      {
        name: 'the session limit',
        end: () =>
          refreshTokens.startSession(owner.id, {
            token: randomUUID(),
            sessionId: randomUUID(),
            client: CLIENT,
            maxSessions: 1
          }),
        reported: undefined
      }
    ];

    it.each(ends)(
      '$name ends the successor too',
      async ({ end, reported }) => {
        const kept = await signIn();
        const session = await rotate(await signIn());
        let ended: Promise<unknown> | undefined;
        let waited = false;

        insideInsert = async () => {
          ended = end(session, kept);
          waited = await waitsOnLock(dataSource, SESSION_LOCK);
        };

        const successor = await rotate(session);

        expect(await ended).toBe(reported);
        expect(await accessStatus(successor)).toBe(401);
        expect(await refreshError(successor)).toBe(
          ErrorKeys.AUTH.INVALID_REFRESH_TOKEN
        );
        expect(waited).toBe(true);
      },
      30000
    );
  });

  it('a refresh that waits for the end of its session is refused and leaves no row', async () => {
    const session = await signIn();
    let refused: Promise<unknown> | undefined;
    let waited = false;

    await withSessionLock(dataSource, [owner.id], async (manager) => {
      refused = refreshError(session);
      waited = await waitsOnLock(dataSource, SESSION_LOCK);
      await manager.delete(RefreshToken, { sessionId: session.sessionId });
    });

    expect(await refused).toBe(ErrorKeys.AUTH.INVALID_REFRESH_TOKEN);
    expect(waited).toBe(true);
    expect(
      await dataSource
        .getRepository(RefreshToken)
        .countBy({ sessionId: session.sessionId })
    ).toBe(0);
  }, 30000);

  describe('a sign-in', () => {
    it('that fails at its insert keeps the session of the presented cookie', async () => {
      const previous = await signIn();

      insideInsert = () => Promise.reject(new Error('insert failed'));

      await expect(signIn(owner, previous)).rejects.toThrow('insert failed');
      expect(await accessStatus(previous)).toBe(200);
      expect(await refreshError(previous)).toBeNull();
    }, 30000);

    it('beside nine others leaves exactly the limit', async () => {
      await Promise.all(Array.from({ length: 10 }, () => signIn()));

      expect(await refreshTokens.findLiveSessions(owner.id)).toHaveLength(
        MAX_CONCURRENT_SESSIONS
      );
    }, 30000);

    it('survives its own prune after a wait for a sign-in that began later', async () => {
      let waiting: Promise<void> | undefined;
      let waited = false;
      const sessionId = randomUUID();
      const start = (id: string) =>
        refreshTokens.startSession(owner.id, {
          token: randomUUID(),
          sessionId: id,
          client: CLIENT,
          maxSessions: 1
        });

      await withSessionLock(dataSource, [owner.id], async (manager) => {
        waiting = start(sessionId);
        waited = await waitsOnLock(dataSource, SESSION_LOCK);
        // A newer row than the transaction of the sign-in that waits.
        await manager.save(RefreshToken, {
          userId: owner.id,
          sessionId: randomUUID(),
          sessionStartedAt: new Date(),
          token: randomUUID(),
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(Date.now() + 1000)
        });
      });
      await waiting;

      expect(waited).toBe(true);
      const live = await refreshTokens.findLiveSessions(owner.id);

      expect(live.map((row) => row.sessionId)).toEqual([sessionId]);
    }, 30000);

    it('crossed with one that presents its session ends both old ones with no deadlock', async () => {
      let mine = await signIn(owner);
      let theirs = await signIn(other);

      for (let round = 0; round < 10; round++) {
        const [nextMine, nextTheirs] = await Promise.all([
          signIn(owner, theirs),
          signIn(other, mine)
        ]);

        expect(await refreshTokens.hasLiveSession(mine.sessionId)).toBe(false);
        expect(await refreshTokens.hasLiveSession(theirs.sessionId)).toBe(
          false
        );
        mine = nextMine;
        theirs = nextTheirs;
      }

      expect(await accessStatus(mine)).toBe(200);
      expect(await accessStatus(theirs)).toBe(200);
    }, 30000);

    it('that waited for a password reset is not live', async () => {
      let waiting: Promise<Session> | undefined;
      let waited = false;

      await withSessionLock(dataSource, [owner.id], async (manager) => {
        waiting = signIn();
        waited = await waitsOnLock(dataSource, SESSION_LOCK);
        await manager.update(User, owner.id, { tokenRevokedAt: new Date() });
        await manager.delete(RefreshToken, { userId: owner.id });
      });

      const session = await waiting;

      expect(waited).toBe(true);
      expect(session && (await accessStatus(session))).toBe(401);
    }, 30000);
  });

  it('a replay of an old token of an expired session keeps a fresh session', async () => {
    const old = await signIn();

    await rotate(await rotate(old));
    const maxMs = Number(
      app.get(ConfigService).getOrThrow<string>('SESSION_ABSOLUTE_MAX_MS')
    );

    await dataSource
      .getRepository(RefreshToken)
      .update(
        { sessionId: old.sessionId },
        { sessionStartedAt: new Date(Date.now() - maxMs - 1000) }
      );
    const fresh = await signIn();

    expect(await refreshError(old)).toBe(ErrorKeys.AUTH.SESSION_EXPIRED);
    expect(await refreshTokens.hasLiveSession(old.sessionId)).toBe(false);
    expect(await accessStatus(fresh)).toBe(200);
    expect(await refreshError(fresh)).toBeNull();
  }, 30000);
});
