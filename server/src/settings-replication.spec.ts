import { DATA_REGIONS, HOME_DATA_REGION } from '@app/shared/constants';
import { replicationConfig } from './settings-replication';

const OTHER_REGIONS = DATA_REGIONS.filter(
  (region) => region !== HOME_DATA_REGION
);
const URL_WITH_TLS =
  'postgresql://app_replication:secret@settings.example.com/db?sslmode=verify-full';

describe('replicationConfig', () => {
  it.each([undefined, ''])(
    'publishes nothing with a password of %p',
    (value) => {
      expect(
        replicationConfig(HOME_DATA_REGION, {
          SETTINGS_REPLICATION_PASSWORD: value
        })
      ).toEqual({ publishPassword: null, primaryUrl: null });
    }
  );

  it('makes the home pool a publisher only', () => {
    expect(
      replicationConfig(HOME_DATA_REGION, {
        SETTINGS_REPLICATION_PASSWORD: 'secret',
        SETTINGS_PRIMARY_URL: URL_WITH_TLS
      })
    ).toEqual({ publishPassword: 'secret', primaryUrl: null });
  });

  it.each(OTHER_REGIONS)('makes the pool of %s a subscriber only', (region) => {
    expect(
      replicationConfig(region, {
        SETTINGS_REPLICATION_PASSWORD: 'secret',
        SETTINGS_PRIMARY_URL: URL_WITH_TLS
      })
    ).toEqual({ publishPassword: null, primaryUrl: URL_WITH_TLS });
    expect(replicationConfig(region, { SETTINGS_PRIMARY_URL: '' })).toEqual({
      publishPassword: null,
      primaryUrl: null
    });
  });

  it.each([
    'postgresql://app_replication:secret@settings.example.com/db',
    'postgresql://app_replication:secret@settings.example.com/db?sslmode=require',
    // libpq takes the last value of a key.
    `${URL_WITH_TLS}&sslmode=disable`
  ])('refuses %s outside the local environment', (url) => {
    const [region] = OTHER_REGIONS;

    for (const ENVIRONMENT of [undefined, 'production']) {
      expect(() =>
        replicationConfig(region, { ENVIRONMENT, SETTINGS_PRIMARY_URL: url })
      ).toThrow('SETTINGS_PRIMARY_URL must set sslmode=verify-full');
    }

    expect(
      replicationConfig(region, {
        ENVIRONMENT: 'local',
        SETTINGS_PRIMARY_URL: url
      }).primaryUrl
    ).toBe(url);
  });

  it('names no part of a value that is not a URL', () => {
    const [region] = OTHER_REGIONS;
    const read = () =>
      replicationConfig(region, {
        SETTINGS_PRIMARY_URL: 'host=db password=secret'
      });

    expect(read).toThrow('SETTINGS_PRIMARY_URL must be a postgresql:// URL');
    expect(read).not.toThrow('secret');
  });
});
