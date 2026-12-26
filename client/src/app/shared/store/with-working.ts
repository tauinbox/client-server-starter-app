import { computed } from '@angular/core';
import {
  patchState,
  signalStoreFeature,
  withComputed,
  withMethods,
  withState
} from '@ngrx/signals';

/**
 * `working` is true while at least one action of the store runs. It counts the
 * actions, so the end of one does not clear the flag of another.
 */
export function withWorking() {
  return signalStoreFeature(
    withState({ _runningActions: 0 }),
    withComputed((store) => ({
      working: computed(() => store._runningActions() > 0)
    })),
    withMethods((store) => {
      function changeRunning(by: 1 | -1): void {
        patchState(store, ({ _runningActions }) => ({
          _runningActions: _runningActions + by
        }));
      }

      return {
        /** Runs the action with the flag on; its result or error passes through. */
        async _whileWorking<T>(action: () => Promise<T>): Promise<T> {
          changeRunning(1);

          try {
            return await action();
          } finally {
            changeRunning(-1);
          }
        }
      };
    })
  );
}
