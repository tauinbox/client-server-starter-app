import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import type { InvoiceResponse, SubscriptionResponse } from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { LayoutService } from '@core/services/layout.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { BillingInvoicesStore } from '../../store/billing-invoices.store';
import { BillingSubscriptionsStore } from '../../store/billing-subscriptions.store';
import { BillingAdminListComponent } from './billing-admin-list.component';

type ListStoreMock<T> = {
  loading: ReturnType<typeof signal<boolean>>;
  loadFailed: ReturnType<typeof signal<boolean>>;
  isLoadingMore: ReturnType<typeof signal<boolean>>;
  hasMore: ReturnType<typeof signal<boolean>>;
  working: ReturnType<typeof signal<boolean>>;
  entities: ReturnType<typeof signal<T[]>>;
  load: ReturnType<typeof vi.fn>;
  loadMore: ReturnType<typeof vi.fn>;
};

function listStoreMock<T>(): ListStoreMock<T> {
  return {
    loading: signal(false),
    loadFailed: signal(false),
    isLoadingMore: signal(false),
    hasMore: signal(false),
    working: signal(false),
    entities: signal<T[]>([]),
    load: vi.fn(),
    loadMore: vi.fn()
  };
}

/** Row cancel/refund buttons only — the paginator renders icon buttons too. */
function rowActionButtons(host: HTMLElement): HTMLButtonElement[] {
  return Array.from(
    host.querySelectorAll<HTMLButtonElement>(
      'button[mat-icon-button], button[matIconButton]'
    )
  ).filter((button) => button.closest('mat-paginator') === null);
}

const activeSub: SubscriptionResponse = {
  id: 'sub-1',
  customerId: 'cust-1',
  planKey: 'pro',
  provider: 'paddle',
  billingMode: 'fixed',
  status: 'active',
  lifecycleOwner: 'provider',
  currentPeriodStart: '2026-06-01T00:00:00.000Z',
  currentPeriodEnd: '2026-07-01T00:00:00.000Z',
  cancelAtPeriodEnd: false,
  trialEnd: null,
  paymentMethodId: 'pm-1',
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z'
};

const paidInvoice: InvoiceResponse = {
  id: 'inv-1',
  customerId: 'cust-1',
  subscriptionId: 'sub-1',
  provider: 'yookassa',
  providerInvoiceRef: 'in_abcdef123456',
  amountMinor: 99000,
  currency: 'RUB',
  status: 'paid',
  billingMode: 'fixed',
  kind: 'subscription',
  productId: null,
  periodStart: '2026-06-01T00:00:00.000Z',
  periodEnd: '2026-07-01T00:00:00.000Z',
  paidAt: '2026-06-01T00:00:00.000Z',
  receiptRef: null,
  createdAt: '2026-06-01T00:00:00.000Z',
  updatedAt: '2026-06-01T00:00:00.000Z'
};

