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
  /** Names the field of a refusal; `error` gets only a refusal of no field. */
  refusal: (err: HttpErrorResponse) => FieldRefusal | undefined;
};

/**
 * The refusal as an error of `field`, or undefined when its key is not one of
 * `keys`. The message comes from `keys`, never from the response, so it always
 * has a translation.
 */
export function fieldRefusal(
  err: HttpErrorResponse,
  field: ReadonlyFieldTree<unknown>,
  keys: readonly ErrorKey[]
): FieldRefusal | undefined {
  const message = keys.find((key) => key === err.error?.errorKey);

  return message && { kind: 'server', message, fieldTree: field };
}

/**
 * Runs a request as the `action` of a signal-form submission. The form stays
 * `submitting()` until the request ends, and `submit()` refuses a second
 * submission in that time. The request stops when the host is destroyed.
 *
 * A refusal of one field goes to that field, which takes the focus: the
 * invalid form disables the button that had it.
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
                refused = refusal(err);

                if (!refused) handlers.error?.(err);
              }
            }
          : handlers
      );
  });
}
