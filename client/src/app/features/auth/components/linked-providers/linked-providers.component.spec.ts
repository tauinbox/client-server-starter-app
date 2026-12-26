import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { HttpErrorResponse } from '@angular/common/http';
import { NEVER, of, throwError } from 'rxjs';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import type { EvaluatedFeatureFlagsResponse } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { NotifyService } from '@core/services/notify.service';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { FeatureFlagService } from '@features/feature-flags/services/feature-flag.service';
import { AuthService } from '../../services/auth.service';
import {
  LinkedProvidersComponent,
  type ProviderChange
} from './linked-providers.component';

const GOOGLE_ACCOUNT = {
  provider: 'google',
  createdAt: '2025-01-01T00:00:00.000Z'
};

describe('LinkedProvidersComponent', () => {
  let component: LinkedProvidersComponent;
  let fixture: ComponentFixture<LinkedProvidersComponent>;
  let authServiceMock: {
    initOAuthLink: ReturnType<typeof vi.fn>;
    unlinkOAuthAccount: ReturnType<typeof vi.fn>;
    startOAuth: ReturnType<typeof vi.fn>;
  };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  let featureFlagServiceMock: { getEvaluatedFlags: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    authServiceMock = {
      initOAuthLink: vi.fn().mockReturnValue(of({ message: 'Link initiated' })),
      unlinkOAuthAccount: vi.fn().mockReturnValue(of({ message: 'Unlinked' })),
      startOAuth: vi.fn()
    };
    notifyMock = { success: vi.fn(), error: vi.fn() };
    featureFlagServiceMock = {
      getEvaluatedFlags: vi
        .fn()
        .mockReturnValue(
          of<EvaluatedFeatureFlagsResponse>({ flags: {}, evaluatedAt: '' })
        )
    };

    await TestBed.configureTestingModule({
      imports: [LinkedProvidersComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: AuthService, useValue: authServiceMock },
        { provide: NotifyService, useValue: notifyMock },
        { provide: FeatureFlagService, useValue: featureFlagServiceMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(LinkedProvidersComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('accounts', [GOOGLE_ACCOUNT]);
    fixture.detectChanges();
  });

  async function loadFlags(flags: Record<string, boolean>): Promise<void> {
    featureFlagServiceMock.getEvaluatedFlags.mockReturnValue(
      of<EvaluatedFeatureFlagsResponse>({ flags, evaluatedAt: '' })
    );
    await TestBed.inject(FeatureFlagsStore).load();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  function providerRowCount(): number {
    return fixture.nativeElement.querySelectorAll('.oauth-provider-row').length;
  }

  function emitted(): ProviderChange[] {
    const changes: ProviderChange[] = [];

    component.reauthRequested.subscribe((change) => changes.push(change));

    return changes;
  }

  describe('visibility', () => {
    it('renders no card when no provider is configured and none are linked', async () => {
      fixture.componentRef.setInput('accounts', []);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(fixture.nativeElement.querySelector('mat-card')).toBeNull();
      expect(component['visibleProviders']()).toEqual([]);
    });

    it.each([true, false])(
      'offers a retry and no "Connect" when the accounts did not load (provider on: %s)',
      async (enabled) => {
        const retry = vi.fn();

        component.retry.subscribe(retry);
        fixture.componentRef.setInput('accounts', []);
        fixture.componentRef.setInput('accountsFailed', true);
        await loadFlags({ 'oauth-google': enabled });

        expect(providerRowCount()).toBe(0);

        fixture.nativeElement.querySelector('.empty-retry').click();

        expect(retry).toHaveBeenCalledTimes(1);
      }
    );

    it('shows a row per provider when all flags are enabled', async () => {
      await loadFlags({
        'oauth-google': true,
        'oauth-facebook': true,
        'oauth-vk': true
      });
      expect(providerRowCount()).toBe(3);
    });

    it('shows only the configured subset of providers', async () => {
      fixture.componentRef.setInput('accounts', []);
      await loadFlags({ 'oauth-google': true, 'oauth-facebook': true });
      expect(component['visibleProviders']()).toEqual(['google', 'facebook']);
      expect(providerRowCount()).toBe(2);
    });

    it('keeps a linked provider visible even when its flag is off', async () => {
      fixture.componentRef.setInput('accounts', [
        { provider: 'vk', createdAt: '2025-01-01T00:00:00.000Z' }
      ]);
      await loadFlags({ 'oauth-google': true });
      expect(component['visibleProviders']()).toEqual(['google', 'vk']);
      expect(providerRowCount()).toBe(2);
    });

    // The date helps the owner spot a provider that they did not link.
    it('shows when a linked provider was connected, and no date for the others', async () => {
      await loadFlags({ 'oauth-google': true, 'oauth-vk': true });

      const dates = fixture.nativeElement.querySelectorAll(
        '.oauth-provider-since'
      ) as NodeListOf<HTMLElement>;

      expect(dates).toHaveLength(1);
      expect(dates[0].textContent).toContain('2025');
    });
  });

  // A linked provider signs the account in and outlives every session, so a
  // stolen session must not be able to plant one.
  describe('connectProvider', () => {
    it('ignores a provider name it does not know', () => {
      const changes = emitted();

      component.connectProvider('unknown-provider');

      expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
      expect(component['stepUpPrompt']()).toBeNull();
      expect(changes).toEqual([]);
    });

    it('asks an account that holds a password for it, and mints nothing yet', () => {
      component.connectProvider('facebook');

      expect(component['stepUpPrompt']()).toEqual({
        provider: 'facebook',
        mode: 'link'
      });
      expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
    });

    it('sends the password with the link request', async () => {
      component.connectProvider('facebook');
      component.passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      component['confirmStepUp']();

      expect(authServiceMock.initOAuthLink).toHaveBeenCalledWith({
        currentPassword: 'Password1'
      });
      expect(component['stepUpPrompt']()).toBeNull();
      expect(authServiceMock.startOAuth).toHaveBeenCalledWith('facebook', {
        returnUrl: '/profile'
      });
      // The page leaves for the provider, so the controls stay busy.
      await fixture.whenStable();
      expect(component['working']()).toBe(true);
    });

    it('sends one link request when Confirm is pressed again while it runs', async () => {
      authServiceMock.initOAuthLink.mockReturnValue(NEVER);
      component.connectProvider('facebook');
      component.passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      const confirm = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLButtonElement>(
        '.oauth-step-up-actions button[matButton="filled"]'
      );

      confirm?.click();
      await fixture.whenStable();
      confirm?.click();
      await fixture.whenStable();

      expect(authServiceMock.initOAuthLink).toHaveBeenCalledTimes(1);
      expect(confirm?.disabled).toBe(false);
      expect(confirm?.getAttribute('aria-busy')).toBe('true');
    });

    it('asks an account with an authenticator and no password for a code', async () => {
      fixture.componentRef.setInput('stepUpFactor', 'code');
      const changes = emitted();

      component.connectProvider('facebook');
      component.codeModel.set({ code: ' 123456 ' });
      await fixture.whenStable();
      component['confirmStepUp']();

      expect(changes).toEqual([]);
      expect(authServiceMock.initOAuthLink).toHaveBeenCalledWith({
        code: '123456'
      });
    });

    it('re-enables the controls when the link cannot start', async () => {
      const httpError = new HttpErrorResponse({ status: 500 });

      authServiceMock.initOAuthLink.mockReturnValue(
        throwError(() => httpError)
      );

      component.connectProvider('facebook');
      component.passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      component['confirmStepUp']();
      await fixture.whenStable();

      expect(component['working']()).toBe(false);
      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'auth.profile.errorInitiateLinkFailed'
      );
    });

    it('asks the page for a round trip on an account with no factor', () => {
      fixture.componentRef.setInput('stepUpFactor', 'none');
      const changes = emitted();

      component.connectProvider('facebook');

      expect(changes).toEqual([
        { operation: STEP_UP_OPERATION.OAUTH_LINK, provider: 'facebook' }
      ]);
      expect(component['stepUpPrompt']()).toBeNull();
      expect(authServiceMock.initOAuthLink).not.toHaveBeenCalled();
    });
  });

  // The row an unlink deletes is a sign-in credential, so removing one costs
  // the same factor that adding one costs.
  describe('disconnectProvider', () => {
    it('ignores a provider name it does not know', () => {
      component.disconnectProvider('unknown-provider');

      expect(authServiceMock.unlinkOAuthAccount).not.toHaveBeenCalled();
      expect(component.busy()).toBe(false);
    });

    it('asks an account that holds a password for it, and removes nothing yet', () => {
      component.disconnectProvider('google');

      expect(component['stepUpPrompt']()).toEqual({
        provider: 'google',
        mode: 'unlink'
      });
      expect(authServiceMock.unlinkOAuthAccount).not.toHaveBeenCalled();
    });

    it('sends the password with the unlink request and reports the removal', async () => {
      const unlinked: string[] = [];

      component.unlinked.subscribe((provider) => unlinked.push(provider));

      component.disconnectProvider('google');
      component.passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      component['confirmStepUp']();

      expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledWith(
        'google',
        { currentPassword: 'Password1' }
      );
      expect(component['stepUpPrompt']()).toBeNull();
      await fixture.whenStable();
      expect(component['working']()).toBe(false);
      expect(unlinked).toEqual(['google']);
      expect(notifyMock.success).toHaveBeenCalledWith(
        'auth.profile.oauthDisconnected',
        { provider: 'Google' }
      );
    });

    it('keeps the provider when the server refuses the unlink', async () => {
      const httpError = new HttpErrorResponse({ status: 403 });

      authServiceMock.unlinkOAuthAccount.mockReturnValue(
        throwError(() => httpError)
      );
      const unlinked: string[] = [];

      component.unlinked.subscribe((provider) => unlinked.push(provider));

      component.disconnectProvider('google');
      component.passwordModel.set({ currentPassword: 'Password1' });
      await fixture.whenStable();
      component['confirmStepUp']();

      expect(unlinked).toEqual([]);
      await fixture.whenStable();
      expect(component['working']()).toBe(false);
      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'auth.profile.errorDisconnectFailed'
      );
    });

    it('shows a wrong password on its field and no snackbar', async () => {
      authServiceMock.unlinkOAuthAccount.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              status: 403,
              error: { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD }
            })
        )
      );

      component.disconnectProvider('google');
      component.passwordModel.set({ currentPassword: 'wrong' });
      await fixture.whenStable();
      component['confirmStepUp']();
      await fixture.whenStable();

      const host = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('mat-error')?.textContent).toBe(
        'Current password is incorrect'
      );
      expect(notifyMock.error).not.toHaveBeenCalled();
    });

    it('sends a code with the unlink request on an account with no password', async () => {
      fixture.componentRef.setInput('stepUpFactor', 'code');

      component.disconnectProvider('google');
      component.codeModel.set({ code: '123456' });
      await fixture.whenStable();
      component['confirmStepUp']();

      expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledWith(
        'google',
        { code: '123456' }
      );
    });

    it('asks the page for a round trip on an account with no factor', () => {
      fixture.componentRef.setInput('stepUpFactor', 'none');
      const changes = emitted();

      component.disconnectProvider('google');

      expect(changes).toEqual([
        { operation: STEP_UP_OPERATION.OAUTH_UNLINK, provider: 'google' }
      ]);
      expect(authServiceMock.unlinkOAuthAccount).not.toHaveBeenCalled();
    });
  });

  describe('resuming after a round trip', () => {
    it('starts the link once, however often the input emits', async () => {
      const change: ProviderChange = {
        operation: STEP_UP_OPERATION.OAUTH_LINK,
        provider: 'facebook'
      };

      fixture.componentRef.setInput('resumeChange', change);
      fixture.detectChanges();
      fixture.componentRef.setInput('resumeChange', { ...change });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(authServiceMock.initOAuthLink).toHaveBeenCalledTimes(1);
      expect(authServiceMock.initOAuthLink).toHaveBeenCalledWith(undefined);
    });

    it('sends the unlink without a password', async () => {
      fixture.componentRef.setInput('resumeChange', {
        operation: STEP_UP_OPERATION.OAUTH_UNLINK,
        provider: 'google'
      });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(authServiceMock.unlinkOAuthAccount).toHaveBeenCalledWith(
        'google',
        undefined
      );
    });
  });
});
