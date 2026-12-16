import { HttpException, HttpStatus, INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { DataSource } from 'typeorm';
import { CoreModule } from '../src/modules/core/core.module';
import { AuthService } from '../src/modules/auth/services/auth.service';
import { BreachedPasswordService } from '../src/modules/auth/breached-password/breached-password.service';
import { User } from '../src/modules/users/entities/user.entity';
import { UsersService } from '../src/modules/users/services/users.service';
import { SYSTEM_ABILITY } from '../src/modules/auth/casl/app-ability';
import { PasswordHashVersion } from '../src/common/utils/password-hash';
import { DropLegacyPasswordHashes1796215374026 } from '../src/migrations/regional/1796215374026-drop-legacy-password-hashes';
import { BCRYPT_SALT_ROUNDS } from '@app/shared/constants';
import { withAdminDataSource } from './admin-data-source';

// The stored format and its migration are row state, so only a real Postgres
// proves them.
// Runs only when DB_HOST is set: CI provides Postgres, a bare local run skips.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

runWithInfra('Password pre-hash (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let authService: AuthService;
  let usersService: UsersService;

  // 64 characters and 128 bytes: the old 72-byte cap refused it.
  const CYRILLIC_64 = 'Пароль1' + 'я'.repeat(57);
  // Two values that share their first 72 bytes and differ after them.
  const PREFIX_72 = 'Quartz-Meadow-7' + 'q'.repeat(57);
  const emails: string[] = [];

  const statusOf = async (run: Promise<unknown>): Promise<number> => {
    try {
      await run;

      return HttpStatus.OK;
    } catch (error) {
      if (error instanceof HttpException) {
        return error.getStatus();
      }

      throw error;
    }
  };

  const nextEmail = (label: string): string => {
    const email = `password-prehash-${label}-${Date.now()}@example.com`;

    emails.push(email);

    return email;
  };

  const createVerifiedUser = async (
    label: string,
    password: string
  ): Promise<User> => {
    const user = await usersService.create(
      {
        email: nextEmail(label),
        name: 'Prehash Check',
        password
      },
      { ability: SYSTEM_ABILITY }
    );

    await dataSource
      .getRepository(User)
      .update(user.id, { isEmailVerified: true });

    return user;
  };

  const rowOf = (id: string): Promise<User> =>
    dataSource.getRepository(User).findOneByOrFail({ id });

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [CoreModule.forRoot()]
    })
      .overrideProvider(BreachedPasswordService)
      .useValue({ assertNotBreached: jest.fn() })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();

    dataSource = app.get(DataSource);
    authService = app.get(AuthService);
    usersService = app.get(UsersService);
  }, 60000);

  afterAll(async () => {
    if (emails.length) {
      await dataSource
        ?.getRepository(User)
        .delete(emails.map((e) => ({ email: e })));
    }

    await app?.close();
  });

  it('stores a 64-character Cyrillic password in the current format and signs in with it', async () => {
    const user = await createVerifiedUser('cyrillic', CYRILLIC_64);

    const row = await rowOf(user.id);

    expect(row.passwordHashVersion).toBe(PasswordHashVersion.PREHASHED);

    await expect(
      authService.validateUser(user.email, CYRILLIC_64, {})
    ).resolves.toMatchObject({ id: user.id });
    expect(
      await statusOf(
        authService.validateUser(user.email, CYRILLIC_64 + 'я', {})
      )
    ).toBe(HttpStatus.UNAUTHORIZED);
  }, 60000);

  it('does not let a password open an account whose password shares only its first 72 bytes', async () => {
    const user = await createVerifiedUser('prefix', PREFIX_72 + 'b');

    expect(
      await statusOf(authService.validateUser(user.email, PREFIX_72 + 'c', {}))
    ).toBe(HttpStatus.UNAUTHORIZED);
    await expect(
      authService.validateUser(user.email, PREFIX_72 + 'b', {})
    ).resolves.toMatchObject({ id: user.id });
  }, 60000);

  it('removes a version 1 password, so the raw bcrypt hash no longer signs in', async () => {
    const password = 'Quartz-Meadow-77';
    const email = nextEmail('raw-bcrypt');
    // The form of a row from before the pre-hash: bcrypt over the raw value.
    const [{ id }] = await dataSource.query<Array<{ id: string }>>(
      `INSERT INTO users (email, "name", password, password_hash_version, is_email_verified)
       VALUES ($1, 'Prehash Raw', $2, 1, true) RETURNING id`,
      [email, await bcrypt.hash(password, BCRYPT_SALT_ROUNDS)]
    );
    const current = await createVerifiedUser('kept', CYRILLIC_64);
    const kept = await rowOf(current.id);

    // The migrations run as the administrator, who owns the table.
    await withAdminDataSource(
      async (admin) => {
        const runner = admin.createQueryRunner();

        try {
          await new DropLegacyPasswordHashes1796215374026().up(runner);
        } finally {
          await runner.release();
        }
      },
      { source: 'regional' }
    );

    const removed = await rowOf(id);

    expect({
      password: removed.password,
      passwordHashVersion: removed.passwordHashVersion
    }).toEqual({
      password: null,
      passwordHashVersion: PasswordHashVersion.PREHASHED
    });
    expect(await statusOf(authService.validateUser(email, password, {}))).toBe(
      HttpStatus.UNAUTHORIZED
    );
    expect((await rowOf(current.id)).password).toBe(kept.password);
    await expect(
      authService.validateUser(current.email, CYRILLIC_64, {})
    ).resolves.toMatchObject({ id: current.id });
  }, 60000);

  it('gives a row written with no version the current one', async () => {
    const [{ version }] = await dataSource.query<Array<{ version: number }>>(
      `INSERT INTO users (email, "name") VALUES ($1, 'Prehash Default')
       RETURNING password_hash_version AS "version"`,
      [nextEmail('default')]
    );

    expect(version).toBe(PasswordHashVersion.PREHASHED);
  });
});
