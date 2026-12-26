import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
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
import { submit } from '@angular/forms/signals';
import { finalize } from 'rxjs';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  fieldRefusal,
  submitRequest
} from '@shared/utils/submit-request.utils';
import { ErrorKeys } from '@app/shared/constants';
import type { MfaSetupResponse, UserResponse } from '@app/shared/types';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { NotifyService } from '@core/services/notify.service';
import { AuthService } from '../../services/auth.service';
import {
  createStepUpFactorForm,
  stepUpFactorOf
} from '../../utils/step-up-factor-form';

/**
 * The enrolment is a strict sequence, and each step needs the answer of the
 * one before it: the secret comes from `setup`, the recovery codes from
 * `enable`. A single state signal keeps an impossible pair off the screen.
 */
type Stage =
  'idle' | 'password' | 'confirm' | 'codes' | 'disable' | 'regenerate';

@Component({
  selector: 'nxs-two-factor',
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
    TranslocoDirective
  ],
  templateUrl: './two-factor.component.html',
  styleUrl: './two-factor.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TwoFactorComponent {
  readonly #authService = inject(AuthService);
  readonly #notify = inject(NotifyService);
  readonly #destroyRef = inject(DestroyRef);

  readonly user = input<UserResponse | null>(null);

  /**
   * Label of the provider a step-up round trip can run against. It is empty
   * only when the page found none, which is the one state an account with no
   * password can do nothing from.
   */
  readonly reauthProviderLabel = input('');

  /** True on the load that follows a round trip taken for this enrolment. */
  readonly resumeSetup = input(false);

  /** Tells the profile page to reload, so the card reflects the new state. */
  readonly changed = output<void>();

  /** Asks the page to take an account with no password through its provider. */
  readonly reauthRequested = output<void>();

  protected readonly stage = signal<Stage>('idle');
  protected readonly setup = signal<MfaSetupResponse | null>(null);
  protected readonly recoveryCodes = signal<string[]>([]);

  /**
   * True when the codes on screen replaced an earlier set. The panel must say
   * so: the codes the user saved at enrolment stopped working just now.
   */
  protected readonly codesReplaced = signal(false);

  protected readonly enabled = computed(() => this.user()?.mfaEnabled === true);

  /**
   * An account created through a provider holds no password, so it cannot pass
   * the step-up this card asks for. It proves itself with a provider round
   * trip, which this card does not run.
   */
  protected readonly accountHasPassword = computed(
    () => this.user()?.hasPassword !== false
  );

  /** Turning the factor off and replacing the recovery set ask for the same proof. */
  protected readonly stepUpFactor = computed(() => stepUpFactorOf(this.user()));

  readonly #stepUp = createStepUpFactorForm(this.stepUpFactor, {
    passwordRequired: 'auth.twoFactor.passwordRequired',
    codeRequired: 'auth.twoFactor.codeRequired'
  });

  readonly passwordModel = this.#stepUp.passwordModel;
  readonly passwordForm = this.#stepUp.passwordForm;
  readonly codeModel = this.#stepUp.codeModel;
  readonly codeForm = this.#stepUp.codeForm;

  protected readonly stepUpBlocked = this.#stepUp.invalid;

  /** The secret that a provider round trip confirmed, asked for on return. */
  readonly #resuming = signal(false);

  /**
   * One request at a time: the two fields of the card are submitted by the
   * enrolment steps and by the step-up of a disable or a new recovery set.
   */
  protected readonly busy = computed(
    () =>
      this.passwordForm().submitting() ||
      this.codeForm().submitting() ||
      this.#resuming()
  );

  /** A resumed round trip asks for one secret, however often the input emits. */
  #resumed = false;

  constructor() {
    effect(() => {
      if (!this.resumeSetup() || this.#resumed) return;

      this.#resumed = true;
      this.#requestSecretWithProof();
    });
  }

  startEnrolment(): void {
    this.#reset();

    // An account with no password proves itself at its provider instead, and
    // the page owns that round trip.
    if (!this.accountHasPassword()) {
      this.reauthRequested.emit();

      return;
    }

    this.stage.set('password');
  }

  startDisable(): void {
    this.#reset();
    this.stage.set('disable');
  }

  startRegenerate(): void {
    this.#reset();
    this.stage.set('regenerate');
  }

  cancel(): void {
    this.#reset();
    this.stage.set('idle');
  }

  /** Step one: prove the caller, then ask the server for a secret. */
  requestSecret(): void {
    if (this.busy()) return;

    void submit(this.passwordForm, () =>
      submitRequest(
        this.#authService.startMfaSetup(this.#stepUp.request().currentPassword),
        this.#destroyRef,
        {
          next: (response) => {
            this.passwordModel.set({ currentPassword: '' });
            this.setup.set(response);
            this.stage.set('confirm');
          },
          error: this.#stepUpError('auth.twoFactor.errorSetupFailed')
        }
      )
    );
  }

  /** Step two: a code from the app is what actually turns the factor on. */
  confirmCode(): void {
    if (this.busy()) return;

    void submit(this.codeForm, () =>
      submitRequest(
        this.#authService.enableMfa(this.codeModel().code.trim()),
        this.#destroyRef,
        {
          next: (response) => {
            this.codeModel.set({ code: '' });
            this.setup.set(null);
            this.recoveryCodes.set(response.recoveryCodes);
            this.stage.set('codes');
            this.#notify.success('auth.twoFactor.enabled');
            // The reload this emit asks for rebuilds the profile page and takes
            // this card with it, so it waits until the codes have been read.
          },
          refusal: (err) =>
            fieldRefusal(err, this.codeForm.code, [
              ErrorKeys.AUTH.MFA_ENROLMENT_INVALID_CODE
            ]),
          error: (err: HttpErrorResponse) =>
            this.#notify.error(err, 'auth.twoFactor.errorInvalidCode')
        }
      )
    );
  }

  disable(): void {
    if (this.busy()) return;

    void this.#stepUp.submit(() =>
      submitRequest(
        this.#authService.disableMfa(this.#stepUp.request()),
        this.#destroyRef,
        {
          next: () => {
            this.#reset();
            this.stage.set('idle');
            this.#notify.success('auth.twoFactor.disabled');
            this.changed.emit();
          },
          error: this.#stepUpError('auth.twoFactor.errorDisableFailed')
        }
      )
    );
  }

  /**
   * Replaces the recovery set. The codes it returns are the only readable copy,
   * so they take over the same panel the enrolment ends on.
   */
  regenerateCodes(): void {
    if (this.busy()) return;

    void this.#stepUp.submit(() =>
      submitRequest(
        this.#authService.regenerateRecoveryCodes(this.#stepUp.request()),
        this.#destroyRef,
        {
          next: (response) => {
            this.#stepUp.reset();
            this.recoveryCodes.set(response.recoveryCodes);
            this.codesReplaced.set(true);
            this.stage.set('codes');
          },
          error: this.#stepUpError('auth.twoFactor.errorRegenerateFailed')
        }
      )
    );
  }

  /** The codes are readable once, so leaving the panel is a deliberate act. */
  acknowledgeCodes(): void {
    this.recoveryCodes.set([]);
    this.codesReplaced.set(false);
    this.stage.set('idle');
    this.changed.emit();
  }

  /**
   * The proof the round trip minted is an httpOnly cookie the page cannot
   * read, so this request carries no factor of its own.
   */
  #requestSecretWithProof(): void {
    this.#resuming.set(true);
    this.#authService
      .startMfaSetup()
      .pipe(
        takeUntilDestroyed(this.#destroyRef),
        finalize(() => this.#resuming.set(false))
      )
      .subscribe({
        next: (response) => {
          this.setup.set(response);
          this.stage.set('confirm');
        },
        error: (err: HttpErrorResponse) => {
          this.#notify.error(err, 'auth.twoFactor.errorSetupFailed');
        }
      });
  }

  /** A refused factor shows on its field, any other error in a snackbar. */
  #stepUpError(fallbackKey: string): (err: HttpErrorResponse) => void {
    return (err) => {
      if (!this.#stepUp.hold(err)) this.#notify.error(err, fallbackKey);
    };
  }

  #reset(): void {
    this.setup.set(null);
    this.recoveryCodes.set([]);
    this.codesReplaced.set(false);
    this.#stepUp.reset();
  }
}
