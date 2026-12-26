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
import { INVOICE_LIST_QUERY } from '@app/shared/constants';
import { NotifyService } from '@core/services/notify.service';
import { RunningWritesService } from '@shared/services/running-writes.service';
import { withList } from '@shared/store/with-list';
import { withWorking } from '@shared/store/with-working';
import { isStaleStateRefusal } from '@shared/utils/http-error.utils';
import { BillingAdminService } from '../services/billing-admin.service';

/** Admin-side invoice list; see `BillingSubscriptionsStore` for the pattern. */
export const BillingInvoicesStore = signalStore(
  withWorking(),
  withList({
    spec: INVOICE_LIST_QUERY,
    urlKey: 'invoices',
    fallbackKey: 'admin.billing.errorLoadFailed',
    fetcher: () => {
      const billing = inject(BillingAdminService);
      const writes = inject(RunningWritesService);

      return (request) => writes.after(billing.listInvoices(request));
    }
  }),
  withComputed((store) => ({
    invoices: computed(() => store.entities())
  })),
  withMethods((store) => {
    const billing = inject(BillingAdminService);
    const notify = inject(NotifyService);
    const writes = inject(RunningWritesService);

    return {
      refundInvoice(id: string, amountMinor?: number): Promise<boolean> {
        return store._whileWorking(async () => {
          try {
            const updated = await firstValueFrom(
              writes.run(billing.refundInvoice(id, amountMinor))
            );

            patchState(store, updateEntity({ id, changes: updated }));
            notify.success('admin.billing.successRefunded');

            return true;
          } catch (error) {
            notify.error(
              error as HttpErrorResponse,
              'admin.billing.errorRefundFailed'
            );

            if (isStaleStateRefusal(error)) store.load();

            return false;
          }
        });
      }
    };
  })
);
