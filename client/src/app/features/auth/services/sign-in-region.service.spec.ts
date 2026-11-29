import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { HOME_DATA_REGION, type DataRegion } from '@app/shared/constants';
import { REGION_CONFIG_API_V1 } from '@core/services/region-config.service';
import { AuthStore } from '../store/auth.store';
import {
  SIGN_IN_REGION_KEY,
  SignInRegionService,
  type SignInRegionChoice
} from './sign-in-region.service';

describe('SignInRegionService', () => {
  let service: SignInRegionService;
  let httpTesting: HttpTestingController;
  let store: InstanceType<typeof AuthStore>;

  beforeEach(() => {
    localStorage.removeItem(SIGN_IN_REGION_KEY);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()]
    });
    service = TestBed.inject(SignInRegionService);
    httpTesting = TestBed.inject(HttpTestingController);
    store = TestBed.inject(AuthStore);
  });

  afterEach(() => {
    httpTesting.verify();
    localStorage.removeItem(SIGN_IN_REGION_KEY);
  });

  function choiceWith(
    publicRegions: DataRegion[],
    languages: readonly string[] = ['en-US']
  ): Promise<SignInRegionChoice> {
    const result = firstValueFrom(service.choice(languages));

    httpTesting
      .expectOne(REGION_CONFIG_API_V1)
      .flush({ region: 'intl', peers: {}, publicRegions });

    return result;
  }

  it('presets the region of the country of the browser language while it is public', async () => {
    await expect(choiceWith(['intl', 'ru'], ['ru-RU'])).resolves.toEqual({
      regions: ['intl', 'ru'],
      selected: 'ru'
    });
    expect(store.region()).toBe('ru');
  });

  it('presets the home region while the region of the language is not public', async () => {
    await expect(choiceWith(['intl'], ['ru-RU'])).resolves.toEqual({
      regions: ['intl'],
      selected: HOME_DATA_REGION
    });
    expect(store.region()).toBe(HOME_DATA_REGION);
  });

  it('presets the home region for a language with no country', async () => {
    await expect(choiceWith(['intl', 'ru'], ['ru'])).resolves.toMatchObject({
      selected: HOME_DATA_REGION
    });
  });

  it('presets the region that this browser chose last, over the language', async () => {
    service.choose('ru');

    await expect(choiceWith(['intl', 'ru'], ['en-US'])).resolves.toMatchObject({
      selected: 'ru'
    });
  });

  it('drops a remembered region that is no longer public', async () => {
    service.remember('ru');

    await expect(choiceWith(['intl'], ['ru-RU'])).resolves.toMatchObject({
      selected: HOME_DATA_REGION
    });
    expect(store.region()).toBe(HOME_DATA_REGION);
  });

  it('ignores a stored value that is not a region of the code', async () => {
    localStorage.setItem(SIGN_IN_REGION_KEY, 'mars');

    await expect(choiceWith(['intl', 'ru'], ['en-US'])).resolves.toMatchObject({
      selected: HOME_DATA_REGION
    });
  });

  it('is pending from the subscription until the registry answers', async () => {
    expect(service.pending()).toBe(false);

    const result = firstValueFrom(service.choice(['en-US']));

    expect(service.pending()).toBe(true);
    httpTesting
      .expectOne(REGION_CONFIG_API_V1)
      .flush({ region: 'intl', peers: {}, publicRegions: ['intl'] });
    await result;

    expect(service.pending()).toBe(false);
  });

  it('is no longer pending when the registry does not load', async () => {
    const result = firstValueFrom(service.choice(['en-US']));

    httpTesting
      .expectOne(REGION_CONFIG_API_V1)
      .flush(null, { status: 503, statusText: 'Unavailable' });
    await result;

    expect(service.pending()).toBe(false);
  });

  it('sets a chosen region as the region of the sign-in and keeps it', () => {
    service.choose('ru');

    expect(store.region()).toBe('ru');
    expect(localStorage.getItem(SIGN_IN_REGION_KEY)).toBe('ru');
  });

  it('keeps a remembered region out of the session that starts now', () => {
    service.remember('ru');

    expect(store.region()).toBe(HOME_DATA_REGION);
  });
});
