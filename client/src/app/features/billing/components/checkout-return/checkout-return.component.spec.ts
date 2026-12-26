import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import type {
  InvoiceResponse,
  PlanResponse,
  SubscriptionResponse
} from '@app/shared/types';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import {
  PADDLE_TRANSACTION_PARAM,
  PaddleCheckoutService
} from '../../services/paddle-checkout.service';
import { BillingStore } from '../../store/billing.store';
import {
  readPendingPurchase,
  storePendingPurchase
} from '../../utils/pending-purchase';
import { CheckoutReturnComponent } from './checkout-return.component';

const proPlan: PlanResponse = {
  id: 'plan-pro',
  key: 'pro',
  name: 'Pro',
  description: null,
  billingMode: 'fixed',
  interval: 'month',
  entitlements: [],
  limits: null,
  trialDays: 0,
  active: true,
  prices: {},
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const activeSub = {
  currentPeriodEnd: '2026-07-01T00:00:00.000Z'
} as SubscriptionResponse;

const paidPurchaseInvoice = {
  id: 'inv-1',
  providerInvoiceRef: 'session-1',
  status: 'paid',
  kind: 'one_time'
} as InvoiceResponse;

describe('CheckoutReturnComponent', () => {
  let fixture: ComponentFixture<CheckoutReturnComponent>;
  let storeMock: {
    plans: ReturnType<typeof signal<PlanResponse[]>>;
    currentPlan: ReturnType<typeof signal<PlanResponse | null>>;
    subscription: ReturnType<typeof signal<SubscriptionResponse | null>>;
    hasActiveSubscription: ReturnType<typeof signal<boolean>>;
    refreshSubscription: ReturnType<typeof vi.fn>;
    refreshInvoices: ReturnType<typeof vi.fn>;
    loadPlans: ReturnType<typeof vi.fn>;
  };

  let paddleOpen: ReturnType<typeof vi.fn>;
  let router: Router;

  beforeEach(() => {
    paddleOpen = vi.fn();
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  async function setup(
    mode: 'success' | 'cancel',
    active: boolean,
    {
      invoices = [],
      transactionId,
      subscription = activeSub
    }: {
      invoices?: InvoiceResponse[];
      transactionId?: string;
      subscription?: SubscriptionResponse;
    } = {}
  ): Promise<void> {
    storeMock = {
      plans: signal<PlanResponse[]>(active ? [proPlan] : []),
      currentPlan: signal<PlanResponse | null>(active ? proPlan : null),
      subscription: signal<SubscriptionResponse | null>(
        active ? subscription : null
      ),
      hasActiveSubscription: signal(active),
      refreshSubscription: vi
        .fn()
        .mockResolvedValue(active ? subscription : null),
      refreshInvoices: vi.fn().mockResolvedValue(invoices),
      loadPlans: vi.fn().mockResolvedValue(undefined)
    };

    await TestBed.configureTestingModule({
      imports: [CheckoutReturnComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        provideRouter([]),
        { provide: BillingStore, useValue: storeMock },
        { provide: PaddleCheckoutService, useValue: { open: paddleOpen } }
      ]
    }).compileComponents();

    router = TestBed.inject(Router);

    if (transactionId) {
      await router.navigateByUrl(
        `/?${PADDLE_TRANSACTION_PARAM}=${transactionId}`
      );
    }

    vi.spyOn(router, 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(CheckoutReturnComponent);
    fixture.componentRef.setInput('mode', mode);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('confirms an active subscription on success return', async () => {
    await setup('success', true);
    expect(storeMock.refreshSubscription).toHaveBeenCalled();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Pro');
  });

  it('names the trial end as the next billing day of a trial', async () => {
    await setup('success', true, {
      subscription: {
        ...activeSub,
        status: 'trialing',
        trialEnd: '2026-06-15T00:00:00.000Z'
      }
    });
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Next billing on Jun 15, 2026');
    expect(text).not.toContain('Jul 1, 2026');
  });

  it('shows the canceled state without polling on cancel return', async () => {
    await setup('cancel', false);
    expect(storeMock.refreshSubscription).not.toHaveBeenCalled();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Checkout canceled');
  });

  it('confirms a one-time purchase by its provider payment reference and clears the hand-off', async () => {
    storePendingPurchase({
      sessionRef: 'session-1',
      productName: 'Report pack',
      amountMinor: 500,
      currency: 'USD'
    });

    await setup('success', false, { invoices: [paidPurchaseInvoice] });

    expect(storeMock.refreshInvoices).toHaveBeenCalled();
    expect(storeMock.refreshSubscription).not.toHaveBeenCalled();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

    expect(text).toContain('Thank you for your purchase!');
    expect(text).toContain('Report pack');
    expect(text).toContain('$5.00');
    expect(readPendingPurchase()).toBeNull();
  });

  it('keeps polling subscription-style when no purchase is pending', async () => {
    await setup('success', true, { invoices: [paidPurchaseInvoice] });
    expect(storeMock.refreshSubscription).toHaveBeenCalled();
    expect(storeMock.refreshInvoices).not.toHaveBeenCalled();
  });

  it.each([
    ['refreshSubscription', false],
    ['refreshInvoices', true]
  ] as const)(
    'stops the polling of %s when the user leaves during a read',
    async (read, purchased) => {
      if (purchased) {
        storePendingPurchase({
          sessionRef: 'session-1',
          productName: 'Report pack',
          amountMinor: 500,
          currency: 'USD'
        });
      }

      await setup('success', false);
      fixture.destroy();
      vi.useFakeTimers();

      try {
        const held = Promise.withResolvers<InvoiceResponse[]>();

        storeMock[read].mockClear().mockReturnValue(held.promise);
        fixture = TestBed.createComponent(CheckoutReturnComponent);
        fixture.detectChanges();
        expect(storeMock[read]).toHaveBeenCalledTimes(1);

        fixture.destroy();
        held.resolve([]);
        await vi.runAllTimersAsync();

        expect(storeMock[read]).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('clears a stale purchase hand-off on a cancel return', async () => {
    storePendingPurchase({
      sessionRef: 'session-9',
      productName: 'Donation',
      amountMinor: 1500,
      currency: 'USD'
    });
    await setup('cancel', false);
    expect(readPendingPurchase()).toBeNull();
  });

  describe('with a Paddle transaction id', () => {
    it('opens the Paddle checkout and does not poll while it is open', async () => {
      paddleOpen.mockReturnValue(new Promise(() => undefined));

      await setup('success', true, {
        invoices: [],
        transactionId: 'txn_01abc'
      });

      expect(paddleOpen).toHaveBeenCalledWith('txn_01abc');
      expect(storeMock.refreshSubscription).not.toHaveBeenCalled();
      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text).toContain('Opening the payment form');
    });

    it('drops the transaction id and polls after the payment completes', async () => {
      paddleOpen.mockResolvedValue('completed');

      await setup('success', true, {
        invoices: [],
        transactionId: 'txn_01abc'
      });

      expect(router.navigate).toHaveBeenCalledWith([], {
        queryParams: { [PADDLE_TRANSACTION_PARAM]: null },
        queryParamsHandling: 'merge',
        replaceUrl: true
      });
      expect(storeMock.refreshSubscription).toHaveBeenCalled();
      // The checkout promise chain is not a task that whenStable() waits for.
      await vi.waitFor(() =>
        expect((fixture.nativeElement as HTMLElement).textContent).toContain(
          'Pro'
        )
      );
    });

    it('goes to the cancel page when the buyer closes the checkout', async () => {
      paddleOpen.mockResolvedValue('closed');

      await setup('success', false, {
        invoices: [],
        transactionId: 'txn_01abc'
      });

      expect(router.navigate).toHaveBeenCalledWith(['/billing/cancel'], {
        replaceUrl: true
      });
      expect(storeMock.refreshSubscription).not.toHaveBeenCalled();
    });

    it('stays on the open page when the checkout closes after the user left', async () => {
      const checkout = Promise.withResolvers<'closed'>();

      storePendingPurchase({
        sessionRef: 'txn_01abc',
        productName: 'Report pack',
        amountMinor: 500,
        currency: 'USD'
      });
      paddleOpen.mockReturnValue(checkout.promise);
      await setup('success', false, { transactionId: 'txn_01abc' });

      fixture.destroy();
      checkout.resolve('closed');
      await vi.waitFor(() => expect(readPendingPurchase()).toBeNull());

      expect(router.navigate).not.toHaveBeenCalled();
    });

    it('keeps a newer purchase when an abandoned checkout closes', async () => {
      const checkout = Promise.withResolvers<'closed'>();
      const newer = {
        sessionRef: 'txn_02def',
        productName: 'Report pack',
        amountMinor: 500,
        currency: 'USD'
      };

      paddleOpen.mockReturnValue(checkout.promise);
      await setup('success', false, { transactionId: 'txn_01abc' });

      fixture.destroy();
      storePendingPurchase(newer);
      checkout.resolve('closed');
      await checkout.promise;
      await Promise.resolve();

      expect(readPendingPurchase()).toEqual(newer);
      expect(router.navigate).not.toHaveBeenCalled();
    });

    it('shows the unavailable state and clears the purchase hand-off', async () => {
      storePendingPurchase({
        sessionRef: 'txn_01abc',
        productName: 'Report pack',
        amountMinor: 500,
        currency: 'USD'
      });
      paddleOpen.mockResolvedValue('unavailable');

      await setup('success', false, {
        invoices: [],
        transactionId: 'txn_01abc'
      });

      const text = (fixture.nativeElement as HTMLElement).textContent ?? '';

      expect(text).toContain('Payment form unavailable');
      expect(storeMock.refreshInvoices).not.toHaveBeenCalled();
      expect(readPendingPurchase()).toBeNull();
    });
  });
});
