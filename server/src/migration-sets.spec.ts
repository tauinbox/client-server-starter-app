import { DATA_REGIONS, HOME_DATA_REGION } from '@app/shared/constants';
import {
  assertSettingsWriter,
  dataRegionFromEnv,
  MIGRATION_LOCK_TIMEOUT_MS,
  migrationSourceOptions,
  settingsMigrationOptions
} from './migration-sets';
import { postgresConfig } from './postgres.config';

const OTHER_REGION = DATA_REGIONS.find((region) => region !== HOME_DATA_REGION);

describe('migrationSourceOptions', () => {
  it('adds a lock timeout to the login of each set and keeps its search path', () => {
    const { regional, settings } = migrationSourceOptions();
    const timeout = `-c lock_timeout=${MIGRATION_LOCK_TIMEOUT_MS}`;

    expect(regional.extra).toEqual({
      options: `${(postgresConfig().extra as { options: string }).options} ${timeout}`
    });
    expect(settings.extra).toEqual({
      options: `${(settingsMigrationOptions().extra as { options: string }).options} ${timeout}`
    });
  });
});

describe('dataRegionFromEnv', () => {
  it('returns a data region', () => {
    expect(dataRegionFromEnv({ DATA_REGION: HOME_DATA_REGION })).toBe(
      HOME_DATA_REGION
    );
  });

  it.each([undefined, '', 'eu'])('refuses %p', (value) => {
    expect(() => dataRegionFromEnv({ DATA_REGION: value })).toThrow(
      'DATA_REGION must be one of the data regions'
    );
  });
});

describe('assertSettingsWriter', () => {
  it('lets the home pool write the settings', () => {
    expect(() =>
      assertSettingsWriter({ DATA_REGION: HOME_DATA_REGION })
    ).not.toThrow();
  });

  it('refuses every other pool', () => {
    expect(() => assertSettingsWriter({ DATA_REGION: OTHER_REGION })).toThrow(
      `Settings are written only on the ${HOME_DATA_REGION} pool; this pool is ${OTHER_REGION}`
    );
  });
});
