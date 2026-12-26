import type { MockInstance } from 'vitest';
import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, withAutoCleanupInjectors } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import {
  HttpErrorResponse,
  provideHttpClient,
  withInterceptors
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { defer, of, Subject, throwError } from 'rxjs';
import type {
  CreditBalanceResponse,
  CursorPaginatedResponse,
  InvoiceResponse,
  PlanResponse,
  SubscriptionResponse,
  UsageSummaryResponse
} from '@app/shared/types';
import { DEFAULT_CURSOR_PAGE_SIZE, ErrorKeys } from '@app/shared/constants';
import { errorInterceptor } from '@core/interceptors/error.interceptor';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { LegalJurisdictionService } from '@features/legal/services/legal-jurisdiction.service';
import { storeOverrideWarnings } from '../../../../test-utils/store-override-warnings';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { BILLING_API_V1, BillingService } from '../services/billing.service';
import { BillingStore } from './billing.store';

function page<T>(
  data: T[],
  nextCursor: string | null = null
): CursorPaginatedResponse<T> {
  return {
    data,
    meta: {
      nextCursor,
      hasMore: nextCursor !== null,
      limit: DEFAULT_CURSOR_PAGE_SIZE
    }
  };
}

const proPlan: PlanResponse = {
  id: 'plan-pro',
  key: 'pro',
  name: 'Pro',
  description: 'For growing teams',
  billingMode: 'fixed',
  interval: 'month',
  entitlements: ['reports'],
  limits: null,
  trialDays: 0,
  active: true,
  prices: { paddle: { currency: 'USD', amountMinor: 1200 } },
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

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

const invoice: InvoiceResponse = {
  id: 'inv-1',
  customerId: 'cust-1',
  subscriptionId: 'sub-1',
  provider: 'paddle',
  providerInvoiceRef: 'in_1',
  amountMinor: 1200,
  currency: 'USD',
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

const creditBalance: CreditBalanceResponse = {
  customerId: 'cust-1',
  balanceUnits: 1240,
  updatedAt: '2026-06-01T00:00:00.000Z'
};

const usageSummary: UsageSummaryResponse = {
  periodStart: '2026-06-01T00:00:00.000Z',
  periodEnd: '2026-07-01T00:00:00.000Z',
  unitsSpent: 142
};

const serverError = () =>
  throwError(() => new HttpErrorResponse({ status: 500 }));

describe('BillingStore', () => {
  let billingMock: {
    getPlans: ReturnType<typeof vi.fn>;
    getProducts: ReturnType<typeof vi.fn>;
    getSubscription: ReturnType<typeof vi.fn>;
    getInvoices: ReturnType<typeof vi.fn>;
    getPaymentMethod: ReturnType<typeof vi.fn>;
    getUsage: ReturnType<typeof vi.fn>;
    getCredits: ReturnType<typeof vi.fn>;
    getRegion: ReturnType<typeof vi.fn>;
    checkout: ReturnType<typeof vi.fn>;
    purchase: ReturnType<typeof vi.fn>;
    changePlan: ReturnType<typeof vi.fn>;
    updatePaymentMethod: ReturnType<typeof vi.fn>;
    removePaymentMethod: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
    setRegion: ReturnType<typeof vi.fn>;
  };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
  let legalMock: { setBillingRegion: ReturnType<typeof vi.fn> };

  function createStore() {
    return TestBed.inject(BillingStore);
  }

  beforeEach(() => {
    billingMock = {
      getPlans: vi.fn().mockReturnValue(of([proPlan])),
      getSubscription: vi.fn().mockReturnValue(of(activeSub)),
      getInvoices: vi.fn().mockReturnValue(of(page([invoice]))),
      getPaymentMethod: vi.fn().mockReturnValue(of(null)),
      getUsage: vi.fn().mockReturnValue(of(usageSummary)),
      getCredits: vi.fn().mockReturnValue(of(creditBalance)),
      getRegion: vi.fn().mockReturnValue(
        of({
          region: 'auto',
          detectedProvider: 'paddle',
          effectiveProvider: 'paddle',
          availableProviders: ['paddle', 'yookassa'],
          termsVersion: null
        })
      ),
      checkout: vi
        .fn()
        .mockReturnValue(
          of({ provider: 'paddle', url: 'https://x', sessionRef: 's' })
        ),
      getProducts: vi.fn().mockReturnValue(of([])),
      purchase: vi
        .fn()
        .mockReturnValue(
          of({ provider: 'paddle', url: null, sessionRef: 'ot-1' })
        ),
      changePlan: vi.fn().mockReturnValue(
        of({
          ...activeSub,
          planKey: 'business'
        } satisfies SubscriptionResponse)
      ),
      updatePaymentMethod: vi
        .fn()
        .mockReturnValue(
          of({ provider: 'paddle', url: 'https://pm', sessionRef: 'pm-s' })
        ),
      removePaymentMethod: vi
        .fn()
        .mockReturnValue(of({ ...activeSub, cancelAtPeriodEnd: true })),
      cancel: vi
        .fn()
        .mockReturnValue(of({ ...activeSub, cancelAtPeriodEnd: true })),
      setRegion: vi.fn().mockReturnValue(
        of({
          region: 'ru',
          detectedProvider: 'paddle',
          effectiveProvider: 'yookassa',
          availableProviders: ['paddle', 'yookassa']
        })
      )
    };
    notifyMock = { success: vi.fn(), error: vi.fn() };
    legalMock = { setBillingRegion: vi.fn() };

    TestBed.configureTestingModule({
      providers: [
        BillingStore,
        { provide: BillingService, useValue: billingMock },
        { provide: NotifyService, useValue: notifyMock },
        { provide: LegalJurisdictionService, useValue: legalMock }
      ]
    });
  });

  it('reports each region it loads or changes to the legal links', async () => {
    const store = createStore();

    await store.loadRegion();
    TestBed.tick();

    expect(legalMock.setBillingRegion).toHaveBeenLastCalledWith(store.region());

    await store.setRegion('ru');
    TestBed.tick();

    expect(legalMock.setBillingRegion).toHaveBeenLastCalledWith(
      expect.objectContaining({ region: 'ru' })
    );
  });

  it('loadSettings populates state and derives the current plan', async () => {
    const store = createStore();

    await store.loadSettings();

    expect(store.plans()).toHaveLength(1);
    expect(store.subscription()).toEqual(activeSub);
    expect(store.entities()).toHaveLength(1);
    expect(store.usage()).toEqual(usageSummary);
    expect(store.credits()).toEqual(creditBalance);
    expect(store.currentPlan()?.key).toBe('pro');
    expect(store.hasActiveSubscription()).toBe(true);
    expect(store.pageLoading()).toBe(false);
    expect(store.pageFailed()).toBe(false);
  });

  it.each(['getSubscription', 'getPlans'] as const)(
    'loadSettings marks the page failed without %s, and a retry clears it',
    async (request) => {
      billingMock[request].mockReturnValueOnce(serverError());
      const store = createStore();

      await store.loadSettings();
      expect(store.pageFailed()).toBe(true);

      await store.loadSettings();
      expect(store.pageFailed()).toBe(false);
    }
  );

  it('tells a balance that did not load from one that was never bought', async () => {
    billingMock.getCredits.mockReturnValueOnce(serverError());
    const store = createStore();

    await store.loadSettings();
    expect(store.creditsFailed()).toBe(true);
    expect(store.pageFailed()).toBe(false);

    billingMock.getCredits.mockReturnValueOnce(of(null));
    await store.loadSettings();
    expect(store.creditsFailed()).toBe(false);
    expect(store.credits()).toBeNull();
  });

  it.each(['loadSettings', 'loadPricing'] as const)(
    '%s marks the page failed when only the balance could tell the plan',
    async (load) => {
      billingMock.getSubscription.mockReturnValue(of(null));
      billingMock.getCredits.mockReturnValueOnce(serverError());
      const store = createStore();

      await store[load](true);
      expect(store.pageFailed()).toBe(true);

      await store[load](true);
      expect(store.pageFailed()).toBe(false);
      expect(store.payAsYouGoActive()).toBe(true);
    }
  );

  it('tells a card that did not load from none on file', async () => {
    billingMock.getPaymentMethod.mockReturnValueOnce(serverError());
    const store = createStore();

    await store.loadSettings();
    expect(store.paymentMethodFailed()).toBe(true);
    expect(store.pageFailed()).toBe(false);

    await store.loadSettings();
    expect(store.paymentMethodFailed()).toBe(false);
  });

  it.each(['getSubscription', 'getPlans'] as const)(
    'loadPricing marks the page failed without %s, and a retry clears it',
    async (request) => {
      billingMock[request].mockReturnValueOnce(serverError());
      const store = createStore();

      await store.loadPricing(true);
      expect(store.pageFailed()).toBe(true);

      await store.loadPricing(true);
      expect(store.pageFailed()).toBe(false);
    }
  );

  it('marks a failed invoice load until a load succeeds', async () => {
    billingMock.getInvoices.mockReturnValueOnce(serverError());
    const store = createStore();

    await store.refreshInvoices();
    expect(store.loadFailed()).toBe(true);
    expect(store.loading()).toBe(false);

    await store.refreshInvoices();
    expect(store.loadFailed()).toBe(false);
  });

  it.each([
    ['trialing', true],
    ['active', true],
    ['past_due', true],
    ['incomplete', false],
    ['canceled', false]
  ] as const)('hasActiveSubscription is %s -> %s', async (status, expected) => {
    billingMock.getSubscription.mockReturnValue(
      of({ ...activeSub, status } satisfies SubscriptionResponse)
    );
    const store = createStore();

    await store.loadSettings();

    expect(store.hasActiveSubscription()).toBe(expected);
  });

  it('hasActiveSubscription is false without a subscription', async () => {
    billingMock.getSubscription.mockReturnValue(of(null));
    const store = createStore();

    await store.loadSettings();

    expect(store.hasActiveSubscription()).toBe(false);
  });

  it('loadSettings keeps the slices that loaded when one request fails', async () => {
    billingMock.getCredits.mockReturnValue(throwError(() => new Error('503')));
    const store = createStore();

    await store.loadSettings();

    expect(store.credits()).toBeNull();
    expect(store.plans()).toHaveLength(1);
    expect(store.subscription()).toEqual(activeSub);
    expect(store.entities()).toHaveLength(1);
    expect(store.usage()).toEqual(usageSummary);
    expect(store.pageLoading()).toBe(false);
    expect(notifyMock.error).toHaveBeenCalledTimes(1);
    expect(notifyMock.error).toHaveBeenCalledWith(
      expect.anything(),
      'billing.store.errorLoadFailed'
    );
  });

  it('loadSettings reports a single toast when several requests fail', async () => {
    billingMock.getCredits.mockReturnValue(throwError(() => new Error('503')));
    billingMock.getUsage.mockReturnValue(throwError(() => new Error('503')));
    const store = createStore();

    await store.loadSettings();

    expect(store.plans()).toHaveLength(1);
    expect(notifyMock.error).toHaveBeenCalledTimes(1);
  });

  it('loadPricing skips authed-only calls for anonymous visitors', async () => {
    const store = createStore();

    await store.loadPricing(false);

    expect(billingMock.getPlans).toHaveBeenCalled();
    expect(billingMock.getRegion).not.toHaveBeenCalled();
    expect(billingMock.getSubscription).not.toHaveBeenCalled();
    expect(billingMock.getProducts).not.toHaveBeenCalled();
    expect(billingMock.getCredits).not.toHaveBeenCalled();
  });

  it('loadPricing loads the one-time catalog and the credits for authenticated callers', async () => {
    const store = createStore();

    await store.loadPricing(true);

    expect(billingMock.getProducts).toHaveBeenCalled();
    expect(store.creditUnits()).toBe(creditBalance.balanceUnits);
  });

  it('turns pay as you go on for a positive balance with no entitled subscription', async () => {
    billingMock.getSubscription.mockReturnValue(of(null));
    const store = createStore();

    await store.loadPricing(true);

    expect(store.payAsYouGoActive()).toBe(true);
  });

  it.each([
    ['a balance of 0', 0],
    ['an overdrawn balance', -200]
  ])('keeps pay as you go off with %s', async (_name, balanceUnits) => {
    billingMock.getSubscription.mockReturnValue(of(null));
    billingMock.getCredits.mockReturnValue(
      of({ ...creditBalance, balanceUnits })
    );
    const store = createStore();

    await store.loadPricing(true);

    expect(store.payAsYouGoActive()).toBe(false);
  });

  it('keeps pay as you go off while a subscription is entitled', async () => {
    const store = createStore();

    await store.loadPricing(true);

    expect(store.hasActiveSubscription()).toBe(true);
    expect(store.payAsYouGoActive()).toBe(false);
  });

  it('purchase returns the provider session', async () => {
    const store = createStore();
    const session = await store.purchase({ productKey: 'report-pack' });

    expect(session?.sessionRef).toBe('ot-1');
    expect(billingMock.purchase).toHaveBeenCalledWith({
      productKey: 'report-pack'
    });
    expect(store.working()).toBe(false);
  });

  it('surfaces a purchase error and returns null', async () => {
    billingMock.purchase.mockReturnValue(throwError(() => new Error('boom')));
    const store = createStore();
    const session = await store.purchase({ productKey: 'report-pack' });

    expect(session).toBeNull();
    expect(notifyMock.error).toHaveBeenCalledWith(
      expect.anything(),
      'billing.store.errorPurchaseFailed'
    );
  });

  it('refreshInvoices patches the invoice list', async () => {
    const store = createStore();
    const invoices = await store.refreshInvoices();

    expect(invoices).toHaveLength(1);
    expect(store.entities()).toHaveLength(1);
  });

  it('loadSettings asks for the first page of invoices', async () => {
    billingMock.getInvoices.mockReturnValue(of(page([invoice], 'cur-1')));
    const store = createStore();

    await store.loadSettings();

    expect(billingMock.getInvoices).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: null })
    );
    expect(store.entities()).toHaveLength(1);
    expect(store.hasMore()).toBe(true);
    expect(store.nextCursor()).toBe('cur-1');
  });

  it('loadMoreInvoices appends the next page behind the cursor', async () => {
    billingMock.getInvoices.mockReturnValue(of(page([invoice], 'cur-1')));
    const store = createStore();

    await store.loadSettings();

    const second = { ...invoice, id: 'inv-2' };

    billingMock.getInvoices.mockReturnValue(of(page([second])));
    store.loadMoreInvoices();
    await Promise.resolve();
    await Promise.resolve();

    expect(billingMock.getInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'cur-1' })
    );
    // Appended, not replaced.
    expect(store.entities()).toHaveLength(2);
    expect(store.hasMore()).toBe(false);
  });

  it('ignores loadMoreInvoices once the server reports no more rows', async () => {
    billingMock.getInvoices.mockReturnValue(of(page([invoice])));
    const store = createStore();

    await store.loadSettings();
    const callsAfterLoad = billingMock.getInvoices.mock.calls.length;

    store.loadMoreInvoices();
    await Promise.resolve();

    expect(billingMock.getInvoices).toHaveBeenCalledTimes(callsAfterLoad);
  });

  it('refreshInvoices leaves the page flag alone', async () => {
    const store = createStore();

    await store.loadSettings();
    const pending = new Subject<CursorPaginatedResponse<InvoiceResponse>>();

    billingMock.getInvoices.mockReturnValue(pending);

    const done = store.refreshInvoices();

    expect(store.loading()).toBe(true);
    expect(store.pageLoading()).toBe(false);
    pending.next(page([invoice]));
    pending.complete();
    await done;
  });

  it('declares each store member once', () => {
    expect(storeOverrideWarnings(createStore)).toEqual([]);
  });

  it('refreshInvoices restarts from the first page', async () => {
    billingMock.getInvoices.mockReturnValue(of(page([invoice], 'cur-1')));
    const store = createStore();

    await store.loadSettings();

    await store.refreshInvoices();

    expect(billingMock.getInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: null })
    );
  });

  it('checkout returns the provider session', async () => {
    const store = createStore();
    const session = await store.checkout('pro');

    expect(session?.url).toBe('https://x');
    expect(store.working()).toBe(false);
  });

  it('cancel updates the subscription and notifies success', async () => {
    const store = createStore();
    const ok = await store.cancel('period_end');

    expect(ok).toBe(true);
    expect(store.subscription()?.cancelAtPeriodEnd).toBe(true);
    expect(notifyMock.success).toHaveBeenCalled();
  });

  it('removePaymentMethod drops the card, takes the subscription of the answer and notifies success', async () => {
    billingMock.getPaymentMethod.mockReturnValue(
      of({ id: 'pm-1', provider: 'yookassa', brand: 'Visa', last4: '4242' })
    );
    const store = createStore();

    await store.loadSettings();
    const ok = await store.removePaymentMethod();

    expect(ok).toBe(true);
    expect(store.paymentMethod()).toBeNull();
    expect(store.subscription()?.cancelAtPeriodEnd).toBe(true);
    expect(notifyMock.success).toHaveBeenCalledWith(
      'billing.settings.successCardRemoved'
    );
    expect(store.working()).toBe(false);
  });

  it('removePaymentMethod reports a refusal through the error funnel', async () => {
    const refusal = new HttpErrorResponse({ status: 500 });

    billingMock.removePaymentMethod.mockReturnValue(throwError(() => refusal));
    const store = createStore();

    await expect(store.removePaymentMethod()).resolves.toBe(false);
    expect(notifyMock.error).toHaveBeenCalledWith(
      refusal,
      'billing.store.errorRemoveCardFailed'
    );
    expect(store.working()).toBe(false);
  });

  it('changePlan patches the subscription and refreshes invoices, usage and credits', async () => {
    const changeInvoice = { ...invoice, id: 'inv-2', status: 'refunded' };

    billingMock.getInvoices.mockReturnValue(of(page([invoice, changeInvoice])));
    const store = createStore();

    const ok = await store.changePlan('business');

    expect(ok).toBe(true);
    expect(billingMock.changePlan).toHaveBeenCalledWith('business');
    expect(store.subscription()?.planKey).toBe('business');
    expect(store.entities()).toHaveLength(2);
    expect(billingMock.getUsage).toHaveBeenCalled();
    expect(store.credits()).toEqual(creditBalance);
    expect(notifyMock.success).toHaveBeenCalled();
    expect(store.working()).toBe(false);
  });

  it('surfaces a changePlan error without refreshing invoices', async () => {
    billingMock.changePlan.mockReturnValue(throwError(() => new Error('409')));
    const store = createStore();

    const ok = await store.changePlan('business');

    expect(ok).toBe(false);
    expect(notifyMock.error).toHaveBeenCalled();
    expect(billingMock.getInvoices).not.toHaveBeenCalled();
    expect(store.working()).toBe(false);
  });

  it('startPaymentMethodUpdate returns the provider session', async () => {
    const store = createStore();
    const session = await store.startPaymentMethodUpdate();

    expect(session?.url).toBe('https://pm');
    expect(store.working()).toBe(false);
  });

  it('surfaces a payment-method update error and returns null', async () => {
    billingMock.updatePaymentMethod.mockReturnValue(
      throwError(() => new Error('404'))
    );
    const store = createStore();
    const session = await store.startPaymentMethodUpdate();

    expect(session).toBeNull();
    expect(notifyMock.error).toHaveBeenCalled();
  });

  it('surfaces a checkout error and returns null', async () => {
    billingMock.checkout.mockReturnValue(throwError(() => new Error('boom')));
    const store = createStore();
    const session = await store.checkout('pro');

    expect(session).toBeNull();
    expect(notifyMock.error).toHaveBeenCalled();
  });

  it('setRegion stores the updated region', async () => {
    const store = createStore();

    await store.setRegion('ru');
    expect(store.region()?.effectiveProvider).toBe('yookassa');
  });

  it('stays working until the last of two actions ends', async () => {
    const cancelled = new Subject<SubscriptionResponse>();
    const removed = new Subject<SubscriptionResponse>();

    billingMock.cancel.mockReturnValue(cancelled);
    billingMock.removePaymentMethod.mockReturnValue(removed);
    const store = createStore();
    const cancelling = store.cancel();
    const removing = store.removePaymentMethod();

    cancelled.next(activeSub);
    cancelled.complete();
    await cancelling;

    expect(store.working()).toBe(true);

    removed.next(activeSub);
    removed.complete();
    await removing;

    expect(store.working()).toBe(false);
  });

  describe('after a refusal', () => {
    function refused(status: number, errorKey: string) {
      return throwError(
        () =>
          new HttpErrorResponse({
            status,
            error: { message: 'Refused', errorKey, statusCode: status }
          })
      );
    }

    it('a plan change refused after the payment re-reads the subscription and the invoices', async () => {
      billingMock.changePlan.mockReturnValue(
        refused(409, ErrorKeys.BILLING.PLAN_CHANGE_PAYMENT_CONFLICT)
      );
      billingMock.getInvoices.mockReturnValue(of(page([invoice])));
      const store = createStore();

      const ok = await store.changePlan('business');

      expect(ok).toBe(false);
      expect(billingMock.getSubscription).toHaveBeenCalledTimes(1);
      expect(billingMock.getInvoices).toHaveBeenCalledWith(
        expect.objectContaining({ cursor: null })
      );
      expect(store.entities()).toEqual([invoice]);
      expect(notifyMock.error).toHaveBeenCalledTimes(1);
      expect(store.working()).toBe(false);
    });

    it('a plan change refused for another state re-reads the subscription only', async () => {
      billingMock.changePlan.mockReturnValue(
        refused(409, ErrorKeys.BILLING.SUBSCRIPTION_BUSY)
      );
      const store = createStore();

      await store.changePlan('business');

      expect(billingMock.getSubscription).toHaveBeenCalledTimes(1);
      expect(billingMock.getInvoices).not.toHaveBeenCalled();
    });

    it('a refused cancel shows the cancellation the server already holds', async () => {
      billingMock.cancel.mockReturnValue(
        refused(409, ErrorKeys.BILLING.CANCELLATION_ALREADY_SCHEDULED)
      );
      billingMock.getSubscription.mockReturnValue(
        of({ ...activeSub, cancelAtPeriodEnd: true })
      );
      const store = createStore();

      const ok = await store.cancel('period_end');

      expect(ok).toBe(false);
      expect(store.subscription()?.cancelAtPeriodEnd).toBe(true);
      expect(notifyMock.error).toHaveBeenCalledTimes(1);
    });

    it('a refused checkout re-reads the subscription', async () => {
      billingMock.checkout.mockReturnValue(
        refused(409, ErrorKeys.BILLING.ALREADY_SUBSCRIBED)
      );
      const store = createStore();

      expect(await store.checkout('pro')).toBeNull();
      expect(store.subscription()).toEqual(activeSub);
      expect(billingMock.getPlans).not.toHaveBeenCalled();
    });

    it.each([
      [
        'checkout',
        (store: ReturnType<typeof createStore>) =>
          store.checkout('pro', '2030-01-01')
      ],
      [
        'purchase',
        (store: ReturnType<typeof createStore>) =>
          store.purchase({
            productKey: 'report-pack',
            acceptedTermsVersion: '2030-01-01'
          })
      ]
    ] as const)(
      'a %s refused for stale terms re-reads the region, which has the new version',
      async (route, start) => {
        billingMock[route].mockReturnValue(
          refused(422, ErrorKeys.BILLING.TERMS_NOT_ACCEPTED)
        );
        const newRegion = {
          region: 'auto' as const,
          detectedProvider: 'paddle' as const,
          effectiveProvider: 'paddle' as const,
          availableProviders: ['paddle' as const],
          termsVersion: '2030-02-01'
        };

        billingMock.getRegion.mockReturnValue(of(newRegion));
        const store = createStore();

        expect(await start(store)).toBeNull();
        expect(billingMock.getRegion).toHaveBeenCalledTimes(1);
        expect(store.region()).toEqual(newRegion);
        expect(notifyMock.error).toHaveBeenCalledTimes(1);
      }
    );

    it('a checkout of a gone plan re-reads the plans', async () => {
      billingMock.checkout.mockReturnValue(
        refused(422, ErrorKeys.BILLING.PLAN_NOT_FOUND)
      );
      billingMock.getPlans.mockReturnValue(of([]));
      const store = createStore();

      expect(await store.checkout('pro')).toBeNull();
      expect(billingMock.getPlans).toHaveBeenCalledTimes(1);
      expect(store.plans()).toEqual([]);
      expect(notifyMock.error).toHaveBeenCalledTimes(1);
      expect(store.working()).toBe(false);
    });

    it.each([
      [422, ErrorKeys.BILLING.PRODUCT_NOT_FOUND],
      [409, ErrorKeys.BILLING.PRODUCT_UNAVAILABLE_FOR_PROVIDER]
    ])(
      'a purchase refused with %i %s re-reads the products and the region',
      async (status, errorKey) => {
        billingMock.purchase.mockReturnValue(refused(status, errorKey));
        const store = createStore();

        expect(await store.purchase({ productKey: 'credits-100' })).toBeNull();
        expect(billingMock.getProducts).toHaveBeenCalledTimes(1);
        expect(billingMock.getRegion).toHaveBeenCalledTimes(1);
        expect(notifyMock.error).toHaveBeenCalledTimes(1);
        expect(store.working()).toBe(false);
      }
    );

    it('a purchase refused for its amount re-reads no catalog', async () => {
      billingMock.purchase.mockReturnValue(
        refused(422, ErrorKeys.BILLING.AMOUNT_OUT_OF_RANGE)
      );
      const store = createStore();

      expect(
        await store.purchase({ productKey: 'top-up', amountMinor: 1 })
      ).toBeNull();
      expect(billingMock.getProducts).not.toHaveBeenCalled();
      expect(billingMock.getRegion).not.toHaveBeenCalled();
    });

    it('a payment-method update with no subscription clears the subscription', async () => {
      billingMock.updatePaymentMethod.mockReturnValue(
        refused(404, ErrorKeys.BILLING.NO_ACTIVE_SUBSCRIPTION)
      );
      const store = createStore();

      await store.loadSettings();
      expect(store.subscription()).toEqual(activeSub);
      billingMock.getSubscription.mockReturnValue(of(null));

      expect(await store.startPaymentMethodUpdate()).toBeNull();
      expect(billingMock.getSubscription).toHaveBeenCalledTimes(2);
      expect(store.subscription()).toBeNull();
    });

    it('a refused region change re-reads the region and the subscription', async () => {
      billingMock.setRegion.mockReturnValue(
        refused(409, ErrorKeys.BILLING.REGION_CHANGE_BLOCKED)
      );
      const store = createStore();

      expect(await store.setRegion('ru')).toBe(false);
      expect(billingMock.getRegion).toHaveBeenCalledTimes(1);
      expect(billingMock.getSubscription).toHaveBeenCalledTimes(1);
      expect(store.region()?.region).toBe('auto');
    });

    it('a provider failure reads nothing again', async () => {
      billingMock.cancel.mockReturnValue(
        refused(502, ErrorKeys.BILLING.PROVIDER_ERROR)
      );
      const store = createStore();

      await store.cancel('period_end');

      expect(billingMock.getSubscription).not.toHaveBeenCalled();
    });
  });

  describe('after the user leaves the page', () => {
    const reads = [
      'getPlans',
      'getSubscription',
      'getPaymentMethod',
      'getUsage',
      'getCredits',
      'getRegion',
      'getProducts',
      'getInvoices'
    ] as const;

    @Component({ selector: 'nxs-test-billing', template: '' })
    class BillingPageComponent {
      readonly store = inject(BillingStore);
    }

    @Component({ selector: 'nxs-test-other', template: '' })
    class OtherPageComponent {}

    /** The billing page behind the real router, which ends its store. */
    async function openPage() {
      TestBed.configureTestingModule({
        providers: [
          provideRouter(
            [
              {
                path: 'billing',
                providers: [BillingStore],
                component: BillingPageComponent
              },
              { path: 'other', component: OtherPageComponent }
            ],
            withAutoCleanupInjectors()
          )
        ]
      });
      const harness = await RouterTestingHarness.create();
      const open = async () =>
        (await harness.navigateByUrl('/billing', BillingPageComponent)).store;

      return {
        store: await open(),
        leave: () => harness.navigateByUrl('/other', OtherPageComponent),
        reopen: open
      };
    }

    it.each([
      [
        'loadSettings',
        (store: InstanceType<typeof BillingStore>) => store.loadSettings()
      ],
      [
        'loadPricing',
        (store: InstanceType<typeof BillingStore>) => store.loadPricing(true)
      ]
    ])('%s ends each read and reports nothing', async (_name, load) => {
      const held = new Subject<never>();

      for (const name of reads) billingMock[name].mockReturnValue(held);

      const { store, leave } = await openPage();
      const loaded = load(store);

      expect(held.observed).toBe(true);

      await leave();

      expect(held.observed).toBe(false);

      await loaded;

      expect(notifyMock.error).not.toHaveBeenCalled();
      expect(store.pageFailed()).toBe(false);
      expect(store.productsFailed()).toBe(false);
    });

    it('a region change still reaches the legal links', async () => {
      const answer = new Subject<{ region: string }>();

      billingMock.setRegion.mockReturnValue(answer);
      const { store, leave } = await openPage();
      const changed = store.setRegion('ru');

      await leave();
      answer.next({ region: 'ru' });

      expect(await changed).toBe(true);
      expect(legalMock.setBillingRegion).toHaveBeenCalledExactlyOnceWith({
        region: 'ru'
      });
    });

    it.each([
      [
        'loadSettings',
        (store: InstanceType<typeof BillingStore>) => store.loadSettings()
      ],
      [
        'loadPricing',
        (store: InstanceType<typeof BillingStore>) => store.loadPricing(true)
      ]
    ])(
      '%s of a page opened again waits for the plan change that still runs',
      async (_name, load) => {
        const answer = new Subject<SubscriptionResponse>();
        const business = { ...activeSub, planKey: 'business' };
        const read = vi.fn();

        billingMock.changePlan.mockReturnValue(answer);
        billingMock.getSubscription.mockReturnValue(
          defer(() => {
            read();

            return of(business);
          })
        );
        const { store, leave, reopen } = await openPage();
        const changed = store.changePlan('business');

        await leave();
        const reopened = await reopen();
        const loaded = load(reopened);

        expect(reopened).not.toBe(store);

        expect(reopened.pageLoading()).toBe(true);
        expect(read).not.toHaveBeenCalled();

        answer.next(business);
        await Promise.all([changed, loaded]);

        expect(reopened.subscription()?.planKey).toBe('business');
        expect(reopened.pageLoading()).toBe(false);
      }
    );

    it('a refused cancel is reported once and reads nothing again', async () => {
      const answer = new Subject<never>();
      const reread = new Subject<never>();
      const refusal = new HttpErrorResponse({
        status: 409,
        error: { errorKey: ErrorKeys.BILLING.CANCELLATION_ALREADY_SCHEDULED }
      });

      billingMock.cancel.mockReturnValue(answer);
      billingMock.getSubscription.mockReturnValue(reread);
      const { store, leave } = await openPage();
      const cancelled = store.cancel();

      await leave();
      answer.error(refusal);

      expect(await cancelled).toBe(false);
      expect(notifyMock.error).toHaveBeenCalledExactlyOnceWith(
        refusal,
        'billing.store.errorCancelFailed'
      );
      expect(reread.observed).toBe(false);
    });
  });
});

