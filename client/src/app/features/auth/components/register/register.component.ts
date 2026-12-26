import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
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
  maxLength,
  minLength,
  required,
  validate
} from '@angular/forms/signals';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { requiredNotBlank } from '@shared/forms/required-not-blank';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import type { HttpErrorResponse } from '@angular/common/http';
import { AppRouteSegmentEnum } from '../../../../app.route-segment.enum';
import { concatMap, map, switchMap } from 'rxjs';
import {
  fieldRefusal,
  PASSWORD_REFUSALS,
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { HeldRefusal } from '@shared/forms/held-refusal';
import { SignInRegionService } from '../../services/sign-in-region.service';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { PasswordStrengthComponent } from '@shared/components/password-strength/password-strength.component';
import { CaptchaWidgetComponent } from '@shared/components/captcha-widget/captcha-widget.component';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import {
  ErrorKeys,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  type CountryCode,
  type DataRegion
} from '@app/shared/constants';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { LegalLinksComponent } from '@features/legal/components/legal-links/legal-links.component';
import { RegionConfigService } from '@core/services/region-config.service';
import {
  COUNTRY_REFUSALS,
  presetResidenceCountry
} from '../../utils/residence-country';
import { ResidenceCountryFieldComponent } from '../residence-country-field/residence-country-field.component';

type RegisterData = {
  email: string;
  name: string;
  password: string;
  residenceCountry: CountryCode | '';
};

@Component({
  selector: 'nxs-register',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatButton,
    MatProgressSpinner,
    MatCardActions,
    RouterLink,
    FormRoot,
    NxsFormFieldComponent,
    PasswordToggleComponent,
    PasswordStrengthComponent,
    CaptchaWidgetComponent,
    LegalLinksComponent,
    TranslocoDirective,
    ResidenceCountryFieldComponent
  ],
  templateUrl: './register.component.html',
  styleUrl: './register.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RegisterComponent {
  readonly #authService = inject(AuthService);
  readonly #router = inject(Router);
  readonly #destroyRef = inject(DestroyRef);
  readonly #translocoService = inject(TranslocoService);
  readonly #regionConfig = inject(RegionConfigService);
  readonly #signInRegion = inject(SignInRegionService);

  protected readonly error = signal<string | null>(null);
  protected readonly captchaRequired = signal(false);
  protected readonly captchaToken = signal<string | null>(null);
  /** The region of the pool that asked for the captcha and checks its token. */
  protected readonly captchaRegion = signal<DataRegion | null>(null);

  protected readonly appRouteSegmentEnum = AppRouteSegmentEnum;
  protected readonly legalKinds = ['terms', 'privacy'] as const;

  readonly registerModel = signal<RegisterData>({
    email: '',
    name: '',
    password: '',
    residenceCountry: presetResidenceCountry(navigator.languages)
  });

  // The country chooses the pool, and another pool can accept the address.
  readonly #refusedEmail = new HeldRefusal<RegisterData>(
    [ErrorKeys.USERS.EMAIL_EXISTS],
    ['email', 'residenceCountry']
  );

  readonly #refusedPassword = new HeldRefusal<RegisterData>(PASSWORD_REFUSALS, [
    'password',
    'name',
    'email'
  ]);

  readonly registerForm = form(
    this.registerModel,
    (path) => {
      required(path.residenceCountry, {
        message: 'auth.register.residenceCountryRequired'
      });
      required(path.email, { message: 'auth.register.emailRequired' });
      emailValidator(path.email, { message: 'auth.register.emailInvalid' });
      validate(path.email, () =>
        this.#refusedEmail.error(this.registerModel())
      );
      requiredNotBlank(path.name, { message: 'auth.register.nameRequired' });
      required(path.password, { message: 'auth.register.passwordRequired' });
      minLength(path.password, MIN_PASSWORD_LENGTH, {
        message: 'auth.register.passwordMinLength'
      });
      maxLength(path.password, MAX_PASSWORD_LENGTH, {
        message: 'auth.register.passwordMaxLength'
      });
      validate(path.password, () =>
        this.#refusedPassword.error(this.registerModel())
      );
    },
    { submission: { action: () => this.#register() } }
  );

  protected onCaptchaToken(token: string | null): void {
    this.captchaToken.set(token);

    if (token) {
      this.error.set(null);
    }
  }

  protected canSubmit(): boolean {
    if (this.registerForm().invalid()) return false;

    if (this.captchaRequired() && !this.captchaToken()) return false;

    return true;
  }

  #register(): Promise<FieldRefusal | undefined> {
    const sent = this.registerModel();
    const { residenceCountry, ...fields } = sent;

    if (!this.canSubmit() || !residenceCountry)
      return Promise.resolve(undefined);

    this.error.set(null);

    return submitRequest(
      this.#regionConfig.registrationRegion(residenceCountry).pipe(
        switchMap((region) => {
          // A token is good only for the pool that asked for it. A country of
          // another region drops it, and that pool asks again if it must.
          if (region !== this.captchaRegion()) {
            this.captchaRegion.set(region);
            this.captchaRequired.set(false);
            this.captchaToken.set(null);
          }

          return this.#authService
            .register(
              { ...fields, residenceCountry },
              { captchaToken: this.captchaToken(), region }
            )
            .pipe(map(() => region));
        }),
        concatMap((region) => {
          // The sign-in after the verification goes to the pool that holds
          // the new account.
          this.#signInRegion.remember(region);

          return this.#router.navigate([`/${AppRouteSegmentEnum.Login}`], {
            queryParams: { registered: 'pending-verification' }
          });
        })
      ),
      this.#destroyRef,
      {
        refusal: (err) =>
          fieldRefusal(
            err,
            this.registerForm.residenceCountry,
            COUNTRY_REFUSALS
          ),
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

          if (
            this.#refusedEmail.hold(err, this.registerForm.email, sent) ||
            this.#refusedPassword.hold(err, this.registerForm.password, sent)
          )
            return;

          this.error.set(
            parseHttpErrorMessage(
              err,
              this.#translocoService,
              'auth.register.errorFailed'
            )
          );
        }
      }
    );
  }
}
