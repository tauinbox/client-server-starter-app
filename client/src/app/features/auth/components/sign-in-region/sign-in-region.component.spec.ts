import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { HOME_DATA_REGION, type DataRegion } from '@app/shared/constants';
import { REGION_CONFIG_API_V1 } from '@core/services/region-config.service';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { AuthStore } from '../../store/auth.store';
import { SIGN_IN_REGION_KEY } from '../../services/sign-in-region.service';
import { SignInRegionComponent } from './sign-in-region.component';

describe('SignInRegionComponent', () => {
  let fixture: ComponentFixture<SignInRegionComponent>;
  let httpTesting: HttpTestingController;

  beforeEach(async () => {
    localStorage.removeItem(SIGN_IN_REGION_KEY);
    await TestBed.configureTestingModule({
      imports: [SignInRegionComponent, TranslocoTestingModuleWithLangs],
      providers: [provideHttpClient(), provideHttpClientTesting()]
    }).compileComponents();

    httpTesting = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(SignInRegionComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    httpTesting.verify();
    localStorage.removeItem(SIGN_IN_REGION_KEY);
  });

  async function flushPublic(publicRegions: DataRegion[]): Promise<void> {
    httpTesting
      .expectOne(REGION_CONFIG_API_V1)
      .flush({ region: 'intl', peers: {}, publicRegions });
    fixture.detectChanges();
    await fixture.whenStable();
  }

  const toggles = (): HTMLButtonElement[] =>
    Array.from(
      fixture.nativeElement.querySelectorAll('mat-button-toggle button')
    );

  it('shows nothing while only the home region is public', async () => {
    await flushPublic([HOME_DATA_REGION]);

    expect(
      fixture.nativeElement.querySelector('mat-button-toggle-group')
    ).toBeNull();
  });

  it('shows one choice for each public region, with its name', async () => {
    await flushPublic(['intl', 'ru']);

    expect(
      fixture.nativeElement.querySelector('.sign-in-region-label').textContent
    ).toContain('Region of your account');
    expect(toggles().map((toggle) => toggle.textContent.trim())).toEqual([
      'International',
      'Russia'
    ]);
  });

  it('sets the clicked region as the region of the sign-in and keeps it', async () => {
    await flushPublic(['intl', 'ru']);

    const [, russia] = toggles();

    russia.click();
    fixture.detectChanges();

    expect(TestBed.inject(AuthStore).region()).toBe('ru');
    expect(localStorage.getItem(SIGN_IN_REGION_KEY)).toBe('ru');
    expect(russia.getAttribute('aria-checked')).toBe('true');
  });
});