describe('BillingStore refusal messages', () => {
  let billingMock: {
    setRegion: ReturnType<typeof vi.fn>;
    changePlan: ReturnType<typeof vi.fn>;
    getSubscription: ReturnType<typeof vi.fn>;
    getRegion: ReturnType<typeof vi.fn>;
    getInvoices: ReturnType<typeof vi.fn>;
  };
  let snackBarMock: { open: ReturnType<typeof vi.fn> };

  function refusal(errorKey: string, message: string): HttpErrorResponse {
    return new HttpErrorResponse({
      status: 409,
      error: { message, errorKey, statusCode: 409 }
    });
  }

  beforeEach(() => {
    billingMock = {
      setRegion: vi.fn(),
      changePlan: vi.fn(),
      getSubscription: vi.fn().mockReturnValue(of(null)),
      getRegion: vi.fn().mockReturnValue(of(null)),
      getInvoices: vi.fn().mockReturnValue(of(page([])))
    };
    snackBarMock = { open: vi.fn() };

    TestBed.configureTestingModule({
      imports: [TranslocoTestingModuleWithLangs],
      providers: [
        BillingStore,
        { provide: BillingService, useValue: billingMock },
        { provide: MatSnackBar, useValue: snackBarMock }
      ]
    });
  });

  it('shows the reason of a refused region change, not the generic fallback', async () => {
    billingMock.setRegion.mockReturnValue(
      throwError(() =>
        refusal(
          ErrorKeys.BILLING.REGION_CHANGE_BLOCKED,
          'Cancel the current subscription before changing your billing region.'
        )
      )
    );

    const ok = await TestBed.inject(BillingStore).setRegion('ru');

    expect(ok).toBe(false);
    expect(snackBarMock.open).toHaveBeenCalledTimes(1);
    expect(snackBarMock.open).toHaveBeenCalledWith(
      'Cancel your current subscription before you change the billing region',
      'Close'
    );
  });

  it('shows the reason of a plan change refused after the payment, not an invitation to retry', async () => {
    billingMock.changePlan.mockReturnValue(
      throwError(() =>
        refusal(
          ErrorKeys.BILLING.PLAN_CHANGE_PAYMENT_CONFLICT,
          'This subscription changed while the payment was in flight; the plan was not switched. Any amount charged is on your invoices.'
        )
      )
    );

    const ok = await TestBed.inject(BillingStore).changePlan('business');

    expect(ok).toBe(false);
    expect(snackBarMock.open).toHaveBeenCalledTimes(1);
    expect(snackBarMock.open).toHaveBeenCalledWith(
      'The subscription changed while the payment was in progress, so the plan was not switched. Any amount charged is on your invoices.',
      'Close'
    );
  });
});

