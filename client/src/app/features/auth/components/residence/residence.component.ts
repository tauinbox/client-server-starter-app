import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { form, FormRoot, required } from '@angular/forms/signals';
import { catchError, concatMap, throwError } from 'rxjs';
import { MatButton } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { ErrorKeys, type CountryCode } from '@app/shared/constants';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import {
  fieldRefusal,
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { AuthService } from '../../services/auth.service';
import {
  COUNTRY_REFUSALS,
  presetResidenceCountry
} from '../../utils/residence-country';
import { afterResidenceUrl } from '../../utils/residence-redirect';
import { ResidenceCountryFieldComponent } from '../residence-country-field/residence-country-field.component';

/**
 * The one declaration of the country of residence of an account that has
 * none. The guards send such an account here before any other page; a
 * refused country leaves it here to choose again or to sign out.
 */
@Component({
  selector: 'nxs-residence',
  imports: [
    FormRoot,
    MatButton,
    MatCardModule,
    MatProgressSpinner,
    ResidenceCountryFieldComponent,
    TranslocoDirective
  ],
  templateUrl: './residence.component.html',
  styleUrl: './residence.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResidenceComponent {
  readonly #authService = inject(AuthService);
  readonly #translocoService = inject(TranslocoService);
  readonly #router = inject(Router);
  readonly #route = inject(ActivatedRoute);
  readonly #window = inject(DOCUMENT).defaultView;
  readonly #destroyRef = inject(DestroyRef);

  protected readonly error = signal<string | null>(null);

  readonly residenceModel = signal<{ residenceCountry: CountryCode | '' }>({
    residenceCountry: presetResidenceCountry(navigator.languages)
  });

  readonly residenceForm = form(
    this.residenceModel,
    (path) => {
      required(path.residenceCountry, {
        message: 'auth.register.residenceCountryRequired'
      });
    },
    { submission: { action: () => this.#declare() } }
  );

  onSignOut(): void {
    this.#authService.logout();
  }

  #declare(): Promise<FieldRefusal | undefined> {
    const { residenceCountry } = this.residenceModel();

    if (!residenceCountry) return Promise.resolve(undefined);

    this.error.set(null);

    return submitRequest(
      this.#authService.declareResidence(residenceCountry).pipe(
        // Another tab declared it first: the account owes nothing now.
        catchError((err: HttpErrorResponse) =>
          err.error?.errorKey === ErrorKeys.AUTH.RESIDENCE_ALREADY_DECLARED
            ? this.#authService
                .getProfile()
                .pipe(catchError(() => throwError(() => err)))
            : throwError(() => err)
        ),
        concatMap(() => this.#continue())
      ),
      this.#destroyRef,
      {
        refusal: (err) =>
          fieldRefusal(
            err,
            this.residenceForm.residenceCountry,
            COUNTRY_REFUSALS
          ),
        error: (err: HttpErrorResponse) => this.#showError(err)
      }
    );
  }

  #continue(): Promise<boolean> {
    return this.#router.navigateByUrl(
      afterResidenceUrl(
        this.#route.snapshot.queryParamMap.get('returnUrl'),
        this.#window?.location.origin
      )
    );
  }

  #showError(err: HttpErrorResponse): void {
    this.error.set(
      parseHttpErrorMessage(
        err,
        this.#translocoService,
        'auth.residence.errorFailed'
      )
    );
  }
}
