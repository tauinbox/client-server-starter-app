import type { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, type Observable, type Observer } from 'rxjs';

/**
 * Runs a request as the `action` of a signal-form submission. The form stays
 * `submitting()` until the request ends, and `submit()` refuses a second
 * submission in that time. The request stops when the host is destroyed.
 */
export function submitRequest<T>(
  request: Observable<T>,
  destroyRef: DestroyRef,
  observer: Partial<Observer<T>>
): Promise<undefined> {
  return new Promise((resolve) => {
    request
      .pipe(
        takeUntilDestroyed(destroyRef),
        finalize(() => resolve(undefined))
      )
      .subscribe(observer);
  });
}