describe('BillingAdminListComponent', () => {
  let subscriptionsMock: ListStoreMock<SubscriptionResponse> & {
    subscriptions: ReturnType<typeof signal<SubscriptionResponse[]>>;
    cancelSubscription: ReturnType<typeof vi.fn>;
  };
  let invoicesMock: ListStoreMock<InvoiceResponse> & {
    invoices: ReturnType<typeof signal<InvoiceResponse[]>>;
    refundInvoice: ReturnType<typeof vi.fn>;
  };
  let confirmSpy: ReturnType<typeof vi.fn>;
  let layoutHandset: ReturnType<typeof signal<boolean>>;
  let hasPermissions: ReturnType<typeof vi.fn>;

  async function setup() {
    await TestBed.configureTestingModule({
      imports: [BillingAdminListComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: BillingSubscriptionsStore, useValue: subscriptionsMock },
        { provide: BillingInvoicesStore, useValue: invoicesMock },
        {
          provide: AdaptiveDialogService,
          useValue: { openConfirm: confirmSpy }
        },
        {
          provide: LayoutService,
          useValue: {
            isHandset: layoutHandset,
            isTablet: signal(false),
            isWeb: signal(true)
          }
        },
        { provide: AuthStore, useValue: { hasPermissions } }
      ]
    }).compileComponents();

    return TestBed.createComponent(BillingAdminListComponent);
  }

  beforeEach(() => {
    subscriptionsMock = {
      ...listStoreMock(),
      subscriptions: signal([activeSub]),
      cancelSubscription: vi.fn().mockResolvedValue(true)
    };
    invoicesMock = {
      ...listStoreMock(),
      invoices: signal([paidInvoice]),
      refundInvoice: vi.fn().mockResolvedValue(true)
    };
    confirmSpy = vi.fn().mockReturnValue(of(true));
    layoutHandset = signal(false);
    hasPermissions = vi.fn().mockReturnValue(true);
  });

  it('loads billing data on init', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    expect(subscriptionsMock.load).toHaveBeenCalled();
  });

  it('renders desktop tables with one row each', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    const tables = (fixture.nativeElement as HTMLElement).querySelectorAll(
      'table'
    );

    expect(tables.length).toBe(2);
    const rows = (fixture.nativeElement as HTMLElement).querySelectorAll(
      'table tbody tr'
    );

    expect(rows.length).toBe(2);
    expect((fixture.nativeElement as HTMLElement).textContent ?? '').toContain(
      'pro'
    );
  });

  it.each([true, false])(
    'says that a plan ends only while it is open (handset: %s)',
    async (handset) => {
      layoutHandset.set(handset);
      invoicesMock.invoices.set([]);
      subscriptionsMock.subscriptions.set([
        { ...activeSub, id: 'sub-open', cancelAtPeriodEnd: true },
        {
          ...activeSub,
          id: 'sub-over',
          status: 'canceled',
          cancelAtPeriodEnd: true
        }
      ]);
      const fixture = await setup();

      fixture.detectChanges();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text.match(/Jul 1, 2026/g)).toHaveLength(2);
      expect(text.match(/Ends Jul 1, 2026/g)).toHaveLength(1);
    }
  );

  it('switches to card lists on handset', async () => {
    layoutHandset.set(true);
    const fixture = await setup();

    fixture.detectChanges();
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('table').length
    ).toBe(0);
    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.record-card')
        .length
    ).toBe(2);
  });

  it.each([
    ['table', false],
    ['card', true]
  ])(
    'shows the trial end as the renewal day of a trial (%s)',
    async (_view, handset) => {
      layoutHandset.set(handset);
      subscriptionsMock.subscriptions.set([
        {
          ...activeSub,
          status: 'trialing',
          trialEnd: '2026-06-15T00:00:00.000Z'
        }
      ]);
      // The invoice period also ends on Jul 1.
      invoicesMock.invoices.set([]);
      const fixture = await setup();

      fixture.detectChanges();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text).toContain('Jun 15, 2026');
      expect(text).not.toContain('Jul 1, 2026');
    }
  );

  it('confirmCancel cancels with the chosen mode when confirmed', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    fixture.componentInstance.confirmCancel(activeSub, 'immediate');
    expect(confirmSpy).toHaveBeenCalled();
    expect(subscriptionsMock.cancelSubscription).toHaveBeenCalledWith(
      'sub-1',
      'immediate'
    );
  });

  it('does not cancel when the dialog is dismissed', async () => {
    confirmSpy.mockReturnValue(of(false));
    const fixture = await setup();

    fixture.detectChanges();
    fixture.componentInstance.confirmCancel(activeSub, 'period_end');
    expect(subscriptionsMock.cancelSubscription).not.toHaveBeenCalled();
  });

  it('confirmRefund refunds the invoice when confirmed', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    fixture.componentInstance.confirmRefund(paidInvoice);
    expect(invoicesMock.refundInvoice).toHaveBeenCalledWith('inv-1');
  });

  it('confirmRefund promises the remaining amount, not the full total', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    fixture.componentInstance.confirmRefund(paidInvoice);
    // An invoice that a plan change refunded in part has less left than its total.
    const { message } = confirmSpy.mock.calls[0][0] as { message: string };

    expect(message).toContain('remaining unrefunded amount');
    expect(message).not.toContain('full amount');
  });

  it('ignores cancel and refund while a mutation is in flight', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    subscriptionsMock.working.set(true);

    fixture.componentInstance.confirmCancel(activeSub, 'immediate');
    fixture.componentInstance.confirmRefund(paidInvoice);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(subscriptionsMock.cancelSubscription).not.toHaveBeenCalled();
    expect(invoicesMock.refundInvoice).not.toHaveBeenCalled();
  });

  it('does not dispatch when a mutation starts while the dialog is open', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    // The dialog resolves only after another action has flipped `working`.
    confirmSpy.mockImplementation(() => {
      subscriptionsMock.working.set(true);

      return of(true);
    });

    fixture.componentInstance.confirmRefund(paidInvoice);

    expect(confirmSpy).toHaveBeenCalled();
    expect(invoicesMock.refundInvoice).not.toHaveBeenCalled();
  });

  it('disables the action controls while a mutation is in flight', async () => {
    const fixture = await setup();

    fixture.detectChanges();
    subscriptionsMock.working.set(true);
    fixture.detectChanges();

    const actionButtons = rowActionButtons(fixture.nativeElement);

    expect(actionButtons.length).toBe(2);
    expect(actionButtons.every((button) => button.disabled)).toBe(true);
  });

  it('hides action buttons without the manage permission', async () => {
    hasPermissions.mockReturnValue(false);
    const fixture = await setup();

    fixture.detectChanges();
    expect(rowActionButtons(fixture.nativeElement).length).toBe(0);
  });

  it.each([
    ['an unscheduled', {}, ['period_end', 'immediate']],
    ['a scheduled', { cancelAtPeriodEnd: true }, ['immediate']],
    ['an incomplete', { status: 'incomplete' as const }, ['immediate']]
  ])(
    'offers the cancel modes the server accepts for %s row',
    async (_label, overrides, modes) => {
      subscriptionsMock.subscriptions.set([{ ...activeSub, ...overrides }]);
      const fixture = await setup();

      fixture.detectChanges();

      rowActionButtons(fixture.nativeElement)[0].click();
      fixture.detectChanges();

      const items = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[mat-menu-item]')
      );

      expect(items.map((item) => item.textContent?.trim())).toEqual(
        modes.map((mode) =>
          mode === 'period_end' ? 'Cancel at period end' : 'Cancel immediately'
        )
      );
    }
  );

  it('exposes canCancel/canRefund guards matching server rules', async () => {
    const fixture = await setup();
    const cmp = fixture.componentInstance;

    expect(cmp.canCancel(activeSub)).toBe(true);
    expect(cmp.canCancel({ ...activeSub, status: 'canceled' })).toBe(false);
    expect(cmp.canRefund(paidInvoice)).toBe(true);
    expect(cmp.canRefund({ ...paidInvoice, status: 'refunded' })).toBe(false);
    // A paid invoice of 0 (a trial binding, a zero renewal) has nothing to refund.
    expect(cmp.canRefund({ ...paidInvoice, amountMinor: 0 })).toBe(false);
  });
});
