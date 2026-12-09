import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NEVER, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { submit } from '@angular/forms/signals';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { ErrorKeys } from '@app/shared/constants';

import { ForgotPasswordComponent } from './forgot-password.component';
import { AuthService } from '../../services/auth.service';

describe('ForgotPasswordComponent', () => {
  let component: ForgotPasswordComponent;
  let fixture: ComponentFixture<ForgotPasswordComponent>;
  let authServiceMock: { forgotPassword: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    authServiceMock = {
      forgotPassword: vi.fn()
    };

    await TestBed.configureTestingModule({
      imports: [ForgotPasswordComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(ForgotPasswordComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  const send = (): Promise<boolean> => submit(component.forgotPasswordForm);

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('form validation', () => {
    it('should be invalid when empty', () => {
      expect(component.forgotPasswordForm().valid()).toBe(false);
    });

    it('should require email', () => {
      const emailErrors = component.forgotPasswordForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should validate email format', async () => {
      component.forgotPasswordModel.set({ email: 'not-an-email' });
      await fixture.whenStable();
      const emailErrors = component.forgotPasswordForm.email().errors();

      expect(emailErrors.some((e) => e.kind === 'email')).toBe(true);
    });

    it('should be valid with a correct email', async () => {
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();
      expect(component.forgotPasswordForm().valid()).toBe(true);
    });
  });

  describe('submit', () => {
    it('should not call forgotPassword when form is invalid', async () => {
      await send();
      expect(authServiceMock.forgotPassword).not.toHaveBeenCalled();
    });

    it('sends one request when the form is submitted again while it runs', async () => {
      authServiceMock.forgotPassword.mockReturnValue(NEVER);
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();
      const formEl: HTMLFormElement =
        fixture.nativeElement.querySelector('form');
      const button: HTMLButtonElement = fixture.nativeElement.querySelector(
        'button[type="submit"]'
      );

      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
      button.click();
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
      fixture.detectChanges();

      expect(authServiceMock.forgotPassword).toHaveBeenCalledTimes(1);
      expect(button.disabled).toBe(false);
      expect(
        button.classList.contains('mat-mdc-button-progress-indicator-shown')
      ).toBe(true);
      expect(button.getAttribute('aria-busy')).toBe('true');
      expect(button.getAttribute('aria-label')).toBe('Sending...');
    });

    it('should call forgotPassword with the email value', async () => {
      authServiceMock.forgotPassword.mockReturnValue(
        of({ message: 'Reset email sent' })
      );
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();

      await send();

      expect(authServiceMock.forgotPassword).toHaveBeenCalledWith(
        'user@example.com',
        null
      );
    });

    it('should set success to true on successful submission', async () => {
      authServiceMock.forgotPassword.mockReturnValue(
        of({ message: 'Reset email sent' })
      );
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();

      await send();

      expect(component['success']()).toBe(true);
      expect(component.forgotPasswordForm().submitting()).toBe(false);
    });

    it('should set error message on failure', async () => {
      authServiceMock.forgotPassword.mockReturnValue(
        throwError(() => new Error('Network error'))
      );
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();

      await send();

      expect(component['error']()).toBe(
        'Something went wrong. Please try again later.'
      );
      expect(component.forgotPasswordForm().submitting()).toBe(false);
      expect(component['success']()).toBe(false);
    });

    it('names a throttled request instead of a generic failure', async () => {
      authServiceMock.forgotPassword.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: {
                statusCode: 429,
                message: 'ThrottlerException: Too Many Requests'
              },
              status: 429
            })
        )
      );
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();

      await send();

      expect(component['error']()).toBe(
        'Too many requests. Please slow down and try again.'
      );
    });

    it('should clear previous error before submitting', async () => {
      component['error'].set('Previous error');
      authServiceMock.forgotPassword.mockReturnValue(
        of({ message: 'Reset email sent' })
      );
      component.forgotPasswordModel.set({ email: 'user@example.com' });
      await fixture.whenStable();

      await send();

      expect(component['error']()).toBeNull();
    });
  });

  describe('captcha soft-trigger', () => {
    const validEmail = { email: 'user@example.com' };

    it('shows captcha widget on CAPTCHA_REQUIRED and disables submit', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.forgotPassword.mockReturnValueOnce(
        throwError(() => httpError)
      );

      component.forgotPasswordModel.set(validEmail);
      await fixture.whenStable();
      await send();

      expect(component['captchaRequired']()).toBe(true);
      expect(component['canSubmit']()).toBe(false);
      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue.'
      );
      expect(component['success']()).toBe(false);
    });

    it('passes captchaToken on retry after solving', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.forgotPassword
        .mockReturnValueOnce(throwError(() => httpError))
        .mockReturnValueOnce(of({ message: 'OK' }));

      component.forgotPasswordModel.set(validEmail);
      await fixture.whenStable();
      await send();

      component['onCaptchaToken']('turnstile-token');
      expect(component['canSubmit']()).toBe(true);

      await send();

      expect(authServiceMock.forgotPassword).toHaveBeenLastCalledWith(
        'user@example.com',
        'turnstile-token'
      );
      expect(component['success']()).toBe(true);
    });

    it('clears stale captchaRequired error when widget emits a token', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          message: 'Captcha required',
          errorKey: ErrorKeys.AUTH.CAPTCHA_REQUIRED
        },
        status: 400
      });

      authServiceMock.forgotPassword.mockReturnValueOnce(
        throwError(() => httpError)
      );

      component.forgotPasswordModel.set(validEmail);
      await fixture.whenStable();
      await send();

      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue.'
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

      authServiceMock.forgotPassword.mockReturnValueOnce(
        throwError(() => httpError)
      );

      component.forgotPasswordModel.set(validEmail);
      await fixture.whenStable();
      await send();

      component['onCaptchaToken'](null);

      expect(component['error']()).toBe(
        'Please complete the CAPTCHA challenge to continue.'
      );
      expect(component['captchaToken']()).toBeNull();
    });
  });
});