describe('Billing requests through the error interceptor', () => {
  type Store = InstanceType<typeof BillingStore>;

  let httpMock: HttpTestingController;
  let notifyError: MockInstance<NotifyService['error']>;
  let notifyWarn: MockInstance<NotifyService['warn']>;

  // The interceptor shows its message in a later macrotask.
  function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve));
  }

  function refuse(method: string, path: string): void {
    httpMock
      .expectOne(
        (request) =>
          request.method === method &&
          request.url === `${BILLING_API_V1}${path}`
      )
      .flush(
        { message: 'Refused', statusCode: 409 },
        { status: 409, statusText: 'Conflict' }
      );
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TranslocoTestingModuleWithLangs],
      providers: [
        provideHttpClient(withInterceptors([errorInterceptor])),
        provideHttpClientTesting(),
        BillingStore,
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        {
          provide: AuthStore,
          useValue: { setRules: vi.fn(), setMfaMandatory: vi.fn() }
        },
        {
          provide: LegalJurisdictionService,
          useValue: { setBillingRegion: vi.fn() }
        }
      ]
    });
    httpMock = TestBed.inject(HttpTestingController);
    const notify = TestBed.inject(NotifyService);

    notifyError = vi.spyOn(notify, 'error');
    notifyWarn = vi.spyOn(notify, 'warn');
  });

  afterEach(() => httpMock.verify());

  it.each<
    [
      string,
      (store: Store) => Promise<unknown>,
      string,
      string,
      string,
      string[]
    ]
  >([
    [
      'loadPlans',
      (store) => store.loadPlans(),
      'GET',
      '/plans',
      'billing.store.errorLoadFailed',
      []
    ],
    [
      'loadRegion',
      (store) => store.loadRegion(),
      'GET',
      '/region',
      'billing.store.errorLoadFailed',
      []
    ],
    [
      'loadProducts',
      (store) => store.loadProducts(),
      'GET',
      '/products',
      'billing.store.errorLoadFailed',
      []
    ],
    [
      'refreshSubscription',
      (store) => store.refreshSubscription(),
      'GET',
      '/subscription',
      'billing.store.errorLoadFailed',
      []
    ],
    [
      'refreshInvoices',
      (store) => store.refreshInvoices(),
      'GET',
      '/invoices',
      'billing.store.errorLoadFailed',
      []
    ],
    [
      'checkout',
      (store) => store.checkout('pro'),
      'POST',
      '/checkout',
      'billing.store.errorCheckoutFailed',
      ['/subscription']
    ],
    [
      'purchase',
      (store) => store.purchase({ productKey: 'report-pack' }),
      'POST',
      '/purchase',
      'billing.store.errorPurchaseFailed',
      ['/products', '/region']
    ],
    [
      'changePlan',
      (store) => store.changePlan('business'),
      'POST',
      '/subscription/change',
      'billing.store.errorChangeFailed',
      ['/subscription']
    ],
    [
      'startPaymentMethodUpdate',
      (store) => store.startPaymentMethodUpdate(),
      'POST',
      '/payment-method',
      'billing.store.errorPaymentMethodFailed',
      ['/subscription']
    ],
    [
      'cancel',
      (store) => store.cancel(),
      'POST',
      '/subscription/cancel',
      'billing.store.errorCancelFailed',
      ['/subscription']
    ],
    [
      'setRegion',
      (store) => store.setRegion('ru'),
      'PUT',
      '/region',
      'billing.store.errorRegionFailed',
      ['/subscription', '/region']
    ]
  ])(
    'a refused %s shows one notification and re-reads what it refused',
    async (_name, run, method, path, fallbackKey, rereads) => {
      const done = run(TestBed.inject(BillingStore));

      refuse(method, path);
      await settle();

      for (const reread of rereads) {
        httpMock
          .expectOne(
            (request) =>
              request.method === 'GET' &&
              request.url === `${BILLING_API_V1}${reread}`
          )
          .flush(null);
      }

      await done;
      await settle();

      expect(notifyWarn).not.toHaveBeenCalled();
      expect(notifyError).toHaveBeenCalledTimes(1);
      expect(notifyError).toHaveBeenCalledWith(
        expect.objectContaining({ status: 409 }),
        fallbackKey
      );
    }
  );

  it('a settings load with every read refused shows one notification', async () => {
    const done = TestBed.inject(BillingStore).loadSettings();

    httpMock
      .expectOne((request) => request.url === `${BILLING_API_V1}/invoices`)
      .flush(page([invoice]));

    for (const path of [
      '/subscription',
      '/payment-method',
      '/usage',
      '/credits',
      '/plans',
      '/region'
    ]) {
      refuse('GET', path);
    }

    await done;
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it('a settings load keeps the page flag on until every read lands', async () => {
    const store = TestBed.inject(BillingStore);
    const done = store.loadSettings();

    httpMock
      .expectOne((request) => request.url === `${BILLING_API_V1}/invoices`)
      .flush(page([invoice]));
    await Promise.resolve();
    await Promise.resolve();

    expect(store.loading()).toBe(false);
    expect(store.pageLoading()).toBe(true);

    for (const [path, body] of [
      ['/subscription', activeSub],
      ['/payment-method', null],
      ['/usage', usageSummary],
      ['/credits', creditBalance],
      ['/plans', [proPlan]],
      ['/region', null]
    ] as const) {
      httpMock
        .expectOne((request) => request.url === `${BILLING_API_V1}${path}`)
        .flush(body);
    }

    await done;

    expect(store.pageLoading()).toBe(false);
  });

  it('a refused next page of invoices shows one notification', async () => {
    const store = TestBed.inject(BillingStore);
    const firstPage = store.refreshInvoices();

    httpMock
      .expectOne((request) => request.url === `${BILLING_API_V1}/invoices`)
      .flush(page([invoice], 'cur-1'));
    await firstPage;

    store.loadMoreInvoices();
    refuse('GET', '/invoices');
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
  });

  it('a refused proration preview shows no notification, because the dialog shows it', async () => {
    TestBed.inject(BillingService)
      .previewChange('business')
      .subscribe({ error: vi.fn() });
    refuse('POST', '/subscription/change/preview');
    await settle();

    expect(notifyError).not.toHaveBeenCalled();
  });

  it('a refused entitlements read keeps the interceptor notification, because no caller shows it', async () => {
    TestBed.inject(BillingService)
      .getEntitlements()
      .subscribe({ error: vi.fn() });
    refuse('GET', '/entitlements');
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
  });
});
