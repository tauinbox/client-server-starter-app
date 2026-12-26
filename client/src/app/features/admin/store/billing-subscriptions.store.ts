import { computed, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  patchState,
  signalStore,
  withComputed,
  withMethods
} from '@ngrx/signals';
import { updateEntity } from '@ngrx/signals/entities';
import type { HttpErrorResponse } from '@angular/common/http';
import { SUBSCRIPTION_LIST_QUERY } from '@app/shared/constants';
import type { CancelMode } from '@app/shared/types';
import { NotifyService } from '@core/services/notify.service';
import { RunningWritesService } from '@shared/services/running-writes.service';
import { withList } from '@shared/store/with-list';
import { withWorking } from '@shared/store/with-working';
import { isStaleStateRefusal } from '@shared/utils/http-error.utils';
import { BillingAdminService } from '../services/billing-admin.service';

/**
 * One list, one store, one entity collection - the shape every list page in
 * this project follows. The admin billing console holds two lists, so it
 * provides this store next to `BillingInvoicesStore` rather than folding both
 * collections into one.
 */
export const BillingSubscriptionsStore = signalStore(
  withWorking(),
  withList({
    spec: SUBSCRIPTION_LIST_QUERY,
    urlKey: 'subs',
    fallbackKey: 'admin.billing.errorLoadFailed',
    fetcher: () => {
      const billing = inject(BillingAdminService);
      const writes = inject(RunningWritesService);

      return (request) => writes.after(billing.listSubscriptions(request));
    }
  }),
  withComputed((store) => ({
    subscriptions: computed(() => store.entities())
  })),
  withMethods((store) => {
    const billing = inject(BillingAdminService);
    const notify = inject(NotifyService);
    const writes = inject(RunningWritesService);

    return {
      cancelSubscription(
        id: string,
        mode: CancelMode = 'period_end'
      ): Promise<boolean> {
        return store._whileWorking(async () => {
          try {
            const updated = await firstValueFrom(
              writes.run(billing.cancelSubscription(id, mode))
            );

            patchState(store, updateEntity({ id, changes: updated }));
            notify.success('admin.billing.successCancelled');

            return true;
          } catch (error) {
            notify.error(
              error as HttpErrorResponse,
              'admin.billing.errorCancelFailed'
            );

            if (isStaleStateRefusal(error)) store.load();

            return false;
          }
        });
      }
    };
  })
);
