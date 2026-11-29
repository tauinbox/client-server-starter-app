import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { API_REGION_HTTP_CONTEXT_TOKEN } from '@core/context-tokens/api-region';
import { HOME_DATA_REGION, type DataRegion } from '@app/shared/constants';
import {
  REGION_CONFIG_API_V1,
  RegionConfigService
} from './region-config.service';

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

  describe('publicRegions', () => {
    it('reads the registry from the home API', async () => {
      const result = firstValueFrom(service.publicRegions());
      const read = httpTesting.expectOne(REGION_CONFIG_API_V1);

      expect(read.request.context.get(API_REGION_HTTP_CONTEXT_TOKEN)).toBe(
        HOME_DATA_REGION
      );
      read.flush({ region: 'intl', publicRegions: ['intl', 'ru'] });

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
        .flush({ region: 'intl', publicRegions });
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
});
