import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { NEVER, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { submit as submitForm } from '@angular/forms/signals';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import {
  ErrorKeys,
  HOME_DATA_REGION,
  type DataRegion
} from '@app/shared/constants';

import { RegisterComponent } from './register.component';
import { AuthService } from '../../services/auth.service';
import { presetResidenceCountry } from '../../utils/residence-country';
import { REGION_CONFIG_API_V1 } from '@core/services/region-config.service';
import { SIGN_IN_REGION_KEY } from '../../services/sign-in-region.service';
import { AuthApiEnum } from '../../constants/auth-api.const';

const mockRegisterResponse = {
  message:
    'Registration successful. Please check your email to verify your account.'
};

describe('RegisterComponent', () => {
  let component: RegisterComponent;
  let fixture: ComponentFixture<RegisterComponent>;
  let authServiceMock: { register: ReturnType<typeof vi.fn> };
  let router: Router;
  let httpTesting: HttpTestingController;

  beforeEach(async () => {
    localStorage.removeItem(SIGN_IN_REGION_KEY);
    authServiceMock = { register: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [RegisterComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(RegisterComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);
    httpTesting = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
  });

  afterEach(() => httpTesting.verify());

  const send = (): Promise<boolean> => submitForm(component.registerForm);

  /** Answers the registry read that a country of a non-home region makes first. */
  function flushPublicRegions(publicRegions: DataRegion[]): void {
    httpTesting
      .expectOne(REGION_CONFIG_API_V1)
      .flush({ region: 'intl', publicRegions });
  }

  it('marks the password field as a new password for password managers', () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[type="password"]'
    );

    expect(input.getAttribute('autocomplete')).toBe('new-password');
  });

  describe('form validation', () => {
    it('should be invalid when empty', () => {
      expect(component.registerForm().valid()).toBe(false);
    });

    it('accepts 64 Cyrillic characters, which are 128 bytes', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'user@example.com',
        name: 'Test User',
        password: 'Пароль1' + 'я'.repeat(57)
      });
      await fixture.whenStable();

      expect(component.registerForm.password().errors()).toEqual([]);
    });

    it('rejects 129 characters on the length cap', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'user@example.com',
        name: 'Test User',
        password: 'A1' + 'a'.repeat(127)
      });
      await fixture.whenStable();

      expect(
        component.registerForm
          .password()
          .errors()
          .some(
            (e) =>
              e.kind === 'maxLength' &&
              e.message === 'auth.register.passwordMaxLength'
          )
      ).toBe(true);
    });

    it('should require email', () => {
      const emailErrors = component.registerForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should validate email format', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'invalid',
        name: '',
        password: ''
      });
      await fixture.whenStable();
      const emailErrors = component.registerForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'email')).toBe(true);

      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'test@example.com',
        name: '',
        password: ''
      });
      await fixture.whenStable();
      expect(component.registerForm.email().valid()).toBe(true);
    });

    it('should require name', () => {
      const errors = component.registerForm.name().errors();

      expect(errors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should refuse a name of spaces only', async () => {
      component.registerModel.update((m) => ({ ...m, name: '   ' }));
      await fixture.whenStable();
      const errors = component.registerForm.name().errors();

      expect(errors.map((e) => [e.kind, e.message])).toContainEqual([
        'required',
        'auth.register.nameRequired'
      ]);
    });

    it('should require password', () => {
      const errors = component.registerForm.password().errors();

      expect(errors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should enforce password minLength of 8', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'test@example.com',
        name: 'Test User',
        password: 'short'
      });
      await fixture.whenStable();
      const errors = component.registerForm.password().errors();

      expect(errors.some((e) => e.kind === 'minLength')).toBe(true);

      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'test@example.com',
        name: 'Test User',
        password: 'LongPassword1'
      });
      await fixture.whenStable();
      expect(component.registerForm.password().valid()).toBe(true);
    });

    it('accepts a password made only of lower-case letters', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'test@example.com',
        name: 'Test User',
        password: 'passwordonly'
      });
      await fixture.whenStable();

      expect(component.registerForm.password().errors()).toEqual([]);
      expect(component.registerForm.password().valid()).toBe(true);
    });

    it('should require a country of residence', async () => {
      component.registerModel.update((m) => ({ ...m, residenceCountry: '' }));
      await fixture.whenStable();

      expect(
        component.registerForm
          .residenceCountry()
          .errors()
          .map((e) => [e.kind, e.message])
      ).toEqual([['required', 'auth.register.residenceCountryRequired']]);
    });

    it('presets the country from the region of the browser language', () => {
      expect(component.registerModel().residenceCountry).toBe(
        presetResidenceCountry(navigator.languages)
      );
    });

    it('should be valid with correct values', async () => {
      component.registerModel.set({
        residenceCountry: 'DE',
        email: 'test@example.com',
        name: 'Test User',
        password: 'Password123'
      });
      await fixture.whenStable();
      expect(component.registerForm().valid()).toBe(true);
    });
  });

  describe('submit', () => {
    const validForm = {
      email: 'test@example.com',
      name: 'Test User',
      password: 'Password123',
      residenceCountry: 'DE' as const
    };

    it('should not call register when form is invalid', async () => {
      await send();
      expect(authServiceMock.register).not.toHaveBeenCalled();
    });

    it('should call register with form values', async () => {
      authServiceMock.register.mockReturnValue(of(mockRegisterResponse));
      vi.spyOn(router, 'navigate');

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(authServiceMock.register).toHaveBeenCalledWith(validForm, {
        captchaToken: null,
        region: HOME_DATA_REGION
      });
    });

    it('registers in the pool of the region of the country while it is public', async () => {
      authServiceMock.register.mockReturnValue(of(mockRegisterResponse));
      vi.spyOn(router, 'navigate');

      component.registerModel.set({ ...validForm, residenceCountry: 'RU' });
      await fixture.whenStable();
      void send();
      flushPublicRegions(['intl', 'ru']);

      expect(authServiceMock.register).toHaveBeenCalledWith(
        { ...validForm, residenceCountry: 'RU' },
        { captchaToken: null, region: 'ru' }
      );
      expect(localStorage.getItem(SIGN_IN_REGION_KEY)).toBe('ru');
    });

    it('keeps no sign-in region when the registration is refused', async () => {
      authServiceMock.register.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 400 }))
      );

      component.registerModel.set({ ...validForm, residenceCountry: 'RU' });
      await fixture.whenStable();
      void send();
      flushPublicRegions(['intl', 'ru']);

      expect(localStorage.getItem(SIGN_IN_REGION_KEY)).toBeNull();
    });

    it('should navigate to login with pending-verification on success', async () => {
      authServiceMock.register.mockReturnValue(of(mockRegisterResponse));
      vi.spyOn(router, 'navigate');

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(router.navigate).toHaveBeenCalledWith(['/login'], {
        queryParams: { registered: 'pending-verification' }
      });
      expect(component.registerForm().submitting()).toBe(false);
    });

    function fieldErrors(): (string | undefined)[] {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('mat-error'),
        (el) => el.textContent?.trim()
      );
    }

    it.each([
      ['the address', { email: 'other@example.com' }],
      // The pool of another country can hold no account with this address.
      ['the country', { residenceCountry: 'FR' as const }]
    ])(
      'shows a taken address on the email field until %s changes',
      async (_what, change) => {
        authServiceMock.register.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: {
                  message: 'Conflict',
                  errorKey: ErrorKeys.USERS.EMAIL_EXISTS
                },
                status: 409
              })
          )
        );

        component.registerModel.set(validForm);
        await fixture.whenStable();
        await send();
        await fixture.whenStable();

        expect(fieldErrors()).toEqual(['User with this email already exists']);
        expect(component.registerForm.email().invalid()).toBe(true);
        expect(component['error']()).toBeNull();
        expect(component.registerForm().submitting()).toBe(false);

        component.registerModel.update((model) => ({ ...model, ...change }));
        await fixture.whenStable();

        expect(fieldErrors()).toEqual([]);
        expect(component['canSubmit']()).toBe(true);
      }
    );

    // The server also refuses a password that contains the name or the address.
    it.each([
      ['the password', { password: 'Sunrise-Kettle-20' }],
      ['the name', { name: 'Other Name' }],
      ['the address', { email: 'other@example.com' }]
    ])(
      'shows a refused password on the password field until %s changes',
      async (_what, change) => {
        authServiceMock.register.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: { errorKey: ErrorKeys.AUTH.PASSWORD_TOO_COMMON },
                status: 400
              })
          )
        );

        component.registerModel.set(validForm);
        await fixture.whenStable();
        await send();

        expect(component.registerForm.password().invalid()).toBe(true);
        expect(component['error']()).toBeNull();

        component.registerModel.update((model) => ({ ...model, ...change }));

        expect(component['canSubmit']()).toBe(true);
      }
    );

    it('says a region with no site is not served', async () => {
      authServiceMock.register.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: {
                message: 'Not served',
                errorKey: ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED
              },
              status: 409
            })
        )
      );

      component.registerModel.set({ ...validForm, residenceCountry: 'RU' });
      await fixture.whenStable();
      void send();
      flushPublicRegions(['intl']);

      expect(authServiceMock.register).toHaveBeenCalledWith(
        { ...validForm, residenceCountry: 'RU' },
        { captchaToken: null, region: HOME_DATA_REGION }
      );
      await fixture.whenStable();
      expect(component.registerForm.residenceCountry().errors()).toMatchObject([
        { message: ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED }
      ]);
      expect(component['error']()).toBeNull();

      component.registerModel.set({ ...validForm, residenceCountry: 'DE' });

      expect(component['canSubmit']()).toBe(true);
    });

    it('lets the same country go again after a registry that did not load sent it to the wrong region', async () => {
      authServiceMock.register.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: {
                message: 'Other region',
                errorKey: ErrorKeys.AUTH.RESIDENCE_OTHER_REGION
              },
              status: 409
            })
        )
      );

      component.registerModel.set({ ...validForm, residenceCountry: 'RU' });
      await fixture.whenStable();
      void send();
      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush(null, { status: 503, statusText: 'Unavailable' });
      await fixture.whenStable();

      expect(component['error']()).toBe(
        'Accounts for this country are kept in another region'
      );
      expect(component['canSubmit']()).toBe(true);

      authServiceMock.register.mockReturnValue(NEVER);
      void send();
      flushPublicRegions(['intl', 'ru']);

      expect(authServiceMock.register).toHaveBeenLastCalledWith(
        { ...validForm, residenceCountry: 'RU' },
        { captchaToken: null, region: 'ru' }
      );
    });

    it('should show fallback translation on non-409 error without errorKey', async () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Validation failed' },
        status: 400
      });

      authServiceMock.register.mockReturnValue(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe(
        'Registration failed. Please try again.'
      );
    });

    it('should translate error from errorKey on non-409 error', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Validation failed',
          errorKey: ErrorKeys.GENERAL.INTERNAL_SERVER_ERROR
        },
        status: 500
      });

      authServiceMock.register.mockReturnValue(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe('Internal server error');
    });

    it('never renders an untranslated errorKey as a dot-path', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Registration is closed for this tenant',
          // eslint-disable-next-line no-restricted-syntax -- a key the client does not know yet
          errorKey: 'errors.auth.keyAddedByTheServerFirst'
        },
        status: 400
      });

      authServiceMock.register.mockReturnValue(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe(
        'Registration failed. Please try again.'
      );
    });

    it('should show fallback error message when no server message', async () => {
      const httpError = new HttpErrorResponse({
        error: null,
        status: 500
      });

      authServiceMock.register.mockReturnValue(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe(
        'Registration failed. Please try again.'
      );
    });
  });

  describe('captcha soft-trigger', () => {
    const validForm = {
      email: 'test@example.com',
      name: 'Test User',
      password: 'Password123',
      residenceCountry: 'DE' as const
    };

    it('shows captcha on CAPTCHA_REQUIRED response and disables submit until token', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.register.mockReturnValueOnce(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['captchaRequired']()).toBe(true);
      expect(component['captchaToken']()).toBeNull();
      expect(component['canSubmit']()).toBe(false);
      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue'
      );
    });

    it('passes captchaToken on retry after solving', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.register
        .mockReturnValueOnce(throwError(() => httpError))
        .mockReturnValueOnce(of(mockRegisterResponse));
      vi.spyOn(router, 'navigate');

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      // Simulate widget callback firing
      component['onCaptchaToken']('turnstile-token');
      expect(component['canSubmit']()).toBe(true);

      await send();
      expect(authServiceMock.register).toHaveBeenLastCalledWith(validForm, {
        captchaToken: 'turnstile-token',
        region: HOME_DATA_REGION
      });
      expect(router.navigate).toHaveBeenCalled();
    });

    it('drops the token of one pool when the next attempt goes to another region', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.register
        .mockReturnValueOnce(throwError(() => httpError))
        .mockReturnValueOnce(of(mockRegisterResponse));
      vi.spyOn(router, 'navigate');

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();
      component['onCaptchaToken']('home-token');

      component.registerModel.set({ ...validForm, residenceCountry: 'RU' });
      await fixture.whenStable();
      // The render shows the widget of the refused attempt, which reads the
      // captcha config.
      httpTesting
        .expectOne(AuthApiEnum.CaptchaConfig)
        .flush({ enabled: false, provider: null, siteKey: null });
      void send();
      httpTesting
        .expectOne(REGION_CONFIG_API_V1)
        .flush({ region: 'intl', publicRegions: ['intl', 'ru'] });

      expect(authServiceMock.register).toHaveBeenLastCalledWith(
        { ...validForm, residenceCountry: 'RU' },
        { captchaToken: null, region: 'ru' }
      );
      expect(component['captchaRequired']()).toBe(false);
      expect(component['captchaRegion']()).toBe('ru');
    });

    it('clears the token and shows the same widget when CAPTCHA_INVALID is returned', async () => {
      const invalidErr = new HttpErrorResponse({
        error: {
          message: 'Bad captcha',
          errorKey: ErrorKeys.AUTH.CAPTCHA_INVALID
        },
        status: 400
      });

      authServiceMock.register.mockReturnValue(throwError(() => invalidErr));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      component['captchaRequired'].set(true);
      component['captchaToken'].set('stale-token');
      await send();

      expect(component['captchaRequired']()).toBe(true);
      expect(component['captchaToken']()).toBeNull();
      expect(component['error']()).toBe(
        'CAPTCHA verification failed. Please try again.'
      );
    });

    it('clears stale captchaRequired error when widget emits a token', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.register.mockReturnValueOnce(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue'
      );

      component['onCaptchaToken']('turnstile-token');

      expect(component['error']()).toBeNull();
      expect(component['captchaToken']()).toBe('turnstile-token');
    });

    it('keeps the error when widget emits null (expiry or error callback)', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.register.mockReturnValueOnce(throwError(() => httpError));

      component.registerModel.set(validForm);
      await fixture.whenStable();
      await send();

      component['onCaptchaToken'](null);

      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue'
      );
      expect(component['captchaToken']()).toBeNull();
    });
  });
});
