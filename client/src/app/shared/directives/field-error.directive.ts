import { Directive, effect, inject, input } from '@angular/core';
import { MatInput } from '@angular/material/input';

/**
 * Puts the error state on a `matInput` that has no form control. Without it the
 * form field never shows its `<mat-error>`.
 */
@Directive({ selector: '[matInput][nxsFieldError]' })
export class FieldErrorDirective {
  readonly #input = inject(MatInput);

  readonly nxsFieldError = input.required<boolean>();

  constructor() {
    effect(() => {
      this.#input.errorState = this.nxsFieldError();
      this.#input.stateChanges.next();
    });
  }
}
