import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { provideRouter, Router } from '@angular/router';
import { signal } from '@angular/core';
import { ViewportScroller } from '@angular/common';
import type {
  BillingRegionResponse,
  PlanResponse,
  ProductResponse,
  SubscriptionResponse
} from '@app/shared/types';
import { AuthStore } from '@features/auth/store/auth.store';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';
import { CheckoutRedirectService } from '../../services/checkout-redirect.service';
import { SubscriptionCancelService } from '../../services/subscription-cancel.service';
import { BillingStore } from '../../store/billing.store';
import {
  readPendingPurchase,
  storePendingPurchase
} from '../../utils/pending-purchase';
import { PricingPageComponent } from './pricing-page.component';

function plan(key: string, name: string, amountMinor: number): PlanResponse {
  return {
    id: `plan-${key}`,
    key,
    name,
    description: null,
    billingMode: 'fixed',
    interval: 'month',
    entitlements: [],
    limits: null,
    trialDays: 0,
    active: true,
    prices: { paddle: { currency: 'USD', amountMinor } },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z'
  };
}

const usagePlan: PlanResponse = {
  ...plan('usage', 'Pay as you go', 0),
  billingMode: 'usage',
  prices: {
    paddle: { currency: 'USD', amountMinor: 0 }
  }
};

