import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal
} from '@angular/core';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { HttpErrorResponse } from '@angular/common/http';
import {
  concatMap,
  finalize,
  map,
  NEVER,
  type Observable,
  type Observer
} from 'rxjs';
import { TranslocoDirective } from '@jsverse/transloco';
import { submitRequest } from '@shared/utils/submit-request.utils';
import { OAUTH_PROVIDER_FLAGS, STEP_UP_OPERATION } from '@app/shared/constants';
import { oauthProviderLabel } from '@app/shared/utils/oauth-provider-label';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { NotifyService } from '@core/services/notify.service';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { AuthService } from '../../services/auth.service';
import {
  createStepUpFactorForm,
  type StepUpFactor
} from '../../utils/step-up-factor-form';
import type { StepUpFactorsRequest } from '../../models/auth.types';
import {
  isOAuthProvider,
  type OAuthProvider
} from '../../constants/auth-api.const';

export type LinkedAccount = {
  provider: string;
  createdAt: string;
};

/** A link or an unlink, which is what a step-up round trip is taken for here. */
export type ProviderChange = {
  operation:
    typeof STEP_UP_OPERATION.OAUTH_LINK | typeof STEP_UP_OPERATION.OAUTH_UNLINK;
  provider: OAuthProvider;
};

/** Which credential change the open step-up prompt authorises. */
type StepUpPromptMode = 'link' | 'unlink';

