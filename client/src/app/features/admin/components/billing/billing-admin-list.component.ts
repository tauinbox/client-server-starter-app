import type { OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject
} from '@angular/core';
import { SlicePipe } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatIconButton } from '@angular/material/button';
import { MatChip } from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatRow,
  MatRowDef,
  MatTable
} from '@angular/material/table';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import type {
  CancelMode,
  InvoiceResponse,
  SubscriptionResponse
} from '@app/shared/types';
import { isOpenStatus } from '@app/shared/constants';
import { renewalAnchor } from '@app/shared/utils/billing-rules';
import { LayoutService } from '@core/services/layout.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import {
  formatMoney,
  statusChipTone
} from '@features/billing/utils/billing-format';
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { BillingInvoicesStore } from '../../store/billing-invoices.store';
import { BillingSubscriptionsStore } from '../../store/billing-subscriptions.store';

/**
 * Admin-shell billing console: a read view of every
 * customer's subscriptions and invoices with two mutations — cancel a
 * subscription (end-of-period or immediate) and refund a paid invoice. Access
 * is gated by the CASL `manage Billing` permission both at the route and here
 * (action buttons hide without it).
 */
@Component({
  selector: 'nxs-billing-admin-list',
  imports: [
    LocalizedDatePipe,
    SlicePipe,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardContent,
    MatIconButton,
    MatIcon,
    MatProgressSpinner,
    MatTooltip,
    MatChip,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatTable,
    MatColumnDef,
    MatHeaderCell,
    MatCellDef,
    MatHeaderRow,
    MatRow,
    MatHeaderCellDef,
    MatHeaderRowDef,
    MatRowDef,
    MatCell,
    TranslocoDirective,
    InfiniteScrollDirective,
    ListSkeletonComponent,
    ListEmptyComponent
  ],
  templateUrl: './billing-admin-list.component.html',
  styleUrl: './billing-admin-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class BillingAdminListComponent implements OnInit {
  readonly #subscriptionsStore = inject(BillingSubscriptionsStore);
  readonly #invoicesStore = inject(BillingInvoicesStore);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #transloco = inject(TranslocoService);
  protected readonly layout = inject(LayoutService);
  protected readonly authStore = inject(AuthStore);

  readonly subscriptions = this.#subscriptionsStore.subscriptions;
  readonly invoices = this.#invoicesStore.invoices;
  readonly subscriptionsLoading = this.#subscriptionsStore.loading;
  readonly invoicesLoading = this.#invoicesStore.loading;
  readonly subscriptionsFailed = this.#subscriptionsStore.loadFailed;
  readonly invoicesFailed = this.#invoicesStore.loadFailed;
  readonly subscriptionsBusy = computed(
    () =>
      this.#subscriptionsStore.loading() ||
      this.#subscriptionsStore.isLoadingMore()
  );

  readonly invoicesBusy = computed(
    () => this.#invoicesStore.loading() || this.#invoicesStore.isLoadingMore()
  );

  readonly subscriptionsHasMore = this.#subscriptionsStore.hasMore;
  readonly invoicesHasMore = this.#invoicesStore.hasMore;
  readonly subscriptionsLoadingMore = this.#subscriptionsStore.isLoadingMore;
  readonly invoicesLoadingMore = this.#invoicesStore.isLoadingMore;

  /** Either list having a mutation in flight disables both action columns. */
  readonly working = computed(
    () => this.#subscriptionsStore.working() || this.#invoicesStore.working()
  );

  readonly #lang = this.#transloco.activeLang;

  readonly subscriptionSkeletonCells: readonly ListSkeletonCell[] = [
    'wide',
    'medium',
    'medium',
    'chip',
    'chip',
    'medium',
    'actions'
  ];

  readonly subscriptionColumns = [
    'customer',
    'plan',
    'provider',
    'mode',
    'status',
    'renews',
    'actions'
  ];

  readonly invoiceSkeletonCells: readonly ListSkeletonCell[] = [
    'medium',
    'wide',
    'medium',
    'chip',
    'medium',
    'actions'
  ];

  readonly invoiceColumns = [
    'reference',
    'customer',
    'amount',
    'status',
    'period',
    'actions'
  ];

  readonly hasCancelAccess = computed(() =>
    this.authStore.hasPermissions({ action: 'update', subject: 'Billing' })
  );

  readonly hasRefundAccess = computed(() =>
    this.authStore.hasPermissions({ action: 'refund', subject: 'Billing' })
  );

  ngOnInit(): void {
    this.reloadSubscriptions();
    this.reloadInvoices();
  }

  reloadSubscriptions(): void {
    this.#subscriptionsStore.load();
  }

  reloadInvoices(): void {
    this.#invoicesStore.load();
  }

  loadMoreSubscriptions(): void {
    this.#subscriptionsStore.loadMore();
  }

  loadMoreInvoices(): void {
    this.#invoicesStore.loadMore();
  }

  invoiceAmount(invoice: InvoiceResponse): string {
    return formatMoney(invoice.amountMinor, invoice.currency, this.#lang());
  }

  protected readonly statusChipTone = statusChipTone;

  renewsOn(subscription: SubscriptionResponse): string {
    return renewalAnchor(subscription);
  }

  // A canceled subscription has no further lifecycle action.
  canCancel(subscription: SubscriptionResponse): boolean {
    return isOpenStatus(subscription.status);
  }

  // A cancel that took effect keeps the flag, so the status decides too.
  isEnding(subscription: SubscriptionResponse): boolean {
    return isOpenStatus(subscription.status) && subscription.cancelAtPeriodEnd;
  }

  // A period-end cancel needs a paid period that no cancel has claimed yet
  // (mirrors the server guard); an immediate cancel stays available.
  canCancelAtPeriodEnd(subscription: SubscriptionResponse): boolean {
    return (
      this.canCancel(subscription) &&
      subscription.status !== 'incomplete' &&
      !subscription.cancelAtPeriodEnd
    );
  }

  // A paid invoice with an amount to give back (mirrors the server guard).
  canRefund(invoice: InvoiceResponse): boolean {
    return invoice.status === 'paid' && invoice.amountMinor > 0;
  }

  confirmCancel(subscription: SubscriptionResponse, mode: CancelMode): void {
    if (this.working()) {
      return;
    }

    this.#adaptiveDialog
      .openConfirm({
        title: this.#transloco.translate('admin.billing.cancelTitle'),
        message: this.#transloco.translate(
          mode === 'immediate'
            ? 'admin.billing.cancelImmediateMessage'
            : 'admin.billing.cancelPeriodEndMessage'
        ),
        confirmButton: this.#transloco.translate('admin.billing.cancelConfirm'),
        cancelButton: this.#transloco.translate('common.cancel'),
        icon: 'warning'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed) => {
        // Re-check: another mutation may have started while the dialog was open.
        if (confirmed && !this.working()) {
          void this.#subscriptionsStore.cancelSubscription(
            subscription.id,
            mode
          );
        }
      });
  }

  confirmRefund(invoice: InvoiceResponse): void {
    if (this.working()) {
      return;
    }

    this.#adaptiveDialog
      .openConfirm({
        title: this.#transloco.translate('admin.billing.refundTitle'),
        message: this.#transloco.translate('admin.billing.refundMessage', {
          amount: this.invoiceAmount(invoice)
        }),
        confirmButton: this.#transloco.translate('admin.billing.refundConfirm'),
        cancelButton: this.#transloco.translate('common.cancel'),
        icon: 'warning'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed) => {
        // Re-check: another mutation may have started while the dialog was open.
        if (confirmed && !this.working()) {
          void this.#invoicesStore.refundInvoice(invoice.id);
        }
      });
  }
}