const reportPack: ProductResponse = {
  id: 'prod-report-pack',
  key: 'report-pack',
  name: 'Report pack',
  description: '30 days of reports access',
  type: 'sku',
  prices: { paddle: { currency: 'USD', amountMinor: 500 } },
  grant: { entitlement: 'reports', durationDays: 30 },
  active: true,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

function creditPack(credits: number, amountMinor: number): ProductResponse {
  return {
    ...reportPack,
    id: `prod-credits-${credits}`,
    key: `credits-${credits}`,
    name: `${credits} credits`,
    type: 'credits',
    prices: { paddle: { currency: 'USD', amountMinor } },
    grant: { credits }
  };
}

const donation: ProductResponse = {
  id: 'prod-donation',
  key: 'donation',
  name: 'Donation',
  description: 'Support the project',
  type: 'custom',
  prices: {
    paddle: { currency: 'USD', minAmountMinor: 100, maxAmountMinor: 50000 }
  },
  grant: null,
  active: true,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

describe('PricingPageComponent', () => {
  let fixture: ComponentFixture<PricingPageComponent>;
  let storeMock: {
    plans: ReturnType<typeof signal<PlanResponse[]>>;
    products: ReturnType<typeof signal<ProductResponse[]>>;
    subscription: ReturnType<typeof signal<SubscriptionResponse | null>>;
    hasActiveSubscription: ReturnType<typeof signal<boolean>>;
    payAsYouGoActive: ReturnType<typeof signal<boolean>>;
    region: ReturnType<typeof signal<BillingRegionResponse | null>>;
    pageLoading: ReturnType<typeof signal<boolean>>;
    pageFailed: ReturnType<typeof signal<boolean>>;
    productsFailed: ReturnType<typeof signal<boolean>>;
    working: ReturnType<typeof signal<boolean>>;
    loadPricing: ReturnType<typeof vi.fn>;
    checkout: ReturnType<typeof vi.fn>;
    purchase: ReturnType<typeof vi.fn>;
  };
  let authMock: { isAuthenticated: ReturnType<typeof signal<boolean>> };
  let router: Router;
  let redirectMock: { redirect: ReturnType<typeof vi.fn> };
  let cancelMock: { confirmAndCancel: ReturnType<typeof vi.fn> };

  afterEach(() => {
    sessionStorage.clear();
  });

  async function setup(
    authenticated: boolean,
    products: ProductResponse[] = []
  ): Promise<void> {
    storeMock = {
      plans: signal<PlanResponse[]>([
        plan('free', 'Free', 0),
        plan('pro', 'Pro', 1200),
        plan('business', 'Business', 2900)
      ]),
      products: signal<ProductResponse[]>(products),
      subscription: signal<SubscriptionResponse | null>(null),
      hasActiveSubscription: signal(false),
      payAsYouGoActive: signal(false),
      region: signal<BillingRegionResponse | null>(null),
      pageLoading: signal(false),
      pageFailed: signal(false),
      productsFailed: signal(false),
      working: signal(false),
      loadPricing: vi.fn().mockResolvedValue(undefined),
      checkout: vi.fn().mockResolvedValue(null),
      purchase: vi.fn().mockResolvedValue(null)
    };
    authMock = { isAuthenticated: signal(authenticated) };
    redirectMock = { redirect: vi.fn() };
    cancelMock = { confirmAndCancel: vi.fn().mockResolvedValue(true) };

    await TestBed.configureTestingModule({
      imports: [PricingPageComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        { provide: BillingStore, useValue: storeMock },
        { provide: AuthStore, useValue: authMock },
        provideRouter([]),
        { provide: CheckoutRedirectService, useValue: redirectMock },
        { provide: SubscriptionCancelService, useValue: cancelMock }
      ]
    }).compileComponents();

    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);

    fixture = TestBed.createComponent(PricingPageComponent);
    fixture.detectChanges();
  }

  it('loads pricing on init and renders three tiers', async () => {
    await setup(true);
    expect(storeMock.loadPricing).toHaveBeenCalledWith(true);
    const cards = fixture.nativeElement.querySelectorAll('nxs-plan-card');

    expect(cards.length).toBe(3);
  });

  it('shows a retry in place of the plans after a failed load', async () => {
    await setup(true);
    storeMock.pageFailed.set(true);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelectorAll('.plan-layout')).toHaveLength(
      0
    );

    fixture.nativeElement.querySelector('.empty-retry').click();

    expect(storeMock.loadPricing).toHaveBeenCalledTimes(2);
  });

  it('keeps the "Top up credits" anchor on products that did not load', async () => {
    await setup(true);
    storeMock.productsFailed.set(true);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('#one-time-purchases .empty-retry')
    ).not.toBeNull();
  });

  function renderedCards(): {
    name: string;
    current: boolean;
    action: string | null;
  }[] {
    const cards: HTMLElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('nxs-plan-card')
    );

    return cards.map((card) => ({
      name: card.querySelector('.plan-name')?.textContent?.trim() ?? '',
      current: card.querySelector('.current-badge') !== null,
      action:
        card.querySelector('.plan-action button')?.textContent?.trim() ?? null
    }));
  }

  function showSubscription(
    status: SubscriptionResponse['status'],
    entitled: boolean,
    overrides: Partial<SubscriptionResponse> = {}
  ): void {
    storeMock.subscription.set({
      id: 'sub-1',
      customerId: 'cus-1',
      planKey: 'pro',
      provider: 'yookassa',
      billingMode: 'fixed',
      status,
      lifecycleOwner: 'self',
      currentPeriodStart: '2024-01-01T00:00:00.000Z',
      currentPeriodEnd: '2024-02-01T00:00:00.000Z',
      cancelAtPeriodEnd: false,
      trialEnd: null,
      paymentMethodId: null,
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
      ...overrides
    });
    storeMock.hasActiveSubscription.set(entitled);
    fixture.detectChanges();
  }

  it('keeps Free current and offers Pro again for an unpaid incomplete Pro checkout', async () => {
    await setup(true);
    showSubscription('incomplete', false);

    expect(renderedCards()).toEqual([
      { name: 'Free', current: true, action: null },
      { name: 'Pro', current: false, action: 'Choose' },
      { name: 'Business', current: false, action: 'Choose' }
    ]);
  });

  it('marks the plan of a past_due subscription as current', async () => {
    await setup(true);
    showSubscription('past_due', true);

    expect(renderedCards()).toEqual([
      { name: 'Free', current: false, action: 'Switch to the free plan' },
      { name: 'Pro', current: true, action: null },
      { name: 'Business', current: false, action: 'Change plan' }
    ]);
  });

  function modeToggle(): HTMLElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector('.mode-toggle');
  }

  function chooseMode(label: string): void {
    const buttons: HTMLButtonElement[] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '.mode-toggle button'
      )
    );

    buttons.find((button) => button.textContent?.trim() === label)?.click();
    fixture.detectChanges();
  }

  it('shows no mode toggle when the catalog has no usage plan', async () => {
    await setup(true);

    expect(modeToggle()).toBeNull();
  });

  it('switches the paid tiers between the subscription and pay as you go', async () => {
    await setup(true, [creditPack(500, 50000), creditPack(1000, 90000)]);
    storeMock.plans.update((plans) => [...plans, usagePlan]);
    fixture.detectChanges();

    expect(renderedCards().map(({ name }) => name)).toEqual([
      'Free',
      'Pro',
      'Business'
    ]);
    expect(fixture.nativeElement.querySelector('.usage-how')).toBeNull();

    chooseMode('Pay as you go');

    expect(renderedCards()).toEqual([
      { name: 'Free', current: true, action: null },
      { name: 'Pay as you go', current: false, action: 'Top up credits' }
    ]);
    // The cheapest pack prices a unit: 90000 minor units for 1000 credits.
    expect(
      fixture.nativeElement.querySelector('.paid-grid .plan-price')?.textContent
    ).toMatch(/from\s*\$0\.90\s*\/ unit/);
    expect(
      fixture.nativeElement.querySelector('.usage-how')?.textContent
    ).toContain('All capabilities work while your balance is above 0.');
  });

  it('sends a Free user to the credit packs instead of a checkout of pay as you go', async () => {
    await setup(true, [creditPack(500, 50000)]);
    const scroll = vi
      .spyOn(TestBed.inject(ViewportScroller), 'scrollToAnchor')
      .mockReturnValue(undefined);

    storeMock.plans.update((plans) => [...plans, usagePlan]);
    fixture.detectChanges();
    chooseMode('Pay as you go');

    (fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('.paid-grid .plan-action button')!
      .click();

    expect(scroll).toHaveBeenCalledWith('one-time-purchases');
    expect(storeMock.checkout).not.toHaveBeenCalled();
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '#one-time-purchases'
      )
    ).not.toBeNull();
  });

  it('opens on the pay as you go tiers while the credit balance keeps it on', async () => {
    await setup(true);
    storeMock.plans.update((plans) => [...plans, usagePlan]);
    storeMock.payAsYouGoActive.set(true);
    fixture.detectChanges();

    expect(renderedCards()).toEqual([
      { name: 'Free', current: false, action: 'Choose' },
      { name: 'Pay as you go', current: true, action: null }
    ]);
  });

  it('returns a subscriber to Free through the confirmed cancel', async () => {
    await setup(true);
    showSubscription('active', true);

    fixture.componentInstance.onChoose('free');

    expect(cancelMock.confirmAndCancel).toHaveBeenCalledTimes(1);
    expect(storeMock.checkout).not.toHaveBeenCalled();
  });

  it('shows the day of a scheduled return to Free instead of the action', async () => {
    await setup(true);
    showSubscription('active', true, { cancelAtPeriodEnd: true });

    const free = (fixture.nativeElement as HTMLElement).querySelector(
      '.free-column nxs-plan-card'
    );

    expect(free?.querySelector('button')).toBeNull();
    expect(free?.querySelector('.plan-note')?.textContent).toContain('From');
  });

  it('names the trial end as the day a cancelled trial returns to Free', async () => {
    await setup(true);
    showSubscription('trialing', true, {
      cancelAtPeriodEnd: true,
      trialEnd: '2024-01-15T00:00:00.000Z'
    });

    const note = (fixture.nativeElement as HTMLElement).querySelector(
      '.free-column nxs-plan-card .plan-note'
    );

    expect(note?.textContent).toContain('From Jan 15, 2024');
    expect(note?.textContent).not.toContain('Feb 1, 2024');
  });

  it('shows the region control in the page header', async () => {
    await setup(true);
    storeMock.region.set({
      region: 'auto',
      detectedProvider: 'paddle',
      effectiveProvider: 'paddle',
      termsVersion: null,
      availableProviders: ['paddle', 'yookassa']
    });
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '.pricing-header .region-control'
      )
    ).not.toBeNull();
  });

  function manageBillingLink(): HTMLAnchorElement | null {
    return (fixture.nativeElement as HTMLElement).querySelector(
      '.pricing-header a[href="/billing/settings"]'
    );
  }

  it('links a signed-in user to billing settings from the page header', async () => {
    await setup(true);

    expect(manageBillingLink()?.textContent).toContain('Manage billing');
  });

  it('shows no billing settings link to an anonymous visitor', async () => {
    await setup(false);

    expect(manageBillingLink()).toBeNull();
  });

  // Plan "Choose" and product "Buy". The donation pay button also waits for an
  // amount, so its presets carry the disabled state instead.
  function actionButtons(): HTMLButtonElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '.plan-action button, nxs-product-card button'
      )
    );
  }

  function donationPresets(): HTMLButtonElement[] {
    return Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '.amount-presets button'
      )
    );
  }

  it('disables every purchase action and shows a notice when the effective provider is off', async () => {
    await setup(true, [reportPack, donation]);
    storeMock.region.set({
      region: 'auto',
      detectedProvider: 'paddle',
      effectiveProvider: 'paddle',
      termsVersion: null,
      availableProviders: ['yookassa']
    });
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const notice = host.querySelector('.payments-unavailable');

    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain(
      'Payments are temporarily unavailable in your billing region.'
    );
    const buttons = actionButtons();

    expect(buttons.length).toBe(3);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    expect(donationPresets().length).toBeGreaterThan(0);
    expect(donationPresets().every((button) => button.disabled)).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('nxs-donation-card .pay-btn')
        ?.disabled
    ).toBe(true);
  });

  it('keeps the purchase actions enabled while the region is unknown', async () => {
    await setup(true, [reportPack, donation]);

    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.payments-unavailable')).toBeNull();
    const buttons = actionButtons();

    expect(buttons.length).toBe(3);
    expect(buttons.some((button) => button.disabled)).toBe(false);
    expect(donationPresets().some((button) => button.disabled)).toBe(false);
  });

  it('keeps the purchase actions enabled when the effective provider is on', async () => {
    await setup(true, [reportPack]);
    storeMock.region.set({
      region: 'auto',
      detectedProvider: 'paddle',
      effectiveProvider: 'paddle',
      termsVersion: null,
      availableProviders: ['paddle']
    });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.payments-unavailable')
    ).toBeNull();
    expect(actionButtons().some((button) => button.disabled)).toBe(false);
  });

  it('routes anonymous visitors to login on choose', async () => {
    await setup(false);
    fixture.componentInstance.onChoose('pro');
    expect(router.navigate).toHaveBeenCalledWith(
      ['/login'],
      expect.objectContaining({
        queryParams: { returnUrl: '/billing/plans' }
      })
    );
    expect(storeMock.checkout).not.toHaveBeenCalled();
  });

  it('starts checkout for authenticated users on choose', async () => {
    await setup(true);
    fixture.componentInstance.onChoose('pro');
    // No region read yet, so no terms version to send.
    expect(storeMock.checkout).toHaveBeenCalledWith('pro', undefined);
  });

  describe('consent to the terms', () => {
    function showTerms(termsVersion: string | null): void {
      storeMock.region.set({
        region: 'auto',
        detectedProvider: 'paddle',
        effectiveProvider: 'paddle',
        termsVersion,
        availableProviders: ['paddle', 'yookassa']
      });
      fixture.detectChanges();
    }

    function consent(): HTMLElement | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        '.terms-consent'
      );
    }

    function accept(): void {
      consent()
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.click();
      fixture.detectChanges();
    }

    it('shows no consent and sends no version while the terms are a draft', async () => {
      await setup(true, [reportPack]);
      showTerms(null);

      expect(consent()).toBeNull();
      expect(actionButtons().some((button) => button.disabled)).toBe(false);
    });

    it('holds every purchase action until the buyer accepts the published terms', async () => {
      await setup(true, [reportPack, donation]);
      showTerms('2030-01-01');

      expect(consent()?.textContent).toContain('I accept the terms of service');
      expect(consent()?.querySelector('.terms-hint')?.textContent).toContain(
        'accept the terms of service'
      );
      expect(actionButtons().length).toBe(3);
      expect(actionButtons().every((button) => button.disabled)).toBe(true);
      expect(donationPresets().every((button) => button.disabled)).toBe(true);

      accept();

      expect(consent()?.querySelector('.terms-hint')).toBeNull();
      expect(actionButtons().some((button) => button.disabled)).toBe(false);
    });

    it('sends the accepted version with a checkout and a purchase', async () => {
      await setup(true, [reportPack]);
      showTerms('2030-01-01');
      accept();

      fixture.componentInstance.onChoose('pro');
      fixture.componentInstance.onBuy({
        key: reportPack.key,
        price: '$5.00',
        product: reportPack
      });
      await fixture.whenStable();

      expect(storeMock.checkout).toHaveBeenCalledWith('pro', '2030-01-01');
      expect(storeMock.purchase).toHaveBeenCalledWith({
        productKey: 'report-pack',
        acceptedTermsVersion: '2030-01-01'
      });
    });

    it('asks again for a consent when the version changes', async () => {
      await setup(true, [reportPack]);
      showTerms('2030-01-01');
      accept();

      showTerms('2030-02-01');

      expect(actionButtons().every((button) => button.disabled)).toBe(true);
      expect(
        consent()?.querySelector<HTMLInputElement>('input[type="checkbox"]')
          ?.checked
      ).toBe(false);
    });
  });

  it('sends a subscriber to billing settings on choose instead of a checkout', async () => {
    await setup(true);
    const navigateByUrl = vi
      .spyOn(router, 'navigateByUrl')
      .mockResolvedValue(true);

    showSubscription('active', true);

    fixture.componentInstance.onChoose('business');

    expect(navigateByUrl).toHaveBeenCalledWith('/billing/settings');
    expect(storeMock.checkout).not.toHaveBeenCalled();
  });

  it('follows the checkout session through the guarded redirect', async () => {
    await setup(true);
    storeMock.checkout.mockResolvedValue({
      provider: 'paddle',
      url: 'https://checkout.paddle.com/pay/1',
      sessionRef: 's1'
    });

    fixture.componentInstance.onChoose('pro');
    await fixture.whenStable();

    expect(redirectMock.redirect).toHaveBeenCalledWith(
      'https://checkout.paddle.com/pay/1'
    );
  });

  it('drops an old purchase before a plan checkout, but keeps it when the checkout fails', async () => {
    const old = {
      sessionRef: 'txn_old',
      productName: 'Report pack',
      amountMinor: 500,
      currency: 'USD'
    };

    await setup(true);
    storePendingPurchase(old);
    storeMock.checkout.mockResolvedValue(null);
    fixture.componentInstance.onChoose('pro');
    await fixture.whenStable();

    expect(readPendingPurchase()).toEqual(old);

    storeMock.checkout.mockResolvedValue({
      provider: 'paddle',
      url: 'https://checkout.paddle.com/pay/1',
      sessionRef: 's1'
    });
    fixture.componentInstance.onChoose('pro');
    await fixture.whenStable();

    expect(redirectMock.redirect).toHaveBeenCalledTimes(1);
    expect(readPendingPurchase()).toBeNull();
  });

  it('routes a hosted purchase URL through the guarded redirect, not the success page', async () => {
    await setup(true, [reportPack]);
    storeMock.purchase.mockResolvedValue({
      provider: 'paddle',
      url: 'https://mock-checkout.local/paddle/purchase/s9',
      sessionRef: 's9'
    });

    fixture.componentInstance.onBuy({
      key: reportPack.key,
      price: '$5.00',
      product: reportPack
    });
    await fixture.whenStable();

    expect(redirectMock.redirect).toHaveBeenCalledWith(
      'https://mock-checkout.local/paddle/purchase/s9'
    );
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('renders the one-time section with product and donation cards for authed users', async () => {
    await setup(true, [reportPack, donation]);
    const host = fixture.nativeElement as HTMLElement;

    expect(host.querySelector('.one-time')).not.toBeNull();
    expect(host.querySelectorAll('nxs-product-card').length).toBe(1);
    expect(host.querySelectorAll('nxs-donation-card').length).toBe(1);
  });

  it('hides the one-time section when the catalog is empty or anonymous', async () => {
    await setup(true, []);
    expect(fixture.nativeElement.querySelector('.one-time')).toBeNull();
    fixture.destroy();

    TestBed.resetTestingModule();
    await setup(false, [reportPack]);
    expect(fixture.nativeElement.querySelector('.one-time')).toBeNull();
  });

  it('starts an sku purchase at the catalog price and parks the session hand-off', async () => {
    await setup(true, [reportPack]);
    storeMock.purchase.mockResolvedValue({
      provider: 'paddle',
      url: null,
      sessionRef: 'session-7'
    });

    fixture.componentInstance.onBuy({
      key: reportPack.key,
      price: '$5.00',
      product: reportPack
    });
    await fixture.whenStable();

    expect(storeMock.purchase).toHaveBeenCalledWith({
      productKey: 'report-pack'
    });
    expect(readPendingPurchase()).toEqual({
      sessionRef: 'session-7',
      productName: 'Report pack',
      amountMinor: 500,
      currency: 'USD'
    });
    // No hosted-checkout URL: the return page opens the Paddle.js checkout of
    // the transaction, then polls for the webhook confirmation.
    expect(router.navigate).toHaveBeenCalledWith(['/billing/success'], {
      queryParams: { _ptxn: 'session-7' }
    });
  });

  it('starts a donation purchase with the chosen amount and note', async () => {
    await setup(true, [donation]);
    storeMock.purchase.mockResolvedValue({
      provider: 'paddle',
      url: null,
      sessionRef: 'session-8'
    });

    fixture.componentInstance.onDonate(donation, {
      amountMinor: 1500,
      note: 'Keep it up'
    });
    await fixture.whenStable();

    expect(storeMock.purchase).toHaveBeenCalledWith({
      productKey: 'donation',
      amountMinor: 1500,
      description: 'Keep it up'
    });
    expect(readPendingPurchase()).toEqual({
      sessionRef: 'session-8',
      productName: 'Donation',
      amountMinor: 1500,
      currency: 'USD'
    });
  });

  it('parks nothing when the purchase fails to start', async () => {
    await setup(true, [reportPack]);

    fixture.componentInstance.onBuy({
      key: reportPack.key,
      price: '$5.00',
      product: reportPack
    });
    await fixture.whenStable();

    expect(readPendingPurchase()).toBeNull();
    expect(router.navigate).not.toHaveBeenCalled();
  });
});
