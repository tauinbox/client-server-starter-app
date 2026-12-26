import {
  getState,
  patchState,
  signalStoreFeature,
  withMethods,
  withState
} from '@ngrx/signals';
import type { Observable } from 'rxjs';
import { firstValueFrom } from 'rxjs';

/**
 * State that a root store reads once and keeps for the session: `load()` for
 * each consumer, `reload()` for a push that changes it, `clear()` for a logout.
 */
export function withLoadOnce<State extends object, Response>(config: {
  /** The state before the first load and after `clear()`. */
  empty: State;
  /** Called once in the injection context of the store. */
  fetcher: () => () => Observable<Response>;
  toState: (response: Response) => State;
}) {
  return signalStoreFeature(
    withState({ ...config.empty, loaded: false }),
    withMethods((store) => {
      const fetch = config.fetcher();

      let inFlight: Promise<void> | null = null;
      // Bumped by clear()/reload() so a response from an older fetch cannot
      // overwrite state that has since been reset or re-fetched.
      let fetchEpoch = 0;

      /** Always re-fetches, e.g. after login or a push of a change. */
      function reload(): Promise<void> {
        const epoch = ++fetchEpoch;
        const request = firstValueFrom(fetch())
          .then((response) => {
            if (epoch !== fetchEpoch) return;

            patchState(store, { ...config.toState(response), loaded: true });
          })
          .catch(() => {
            // Transient failure: `loaded` does not change, so after a failed
            // first load the next consumer retries.
          })
          .finally(() => {
            if (inFlight === request) inFlight = null;
          });

        inFlight = request;

        return request;
      }

      /**
       * Joins an in-flight fetch instead of issuing a duplicate request;
       * resolves immediately when the state is loaded and no fetch is running.
       */
      function load(): Promise<void> {
        if (inFlight) return inFlight;

        // The signals of a generic state have no type here; `getState` has one.
        if (getState(store).loaded) return Promise.resolve();

        return reload();
      }

      function clear(): void {
        fetchEpoch++;
        inFlight = null;
        patchState(store, { ...config.empty, loaded: false });
      }

      return { load, reload, clear };
    })
  );
}
