import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { API_REGION_HTTP_CONTEXT_TOKEN } from '@core/context-tokens/api-region';
import {
  ErrorKeys,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';
import {
  REGION_CONFIG_API_V1,
  RegionConfigService
} from './region-config.service';

const OTHER_REGION = ErrorKeys.AUTH.RESIDENCE_OTHER_REGION;

describe('RegionConfigService', () => {
  let service: RegionConfigService;
  let httpTesting: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()]
    });
    service = TestBed.inject(RegionConfigService);
    httpTesting = TestBed.inject(HttpTestingController);
  });

  afterEach(() => httpTesting.verify());

  describe('peerUrl', () => {
    async function peerUrlWith(
      peers: Record<string, string>
    ): Promise<string | null> {
      const result = firstValueFrom(service.peerUrl('RU', OTHER_REGION));

      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush({ region: 'intl', peers });

      return result;
    }

    it.each([
      ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED,
      ErrorKeys.AUTH.RESIDENCE_ALREADY_DECLARED,
      undefined
    ])('gives null with no request after %s', async (errorKey) => {
      await expect(
        firstValueFrom(service.peerUrl('RU', errorKey))
      ).resolves.toBeNull();
      httpTesting.expectNone(REGION_CONFIG_API_V1);
    });

    it('gives the https URL of the cell that serves the country', async () => {
      await expect(peerUrlWith({ ru: 'https://ru.example.com' })).resolves.toBe(
        'https://ru.example.com'
      );
    });

    it('gives null for a URL that is not https', async () => {
      await expect(peerUrlWith({ ru: 'javascript:alert(1)' })).resolves.toBe(
        null
      );
    });

    it('gives null when no cell serves the region', async () => {
      await expect(peerUrlWith({})).resolves.toBe(null);
    });

    it('gives null when the config does not load', async () => {
      const result = firstValueFrom(service.peerUrl('RU', OTHER_REGION));

      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush(null, { status: 503, statusText: 'Unavailable' });

      await expect(result).resolves.toBe(null);
    });
  });

  describe('publicRegions', () => {
    it('reads the registry from the home API', async () => {
      const result = firstValueFrom(service.publicRegions());
      const read = httpTesting.expectOne(REGION_CONFIG_API_V1);

      expect(read.request.context.get(API_REGION_HTTP_CONTEXT_TOKEN)).toBe(
        HOME_DATA_REGION
      );
      read.flush({ region: 'intl', peers: {}, publicRegions: ['intl', 'ru'] });

      await expect(result).resolves.toEqual(['intl', 'ru']);
    });

    it('gives the home region only when the config does not load', async () => {
      const result = firstValueFrom(service.publicRegions());

      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush(null, { status: 503, statusText: 'Unavailable' });

      await expect(result).resolves.toEqual([HOME_DATA_REGION]);
    });
  });

  describe('registrationRegion', () => {
    function flushPublic(publicRegions: DataRegion[]): void {
      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush({ region: 'intl', peers: {}, publicRegions });
    }

    it('gives the home region for a country of it, with no request', async () => {
      await expect(
        firstValueFrom(service.registrationRegion('DE'))
      ).resolves.toBe(HOME_DATA_REGION);
    });

    it('gives the region of the country while it is public', async () => {
      const result = firstValueFrom(service.registrationRegion('RU'));

      flushPublic(['intl', 'ru']);

      await expect(result).resolves.toBe('ru');
    });

    it('gives the home region while the region of the country is not public', async () => {
      const result = firstValueFrom(service.registrationRegion('RU'));

      flushPublic(['intl']);

      await expect(result).resolves.toBe(HOME_DATA_REGION);
    });

    it('gives the home region when the config does not load', async () => {
      const result = firstValueFrom(service.registrationRegion('RU'));

      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush(null, { status: 503, statusText: 'Unavailable' });

      await expect(result).resolves.toBe(HOME_DATA_REGION);
    });
  });

  describe('peerLinks', () => {
    function flushPeers(peers: Record<string, string>): void {
      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush({ region: 'intl', peers });
    }

    it('gives each https peer in the order of the regions', async () => {
      const result = firstValueFrom(service.peerLinks());

      flushPeers({ ru: 'https://ru.example.com' });

      await expect(result).resolves.toEqual([
        { region: 'ru', url: 'https://ru.example.com' }
      ]);
    });

    it('drops a peer whose URL is not https', async () => {
      const result = firstValueFrom(service.peerLinks());

      flushPeers({ ru: 'javascript:alert(1)' });

      await expect(result).resolves.toEqual([]);
    });

    it('gives no links when the cell has no peers', async () => {
      const result = firstValueFrom(service.peerLinks());

      flushPeers({});

      await expect(result).resolves.toEqual([]);
    });

    it('gives no links when the config does not load', async () => {
      const result = firstValueFrom(service.peerLinks());

      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush(null, { status: 503, statusText: 'Unavailable' });

      await expect(result).resolves.toEqual([]);
    });
  });
});
