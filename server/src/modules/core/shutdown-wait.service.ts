import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { Observable, ReplaySubject } from 'rxjs';

/** Below the stop grace of Docker (10 s), so the shutdown ends before the kill. */
export const SHUTDOWN_WAIT_MS = 5000;

/**
 * The work that a shutdown waits for: the runs of the scheduled jobs, the
 * writes that no request awaits (an event listener included), the end of each
 * SSE response and the requests that still run (`HttpDrainService`). Nest runs `beforeApplicationShutdown` of every module
 * before `onApplicationShutdown`, where TypeORM destroys the data sources, so
 * the open work can still use them. One wait with one limit for all of the
 * work keeps the shutdown inside the stop grace.
 */
@Injectable()
export class ShutdownWaitService implements BeforeApplicationShutdown {
  readonly #logger = new Logger(ShutdownWaitService.name);
  readonly #open = new Set<Promise<void>>();
  #stopping = false;
  // A replay, so a response that starts after the signal still sees it.
  readonly #stopping$ = new ReplaySubject<void>(1);

  /**
   * Emits once when the shutdown starts. A long-lived response (an SSE stream)
   * ends on it, because the HTTP server closes only after each open response
   * ends.
   */
  get stopping$(): Observable<void> {
    return this.#stopping$.asObservable();
  }

  track(work: Promise<unknown>): void {
    const settled = work.then(
      () => undefined,
      () => undefined
    );

    this.#open.add(settled);
    void settled.finally(() => this.#open.delete(settled));
  }

  /**
   * Runs one scheduled job, and the shutdown waits for it. A job that fires
   * after the shutdown starts does not run.
   */
  async run(job: () => Promise<void>): Promise<void> {
    if (this.#stopping) return;

    const run = job();

    this.track(run);
    await run;
  }

  /**
   * The wait has a limit: with a database that is down, each query waits for
   * a pool connection.
   */
  async beforeApplicationShutdown(): Promise<void> {
    this.#stopping = true;
    this.#stopping$.next();
    this.#stopping$.complete();

    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), SHUTDOWN_WAIT_MS);
    });
    const finished = (async (): Promise<true> => {
      while (this.#open.size > 0) {
        await Promise.all(this.#open);
      }

      return true;
    })();

    const ended = await Promise.race([finished, expired]);

    clearTimeout(timer);

    if (!ended) {
      this.#logger.error(
        `${this.#open.size} tasks did not end before the shutdown`
      );
    }
  }
}
