import type { HttpErrorResponse } from '@angular/common/http';
import { signal, type Signal } from '@angular/core';
import type { ReadonlyFieldTree } from '@angular/forms/signals';
import type { ErrorKey } from '@app/shared/constants';
import { refusedKey } from '@shared/utils/submit-request.utils';

/**
 * A server refusal of one field that other fields decide too, such as a
 * password that contains the name. An error of the submission ends only when
 * its own field changes; this one ends when any of `values` changes. The form
 * reads it through `validate(path.<field>, () => refusal.error())`.
 */
export class HeldRefusal<T extends object> {
  readonly #model: Signal<T>;
  readonly #keys: readonly ErrorKey[];
  readonly #values: readonly (keyof T)[];
  readonly #held = signal<{ message: ErrorKey; sent: T } | null>(null);

  constructor(
    model: Signal<T>,
    keys: readonly ErrorKey[],
    values: readonly (keyof T)[]
  ) {
    this.#model = model;
    this.#keys = keys;
    this.#values = values;
  }

  /**
   * Puts the refusal of the `sent` model on `field`. False for another key, and
   * when the user changed one of `values` while the request ran.
   */
  hold(
    err: HttpErrorResponse,
    field: ReadonlyFieldTree<unknown>,
    sent: T
  ): boolean {
    const message = refusedKey(err, this.#keys);

    if (!message) return false;

    this.#held.set({ message, sent });

    if (!this.error()) return false;

    field().focusBoundControl();

    return true;
  }

  /** Drops the refusal, so a form that starts again accepts the same values. */
  clear(): void {
    this.#held.set(null);
  }

  error(): { kind: 'server'; message: ErrorKey } | null {
    const held = this.#held();
    const model = this.#model();

    return held && this.#values.every((key) => held.sent[key] === model[key])
      ? { kind: 'server', message: held.message }
      : null;
  }
}
