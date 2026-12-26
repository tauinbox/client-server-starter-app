import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideAnyUrlRouter } from '../../../../../test-utils/any-url-router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { submit } from '@angular/forms/signals';
import { of, Subject, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { By } from '@angular/platform-browser';
import { ActivatedRoute } from '@angular/router';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { ProfileComponent } from './profile.component';
import { LinkedProvidersComponent } from '../linked-providers/linked-providers.component';
import { AuthService } from '../../services/auth.service';
import { AuthStore } from '../../store/auth.store';
import { NotifyService } from '@core/services/notify.service';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import type {
  EvaluatedFeatureFlagsResponse,
  RoleResponse,
  UserResponse
} from '@app/shared/types';
import { FeatureFlagService } from '@features/feature-flags/services/feature-flag.service';

const mockUserRole: RoleResponse = {
  id: 'role-user',
  name: 'user',
  description: 'Regular user',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const mockUser: UserResponse = {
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
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  deletedAt: null
};

/** What the page stores before it leaves for a step-up round trip. */
function storePendingReauth(pending: object): void {
  sessionStorage.setItem('pending_reauth', JSON.stringify(pending));
}

function readPendingReauth(): unknown {
  const raw = sessionStorage.getItem('pending_reauth');

  return raw === null ? null : JSON.parse(raw);
}

describe('ProfileComponent', () => {
  let component: ProfileComponent;
  let fixture: ComponentFixture<ProfileComponent>;
  let authServiceMock: {
    getProfile: ReturnType<typeof vi.fn>;
    updateProfile: ReturnType<typeof vi.fn>;
    initiateEmailChange: ReturnType<typeof vi.fn>;
    getOAuthAccounts: ReturnType<typeof vi.fn>;
    unlinkOAuthAccount: ReturnType<typeof vi.fn>;
    initOAuthLink: ReturnType<typeof vi.fn>;
    initOAuthReauth: ReturnType<typeof vi.fn>;
    startOAuth: ReturnType<typeof vi.fn>;
    startMfaSetup: ReturnType<typeof vi.fn>;
    getSessions: ReturnType<typeof vi.fn>;
    revokeSession: ReturnType<typeof vi.fn>;
    cancelRefresh: ReturnType<typeof vi.fn>;
    clearSession: ReturnType<typeof vi.fn>;
  };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };
  let adaptiveDialogMock: { openConfirm: ReturnType<typeof vi.fn> };
  let activatedRouteMock: { snapshot: { queryParamMap: Map<string, string> } };
  let featureFlagServiceMock: {
    getEvaluatedFlags: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    authServiceMock = {
      getProfile: vi.fn().mockReturnValue(of(mockUser)),
      updateProfile: vi.fn(),
      initiateEmailChange: vi.fn(),
      getOAuthAccounts: vi.fn().mockReturnValue(of([])),
      unlinkOAuthAccount: vi.fn(),
      initOAuthLink: vi.fn().mockReturnValue(of({ message: 'Link initiated' })),
      initOAuthReauth: vi
        .fn()
        .mockReturnValue(of({ message: 'Re-authentication initiated' })),
      startOAuth: vi.fn(),
      startMfaSetup: vi.fn().mockReturnValue(
        of({
          secret: 'JBSWY3DPEHPK3PXP',
          otpauthUri:
            'otpauth://totp/Nexus:test@example.com?secret=JBSWY3DPEHPK3PXP',
          qrDataUrl: 'data:image/png;base64,AAAA'
        })
      ),
      getSessions: vi.fn().mockReturnValue(of([])),
      revokeSession: vi.fn().mockReturnValue(of({ message: 'ok' })),
      cancelRefresh: vi.fn(),
      clearSession: vi.fn()
    };
    featureFlagServiceMock = {
      getEvaluatedFlags: vi
        .fn()
        .mockReturnValue(
          of<EvaluatedFeatureFlagsResponse>({ flags: {}, evaluatedAt: '' })
        )
    };

    notifyMock = {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    };

    adaptiveDialogMock = { openConfirm: vi.fn().mockReturnValue(of(true)) };

    activatedRouteMock = {
      snapshot: {
        queryParamMap: new Map()
      }
    };

    await TestBed.configureTestingModule({
      imports: [ProfileComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideAnyUrlRouter(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock },
        { provide: NotifyService, useValue: notifyMock },
        { provide: AdaptiveDialogService, useValue: adaptiveDialogMock },
        { provide: FeatureFlagService, useValue: featureFlagServiceMock },
        { provide: ActivatedRoute, useValue: activatedRouteMock }
      ]
    }).compileComponents();

    // The seeded `user` role holds update:Profile; the tests that need an
    // account without it reset the rules.
    TestBed.inject(AuthStore).setRules([['update', 'Profile']]);

    fixture = TestBed.createComponent(ProfileComponent);
    component = fixture.componentInstance;
  });

  function providersCard(): LinkedProvidersComponent {
    return fixture.debugElement.query(By.directive(LinkedProvidersComponent))
      .componentInstance;
  }

  describe('without update:Profile', () => {
    beforeEach(async () => {
      TestBed.inject(AuthStore).setRules([['read', 'Profile']]);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    });

    it('offers no profile form and keeps the name and address in the header', () => {
      const root: HTMLElement = fixture.nativeElement;

      expect(root.querySelector('form')).toBeNull();
      expect(root.querySelector('button[type="submit"]')).toBeNull();
      expect(root.querySelector('.profile-name')?.textContent).toContain(
        'Test User'
      );
      expect(root.querySelector('.profile-email')?.textContent).toContain(
        'test@example.com'
      );
    });

    it('keeps the security cards', () => {
      const root: HTMLElement = fixture.nativeElement;

      expect(root.querySelector('nxs-two-factor')).not.toBeNull();
      expect(root.querySelector('nxs-active-sessions')).not.toBeNull();
      expect(root.querySelector('nxs-linked-providers')).not.toBeNull();
    });

    it('sends no write on a submit', () => {
      component.profileModel.update((m) => ({
        ...m,
        email: 'moved@example.com',
        currentPassword: 'Password1'
      }));

      component.onSubmit();

      expect(adaptiveDialogMock.openConfirm).not.toHaveBeenCalled();
      expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
    });
  });

  it('marks each password field for password managers by its role', async () => {
    fixture.detectChanges();
    component.profileModel.set({
      email: 'test@example.com',
      name: 'Test User',
      currentPassword: '',
      password: 'NewPassword123',
      confirmPassword: 'NewPassword123',
      code: ''
    });
    await fixture.whenStable();
    fixture.detectChanges();

    const values = Array.from(
      fixture.nativeElement.querySelectorAll('input[type="password"]')
    ).map((input) => (input as HTMLInputElement).getAttribute('autocomplete'));

    expect(values).toEqual([
      'new-password',
      'current-password',
      'new-password'
    ]);
  });

  describe('oauth_error query parameter', () => {
    it('reports a cancelled link attempt as a notice, not a failure', () => {
      activatedRouteMock.snapshot.queryParamMap.set(
        'oauth_error',
        'oauth_cancelled'
      );
      fixture.detectChanges();

      expect(notifyMock.info).toHaveBeenCalledWith(
        'auth.profile.linkCancelled'
      );
      expect(notifyMock.error).not.toHaveBeenCalled();
    });

    it('reports a refused step-up with its own message', () => {
      activatedRouteMock.snapshot.queryParamMap.set(
        'oauth_error',
        'reauth_failed'
      );
      fixture.detectChanges();

      expect(notifyMock.error).toHaveBeenCalledWith(
        'auth.profile.errorReauthFailed'
      );
      expect(notifyMock.info).not.toHaveBeenCalled();
    });

    it('still reports a genuine link failure as an error', () => {
      activatedRouteMock.snapshot.queryParamMap.set(
        'oauth_error',
        'link_failed'
      );
      fixture.detectChanges();

      expect(notifyMock.error).toHaveBeenCalledWith(
        'auth.profile.errorLinkFailed'
      );
      expect(notifyMock.info).not.toHaveBeenCalled();
    });
  });

  describe('oauth_linked query parameter', () => {
    it('announces a known provider by its translated label', () => {
      activatedRouteMock.snapshot.queryParamMap.set('oauth_linked', 'google');
      fixture.detectChanges();

      expect(notifyMock.success).toHaveBeenCalledWith(
        'auth.profile.oauthConnected',
        { provider: 'Google' }
      );
    });

    it('stays silent for a forged provider value', () => {
      activatedRouteMock.snapshot.queryParamMap.set(
        'oauth_linked',
        'constructor'
      );
      fixture.detectChanges();

      expect(notifyMock.success).not.toHaveBeenCalled();
    });
  });

  describe('ngOnInit / loadProfile', () => {
    it('should load profile and set model on init', () => {
      fixture.detectChanges();

      expect(authServiceMock.getProfile).toHaveBeenCalled();
      expect(component['user']()).toEqual(mockUser);
      expect(component['loading']()).toBe(false);
      expect(component.profileModel()).toEqual({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
    });

    it('should reset form dirty state after loading', () => {
      fixture.detectChanges();
      expect(component.profileForm().dirty()).toBe(false);
    });

    it('reports the refusal of a profile load with its own text', () => {
      const httpError = new HttpErrorResponse({
        error: { errorKey: ErrorKeys.USERS.NOT_FOUND, message: 'Not found' },
        status: 404
      });

      authServiceMock.getProfile.mockReturnValue(throwError(() => httpError));

      fixture.detectChanges();

      expect(component['loading']()).toBe(false);
      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'auth.profile.errorLoadFailed'
      );
    });

    it('reports a resumed email change that failed beside a failed load', async () => {
      const refusal = new HttpErrorResponse({ status: 409 });

      storePendingReauth({
        operation: STEP_UP_OPERATION.EMAIL_CHANGE,
        email: 'new@example.com'
      });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
      authServiceMock.getProfile.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      authServiceMock.initiateEmailChange.mockReturnValue(
        throwError(() => refusal)
      );

      fixture.detectChanges();
      await fixture.whenStable();

      expect(notifyMock.error).toHaveBeenCalledWith(
        refusal,
        'auth.profile.errorEmailChangeFailed'
      );
    });

    it('shows the failure with a retry that loads the profile', () => {
      const page = fixture.nativeElement as HTMLElement;

      authServiceMock.getProfile.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();

      expect(page.textContent).toContain('Could not load the data');

      page.querySelector<HTMLButtonElement>('.empty-retry')?.click();
      fixture.detectChanges();

      expect(page.querySelector('.profile-name')?.textContent).toBe(
        'Test User'
      );
    });

    it('tells linked accounts that did not load from none linked', () => {
      authServiceMock.getOAuthAccounts.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();
      expect(component['oauthAccountsFailed']()).toBe(true);

      component.loadOAuthAccounts();
      expect(component['oauthAccountsFailed']()).toBe(false);
    });
  });

  describe('initials', () => {
    it.each([
      ['Madonna', 'M'],
      ['jane doe', 'JD'],
      ['María José García', 'MJ']
    ])('takes the first two words of %j', (name, initials) => {
      component['user'].set({ ...mockUser, name });
      expect(component.initials()).toBe(initials);
    });
  });

  describe('form validation', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it.each(['', '   '])('should refuse the name %j', async (name) => {
      component.profileModel.set({
        email: 'test@example.com',
        name,
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      const errors = component.profileForm.name().errors();

      expect(errors.map((e) => [e.kind, e.message])).toContainEqual([
        'required',
        'auth.profile.nameRequired'
      ]);
    });

    it('should validate password minLength when provided', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: 'short',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      const errors = component.profileForm.password().errors();

      expect(errors.some((e) => e.kind === 'minLength')).toBe(true);
    });

    it('accepts a password made only of lower-case letters', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: 'passwordonly',
        confirmPassword: 'passwordonly',
        code: ''
      });
      await fixture.whenStable();

      expect(component.profileForm.password().errors()).toEqual([]);
      expect(component.profileForm.password().valid()).toBe(true);
    });

    it('rejects a password longer than the server ceiling', async () => {
      const tooLong = `Aa1${'x'.repeat(126)}`;

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: tooLong,
        confirmPassword: tooLong,
        code: ''
      });
      await fixture.whenStable();

      const errors = component.profileForm.password().errors();

      expect(errors.some((e) => e.kind === 'maxLength')).toBe(true);
      expect(errors.find((e) => e.kind === 'maxLength')?.message).toBe(
        'auth.profile.passwordMaxLength'
      );
    });

    it('should allow empty password (optional)', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      expect(component.profileForm().valid()).toBe(true);
    });

    it('should have passwordMismatch when passwords differ', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: 'NewPassword123',
        confirmPassword: 'Different123',
        code: ''
      });
      await fixture.whenStable();
      const errors = component.profileForm.confirmPassword().errors();

      expect(errors.some((e) => e.kind === 'passwordMismatch')).toBe(true);
    });

    it('should be valid when passwords match and current password is provided', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: 'NewPassword123',
        confirmPassword: 'NewPassword123',
        code: ''
      });
      await fixture.whenStable();
      expect(component.profileForm().valid()).toBe(true);
    });

    it('should require currentPassword when new password is entered', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: '',
        password: 'NewPassword123',
        confirmPassword: 'NewPassword123',
        code: ''
      });
      await fixture.whenStable();
      const errors = component.profileForm.currentPassword().errors();

      expect(errors.map((e) => e.message)).toEqual([
        'auth.profile.currentPasswordRequired'
      ]);
      expect(component.profileForm().valid()).toBe(false);

      component.profileModel.update((m) => ({ ...m, currentPassword: '   ' }));
      await fixture.whenStable();

      expect(
        component.profileForm
          .currentPassword()
          .errors()
          .map((e) => e.message)
      ).toEqual(['auth.profile.currentPasswordRequired']);
    });

    it('should NOT require currentPassword when password is blank', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();

      expect(component.profileForm.currentPassword().errors()).toEqual([]);

      component.profileModel.update((m) => ({ ...m, currentPassword: '   ' }));
      await fixture.whenStable();

      expect(component.profileForm.currentPassword().errors()).toEqual([]);
    });
  });

  describe('a first password on an account created through a provider', () => {
    const oauthOnlyUser = { ...mockUser, hasPassword: false };

    function typePassword(): void {
      component.profileModel.set({
        email: mockUser.email,
        name: mockUser.name,
        currentPassword: '',
        password: 'Sunrise-Kettle-19',
        confirmPassword: 'Sunrise-Kettle-19',
        code: ''
      });
    }

    beforeEach(() => {
      authServiceMock.getProfile.mockReturnValue(of(oauthOnlyUser));
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
    });

    it('starts a provider round trip bound to the password instead of saving', async () => {
      fixture.detectChanges();
      typePassword();
      await fixture.whenStable();

      component.onSubmit();

      expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
        STEP_UP_OPERATION.PASSWORD_SET
      );
      expect(authServiceMock.startOAuth).toHaveBeenCalledWith('google');
      // The password must never reach the server without the proof.
      expect(authServiceMock.updateProfile).not.toHaveBeenCalledWith(
        expect.objectContaining({ password: 'Sunrise-Kettle-19' })
      );
      // The page leaves for the provider, so the form takes no second submit.
      await fixture.whenStable();
      expect(component.profileForm().submitting()).toBe(true);
    });

    it('never puts the password in session storage', async () => {
      fixture.detectChanges();
      typePassword();
      await fixture.whenStable();

      component.onSubmit();

      const stored = sessionStorage.getItem('pending_reauth');

      expect(stored).not.toBeNull();
      expect(stored).not.toContain('Sunrise-Kettle-19');
    });

    it('asks for the password again on the load that follows the round trip', async () => {
      storePendingReauth({ operation: STEP_UP_OPERATION.PASSWORD_SET });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(notifyMock.info).toHaveBeenCalledWith(
        'auth.profile.reauthDonePassword'
      );
      expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
    });

    it('sends the password once the round trip is done', async () => {
      storePendingReauth({ operation: STEP_UP_OPERATION.PASSWORD_SET });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
      authServiceMock.updateProfile.mockReturnValue(of(oauthOnlyUser));

      fixture.detectChanges();
      typePassword();
      await fixture.whenStable();

      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ password: 'Sunrise-Kettle-19' })
      );
    });

    it('does not accept a round trip that was taken for the email change', async () => {
      // That proof is bound to `email_change`, so a password submit behind it
      // would be refused by the server. The form must start its own trip.
      storePendingReauth({
        operation: STEP_UP_OPERATION.EMAIL_CHANGE,
        email: 'new@example.com'
      });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
      authServiceMock.initiateEmailChange.mockReturnValue(
        of({ message: 'ok' })
      );

      fixture.detectChanges();
      typePassword();
      await fixture.whenStable();

      component.onSubmit();

      expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
        STEP_UP_OPERATION.PASSWORD_SET
      );
      expect(authServiceMock.updateProfile).not.toHaveBeenCalledWith(
        expect.objectContaining({ password: 'Sunrise-Kettle-19' })
      );
    });
  });

  // A code is a step-up factor on every route, so an account with no password
  // and an authenticator needs no provider round trip.
  describe('an account with no password and an authenticator', () => {
    const codeUser = { ...mockUser, hasPassword: false, mfaEnabled: true };

    function edit(changes: { email?: string; password?: string }): void {
      component.profileModel.set({
        email: changes.email ?? mockUser.email,
        name: mockUser.name,
        currentPassword: '',
        password: changes.password ?? '',
        confirmPassword: changes.password ?? '',
        code: ''
      });
    }

    beforeEach(() => {
      authServiceMock.getProfile.mockReturnValue(of(codeUser));
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
      authServiceMock.initiateEmailChange.mockReturnValue(
        of({ message: 'ok' })
      );
      authServiceMock.updateProfile.mockReturnValue(of(codeUser));
    });

    it('asks for a code, not a password, for an email change', async () => {
      fixture.detectChanges();
      edit({ email: 'new@example.com' });
      await fixture.whenStable();

      expect(component['requiresCode']()).toBe(true);
      expect(component['requiresCurrentPassword']()).toBe(false);
      expect(component['reauthNoticeKey']()).toBeNull();
      expect(
        component.profileForm
          .code()
          .errors()
          .map((e) => e.message)
      ).toEqual(['auth.profile.codeRequired']);
    });

    it('sends the code with the email change and starts no round trip', async () => {
      fixture.detectChanges();
      edit({ email: 'new@example.com' });
      component.profileModel.update((m) => ({ ...m, code: ' 123456 ' }));
      await fixture.whenStable();

      component.onSubmit();

      expect(authServiceMock.initiateEmailChange).toHaveBeenCalledWith(
        'new@example.com',
        { code: '123456' }
      );
      expect(authServiceMock.initOAuthReauth).not.toHaveBeenCalled();
    });

    it('sends the code with a first password and starts no round trip', async () => {
      fixture.detectChanges();
      edit({ password: 'Sunrise-Kettle-19' });
      component.profileModel.update((m) => ({ ...m, code: '123456' }));
      await fixture.whenStable();

      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          password: 'Sunrise-Kettle-19',
          code: '123456'
        })
      );
      expect(authServiceMock.initOAuthReauth).not.toHaveBeenCalled();
    });

    // One code is spent by the first request, so it cannot open the second.
    it('refuses a new password and a new email in one submit', async () => {
      fixture.detectChanges();
      edit({ email: 'new@example.com', password: 'Sunrise-Kettle-19' });
      component.profileModel.update((m) => ({ ...m, code: '123456' }));
      await fixture.whenStable();

      component.onSubmit();

      expect(component['error']()).toBe(
        'Save your new password first, then change your email'
      );
      expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
    });

    it('gives the providers card the code factor', async () => {
      fixture.detectChanges();
      await fixture.whenStable();

      expect(providersCard().stepUpFactor()).toBe('code');
    });
  });

  describe('two-factor enrolment on an account created through a provider', () => {
    const oauthOnlyUser = { ...mockUser, hasPassword: false };

    beforeEach(() => {
      authServiceMock.getProfile.mockReturnValue(of(oauthOnlyUser));
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
    });

    it('starts a round trip bound to the enrolment when the card asks', async () => {
      fixture.detectChanges();
      await fixture.whenStable();

      component['startMfaReauth']();

      expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
        STEP_UP_OPERATION.MFA_SETUP
      );
      expect(readPendingReauth()).toEqual({
        operation: STEP_UP_OPERATION.MFA_SETUP
      });
    });

    it('reports that no provider can confirm the account', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(of([]));
      fixture.detectChanges();
      await fixture.whenStable();

      component['startMfaReauth']();

      expect(authServiceMock.initOAuthReauth).not.toHaveBeenCalled();
      expect(notifyMock.error).toHaveBeenCalledWith(
        'auth.profile.errorReauthNoProvider'
      );
    });

    it('does not claim "no provider" when the accounts did not load', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();
      await fixture.whenStable();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector('nxs-two-factor')
          ?.textContent
      ).toContain('your sign-in service');

      component['startMfaReauth']();

      expect(notifyMock.error).toHaveBeenCalledWith(
        'auth.profile.errorAccountsLoadFailed'
      );
    });

    it('still resumes after a retry of a failed first load', async () => {
      storePendingReauth({ operation: STEP_UP_OPERATION.MFA_SETUP });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
      authServiceMock.getProfile.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();
      await fixture.whenStable();
      expect(authServiceMock.startMfaSetup).not.toHaveBeenCalled();

      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('.empty-retry')
        ?.click();
      fixture.detectChanges();
      await fixture.whenStable();

      expect(authServiceMock.startMfaSetup).toHaveBeenCalledTimes(1);
    });

    it('tells the card to resume on the load that follows the round trip', async () => {
      storePendingReauth({ operation: STEP_UP_OPERATION.MFA_SETUP });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component['resumeMfaSetup']()).toBe(true);
      // The card is the consumer of that signal, and it asks for the secret.
      expect(authServiceMock.startMfaSetup).toHaveBeenCalledWith();
      expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
    });

    it('does not resume on a round trip taken for the email change', async () => {
      storePendingReauth({
        operation: STEP_UP_OPERATION.EMAIL_CHANGE,
        email: 'new@example.com'
      });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
      authServiceMock.initiateEmailChange.mockReturnValue(
        of({ message: 'ok' })
      );

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component['resumeMfaSetup']()).toBe(false);
      expect(authServiceMock.startMfaSetup).not.toHaveBeenCalled();
    });
  });

  describe('signed-in devices on an account created through a provider', () => {
    const oauthOnlyUser = { ...mockUser, hasPassword: false };

    beforeEach(() => {
      authServiceMock.getProfile.mockReturnValue(of(oauthOnlyUser));
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
    });

    it('starts a round trip bound to the session change the card asks for', async () => {
      fixture.detectChanges();
      await fixture.whenStable();

      component['startSessionsReauth']({ scope: 'others' });

      expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
        STEP_UP_OPERATION.SESSION_REVOKE
      );
      expect(readPendingReauth()).toEqual({
        operation: STEP_UP_OPERATION.SESSION_REVOKE,
        target: { scope: 'others' }
      });
    });

    it('sends the stored change on the load that follows the round trip', async () => {
      storePendingReauth({
        operation: STEP_UP_OPERATION.SESSION_REVOKE,
        target: { scope: 'one', sessionId: 'other-id' }
      });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(authServiceMock.revokeSession).toHaveBeenCalledTimes(1);
      expect(authServiceMock.revokeSession).toHaveBeenCalledWith(
        'other-id',
        {}
      );
      expect(sessionStorage.getItem('pending_reauth')).toBeNull();
    });

    it('ignores a stored value of the wrong shape', async () => {
      storePendingReauth({
        operation: STEP_UP_OPERATION.SESSION_REVOKE,
        target: { scope: 'one' }
      });
      activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component['resumeSessionRevoke']()).toBeNull();
      expect(authServiceMock.revokeSession).not.toHaveBeenCalled();
    });
  });

  describe('the offer to sign out other devices', () => {
    it('opens after the two-factor card reports a change', async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component['offerSignOutOthers']()).toBe(false);

      component['onTwoFactorChanged']();

      expect(component['offerSignOutOthers']()).toBe(true);
    });

    it('drops a spent residence signal before the cards are built again', async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      component['resumeResidenceChange'].set('DE');

      component['onTwoFactorChanged']();

      expect(component['resumeResidenceChange']()).toBeNull();
    });

    it('opens after a provider link lands', async () => {
      activatedRouteMock.snapshot.queryParamMap.set('oauth_linked', 'google');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component['offerSignOutOthers']()).toBe(true);
    });

    it('stays closed for a forged provider value', async () => {
      activatedRouteMock.snapshot.queryParamMap.set('oauth_linked', 'evil');

      fixture.detectChanges();
      await fixture.whenStable();

      expect(component['offerSignOutOthers']()).toBe(false);
    });
  });

  describe('disconnecting the providers with a new password', () => {
    const linked = [
      { provider: 'google', createdAt: '2026-10-01T10:00:00.000Z' },
      { provider: 'vk', createdAt: '2026-10-20T10:00:00.000Z' }
    ];

    async function typeNewPassword(): Promise<void> {
      component.profileModel.set({
        email: 'test@example.com',
        name: 'Test User',
        currentPassword: 'CurrentPass1',
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1',
        code: ''
      });
      await fixture.whenStable();
      fixture.detectChanges();
    }

    function checkbox(): HTMLInputElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        '.provider-removal input[type="checkbox"]'
      );
    }

    beforeEach(() => {
      authServiceMock.getOAuthAccounts.mockReturnValue(of(linked));
      authServiceMock.updateProfile.mockReturnValue(of(mockUser));
      vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    });

    it('offers it, checked, once a new password is typed', async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      expect(checkbox()).toBeNull();

      await typeNewPassword();

      expect(checkbox()?.checked).toBe(true);
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '.provider-removal'
        )?.textContent
      ).toContain('Google, VK');
    });

    it('sends the choice with the new password', async () => {
      fixture.detectChanges();
      await typeNewPassword();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({
          password: 'NewPassword1',
          removeLinkedProviders: true
        })
      );
    });

    it('keeps the providers when the owner clears the box', async () => {
      fixture.detectChanges();
      await typeNewPassword();
      checkbox()?.click();
      await fixture.whenStable();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ removeLinkedProviders: false })
      );
    });

    it('offers it without the names when the accounts did not load', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();
      await typeNewPassword();

      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '.provider-removal'
        )?.textContent
      ).toContain('Also disconnect the connected accounts');

      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ removeLinkedProviders: true })
      );
    });

    it('does not offer it on an account with no linked provider', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(of([]));
      fixture.detectChanges();
      await typeNewPassword();
      component.onSubmit();

      expect(checkbox()).toBeNull();
      expect(authServiceMock.updateProfile).toHaveBeenCalledWith(
        expect.not.objectContaining({
          removeLinkedProviders: expect.anything()
        })
      );
    });

    // The provider is how an account with no password gets in, so its first
    // password must not take that away.
    it('does not offer it for a first password', async () => {
      authServiceMock.getProfile.mockReturnValue(
        of({ ...mockUser, hasPassword: false })
      );
      fixture.detectChanges();
      await typeNewPassword();

      expect(checkbox()).toBeNull();
    });
  });

  describe('onSubmit', () => {
    beforeEach(() => {
      fixture.detectChanges(); // Triggers ngOnInit → loadProfile
    });

    it('should not submit when form is invalid', async () => {
      component.profileModel.set({
        email: 'test@example.com',
        name: '',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();
      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
    });

    it('should not submit when user is null', () => {
      component['user'].set(null);
      component.onSubmit();
      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
    });

    it('should submit without password when password is empty', async () => {
      const updatedUser = { ...mockUser, name: 'Updated' };

      authServiceMock.updateProfile.mockReturnValue(of(updatedUser));

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith({
        name: 'Updated User'
      });
    });

    it('sends one update when the form is submitted again while it saves', async () => {
      authServiceMock.updateProfile.mockReturnValue(new Subject<never>());

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledTimes(1);
    });

    it('should include password and currentPassword when password is provided', async () => {
      const updatedUser = { ...mockUser, name: 'Updated' };

      authServiceMock.updateProfile.mockReturnValue(of(updatedUser));

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: 'CurrentPass1',
        password: 'NewPassword123',
        confirmPassword: 'NewPassword123',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith({
        name: 'Updated User',
        password: 'NewPassword123',
        currentPassword: 'CurrentPass1'
      });
    });

    it('should show snackbar and update user on success', async () => {
      const updatedUser = { ...mockUser, name: 'Updated' };

      authServiceMock.updateProfile.mockReturnValue(of(updatedUser));

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(notifyMock.success).toHaveBeenCalledWith(
        'auth.profile.successUpdated'
      );
      expect(component['user']()).toEqual(updatedUser);
      await fixture.whenStable();
      expect(component.profileForm().submitting()).toBe(false);
    });

    it('clears the password fields after a save without a password', async () => {
      const updatedUser = { ...mockUser, name: 'Updated' };

      authServiceMock.updateProfile.mockReturnValue(of(updatedUser));

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: 'typed-but-unused',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(component.profileModel().currentPassword).toBe('');
      expect(authServiceMock.clearSession).not.toHaveBeenCalled();
    });

    describe('after a password change', () => {
      async function submitPasswordChange(): Promise<void> {
        component.profileModel.set({
          email: 'test@example.com',
          name: 'Test User',
          currentPassword: 'CurrentPass1',
          password: 'NewPassword1',
          confirmPassword: 'NewPassword1',
          code: ''
        });
        await fixture.whenStable();
        component.onSubmit();
      }

      it('ends the local session and opens the login page with a marker', async () => {
        authServiceMock.updateProfile.mockReturnValue(of(mockUser));
        const navigate = vi
          .spyOn(TestBed.inject(Router), 'navigate')
          .mockResolvedValue(true);

        await submitPasswordChange();

        expect(authServiceMock.cancelRefresh).toHaveBeenCalledOnce();
        expect(authServiceMock.clearSession).toHaveBeenCalledOnce();
        expect(navigate).toHaveBeenCalledWith(['/login'], {
          queryParams: { password_changed: '1' },
          replaceUrl: true
        });
        // The snackbar would vanish with the page; the login page says it.
        expect(notifyMock.success).not.toHaveBeenCalled();
        expect(component.profileForm().submitting()).toBe(false);
      });

      it('keeps the session when the server refuses the change', async () => {
        authServiceMock.updateProfile.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: { message: 'Wrong password' },
                status: 400
              })
          )
        );
        const navigate = vi.spyOn(TestBed.inject(Router), 'navigate');

        await submitPasswordChange();

        expect(authServiceMock.clearSession).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
      });

      it.each([
        [ErrorKeys.USERS.EMAIL_EXISTS, 'email'],
        [ErrorKeys.AUTH.SAME_EMAIL, 'email'],
        [ErrorKeys.AUTH.PASSWORD_TOO_COMMON, 'password'],
        [ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD, 'currentPassword']
      ] as const)('shows %s on the %s field', async (errorKey, field) => {
        authServiceMock.updateProfile.mockReturnValue(
          throwError(
            () => new HttpErrorResponse({ error: { errorKey }, status: 409 })
          )
        );

        await submitPasswordChange();
        await fixture.whenStable();

        expect(component.profileForm[field]().errors()).toEqual([
          expect.objectContaining({ kind: 'server', message: errorKey })
        ]);
        expect(component['error']()).toBeNull();
      });

      it('lets a refused password go again after a change of the name', async () => {
        authServiceMock.updateProfile.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: { errorKey: ErrorKeys.AUTH.PASSWORD_TOO_COMMON },
                status: 400
              })
          )
        );

        await submitPasswordChange();
        await fixture.whenStable();
        expect(component.profileForm().invalid()).toBe(true);

        component.profileModel.update((m) => ({ ...m, name: 'Other Name' }));

        expect(component.profileForm().invalid()).toBe(false);
      });

      it('lets the name go after a refused current password leaves the page', async () => {
        authServiceMock.updateProfile.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD },
                status: 403
              })
          )
        );

        await submitPasswordChange();
        await fixture.whenStable();
        expect(component.profileForm().invalid()).toBe(true);

        component.profileModel.update((m) => ({
          ...m,
          password: '',
          confirmPassword: ''
        }));

        expect(component.profileForm().invalid()).toBe(false);
      });

      it('reports a refused password that changed during the request', async () => {
        const answer = new Subject<never>();

        authServiceMock.updateProfile.mockReturnValue(answer);
        await submitPasswordChange();

        component.profileModel.update((m) => ({
          ...m,
          currentPassword: 'OtherPass1'
        }));
        answer.error(
          new HttpErrorResponse({
            error: { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD },
            status: 403
          })
        );
        await fixture.whenStable();

        expect(component['error']()).toBe('Current password is incorrect');
        expect(component.profileForm().invalid()).toBe(false);
      });
    });

    it('shows a wrong code on its field', async () => {
      component['user'].set({
        ...mockUser,
        hasPassword: false,
        mfaEnabled: true
      });
      authServiceMock.initiateEmailChange.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: { errorKey: ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE },
              status: 403
            })
        )
      );
      component.profileModel.set({
        email: 'new@example.com',
        name: 'Test User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: '000000'
      });
      await fixture.whenStable();
      void submit(component.profileForm);
      await fixture.whenStable();

      expect(component.profileForm.code().errors()).toEqual([
        expect.objectContaining({
          message: ErrorKeys.AUTH.MFA_STEP_UP_INVALID_CODE
        })
      ]);
      expect(component['error']()).toBeNull();
    });

    it('should set error on update failure', async () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Update failed' },
        status: 400
      });

      authServiceMock.updateProfile.mockReturnValue(
        throwError(() => httpError)
      );

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(component['error']()).toBe(
        'Failed to update profile. Please try again.'
      );
      await fixture.whenStable();
      expect(component.profileForm().submitting()).toBe(false);
    });

    it('should show fallback error on update failure without message', async () => {
      const httpError = new HttpErrorResponse({
        error: null,
        status: 500
      });

      authServiceMock.updateProfile.mockReturnValue(
        throwError(() => httpError)
      );

      component.profileModel.set({
        email: 'test@example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(component['error']()).toBe(
        'Failed to update profile. Please try again.'
      );
    });
  });

  describe('the providers card', () => {
    it('receives the accounts the page loaded', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'vk', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
      fixture.detectChanges();
      await fixture.whenStable();

      expect(providersCard().accounts()).toEqual([
        { provider: 'vk', createdAt: '2025-01-01T00:00:00.000Z' }
      ]);
    });

    // The card is a cell of the profile grid, so a host box would hold an
    // empty cell there when no provider qualifies.
    it('leaves no grid cell behind when no provider qualifies', async () => {
      fixture.detectChanges();
      await fixture.whenStable();

      const host = fixture.nativeElement.querySelector('nxs-linked-providers');

      expect(host.querySelector('mat-card')).toBeNull();
      expect(getComputedStyle(host).display).toBe('contents');
    });
  });

  describe('email comparison ignores the stored address casing', () => {
    beforeEach(() => {
      authServiceMock.getProfile.mockReturnValue(
        of({ ...mockUser, email: 'User@Example.com' })
      );
      fixture.detectChanges();
    });

    it('does not ask for the current password when nothing was edited', async () => {
      await fixture.whenStable();
      fixture.detectChanges();

      expect(component['requiresCurrentPassword']()).toBe(false);
      expect(
        fixture.nativeElement.querySelector(
          'input[autocomplete="current-password"]'
        )
      ).toBeNull();
    });

    it('saves personal fields directly instead of starting an email change', async () => {
      authServiceMock.updateProfile.mockReturnValue(
        of({ ...mockUser, email: 'User@Example.com', name: 'Updated' })
      );

      component.profileModel.set({
        email: 'User@Example.com',
        name: 'Updated User',
        currentPassword: '',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith({
        name: 'Updated User'
      });
    });
  });

  // A linked provider signs the account in and no recovery path removes it, so
  // a stolen session must not be able to plant one.
  describe('linking a provider', () => {
    describe('on an account created through a provider', () => {
      const oauthOnlyUser = { ...mockUser, hasPassword: false };

      beforeEach(() => {
        authServiceMock.getProfile.mockReturnValue(of(oauthOnlyUser));
        authServiceMock.getOAuthAccounts.mockReturnValue(
          of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
        );
      });

      it('takes a round trip bound to the link when the card asks', async () => {
        fixture.detectChanges();
        await fixture.whenStable();

        providersCard().connectProvider('facebook');

        expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
          STEP_UP_OPERATION.OAUTH_LINK
        );
        expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
        expect(readPendingReauth()).toEqual({
          operation: STEP_UP_OPERATION.OAUTH_LINK,
          provider: 'facebook'
        });
        // The trip leaves the app, so the card stays disabled until it does.
        fixture.detectChanges();
        expect(providersCard().busy()).toBe(true);
      });

      it('enables the card again when the round trip cannot start', async () => {
        const httpError = new HttpErrorResponse({ status: 500 });

        authServiceMock.initOAuthReauth.mockReturnValue(
          throwError(() => httpError)
        );
        fixture.detectChanges();
        await fixture.whenStable();

        providersCard().connectProvider('facebook');
        fixture.detectChanges();

        expect(component['providersBusy']()).toBe(false);
        expect(providersCard().busy()).toBe(false);
        expect(notifyMock.error).toHaveBeenCalledWith(
          httpError,
          'auth.profile.errorReauthFailed'
        );
      });

      it('links on the load that follows the round trip', async () => {
        storePendingReauth({
          operation: STEP_UP_OPERATION.OAUTH_LINK,
          provider: 'facebook'
        });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.initOAuthLink).toHaveBeenCalledWith(undefined);
        expect(sessionStorage.getItem('pending_reauth')).toBeNull();
      });

      it('does not link on a round trip taken for the enrolment', async () => {
        storePendingReauth({ operation: STEP_UP_OPERATION.MFA_SETUP });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
      });

      it('ignores a stored link to a provider it does not know', async () => {
        storePendingReauth({
          operation: STEP_UP_OPERATION.OAUTH_LINK,
          provider: 'unknown-provider'
        });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
        expect(sessionStorage.getItem('pending_reauth')).toBeNull();
      });

      it('ignores a stored operation that this page does not resume', async () => {
        storePendingReauth({ operation: STEP_UP_OPERATION.MFA_DISABLE });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
        expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
        expect(component['resumeMfaSetup']()).toBe(false);
        expect(component['resumeSessionRevoke']()).toBeNull();
        expect(component['resumeProviderChange']()).toBeNull();
        expect(sessionStorage.getItem('pending_reauth')).toBeNull();
      });
    });
  });

  // The row an unlink deletes is a sign-in credential, so removing one costs
  // the same factor that adding one costs.
  describe('unlinking a provider', () => {
    it('drops the provider and offers to sign out other devices', async () => {
      authServiceMock.getOAuthAccounts.mockReturnValue(
        of([{ provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' }])
      );
      authServiceMock.unlinkOAuthAccount.mockReturnValue(
        of({ message: 'Unlinked' })
      );
      fixture.detectChanges();
      await fixture.whenStable();

      providersCard().disconnectProvider('google');
      providersCard().passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      providersCard()['confirmStepUp']();

      expect(component['oauthAccounts']()).toEqual([]);
      expect(component['offerSignOutOthers']()).toBe(true);
    });

    describe('on an account created through a provider', () => {
      const oauthOnlyUser = { ...mockUser, hasPassword: false };

      beforeEach(() => {
        authServiceMock.getProfile.mockReturnValue(of(oauthOnlyUser));
        authServiceMock.getOAuthAccounts.mockReturnValue(
          of([
            { provider: 'google', createdAt: '2025-01-01T00:00:00.000Z' },
            { provider: 'facebook', createdAt: '2025-01-01T00:00:00.000Z' }
          ])
        );
      });

      it('takes a round trip bound to the unlink when the card asks', async () => {
        fixture.detectChanges();
        await fixture.whenStable();

        providersCard().disconnectProvider('facebook');

        expect(authServiceMock.initOAuthReauth).toHaveBeenCalledWith(
          STEP_UP_OPERATION.OAUTH_UNLINK
        );
        expect(authServiceMock.unlinkOAuthAccount).not.toHaveBeenCalled();
        expect(readPendingReauth()).toEqual({
          operation: STEP_UP_OPERATION.OAUTH_UNLINK,
          provider: 'facebook'
        });
      });

      it('unlinks on the load that follows the round trip', async () => {
        authServiceMock.unlinkOAuthAccount.mockReturnValue(
          of({ message: 'Unlinked' })
        );
        storePendingReauth({
          operation: STEP_UP_OPERATION.OAUTH_UNLINK,
          provider: 'facebook'
        });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledWith(
          'facebook',
          undefined
        );
        expect(sessionStorage.getItem('pending_reauth')).toBeNull();
      });

      // A reload builds a new card, which must not spend the proof twice.
      it('does not unlink again when the profile reloads', async () => {
        authServiceMock.unlinkOAuthAccount.mockReturnValue(
          of({ message: 'Unlinked' })
        );
        storePendingReauth({
          operation: STEP_UP_OPERATION.OAUTH_UNLINK,
          provider: 'facebook'
        });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');
        fixture.detectChanges();
        await fixture.whenStable();
        expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledTimes(1);

        // The reload answers later, so the spinner replaces the card first.
        const reload = new Subject<UserResponse>();

        authServiceMock.getProfile.mockReturnValue(reload);
        component['onTwoFactorChanged']();
        fixture.detectChanges();
        reload.next(oauthOnlyUser);
        reload.complete();
        fixture.detectChanges();
        await fixture.whenStable();

        expect(providersCard()).toBeTruthy();
        expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledTimes(1);
      });

      it('does not unlink on a round trip taken for the link', async () => {
        storePendingReauth({
          operation: STEP_UP_OPERATION.OAUTH_LINK,
          provider: 'facebook'
        });
        activatedRouteMock.snapshot.queryParamMap.set('reauth', 'ok');

        fixture.detectChanges();
        await fixture.whenStable();

        expect(authServiceMock.unlinkOAuthAccount).not.toHaveBeenCalled();
      });
    });
  });

  describe('submitting an email change alongside other edits', () => {
    const renamedUser: UserResponse = {
      ...mockUser,
      name: 'Renamed Person'
    };

    beforeEach(() => {
      authServiceMock.initiateEmailChange.mockReturnValue(
        of({ message: 'Confirmation link sent' })
      );
      authServiceMock.updateProfile.mockReturnValue(of(renamedUser));
      fixture.detectChanges();
    });

    function saveButton(): HTMLButtonElement {
      return fixture.nativeElement.querySelector(
        'form button[type="submit"]'
      ) as HTMLButtonElement;
    }

    /** Real typing, so the field is marked dirty the way a user marks it. */
    async function typeInto(selector: string, value: string): Promise<void> {
      const input = fixture.nativeElement.querySelector(
        selector
      ) as HTMLInputElement;

      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('tells the login page that a link was sent when the password changed too', async () => {
      const navigate = vi
        .spyOn(TestBed.inject(Router), 'navigate')
        .mockResolvedValue(true);

      component.profileModel.set({
        email: 'new@example.com',
        name: 'Test User',
        currentPassword: 'Password1',
        password: 'NewPassword1',
        confirmPassword: 'NewPassword1',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      expect(authServiceMock.initiateEmailChange).toHaveBeenCalled();
      expect(authServiceMock.clearSession).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledWith(['/login'], {
        queryParams: { password_changed: 'email-pending' },
        replaceUrl: true
      });
    });

    it('persists the name typed alongside the new email', async () => {
      component.profileModel.set({
        email: 'new@example.com',
        name: 'Renamed Person',
        currentPassword: 'Password1',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      expect(authServiceMock.initiateEmailChange).toHaveBeenCalledWith(
        'new@example.com',
        { currentPassword: 'Password1' }
      );
      expect(authServiceMock.updateProfile).toHaveBeenCalledWith({
        name: 'Renamed Person'
      });
      expect(notifyMock.success).toHaveBeenCalledWith(
        'auth.profile.emailChangeInitiatedWithProfile'
      );
    });

    it('leaves the persisted name on screen and the email unchanged', async () => {
      component.profileModel.set({
        email: 'new@example.com',
        name: 'Renamed Person',
        currentPassword: 'Password1',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      // Nothing may be left on screen that only looks saved: the fields must
      // match the record the server returned.
      expect(component['user']()?.name).toBe('Renamed Person');
      expect(component.profileModel().name).toBe(component['user']()?.name);
      // The address only changes once the link in the new inbox is clicked.
      expect(component.profileModel().email).toBe('test@example.com');
    });

    it('sends the password change too, and initiates the email first', async () => {
      component.profileModel.set({
        email: 'new@example.com',
        name: 'Test User',
        currentPassword: 'Password1',
        password: 'NewPassword123',
        confirmPassword: 'NewPassword123',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      expect(authServiceMock.updateProfile).toHaveBeenCalledWith({
        name: 'Test User',
        password: 'NewPassword123',
        currentPassword: 'Password1'
      });
      // The update rehashes the current password and revokes the session, so an
      // initiate that ran after it would be rejected.
      expect(
        authServiceMock.initiateEmailChange.mock.invocationCallOrder[0]
      ).toBeLessThan(authServiceMock.updateProfile.mock.invocationCallOrder[0]);
    });

    it('sends no profile update when only the email changed', async () => {
      component.profileModel.set({
        email: 'new@example.com',
        name: 'Test User',
        currentPassword: 'Password1',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
      expect(notifyMock.success).toHaveBeenCalledWith(
        'auth.profile.emailChangeInitiated'
      );
    });

    it('does not touch the profile when the email initiation fails', async () => {
      authServiceMock.initiateEmailChange.mockReturnValue(
        throwError(() => new HttpErrorResponse({ error: null, status: 400 }))
      );

      component.profileModel.set({
        email: 'new@example.com',
        name: 'Renamed Person',
        currentPassword: 'WrongPassword',
        password: '',
        confirmPassword: '',
        code: ''
      });
      await fixture.whenStable();

      component.onSubmit();
      await fixture.whenStable();

      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
      expect(component['error']()).toBe(
        'Failed to initiate email change. Please try again.'
      );
    });

    it('sends nothing and keeps Save available when the dialog is cancelled', async () => {
      adaptiveDialogMock.openConfirm.mockReturnValue(of(false));

      await typeInto('input[autocomplete="name"]', 'Renamed');
      await typeInto('input[autocomplete="email"]', 'new@example.com');
      await typeInto('input[autocomplete="current-password"]', 'Password1');

      component.onSubmit();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(authServiceMock.initiateEmailChange).not.toHaveBeenCalled();
      expect(authServiceMock.updateProfile).not.toHaveBeenCalled();
      expect(component.profileForm().dirty()).toBe(true);
      expect(saveButton().disabled).toBe(false);
    });
  });
});
