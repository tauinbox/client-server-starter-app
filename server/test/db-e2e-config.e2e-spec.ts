import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createDatabaseIfMissing } from '../scripts/lib/create-database';
import { adminOptions, withAdminDataSource } from './admin-data-source';
import { assertDatabaseReachable, resolveE2eEnv } from './db-e2e-config';

function writeEnvFile(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-db-'));
  const path = join(dir, '.env');

  writeFileSync(path, contents);

  return path;
}

describe('e2e database configuration', () => {
  describe('resolveE2eEnv', () => {
    const envFile = writeEnvFile(
      [
        'DB_HOST=file-host',
        'DB_PORT=5432',
        'DB_NAME=file-db',
        'DB_USER=file-user',
        'DB_PASSWORD=file-password',
        'SMTP_HOST=file-smtp',
        'JWT_SECRET=not-an-e2e-key'
      ].join('\n')
    );
    const settingsEnvFile = writeEnvFile(
      [
        'DB_NAME=file-db',
        'SETTINGS_DB_HOST=file-settings-host',
        'SETTINGS_DB_NAME=file-settings',
        'SETTINGS_DB_USER=file-settings-user',
        'SETTINGS_REPLICATION_PASSWORD=file-replication',
        'SETTINGS_PRIMARY_URL=postgresql://file-primary'
      ].join('\n')
    );

    it('prefers an explicit environment value', () => {
      const resolved = resolveE2eEnv({ DB_HOST: 'env-host' }, envFile);

      expect(resolved['DB_HOST']).toBe('env-host');
    });

    it('fills the keys the environment leaves out', () => {
      const resolved = resolveE2eEnv({ DB_HOST: 'env-host' }, envFile);

      expect(resolved['DB_USER']).toBe('file-user');
      expect(resolved['DB_PASSWORD']).toBe('file-password');
      expect(resolved['DB_NAME']).toBe('file-db_e2e');
    });

    it('gives the run a database of its own beside the development one', () => {
      expect(resolveE2eEnv({}, envFile)['DB_NAME']).toBe('file-db_e2e');
      expect(resolveE2eEnv({ DB_NAME: '' }, envFile)['DB_NAME']).toBe(
        'file-db_e2e'
      );
    });

    it('takes the database that the environment names', () => {
      expect(resolveE2eEnv({ E2E_DB_NAME: 'own' }, envFile)['DB_NAME']).toBe(
        'own'
      );
      expect(
        resolveE2eEnv({ DB_NAME: 'ci', E2E_DB_NAME: 'own' }, envFile)['DB_NAME']
      ).toBe('ci');
    });

    it('does not use the settings database of the file', () => {
      const resolved = resolveE2eEnv(
        { SETTINGS_DB_USER: 'env-user' },
        settingsEnvFile
      );

      expect(resolved['SETTINGS_DB_NAME']).toBe('');
      expect(resolved['SETTINGS_DB_HOST']).toBe('');
      expect(resolved['SETTINGS_REPLICATION_PASSWORD']).toBe('');
      expect(resolved['SETTINGS_PRIMARY_URL']).toBe('');
      expect(resolved).not.toHaveProperty('SETTINGS_DB_USER');
    });

    it.each([
      { DB_NAME: 'file-db' },
      { E2E_DB_NAME: 'file-db' },
      { DB_NAME: 'file-settings' },
      { DB_NAME: 'ci', SETTINGS_DB_NAME: 'file-settings' }
    ])('refuses a development database: %j', (env) => {
      expect(() => resolveE2eEnv(env, settingsEnvFile)).toThrow(
        /refuses the database "file-(db|settings)".*E2E_DB_NAME/
      );
    });

    it('lets an explicit empty value win over the file', () => {
      const resolved = resolveE2eEnv({ DB_HOST: '' }, envFile);

      expect(resolved['DB_HOST']).toBe('');
      expect(resolved['DB_PASSWORD']).toBe('file-password');
    });

    it('carries the mail settings the delivery suite gates on', () => {
      expect(resolveE2eEnv({}, envFile)['SMTP_HOST']).toBe('file-smtp');
      expect(resolveE2eEnv({ SMTP_HOST: '' }, envFile)['SMTP_HOST']).toBe('');
    });

    it('takes nothing else from the file', () => {
      expect(resolveE2eEnv({}, envFile)['JWT_SECRET']).toBeUndefined();
    });

    it('tolerates a missing file, leaving the environment as it is', () => {
      const resolved = resolveE2eEnv(
        { DB_HOST: 'env-host' },
        join(tmpdir(), 'missing-e2e-env')
      );

      expect(resolved).toEqual({ DB_HOST: 'env-host' });
    });
  });

  describe('createDatabaseIfMissing', () => {
    const name = `e2e_create_probe_${process.pid}`;

    afterAll(() =>
      withAdminDataSource(
        (admin) => admin.query(`DROP DATABASE IF EXISTS "${name}"`),
        { source: 'regional' }
      )
    );

    it('creates the database once when two runs start together', async () => {
      const admin = adminOptions('regional');
      const created = await Promise.all([
        createDatabaseIfMissing(name, admin),
        createDatabaseIfMissing(name, admin)
      ]);

      expect(created.toSorted()).toEqual([false, true]);
      expect(await createDatabaseIfMissing(name, admin)).toBe(false);
    });
  });

  describe('assertDatabaseReachable', () => {
    it('names the database and how to start it when nothing answers', async () => {
      await expect(
        assertDatabaseReachable({
          DB_HOST: '127.0.0.1',
          DB_PORT: '1',
          DB_NAME: 'nope',
          DB_USER: 'postgres',
          DB_PASSWORD: 'postgres'
        })
      ).rejects.toThrow(/127\.0\.0\.1:1\/nope.*ECONNREFUSED.*migrations:run/s);
    });
  });
});
