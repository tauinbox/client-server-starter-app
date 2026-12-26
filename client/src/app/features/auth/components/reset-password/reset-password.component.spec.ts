import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideAnyUrlRouter } from '../../../../../test-utils/any-url-router';
import {
  DATA_REGIONS,
  ErrorKeys,
  HOME_DATA_REGION
} from '@app/shared/constants';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NEVER, of, throwError } from 'rxjs';
import { submit as submitForm } from '@angular/forms/signals';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { ResetPasswordComponent } from './reset-password.component';
import { AuthService } from '../../services/auth.service';

describe('ResetPasswordComponent', () => {
  let component: ResetPasswordComponent;
  let fixture: ComponentFixture<ResetPasswordComponent>;
  let authServiceMock: { resetPassword: ReturnType<typeof vi.fn> };
  let router: Router;

  function createComponent(token: string | undefined, region?: string): void {
    TestBed.configureTestingModule({
      imports: [ResetPasswordComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideAnyUrlRouter(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParams: {
                ...(token ? { token } : {}),
                ...(region === undefined ? {} : { region })
              }
            }
          }
        }
      ]
    });

    fixture = TestBed.createComponent(ResetPasswordComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);
    fixture.detectChanges();
  }

  beforeEach(() => {
    authServiceMock = {
      resetPassword: vi.fn()
    };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('marks both password fields as new passwords for password managers', () => {
    createComponent('valid-token');

    const values = Array.from(
      fixture.nativeElement.querySelectorAll('input[type="password"]')
    ).map((input) => (input as HTMLInputElement).getAttribute('autocomplete'));

    expect(values).toEqual(['new-password', 'new-password']);
  });

  describe('ngOnInit — token handling', () => {
    it('should read token from query params', () => {
      createComponent('my-reset-token');
      expect(component['invalidLink']()).toBeNull();
      expect(component['error']()).toBeNull();
    });

    it('should show the invalid-link message when no token provided', () => {
      createComponent(undefined);
      expect(component['invalidLink']()).not.toBeNull();
      expect(fixture.nativeElement.textContent).toContain(
        'No reset token provided'
      );
    });

    it('shows the invalid-link message for a region that is not a region of the code', () => {
      createComponent('my-reset-token', 'mars');
      expect(fixture.nativeElement.textContent).toContain(
        'This link names a region that this application does not serve'
      );
      expect(fixture.nativeElement.querySelector('form')).toBeNull();
    });

    it.each(DATA_REGIONS)(
      'sends the new password to the pool of the region %s that the link names',
      async (region) => {
        createComponent('my-reset-token', region);
        authServiceMock.resetPassword.mockReturnValue(of(void 0));
        component.resetPasswordModel.set({
          password: 'NewPassword1',
          confirmPassword: 'NewPassword1'
        });
        await fixture.whenStable();

        await submitForm(component.resetPasswordForm);

        expect(authServiceMock.resetPassword).toHaveBeenCalledWith(
          'my-reset-token',
          { password: 'NewPassword1', region }
        );
      }
    );
  });

  describe('form validation', () => {
    beforeEach(() => {
      createComponent('valid-token');
    });

    it('should be invalid when empty', () => {
      expect(component.resetPasswordForm().invalid()).toBe(true);
    });

    it('should require password', () => {
      const errors = component.resetPasswordForm.password().errors();

      expect(errors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should validate password minLength of 8', async () => {
      component.resetPasswordModel.set({
        password: 'short',
        confirmPassword: ''
      });
      await fixture.whenStable();
      const errors = component.resetPasswordForm.password().errors();

      expect(errors.some((e) => e.kind === 'minLength')).toBe(true);
    });

    it('should accept password of 8+ characters', async () => {
      component.resetPasswordModel.set({
        password: 'ValidPass1',
        confirmPassword: ''
      });
      await fixture.whenStable();
      expect(component.resetPasswordForm.password().valid()).toBe(true);
    });

    it('accepts a password made only of lower-case letters', async () => {
      component.resetPasswordModel.set({
        password: 'passwordonly',
        confirmPassword: 'passwordonly'
      });
      await fixture.whenStable();

      expect(component.resetPasswordForm.password().errors()).toEqual([]);
      expect(component.resetPasswordForm.password().valid()).toBe(true);
    });

    it('rejects a password longer than the server ceiling', async () => {
      const tooLong = `Aa1${'x'.repeat(126)}`;

      component.resetPasswordModel.set({
        password: tooLong,
        confirmPassword: tooLong
      });
      await fixture.whenStable();

      const errors = component.resetPasswordForm.password().errors();

      expect(errors.some((e) => e.kind === 'maxLength')).toBe(true);
      expect(errors.find((e) => e.kind === 'maxLength')?.message).toBe(
        'auth.resetPassword.passwordMaxLength'
      );
    });

    it('should require confirmPassword', () => {
      const errors = component.resetPasswordForm.confirmPassword().errors();

      expect(errors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should have passwordMismatch error when passwords differ', async () => {
      component.resetPasswordModel.set({
        password: 'Password1',
        confirmPassword: 'Different1'
      });
      await fixture.whenStable();
      const errors = component.resetPasswordForm.confirmPassword().errors();

      expect(errors.some((e) => e.kind === 'passwordMismatch')).toBe(true);
    });

    it('should be valid when passwords match and meet requirements', async () => {
      component.resetPasswordModel.set({
        password: 'Password1',
        confirmPassword: 'Password1'
      });
      await fixture.whenStable();
      expect(component.resetPasswordForm().valid()).toBe(true);
    });
  });

  describe('submit', () => {
    beforeEach(() => {
      createComponent('valid-token');
    });

    it('should not submit when form is invalid', async () => {
      await submitForm(component.resetPasswordForm);
      expect(authServiceMock.resetPassword).not.toHaveBeenCalled();
    });

    it('sends one reset request when the form is submitted again while it runs', async () => {
      authServiceMock.resetPassword.mockReturnValue(NEVER);
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      const formEl: HTMLFormElement =
        fixture.nativeElement.querySelector('form');

      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));

      expect(authServiceMock.resetPassword).toHaveBeenCalledTimes(1);
      expect(component.resetPasswordForm().submitting()).toBe(true);
    });

    it('should call resetPassword with token and password', async () => {
      authServiceMock.resetPassword.mockReturnValue(of(void 0));
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(authServiceMock.resetPassword).toHaveBeenCalledWith(
        'valid-token',
        { password: 'NewPassword1', region: HOME_DATA_REGION }
      );
    });

    it('should navigate to /login with the password-changed marker on success', async () => {
      authServiceMock.resetPassword.mockReturnValue(of(void 0));
      const navigateSpy = vi.spyOn(router, 'navigate');

      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(navigateSpy).toHaveBeenCalledWith(['/login'], {
        queryParams: { password_changed: '1' },
        replaceUrl: true
      });
    });

    it('should set error from server on failure', async () => {
      const httpError = new HttpErrorResponse({
        error: {
          errorKey: ErrorKeys.AUTH.RESET_TOKEN_EXPIRED,
          message: 'Token expired'
        },
        status: 400
      });

      authServiceMock.resetPassword.mockReturnValue(
        throwError(() => httpError)
      );
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(component['error']()).toBe(
        'Password reset token has expired. Please request a new one.'
      );
      expect(component.resetPasswordForm().submitting()).toBe(false);
    });

    it('shows a refused password on the password field', async () => {
      authServiceMock.resetPassword.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: { errorKey: ErrorKeys.AUTH.PASSWORD_BREACHED },
              status: 422
            })
        )
      );
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(component.resetPasswordForm.password().invalid()).toBe(true);
      expect(component['error']()).toBeNull();
    });

    it('should show fallback error when no server message', async () => {
      const httpError = new HttpErrorResponse({ error: null, status: 500 });

      authServiceMock.resetPassword.mockReturnValue(
        throwError(() => httpError)
      );
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(component['error']()).toBe(
        'Password reset failed. The token may be invalid or expired.'
      );
    });
  });

  describe('submit — missing token', () => {
    it('should not submit when token is missing', async () => {
      createComponent(undefined);
      component.resetPasswordModel.set({
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1'
      });
      await fixture.whenStable();

      await submitForm(component.resetPasswordForm);

      expect(authServiceMock.resetPassword).not.toHaveBeenCalled();
    });
  });
});
