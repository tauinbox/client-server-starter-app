import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { REGION_CONFIG_API_V1 } from '@core/services/region-config.service';
import { ActivatedRoute } from '@angular/router';
import { NEVER, of, throwError } from 'rxjs';
import { submit as submitForm } from '@angular/forms/signals';
import { HttpErrorResponse } from '@angular/common/http';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { LoginComponent } from './login.component';
import { AuthService } from '../../services/auth.service';
import type { AuthResponse } from '../../models/auth.types';
import type {
  EvaluatedFeatureFlagsResponse,
  RoleResponse
} from '@app/shared/types';
import { ErrorKeys } from '@app/shared/constants';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { FeatureFlagService } from '@features/feature-flags/services/feature-flag.service';

const mockUserRole: RoleResponse = {
  id: 'role-user',
  name: 'user',
  description: 'Regular user',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const mockAuthResponse: AuthResponse = {
  tokens: {
    access_token: 'token',
    expires_in: 3600
  },
  user: {
    id: '1',
    email: 'test@example.com',
    name: 'Test User',
    isActive: true,
    roles: [mockUserRole],
    isEmailVerified: true,
    hasPassword: true,
    mfaEnabled: false,
    residenceCountry: 'DE',
    locale: 'en',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    deletedAt: null
  }
};

describe('LoginComponent', () => {
  let component: LoginComponent;
  let fixture: ComponentFixture<LoginComponent>;
  let authServiceMock: {
    login: ReturnType<typeof vi.fn>;
    verifyMfa: ReturnType<typeof vi.fn>;
    verifyMfaRecoveryCode: ReturnType<typeof vi.fn>;
    resendVerificationEmail: ReturnType<typeof vi.fn>;
    startOAuth: ReturnType<typeof vi.fn>;
  };
  let featureFlagServiceMock: {
    getEvaluatedFlags: ReturnType<typeof vi.fn>;
  };
  let router: Router;
  // Mutated by the OAuth-error tests before they create their own fixture; the
  // provider holds this exact object, so a later write is still visible.
  let queryParams: Record<string, string>;

  beforeEach(async () => {
    queryParams = {};
    authServiceMock = {
      login: vi.fn(),
      verifyMfa: vi.fn(),
      verifyMfaRecoveryCode: vi.fn(),
      resendVerificationEmail: vi.fn(),
      startOAuth: vi.fn()
    };
    featureFlagServiceMock = {
      getEvaluatedFlags: vi
        .fn()
        .mockReturnValue(
          of<EvaluatedFeatureFlagsResponse>({ flags: {}, evaluatedAt: '' })
        )
    };

    await TestBed.configureTestingModule({
      imports: [LoginComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock },
        { provide: FeatureFlagService, useValue: featureFlagServiceMock },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { queryParams }
          }
        }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(LoginComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('resend verification captcha gate', () => {
    const captchaError = new HttpErrorResponse({
      error: {
        message: 'Captcha verification is required',
        errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
      },
      status: 400
    });

    async function reachResend(): Promise<void> {
      component.loginModel.set({
        email: 'unverified@example.com',
        password: 'Password1'
      });
      await fixture.whenStable();
    }

    it('shows the widget and blocks the button on CAPTCHA_REQUIRED', async () => {
      authServiceMock.resendVerificationEmail.mockReturnValueOnce(
        throwError(() => captchaError)
      );
      await reachResend();

      component.resendVerification();

      expect(component['resendCaptchaRequired']()).toBe(true);
      expect(component['canResend']()).toBe(false);
      expect(component['resendError']()).toBe(
        'Please complete the CAPTCHA challenge to continue.'
      );
      expect(component['verificationResent']()).toBe(false);
    });

    it('carries the token on the retry and confirms the send', async () => {
      authServiceMock.resendVerificationEmail
        .mockReturnValueOnce(throwError(() => captchaError))
        .mockReturnValueOnce(of({ message: 'sent' }));
      await reachResend();

      component.resendVerification();
      component['onResendCaptchaToken']('turnstile-token');

      expect(component['resendError']()).toBeNull();
      expect(component['canResend']()).toBe(true);

      component.resendVerification();

      expect(authServiceMock.resendVerificationEmail).toHaveBeenLastCalledWith(
        'unverified@example.com',
        'turnstile-token'
      );
      expect(component['verificationResent']()).toBe(true);
    });

    it('sends no request while the gate waits for a token', async () => {
      authServiceMock.resendVerificationEmail.mockReturnValueOnce(
        throwError(() => captchaError)
      );
      await reachResend();

      component.resendVerification();
      component.resendVerification();

      expect(authServiceMock.resendVerificationEmail).toHaveBeenCalledTimes(1);
    });

    it('drops the spent token when the gate refuses it', async () => {
      authServiceMock.resendVerificationEmail
        .mockReturnValueOnce(throwError(() => captchaError))
        .mockReturnValueOnce(
          throwError(
            () =>
              new HttpErrorResponse({
                error: {
                  message: 'Captcha verification failed',
                  errorKey: ErrorKeys.AUTH.CAPTCHA_INVALID
                },
                status: 400
              })
          )
        );
      await reachResend();

      component.resendVerification();
      component['onResendCaptchaToken']('stale-token');
      component.resendVerification();

      expect(component['resendCaptchaToken']()).toBeNull();
      expect(component['canResend']()).toBe(false);
      expect(component['resendError']()).toBe(
        'CAPTCHA verification failed. Please try again.'
      );
    });

    it('reports an ordinary failure with the client fallback', async () => {
      authServiceMock.resendVerificationEmail.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ error: null, status: 500 }))
      );
      await reachResend();

      component.resendVerification();

      expect(component['resendCaptchaRequired']()).toBe(false);
      expect(component['resendError']()).toBe(
        'The verification email could not be sent. Please try again.'
      );
    });
  });

  describe('second factor', () => {
    const challenge = {
      mfaRequired: true as const,
      mfaToken: 'pending-token',
      expiresIn: 300
    };

    async function typeCode(value: string): Promise<void> {
      const input: HTMLInputElement = fixture.nativeElement.querySelector(
        'input[autocomplete="one-time-code"]'
      );

      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      fixture.detectChanges();
    }

    async function submitChallenge(): Promise<void> {
      const challengeForm: HTMLFormElement =
        fixture.nativeElement.querySelector('nxs-mfa-challenge form');

      challengeForm.dispatchEvent(new Event('submit'));
      await fixture.whenStable();
      fixture.detectChanges();
    }

    async function reachChallenge(): Promise<void> {
      authServiceMock.login.mockReturnValue(of(challenge));
      component.loginModel.set({
        email: 'test@example.com',
        password: 'Password1'
      });
      await submitForm(component.loginForm);
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('does not navigate when the password buys only a challenge', async () => {
      const navigateSpy = vi.spyOn(router, 'navigateByUrl');

      await reachChallenge();

      expect(navigateSpy).not.toHaveBeenCalled();
      const codeInput: HTMLInputElement | null =
        fixture.nativeElement.querySelector(
          'input[autocomplete="one-time-code"]'
        );

      expect(codeInput).toBeTruthy();
    });

    it('exchanges the code for a session and then navigates', async () => {
      const navigateSpy = vi.spyOn(router, 'navigateByUrl');

      await reachChallenge();
      authServiceMock.verifyMfa.mockReturnValue(of(mockAuthResponse));

      await typeCode('123456');
      await submitChallenge();

      expect(authServiceMock.verifyMfa).toHaveBeenCalledWith(
        'pending-token',
        '123456'
      );
      expect(navigateSpy).toHaveBeenCalledWith('/');
    });

    it('puts the password form back when the challenge has expired', async () => {
      await reachChallenge();
      authServiceMock.verifyMfa.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 401,
              error: {
                errorKey: ErrorKeys.AUTH.MFA_INVALID_PENDING_TOKEN,
                message: 'expired'
              }
            })
        )
      );

      await typeCode('123456');
      await submitChallenge();

      const passwordInput: HTMLInputElement | null =
        fixture.nativeElement.querySelector(
          'input[autocomplete="current-password"]'
        );

      expect(passwordInput).toBeTruthy();
    });

    it('keeps the code form up when only the code was wrong', async () => {
      await reachChallenge();
      authServiceMock.verifyMfa.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 401,
              error: {
                errorKey: ErrorKeys.AUTH.MFA_INVALID_CODE,
                message: 'wrong'
              }
            })
        )
      );

      await typeCode('000000');
      await submitChallenge();

      const codeInput: HTMLInputElement | null =
        fixture.nativeElement.querySelector(
          'input[autocomplete="one-time-code"]'
        );

      expect(codeInput).toBeTruthy();
    });
  });

  it('exposes the password field to password managers as the current password', () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[type="password"]'
    );

    expect(input.getAttribute('autocomplete')).toBe('current-password');
  });

  describe('oauth_error query parameter', () => {
    const renderWithOAuthError = (error: string) => {
      queryParams['oauth_error'] = error;
      const errorFixture = TestBed.createComponent(LoginComponent);

      errorFixture.detectChanges();

      return errorFixture.componentInstance['error']();
    };

    it('shows a cancellation message when the user declined the consent screen', () => {
      expect(renderWithOAuthError('oauth_cancelled')).toBe(
        'Sign-in was cancelled. You can try again or log in with your email and password.'
      );
    });

    it('still shows the generic OAuth failure for auth_failed', () => {
      expect(renderWithOAuthError('auth_failed')).toBe(
        'OAuth authentication failed. Please try again.'
      );
    });

    // No resend button: the page knows no address, and asking for one would
    // tell whether it is registered.
    it('tells an unverified provider account to open the mailed link, with no resend button', () => {
      queryParams['oauth_error'] = 'email_not_verified';
      const errorFixture = TestBed.createComponent(LoginComponent);

      errorFixture.detectChanges();

      expect(errorFixture.componentInstance['error']()).toBe(
        'Your email address is not verified yet. Open the link in the verification email that we sent to you, then sign in again.'
      );
      expect(
        (errorFixture.nativeElement as HTMLElement).textContent
      ).not.toContain('Resend verification email');
    });

    it('falls back to the generic message for an unknown key', () => {
      expect(renderWithOAuthError('made_up')).toBe(
        'Authentication failed. Please try again.'
      );
    });
  });

  describe('password_changed query parameter', () => {
    const renderWith = (value?: string): HTMLElement => {
      if (value !== undefined) queryParams['password_changed'] = value;

      const bannerFixture = TestBed.createComponent(LoginComponent);

      bannerFixture.detectChanges();

      return bannerFixture.nativeElement as HTMLElement;
    };

    it('says the password changed and every session ended', () => {
      expect(renderWith('1').textContent).toContain(
        'Your password was changed and every session was ended.'
      );
    });

    it('also mentions the confirmation link when an email change is pending', () => {
      expect(renderWith('email-pending').textContent).toContain(
        'A confirmation link was sent to your new email address.'
      );
    });

    it('shows no banner for an unknown value', () => {
      expect(renderWith('yes').textContent).not.toContain(
        'Your password was changed'
      );
    });
  });

  describe('session_ended query parameter', () => {
    const renderWith = (value: string): HTMLElement => {
      queryParams['session_ended'] = value;
      const bannerFixture = TestBed.createComponent(LoginComponent);

      bannerFixture.detectChanges();

      return bannerFixture.nativeElement as HTMLElement;
    };

    it('says the session ended after the idle timeout', () => {
      expect(renderWith('idle').textContent).toContain(
        'You were signed out after 30 minutes without activity.'
      );
    });

    it('shows no banner for an unknown value', () => {
      expect(renderWith('expired').textContent).not.toContain(
        'You were signed out'
      );
    });
  });

  describe('form validation', () => {
    it('should be invalid when empty', () => {
      expect(component.loginForm().valid()).toBe(false);
    });

    it('should require email', () => {
      const emailErrors = component.loginForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should validate email format', async () => {
      component.loginModel.set({ email: 'invalid', password: '' });
      await fixture.whenStable();
      const emailErrors = component.loginForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'email')).toBe(true);

      component.loginModel.set({ email: 'test@example.com', password: '' });
      await fixture.whenStable();
      expect(component.loginForm.email().valid()).toBe(true);
    });

    it('should require password', () => {
      const passwordErrors = component.loginForm.password().errors();

      expect(passwordErrors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should be valid with correct values', async () => {
      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();
      expect(component.loginForm().valid()).toBe(true);
    });
  });

  describe('submit', () => {
    it('should not call login when form is invalid', async () => {
      await submitForm(component.loginForm);
      expect(authServiceMock.login).not.toHaveBeenCalled();
    });

    it('should call login with form values when valid', async () => {
      authServiceMock.login.mockReturnValue(of(mockAuthResponse));
      vi.spyOn(router, 'navigateByUrl');

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();

      await submitForm(component.loginForm);

      expect(authServiceMock.login).toHaveBeenCalledWith({
        email: 'test@example.com',
        password: 'password123'
      });
    });

    it('sends one login request when the form is submitted again while it runs', async () => {
      authServiceMock.login.mockReturnValue(NEVER);

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();

      const formEl: HTMLFormElement =
        fixture.nativeElement.querySelector('form');

      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));

      expect(authServiceMock.login).toHaveBeenCalledTimes(1);
      expect(component.loginForm().submitting()).toBe(true);
    });

    it('keeps the form submitting until the next page opens', async () => {
      authServiceMock.login.mockReturnValue(of(mockAuthResponse));
      vi.spyOn(router, 'navigateByUrl').mockReturnValue(
        Promise.withResolvers<boolean>().promise
      );

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();

      void submitForm(component.loginForm);
      await fixture.whenStable();

      expect(component.loginForm().submitting()).toBe(true);
    });

    it('should navigate to returnUrl on success', async () => {
      authServiceMock.login.mockReturnValue(of(mockAuthResponse));
      vi.spyOn(router, 'navigateByUrl');

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();
      await submitForm(component.loginForm);

      expect(router.navigateByUrl).toHaveBeenCalledWith('/');
    });

    // A returnUrl only reaches the component through the route snapshot, which
    // is read once in the constructor, so each case needs its own injector.
    const submitWithReturnUrl = async (returnUrl: string): Promise<Router> => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        imports: [LoginComponent, TranslocoTestingModuleWithLangs],
        providers: [
          provideRouter([]),
          provideHttpClient(),
          provideHttpClientTesting(),
          provideNoopMaterialAnimations(),
          { provide: AuthService, useValue: authServiceMock },
          {
            provide: ActivatedRoute,
            useValue: { snapshot: { queryParams: { returnUrl } } }
          }
        ]
      });

      const newFixture = TestBed.createComponent(LoginComponent);
      const newComponent = newFixture.componentInstance;
      const newRouter = TestBed.inject(Router);

      vi.spyOn(newRouter, 'navigateByUrl');
      newFixture.detectChanges();

      authServiceMock.login.mockReturnValue(of(mockAuthResponse));

      newComponent.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await newFixture.whenStable();
      await submitForm(newComponent.loginForm);

      return newRouter;
    };

    it('should navigate to custom returnUrl when present', async () => {
      const newRouter = await submitWithReturnUrl('/dashboard');

      expect(newRouter.navigateByUrl).toHaveBeenCalledWith('/dashboard');
    });

    it('should follow an internal returnUrl that carries a double slash in the query', async () => {
      const newRouter = await submitWithReturnUrl('/admin/users?q=a//b');

      expect(newRouter.navigateByUrl).toHaveBeenCalledWith(
        '/admin/users?q=a//b'
      );
    });

    it('should fall back to "/" when returnUrl points off-site', async () => {
      const newRouter = await submitWithReturnUrl('//evil.example');

      expect(newRouter.navigateByUrl).toHaveBeenCalledWith('/');
    });

    it('should fall back to "/" when returnUrl forms an authority with a backslash', async () => {
      const newRouter = await submitWithReturnUrl('/\\evil.example');

      expect(newRouter.navigateByUrl).toHaveBeenCalledWith('/');
    });

    it('should show fallback translation on login failure without errorKey', async () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Invalid credentials' },
        status: 401
      });

      authServiceMock.login.mockReturnValue(throwError(() => httpError));

      component.loginModel.set({
        email: 'test@example.com',
        password: 'wrongpassword'
      });
      await fixture.whenStable();
      await submitForm(component.loginForm);

      expect(component['error']()).toBe(
        'Login failed. Please check your credentials.'
      );
      expect(component.loginForm().submitting()).toBe(false);
    });

    it('should translate error from errorKey on login failure', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Invalid credentials',
          errorKey: ErrorKeys.AUTH.INVALID_CREDENTIALS
        },
        status: 401
      });

      authServiceMock.login.mockReturnValue(throwError(() => httpError));

      component.loginModel.set({
        email: 'test@example.com',
        password: 'wrongpassword'
      });
      await fixture.whenStable();
      await submitForm(component.loginForm);

      expect(component['error']()).toBe('Invalid credentials');
      expect(component.loginForm().submitting()).toBe(false);
    });

    it('detects an unverified email from the shared errorKey alone', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Please verify your email address before logging in',
          errorKey: ErrorKeys.AUTH.EMAIL_NOT_VERIFIED
        },
        status: 403
      });

      authServiceMock.login.mockReturnValue(throwError(() => httpError));

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();
      await submitForm(component.loginForm);

      expect(component['emailNotVerified']()).toBe(true);
      expect(component['error']()).toBe(
        'Please verify your email address before logging in'
      );
    });

    it('should show fallback error message when no server message', async () => {
      const httpError = new HttpErrorResponse({
        error: null,
        status: 500
      });

      authServiceMock.login.mockReturnValue(throwError(() => httpError));

      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();
      await submitForm(component.loginForm);

      expect(component['error']()).toBe(
        'Login failed. Please check your credentials.'
      );
    });
  });

  describe('lockout (423) handling', () => {
    async function submitWith(error: unknown): Promise<void> {
      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      await fixture.whenStable();
      authServiceMock.login.mockReturnValue(
        throwError(() => new HttpErrorResponse({ error, status: 423 }))
      );
      // Faked only from here: whenStable() above needs the real scheduler.
      vi.useFakeTimers();
      await submitForm(component.loginForm);
      // The zoneless scheduler renders from a zero-delay timer; let it run so
      // that only a countdown timer stays in the count.
      await vi.advanceTimersByTimeAsync(0);
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('starts the countdown from a well-formed lockout body', async () => {
      await submitWith({
        message: 'Account is temporarily locked',
        lockedUntil: '2024-01-01T00:05:00.000Z',
        retryAfter: 3
      });

      expect(component['lockoutSeconds']()).toBe(3);
      vi.advanceTimersByTime(3000);
      expect(component['lockoutSeconds']()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('still shows the message and leaves no timer running for an empty body', async () => {
      await submitWith(null);

      expect(component['error']()).toBe(
        'Account is temporarily locked due to too many failed login attempts'
      );
      expect(component['lockoutSeconds']()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('ignores a non-numeric retryAfter instead of counting down from NaN', async () => {
      await submitWith({ message: 'Locked', retryAfter: 'soon' });

      expect(component['lockoutSeconds']()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('OAuth provider buttons', () => {
    // `reload()`, not `load()`: the component loads the flags in ngOnInit, so
    // the store is already marked loaded by the time a test re-arms the mock.
    async function loadFlags(flags: Record<string, boolean>): Promise<void> {
      featureFlagServiceMock.getEvaluatedFlags.mockReturnValue(
        of<EvaluatedFeatureFlagsResponse>({ flags, evaluatedAt: '' })
      );
      await TestBed.inject(FeatureFlagsStore).reload();
      fixture.detectChanges();
      await fixture.whenStable();
    }

    function oauthButtonCount(): number {
      return fixture.nativeElement.querySelectorAll('.oauth-button').length;
    }

    it('hides the OAuth block when no provider flag is enabled', () => {
      expect(fixture.nativeElement.querySelector('.oauth-divider')).toBeNull();
      expect(oauthButtonCount()).toBe(0);
    });

    it('shows all three buttons when every provider flag is enabled', async () => {
      await loadFlags({
        'oauth-google': true,
        'oauth-facebook': true,
        'oauth-vk': true
      });
      expect(
        fixture.nativeElement.querySelector('.oauth-divider')
      ).not.toBeNull();
      expect(oauthButtonCount()).toBe(3);
    });

    it('shows only the enabled subset, preserving provider order', async () => {
      await loadFlags({ 'oauth-google': true, 'oauth-vk': true });
      expect(component['visibleOAuthProviders']().map((p) => p.id)).toEqual([
        'google',
        'vk'
      ]);
      expect(oauthButtonCount()).toBe(2);
    });

    it('loads the flags on init, so an empty store still renders the buttons', async () => {
      TestBed.resetTestingModule();
      featureFlagServiceMock.getEvaluatedFlags.mockReturnValue(
        of<EvaluatedFeatureFlagsResponse>({
          flags: { 'oauth-google': true },
          evaluatedAt: ''
        })
      );
      TestBed.configureTestingModule({
        imports: [LoginComponent, TranslocoTestingModuleWithLangs],
        providers: [
          provideRouter([]),
          provideHttpClient(),
          provideHttpClientTesting(),
          provideNoopMaterialAnimations(),
          { provide: AuthService, useValue: authServiceMock },
          { provide: FeatureFlagService, useValue: featureFlagServiceMock },
          {
            provide: ActivatedRoute,
            useValue: { snapshot: { queryParams: {} } }
          }
        ]
      });

      // The state the store is left in by a logout or a failed bootstrap
      // refresh: nothing on this route has ever fetched the flags.
      expect(TestBed.inject(FeatureFlagsStore).flags()).toEqual({});

      const newFixture = TestBed.createComponent(LoginComponent);

      newFixture.detectChanges();
      await newFixture.whenStable();
      newFixture.detectChanges();

      expect(featureFlagServiceMock.getEvaluatedFlags).toHaveBeenCalled();
      expect(
        newFixture.nativeElement.querySelectorAll('.oauth-button')
      ).toHaveLength(1);
    });

    it('ignores a provider that is not a known OAuth provider', () => {
      component.onOAuthLogin('constructor');
      component.onOAuthLogin('twitter');

      expect(authServiceMock.startOAuth).not.toHaveBeenCalled();
    });

    it('starts the round trip with the return url of the page', () => {
      component.onOAuthLogin('google');

      expect(authServiceMock.startOAuth).toHaveBeenCalledWith('google', {
        returnUrl: '/'
      });
    });
  });

  describe('the region of the sign-in', () => {
    async function flushRegionConfig(): Promise<void> {
      // The region choice of the sign-in reads it once.
      TestBed.inject(HttpTestingController)
        .expectOne(REGION_CONFIG_API_V1)
        .flush({ region: 'intl', publicRegions: ['intl'] });

      fixture.detectChanges();
      await fixture.whenStable();
    }

    // A sign-in sent before the preset would go to the home region.
    it('keeps the submit disabled until the region of the sign-in is known', async () => {
      component.loginModel.set({
        email: 'test@example.com',
        password: 'password123'
      });
      fixture.detectChanges();
      await fixture.whenStable();

      const submit = (): HTMLButtonElement =>
        fixture.nativeElement.querySelector('button[type="submit"]');

      expect(submit().disabled).toBe(true);

      await flushRegionConfig();

      expect(submit().disabled).toBe(false);
    });
  });
});
