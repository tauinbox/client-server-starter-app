import type { HttpErrorResponse } from '@angular/common/http';
import type { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { ReadonlyFieldTree } from '@angular/forms/signals';
import { finalize, type Observable, type Observer } from 'rxjs';
import { ErrorKeys, type ErrorKey } from '@app/shared/constants';

/** The refusals of a new password that the form cannot check itself. */
export const PASSWORD_REFUSALS: readonly ErrorKey[] = [
  ErrorKeys.AUTH.PASSWORD_TOO_COMMON,
  ErrorKeys.AUTH.PASSWORD_BREACHED
];

/** A server refusal as the error of the field that it names. */
export type FieldRefusal = {
  kind: 'server';
  message: ErrorKey;
  fieldTree: ReadonlyFieldTree<unknown>;
};

type RefusalObserver<T> = Partial<Observer<T>> & {
  /** The error keys that refuse the value of `field`; `error` gets the rest. */
  refusal: {
    field: ReadonlyFieldTree<unknown>;
    keys: readonly ErrorKey[];
  };
};

/**
 * The key of the refusal when it is one of `keys`. The result comes from
 * `keys`, never from the response, so it always has a translation.
 */
export function refusedKey(
  err: HttpErrorResponse,
  keys: readonly ErrorKey[]
): ErrorKey | undefined {
  return keys.find((key) => key === err.error?.errorKey);
}

/**
 * Runs a request as the `action` of a signal-form submission. The form stays
 * `submitting()` until the request ends, and `submit()` refuses a second
 * submission in that time. The request stops when the host is destroyed.
 *
 * A refusal of one field goes to that field, which takes the focus: the
 * invalid form disables the button that had it. When the user changed the field
 * while the request ran, the refusal is not about its value and goes to `error`.
 */
export function submitRequest<T>(
  request: Observable<T>,
  destroyRef: DestroyRef,
  observer: RefusalObserver<T>
): Promise<FieldRefusal | undefined>;
export function submitRequest<T>(
  request: Observable<T>,
  destroyRef: DestroyRef,
  observer: Partial<Observer<T>>
): Promise<undefined>;
export function submitRequest<T>(
  request: Observable<T>,
  destroyRef: DestroyRef,
  observer: Partial<RefusalObserver<T>>
): Promise<FieldRefusal | undefined> {
  const { refusal, ...handlers } = observer;
  const sent = refusal?.field().value();

  return new Promise((resolve) => {
    let refused: FieldRefusal | undefined;

    request
      .pipe(
        takeUntilDestroyed(destroyRef),
        finalize(() => {
          refused?.fieldTree().focusBoundControl();
          resolve(refused);
        })
      )
      .subscribe(
        refusal
          ? {
              ...handlers,
              error: (err: HttpErrorResponse) => {
                const { field, keys } = refusal;
                const message = refusedKey(err, keys);

                if (message && field().value() === sent)
                  refused = { kind: 'server', message, fieldTree: field };
                else handlers.error?.(err);
              }
            }
          : handlers
      );
  });
}
