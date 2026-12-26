import type { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import type { ReadonlyFieldTree } from '@angular/forms/signals';
import type { ErrorKey } from '@app/shared/constants';
import { fieldRefusal } from '@shared/utils/submit-request.utils';

/**
 * A server refusal of one field that other fields decide too, such as a
 * password that contains the name. An error of the submission ends only when
 * its own field changes; this one ends when any of `values` changes. The form
 * reads it through `validate(path.<field>, () => refusal.error(model()))`.
 */
export class HeldRefusal<T extends object> {
  readonly #keys: readonly ErrorKey[];
  readonly #values: readonly (keyof T)[];
  readonly #held = signal<{ message: ErrorKey; sent: T } | null>(null);

  constructor(keys: readonly ErrorKey[], values: readonly (keyof T)[]) {
    this.#keys = keys;
    this.#values = values;
  }

  /** Puts the refusal of the `sent` model on `field`; false for another key. */
  hold(
    err: HttpErrorResponse,
    field: ReadonlyFieldTree<unknown>,
    sent: T
  ): boolean {
    const refusal = fieldRefusal(err, field, this.#keys);

    if (!refusal) return false;

    this.#held.set({ message: refusal.message, sent });
    field().focusBoundControl();

    return true;
  }

  error(model: T): { kind: 'server'; message: ErrorKey } | null {
    const held = this.#held();

    return held && this.#values.every((key) => held.sent[key] === model[key])
      ? { kind: 'server', message: held.message }
      : null;
  }
}
