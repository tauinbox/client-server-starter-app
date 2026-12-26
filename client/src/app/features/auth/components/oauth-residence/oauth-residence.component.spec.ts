import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { submit as submitForm } from '@angular/forms/signals';
import {
  ErrorKeys,
  HOME_DATA_REGION,
  OAUTH_ERROR,
  regionForCountry,
  type DataRegion,
  type OAuthError
} from '@app/shared/constants';
import type { RegionConfigResponse } from '@app/shared/types';
import { REGION_CONFIG_API_V1 } from '@core/services/region-config.service';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { AuthService } from '../../services/auth.service';
import { AuthStore } from '../../store/auth.store';
import { presetResidenceCountry } from '../../utils/residence-country';
import {
  OAuthResidenceComponent,
  type ResidenceRegionMove
} from './oauth-residence.component';

const RU_REGION = regionForCountry('RU');

function refusal(errorKey: string, status = 409): HttpErrorResponse {
  return new HttpErrorResponse({
    error: { message: 'Refused', errorKey },
    status
  });
}

describe('OAuthResidenceComponent', () => {
  let component: OAuthResidenceComponent;
  let fixture: ComponentFixture<OAuthResidenceComponent>;
  let authServiceMock: { completeOAuthSignup: ReturnType<typeof vi.fn> };
  let httpTesting: HttpTestingController;
  let completed: ReturnType<typeof vi.fn<() => void>>;
  let cancelled: ReturnType<typeof vi.fn<() => void>>;
  let failed: ReturnType<typeof vi.fn<(error: OAuthError) => void>>;
  let regionMoved: ReturnType<
    typeof vi.fn<(move: ResidenceRegionMove) => void>
  >;

  /** Answers the registry read of `registrationRegion`. */
  function flushPublicRegions(publicRegions: DataRegion[]): void {
    httpTesting.expectOne(REGION_CONFIG_API_V1).flush({
      region: HOME_DATA_REGION,
      publicRegions
    } satisfies RegionConfigResponse);
    fixture.detectChanges();
  }

  beforeEach(async () => {
    authServiceMock = { completeOAuthSignup: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [OAuthResidenceComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(OAuthResidenceComponent);
    component = fixture.componentInstance;
    httpTesting = TestBed.inject(HttpTestingController);
    completed = vi.fn();
    cancelled = vi.fn();
    failed = vi.fn();
    regionMoved = vi.fn();
    component.completed.subscribe(completed);
    component.cancelled.subscribe(cancelled);
    component.failed.subscribe(failed);
    component.regionMoved.subscribe(regionMoved);
    fixture.detectChanges();
  });

  afterEach(() => httpTesting.verify());

  async function submit(country: 'DE' | 'RU' | ''): Promise<void> {
    component.residenceModel.set({ residenceCountry: country });
    await fixture.whenStable();
    // Not awaited: the requests of the action are flushed by the test.
    void submitForm(component.residenceForm);
    fixture.detectChanges();
  }

  it('presets the country from the browser languages', () => {
    expect(component.residenceModel().residenceCountry).toBe(
      presetResidenceCountry(navigator.languages)
    );
  });

  it('presets the country that the user declared before the restart', async () => {
    fixture.componentRef.setInput('declaredCountry', 'RU');
    await fixture.whenStable();

    expect(component.residenceModel().residenceCountry).toBe('RU');
  });

  // The provider profile waits in a host-only cookie of the host that
  // started the round trip, and only the pool of the region of the country
  // may create the account.
  it('starts the round trip again on the host of the public region of the country', async () => {
    await submit('RU');
    flushPublicRegions([RU_REGION]);

    expect(regionMoved).toHaveBeenCalledWith({
      region: RU_REGION,
      residenceCountry: 'RU'
    });
    expect(authServiceMock.completeOAuthSignup).not.toHaveBeenCalled();
    await fixture.whenStable();
    expect(component.residenceForm().submitting()).toBe(true);
  });

  it('creates the account on the host of the round trip when it is the host of the country', async () => {
    TestBed.inject(AuthStore).setSignInRegion(RU_REGION);
    authServiceMock.completeOAuthSignup.mockReturnValue(of({}));

    await submit('RU');
    flushPublicRegions([RU_REGION]);

    expect(authServiceMock.completeOAuthSignup).toHaveBeenCalledWith('RU');
    expect(regionMoved).not.toHaveBeenCalled();
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it('starts the round trip again on the home host for a home country', async () => {
    TestBed.inject(AuthStore).setSignInRegion(RU_REGION);

    await submit('DE');

    expect(regionMoved).toHaveBeenCalledWith({
      region: HOME_DATA_REGION,
      residenceCountry: 'DE'
    });
    expect(authServiceMock.completeOAuthSignup).not.toHaveBeenCalled();
  });

  it('sends nothing until a country is chosen', async () => {
    await submit('');

    expect(authServiceMock.completeOAuthSignup).not.toHaveBeenCalled();
  });

  it('creates the account with the declared country and reports it', async () => {
    authServiceMock.completeOAuthSignup.mockReturnValue(of({}));

    await submit('DE');

    expect(authServiceMock.completeOAuthSignup).toHaveBeenCalledWith('DE');
    expect(completed).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  });

  it('lets the same country go again after a registry that did not load gave the wrong region', async () => {
    authServiceMock.completeOAuthSignup.mockReturnValue(
      throwError(() => refusal(ErrorKeys.AUTH.RESIDENCE_OTHER_REGION))
    );

    await submit('RU');
    flushPublicRegions([]);
    await fixture.whenStable();

    expect(component['error']()).toBe(
      'Accounts for this country are kept in another region'
    );
    expect(component.residenceForm().valid()).toBe(true);
  });

  it('says a region with no site is not served, and stays for another country', async () => {
    authServiceMock.completeOAuthSignup.mockReturnValue(
      throwError(() => refusal(ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED))
    );

    await submit('RU');
    flushPublicRegions([]);

    await fixture.whenStable();
    expect(component.residenceForm.residenceCountry().errors()).toMatchObject([
      { message: ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED }
    ]);
    expect(component['error']()).toBeNull();
    expect(failed).not.toHaveBeenCalled();
    expect(component.residenceForm().submitting()).toBe(false);

    component.residenceModel.set({ residenceCountry: 'DE' });

    expect(component.residenceForm().valid()).toBe(true);
  });

  // The sign-up cannot go on: the cookie is gone, or the address belongs to
  // an account now. The sign-in restarts on /login with its reason.
  it.each([
    [ErrorKeys.AUTH.MISSING_OAUTH_DATA, 401, OAUTH_ERROR.AUTH_FAILED],
    [ErrorKeys.AUTH.INVALID_OAUTH_DATA, 401, OAUTH_ERROR.AUTH_FAILED],
    [ErrorKeys.USERS.EMAIL_EXISTS, 409, OAUTH_ERROR.EMAIL_ALREADY_REGISTERED],
    // The account exists; the sign-in waits for the link of the mail.
    [ErrorKeys.AUTH.EMAIL_NOT_VERIFIED, 403, OAUTH_ERROR.EMAIL_NOT_VERIFIED]
  ])('restarts at /login on %s', async (errorKey, status, reason) => {
    authServiceMock.completeOAuthSignup.mockReturnValue(
      throwError(() => refusal(errorKey, status))
    );

    await submit('DE');

    expect(failed).toHaveBeenCalledWith(reason);
    expect(component['error']()).toBeNull();
  });

  it('shows the fallback text for an answer with no key', async () => {
    authServiceMock.completeOAuthSignup.mockReturnValue(
      throwError(() => new HttpErrorResponse({ error: null, status: 500 }))
    );

    await submit('DE');

    expect(component['error']()).toBe(
      'The account could not be created. Please try again.'
    );
    expect(failed).not.toHaveBeenCalled();
  });

  it('reports a cancel', () => {
    const cancel: HTMLButtonElement = fixture.nativeElement.querySelector(
      '.residence-links button'
    );

    cancel.click();

    expect(cancelled).toHaveBeenCalledTimes(1);
  });
});
