import { computed, inject, type Signal } from '@angular/core';
import { signalStore, withMethods } from '@ngrx/signals';
import type { EntitlementLimitKey, EntitlementLimits } from '@app/shared/types';
import { withLoadOnce } from '@shared/store/with-load-once';
import { BillingService } from '../services/billing.service';

type EntitlementsState = {
  planKey: string | null;
  capabilities: string[];
  limits: EntitlementLimits;
};

const EMPTY: EntitlementsState = {
  planKey: null,
  capabilities: [],
  limits: {}
};

/**
 * Client mirror of the server's resolved entitlements - the third access axis
 * alongside CASL rules and feature flags, and advisory in exactly the same way:
 * `EntitlementGuard` remains the enforcement point, so a stale or tampered
 * mirror grants nothing.
 *
 * Loaded lazily rather than at bootstrap: the read requires auth and a session
 * that never touches a gated surface should not pay for it.
 */
export const EntitlementsStore = signalStore(
  { providedIn: 'root' },
  withLoadOnce({
    empty: EMPTY,
    fetcher: () => {
      const service = inject(BillingService);

      return () => service.getEntitlements();
    },
    toState: ({ planKey, capabilities, limits }): EntitlementsState => ({
      planKey,
      capabilities,
      limits
    })
  }),
  withMethods((store) => ({
    has(capability: string): Signal<boolean> {
      return computed(() => store.capabilities().includes(capability));
    },

    /** `null` when the plan in force carries no limit under that key. */
    limit(key: EntitlementLimitKey): Signal<number | null> {
      return computed(() => store.limits()[key] ?? null);
    }
  }))
);
