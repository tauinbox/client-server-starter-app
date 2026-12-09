import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
  viewChild,
  type ElementRef
} from '@angular/core';
import {
  MatCard,
  MatCardActions,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import {
  email as emailValidator,
  form,
  FormRoot,
  required
} from '@angular/forms/signals';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { MatIcon } from '@angular/material/icon';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { RouterLink } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { submitRequest } from '@shared/utils/submit-request.utils';
import { CaptchaWidgetComponent } from '@shared/components/captcha-widget/captcha-widget.component';
import { SignInRegionComponent } from '../sign-in-region/sign-in-region.component';
import { SignInRegionService } from '../../services/sign-in-region.service';
import { ErrorKeys } from '@app/shared/constants';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import type { HttpErrorResponse } from '@angular/common/http';

type ForgotPasswordData = {
  email: string;
};

@Component({
  selector: 'nxs-forgot-password',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatCardActions,
    MatIcon,
    MatButton,
    MatProgressSpinner,
    RouterLink,
    FormRoot,
    NxsFormFieldComponent,
    CaptchaWidgetComponent,
    SignInRegionComponent,
    TranslocoDirective
  ],
  templateUrl: './forgot-password.component.html',
  styleUrl: './forgot-password.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ForgotPasswordComponent {
  readonly #authService = inject(AuthService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #translocoService = inject(TranslocoService);

  readonly successHeading =
    viewChild<ElementRef<HTMLElement>>('successHeading');

  protected readonly success = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly captchaRequired = signal(false);
  protected readonly captchaToken = signal<string | null>(null);
  protected readonly regionPending = inject(SignInRegionService).pending;

  readonly forgotPasswordModel = signal<ForgotPasswordData>({ email: '' });
  readonly forgotPasswordForm = form(
    this.forgotPasswordModel,
    (path) => {
      required(path.email, { message: 'auth.forgotPassword.emailRequired' });
      emailValidator(path.email, {
        message: 'auth.forgotPassword.emailInvalid'
      });
    },
    { submission: { action: () => this.#send() } }
  );

  protected onCaptchaToken(token: string | null): void {
    this.captchaToken.set(token);

    if (token) {
      this.error.set(null);
    }
  }

  protected canSubmit(): boolean {
    if (this.forgotPasswordForm().invalid()) return false;

    if (this.captchaRequired() && !this.captchaToken()) return false;

    return true;
  }

  #send(): Promise<undefined> {
    if (!this.canSubmit()) return Promise.resolve(undefined);

    this.error.set(null);

    return submitRequest(
      this.#authService.forgotPassword(
        this.forgotPasswordModel().email,
        this.captchaToken()
      ),
      this.#destroyRef,
      {
        next: () => {
          this.success.set(true);
          setTimeout(() => this.successHeading()?.nativeElement.focus());
        },
        error: (err: HttpErrorResponse) => {
          const errorKey = err.error?.errorKey as string | undefined;

          if (
            errorKey === ErrorKeys.AUTH.CAPTCHA_REQUIRED ||
            errorKey === ErrorKeys.AUTH.CAPTCHA_INVALID
          ) {
            this.captchaRequired.set(true);
            this.captchaToken.set(null);
            this.error.set(parseHttpErrorMessage(err, this.#translocoService));

            return;
          }

          this.error.set(
            parseHttpErrorMessage(
              err,
              this.#translocoService,
              'auth.forgotPassword.errorFailed'
            )
          );
        }
      }
    );
  }
}
