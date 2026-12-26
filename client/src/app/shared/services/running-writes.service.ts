import { Injectable } from '@angular/core';
import type { Observable } from 'rxjs';
import { BehaviorSubject, defer, finalize, first, switchMap, take } from 'rxjs';

/**
 * The writes that outlive the store of a route. A user can leave a page while
 * its write runs and open the page again: the new store does not know of that
 * write, so its reads wait here and see the result.
 */
@Injectable({ providedIn: 'root' })
export class RunningWritesService {
  readonly #count = new BehaviorSubject(0);

  /** Runs a write to its answer. */
  run<T>(write: Observable<T>): Observable<T> {
    return defer(() => {
      this.#count.next(this.#count.value + 1);

      return write.pipe(
        take(1),
        finalize(() => this.#count.next(this.#count.value - 1))
      );
    });
  }

  /** Starts a read when no write runs, at once in the usual case. */
  after<T>(read: Observable<T>): Observable<T> {
    return this.#count.pipe(
      first((count) => count === 0),
      switchMap(() => read)
    );
  }
}