@Component({
  selector: 'nxs-linked-providers',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardContent,
    MatButton,
    MatIcon,
    MatProgressSpinner,
    NxsFormFieldComponent,
    PasswordToggleComponent,
    LocalizedDatePipe,
    ListEmptyComponent,
    TranslocoDirective
  ],
  templateUrl: './linked-providers.component.html',
  styleUrl: './linked-providers.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class LinkedProvidersComponent {
  readonly #authService = inject(AuthService);
  readonly #notify = inject(NotifyService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #flagsStore = inject(FeatureFlagsStore);

  /** The page owns the list, because its email and password flows read it too. */
  readonly accounts = input<LinkedAccount[]>([]);

  /** The list did not load, so an empty one does not mean "nothing linked". */
  readonly accountsFailed = input(false);

  /** The factor the prompt asks for; `none` takes the page's provider round trip. */
  readonly stepUpFactor = input<StepUpFactor>('password');

  /** The change a completed round trip was taken for, on the load after it. */
  readonly resumeChange = input<ProviderChange | null>(null);

  /**
   * True while a request is out. The page sets it too, while the round trip it
   * runs for this card is starting.
   */
  readonly busy = model(false);

  /** Asks the page to take an account with no password through its provider. */
  readonly reauthRequested = output<ProviderChange>();

  /** The provider is gone from the account, so the page drops it from its list. */
  readonly unlinked = output<OAuthProvider>();

  /** Asks the page to load the list again. */
  readonly retry = output();

  protected readonly providerLabel = oauthProviderLabel;

  // A provider is shown when its public flag resolves true (server-gated on the
  // provider being configured) OR the user already has it linked - so a stale
  // link to a now-unconfigured provider can still be removed. The whole card
  // is hidden when none qualify, unless the linked accounts did not load.
  protected readonly visibleProviders = computed(() => {
    const flags = this.#flagsStore.flags();
    const linked = new Set(this.accounts().map((a) => a.provider));

    return OAUTH_PROVIDER_FLAGS.filter(
      (p) => flags[p.flagKey] === true || linked.has(p.provider)
    ).map((p) => p.provider);
  });

  /**
   * The provider whose step-up prompt is waiting for a factor, and the change
   * that prompt authorises. Null when no prompt is open: one prompt at a time,
   * because one credential change at a time.
   */
  protected readonly stepUpPrompt = signal<{
    provider: OAuthProvider;
    mode: StepUpPromptMode;
  } | null>(null);

  protected readonly stepUpPromptLabel = computed(() => {
    const prompt = this.stepUpPrompt();

    return prompt ? oauthProviderLabel(prompt.provider) : '';
  });

  readonly #stepUp = createStepUpFactorForm(this.stepUpFactor, {
    passwordRequired: 'auth.profile.stepUpPasswordRequired',
    codeRequired: 'auth.profile.stepUpCodeRequired'
  });

  readonly passwordModel = this.#stepUp.passwordModel;
  readonly passwordForm = this.#stepUp.passwordForm;
  readonly codeModel = this.#stepUp.codeModel;
  readonly codeForm = this.#stepUp.codeForm;

  protected readonly stepUpBlocked = this.#stepUp.invalid;

  /** A request of the card, or of the page for the card, is out. */
  protected readonly working = computed(
    () => this.busy() || this.#stepUp.submitting()
  );

  /** A resumed round trip sends one request, however often the input emits. */
  #resumed = false;

  constructor() {
    effect(() => {
      const change = this.resumeChange();

      if (!change || this.#resumed) return;

      this.#resumed = true;

      // The proof the trip earned is in place, so a link can start at the
      // provider the user picked before leaving, and an unlink needs no second
      // trip.
      const request$ =
        change.operation === STEP_UP_OPERATION.OAUTH_LINK
          ? this.#startLink(change.provider)
          : this.#unlink(change.provider);

      this.busy.set(true);
      request$
        .pipe(
          takeUntilDestroyed(this.#destroyRef),
          finalize(() => this.busy.set(false))
        )
        .subscribe(this.#observer(change.operation));
    });
  }

  isProviderLinked(provider: string): boolean {
    return this.accounts().some((a) => a.provider === provider);
  }

  /** The date shown helps the owner spot a provider that they did not link. */
  linkedAt(provider: string): string | null {
    return (
      this.accounts().find((a) => a.provider === provider)?.createdAt ?? null
    );
  }

  /**
   * A link plants a credential that outlives every session, so it asks for a
   * factor first. An account that holds a password or an authenticator types
   * it here; an account with neither proves itself at its provider, which is a
   * round trip of its own before the one that does the linking.
   */
  connectProvider(provider: string): void {
    if (!isOAuthProvider(provider)) return;

    if (this.stepUpFactor() !== 'none') {
      this.#openStepUpPrompt(provider, 'link');

      return;
    }

    this.reauthRequested.emit({
      operation: STEP_UP_OPERATION.OAUTH_LINK,
      provider
    });
  }

  /**
   * The row an unlink deletes is a sign-in credential that outlives every
   * session, so removing one costs the factor that adding one costs.
   * An account with neither a password nor an authenticator proves itself at a
   * provider it still holds.
   */
  disconnectProvider(provider: string): void {
    if (!isOAuthProvider(provider)) return;

    if (this.stepUpFactor() !== 'none') {
      this.#openStepUpPrompt(provider, 'unlink');

      return;
    }

    this.reauthRequested.emit({
      operation: STEP_UP_OPERATION.OAUTH_UNLINK,
      provider
    });
  }

  /** The step-up prompt on the provider controls, answered. */
  protected confirmStepUp(): void {
    const prompt = this.stepUpPrompt();

    if (!prompt || this.busy()) return;

    void this.#stepUp.submit(() => {
      const stepUp = this.#stepUp.request();
      const isLink = prompt.mode === 'link';

      return submitRequest(
        isLink
          ? this.#startLink(prompt.provider, stepUp)
          : this.#unlink(prompt.provider, stepUp),
        this.#destroyRef,
        this.#observer(
          isLink ? STEP_UP_OPERATION.OAUTH_LINK : STEP_UP_OPERATION.OAUTH_UNLINK
        )
      );
    });
  }

  protected cancelStepUp(): void {
    this.#closeStepUpPrompt();
  }

  #openStepUpPrompt(provider: OAuthProvider, mode: StepUpPromptMode): void {
    this.#stepUp.reset();
    this.stepUpPrompt.set({ provider, mode });
  }

  #closeStepUpPrompt(): void {
    this.stepUpPrompt.set(null);
    this.#stepUp.reset();
  }

  /** It never completes: the page leaves for the provider. */
  #startLink(
    provider: OAuthProvider,
    stepUp?: StepUpFactorsRequest
  ): Observable<never> {
    return this.#authService.initOAuthLink(stepUp).pipe(
      concatMap(() => {
        this.#closeStepUpPrompt();
        this.#authService.startOAuth(provider, { returnUrl: '/profile' });

        return NEVER;
      })
    );
  }

  #unlink(
    provider: OAuthProvider,
    stepUp?: StepUpFactorsRequest
  ): Observable<OAuthProvider> {
    return this.#authService.unlinkOAuthAccount(provider, stepUp).pipe(
      map(() => {
        this.#closeStepUpPrompt();
        this.unlinked.emit(provider);
        this.#notify.success('auth.profile.oauthDisconnected', {
          provider: oauthProviderLabel(provider)
        });

        return provider;
      })
    );
  }

  #observer(
    operation: ProviderChange['operation']
  ): Partial<Observer<unknown>> {
    return {
      error: (err: HttpErrorResponse) => {
        if (this.#stepUp.hold(err)) return;

        this.#notify.error(
          err,
          operation === STEP_UP_OPERATION.OAUTH_LINK
            ? 'auth.profile.errorInitiateLinkFailed'
            : 'auth.profile.errorDisconnectFailed'
        );
      }
    };
  }
}
