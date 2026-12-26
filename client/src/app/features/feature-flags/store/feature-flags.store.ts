import { computed, inject, type Signal } from '@angular/core';
import { signalStore, withMethods } from '@ngrx/signals';
import { withLoadOnce } from '@shared/store/with-load-once';
import { FeatureFlagService } from '../services/feature-flag.service';

type FeatureFlagsState = {
  flags: Record<string, boolean>;
};

const EMPTY: FeatureFlagsState = { flags: {} };

export const FeatureFlagsStore = signalStore(
  { providedIn: 'root' },
  withLoadOnce({
    empty: EMPTY,
    fetcher: () => {
      const service = inject(FeatureFlagService);

      return () => service.getEvaluatedFlags();
    },
    toState: ({ flags }): FeatureFlagsState => ({ flags })
  }),
  withMethods((store) => ({
    isEnabled(key: string): Signal<boolean> {
      return computed(() => store.flags()[key] === true);
    }
  }))
);
