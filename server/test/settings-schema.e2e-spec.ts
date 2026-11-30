import { DataSource, MigrationInterface } from 'typeorm';
import { DATA_REGIONS, HOME_DATA_REGION } from '@app/shared/constants';
import {
  SETTINGS_MIGRATIONS_TABLE,
  SETTINGS_SCHEMA
} from '../src/database-roles';
import { postgresConfig } from '../src/postgres.config';
import {
  runMigrationSets,
  settingsMigrationOptions,
  type MigrationSources
} from '../src/migration-sets';
import { withAdminDataSource } from './admin-data-source';

// Runs only when DB_HOST is set: CI provides Postgres.
const runWithInfra = process.env['DB_HOST'] ? describe : describe.skip;

// A database of this suite only: a table that it creates and drops in the
// shared settings schema breaks a grant or a read of every table there.
const PROBE_DATABASE = `settings_schema_probe_${process.pid}`;

class SettingsSchemaProbe1999999999998 implements MigrationInterface {
  name = 'SettingsSchemaProbe1999999999998';

  async up(): Promise<void> {}

  async down(): Promise<void> {}
}

const OTHER_REGION = DATA_REGIONS.find((region) => region !== HOME_DATA_REGION);

runWithInfra('settings schema version of a pool (e2e)', () => {
  const probe = { database: PROBE_DATABASE, logging: false } as const;

  let sources: MigrationSources;

  beforeAll(async () => {
    await withAdminDataSource(
      (admin) => admin.query(`CREATE DATABASE "${PROBE_DATABASE}"`),
      { source: 'settings' }
    );
    sources = {
      regional: new DataSource({
        ...postgresConfig(),
        ...probe,
        migrations: []
      }),
      settings: new DataSource({
        ...settingsMigrationOptions(),
        ...probe,
        migrations: [SettingsSchemaProbe1999999999998]
      })
    };
    await sources.regional.initialize();
    await sources.settings.initialize();
  }, 60000);

  afterAll(async () => {
    for (const source of [sources?.settings, sources?.regional]) {
      if (source?.isInitialized) await source.destroy();
    }

    await withAdminDataSource(
      (admin) => admin.query(`DROP DATABASE IF EXISTS "${PROBE_DATABASE}"`),
      { source: 'settings' }
    );
  });

  it('refuses to start a non-home pool on an older settings schema, and runs no settings migration there', async () => {
    expect(OTHER_REGION).toBeDefined();

    await expect(
      runMigrationSets(sources, OTHER_REGION ?? HOME_DATA_REGION)
    ).rejects.toThrow(
      'The settings schema is older than this build. Not applied: SettingsSchemaProbe1999999999998.'
    );

    const [{ found }] = await sources.settings.query<
      Array<{ found: string | null }>
    >('SELECT to_regclass($1) AS "found"', [
      `"${SETTINGS_SCHEMA}"."${SETTINGS_MIGRATIONS_TABLE}"`
    ]);

    expect(found).toBeNull();
  });

  it('applies the settings set on the home pool, then lets the other pool start', async () => {
    await expect(runMigrationSets(sources, HOME_DATA_REGION)).resolves.toEqual({
      applied: ['SettingsSchemaProbe1999999999998']
    });
    await expect(
      runMigrationSets(sources, OTHER_REGION ?? HOME_DATA_REGION)
    ).resolves.toEqual({ applied: [] });
  });
});
