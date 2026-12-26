import { computed, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  patchState,
  signalStore,
  withComputed,
  withMethods,
  withState
} from '@ngrx/signals';
import { withEntities } from '@ngrx/signals/entities';
import type { Observable } from 'rxjs';
import { firstValueFrom } from 'rxjs';
import type { HttpErrorResponse } from '@angular/common/http';
import type {
  BillingRegion,
  BillingRegionResponse,
  CancelMode,
  CheckoutSessionResponse,
  CreditBalanceResponse,
  InvoiceResponse,
  PaymentMethodResponse,
  PlanResponse,
  ProductResponse,
  PurchaseSessionResponse,
  SubscriptionResponse,
  UsageSummaryResponse
} from '@app/shared/types';
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  ErrorKeys
} from '@app/shared/constants';
import { NotifyService } from '@core/services/notify.service';
import { RunningWritesService } from '@shared/services/running-writes.service';
import {
  type CursorListFetcher,
  withCursorList
} from '@shared/store/with-cursor-list';
import { isStaleStateRefusal } from '@shared/utils/http-error.utils';
import { LegalJurisdictionService } from '@features/legal/services/legal-jurisdiction.service';
import {
  BillingService,
  type PurchaseRequest
} from '../services/billing.service';

/** The terms changed after the page read them: the region has the new version. */
function isTermsRefusal(error: unknown): boolean {
  return (
    (error as HttpErrorResponse).error?.errorKey ===
    ErrorKeys.BILLING.TERMS_NOT_ACCEPTED
  );
}

type BillingState = {
  plans: PlanResponse[];
  products: ProductResponse[];
  subscription: SubscriptionResponse | null;
  paymentMethod: PaymentMethodResponse | null;
  usage: UsageSummaryResponse | null;
  credits: CreditBalanceResponse | null;
  region: BillingRegionResponse | null;
  pageLoading: boolean;
  /**
   * The last page load cannot tell the plan of the caller: the plans or the
   * subscription did not load, or the balance that turns pay as you go on.
   */
  pageFailed: boolean;
  /** The balance did not load, so a null one does not mean "never bought". */
  creditsFailed: boolean;
  /** The card did not load, so a null one does not mean "none on file". */
  paymentMethodFailed: boolean;
  usageFailed: boolean;
  productsFailed: boolean;
  working: boolean;
};

const initialState: BillingState = {
  plans: [],
  products: [],
  subscription: null,
  paymentMethod: null,
  usage: null,
  credits: null,
  region: null,
  pageLoading: false,
  pageFailed: false,
  creditsFailed: false,
  paymentMethodFailed: false,
  usageFailed: false,
  productsFailed: false,
  working: false
};

export const BillingStore = signalStore(
  withEntities<InvoiceResponse>(),
  withState(initialState),
  withCursorList<InvoiceResponse>({
    fallbackKey: 'billing.store.errorLoadFailed'
  }),
  withComputed((store) => ({
    /** The plan the caller is currently subscribed to, if any. */
    currentPlan: computed(() => {
      const sub = store.subscription();

      if (!sub) return null;

      return store.plans().find((p) => p.key === sub.planKey) ?? null;
    }),
    /**
     * True while the subscription is in `ENTITLED_SUBSCRIPTION_STATUSES` - the
     * statuses that grant entitlements. It decides the "Current" plan badge and
     * the active/empty billing states.
     */
    hasActiveSubscription: computed(() => {
      const sub = store.subscription();

      return (
        sub !== null && ENTITLED_SUBSCRIPTION_STATUSES.includes(sub.status)
      );
    }),
    /** The credit balance in units; a never-bought balance is 0. */
    creditUnits: computed(() => store.credits()?.balanceUnits ?? 0)
  })),
  withComputed((store) => ({
    /**
     * True while pay as you go is on: no entitled subscription and a credit
     * balance above 0, the rule of the server entitlement resolver.
     */
    payAsYouGoActive: computed(
      () => !store.hasActiveSubscription() && store.creditUnits() > 0
    )
  })),
  withMethods((store) => {
    const billing = inject(BillingService);
    const notify = inject(NotifyService);
    const legal = inject(LegalJurisdictionService);
    const writes = inject(RunningWritesService);
    const destroyRef = inject(DestroyRef);

    /** A read ends with the store and waits for the running actions. */
    function read<T>(source: Observable<T>): Promise<T> {
      return firstValueFrom(
        writes.after(source).pipe(takeUntilDestroyed(destroyRef))
      );
    }

    /**
     * An action of the user outlives the store: it runs to its end and
     * reports the result on the page that is open by then.
     */
    function act<T>(source: Observable<T>): Promise<T> {
      return firstValueFrom(writes.run(source));
    }

    const invoicePage: CursorListFetcher<InvoiceResponse> = (request) =>
      writes.after(billing.getInvoices(request));

    /** A cancelled read rejects like a failed one, but it is not a failure. */
    function reportLoadFailure(error: unknown): void {
      if (destroyRef.destroyed) return;

      notify.error(error as HttpErrorResponse, 'billing.store.errorLoadFailed');
    }

    /** The legal links outside the billing pages follow the same region. */
    function storeRegion(region: BillingRegionResponse): void {
      patchState(store, { region });
      legal.setBillingRegion(region);
    }

    async function loadPlans(): Promise<boolean> {
      try {
        const plans = await read(billing.getPlans());

        patchState(store, { plans });

        return true;
      } catch (error) {
        reportLoadFailure(error);

        return false;
      }
    }

    async function loadRegion(): Promise<void> {
      try {
        storeRegion(await read(billing.getRegion()));
      } catch (error) {
        reportLoadFailure(error);
      }
    }

    async function loadProducts(): Promise<void> {
      try {
        const products = await read(billing.getProducts());

        patchState(store, { products, productsFailed: false });
      } catch (error) {
        if (destroyRef.destroyed) return;

        patchState(store, { productsFailed: true });
        reportLoadFailure(error);
      }
    }

    async function loadCredits(): Promise<boolean> {
      try {
        const credits = await read(billing.getCredits());

        patchState(store, { credits });

        return true;
      } catch (error) {
        reportLoadFailure(error);

        return false;
      }
    }

    async function loadSubscription(): Promise<boolean> {
      try {
        const subscription = await read(billing.getSubscription());

        patchState(store, { subscription });

        return true;
      } catch (error) {
        reportLoadFailure(error);

        return false;
      }
    }

    /** Ends a page load; reads the subscription that the load has stored. */
    function finishPageLoad(loaded: {
      plans: boolean;
      subscription: boolean;
      credits: boolean;
    }): void {
      if (destroyRef.destroyed) return;

      patchState(store, {
        pageLoading: false,
        creditsFailed: !loaded.credits,
        pageFailed:
          !loaded.plans ||
          !loaded.subscription ||
          (!loaded.credits && !store.hasActiveSubscription())
      });
    }

    /**
     * Pricing page: plans always; region, current subscription, credits and
     * the one-time catalog only when authenticated (those endpoints require
     * auth; the subscription and the credits drive the "Current" badge, and
     * the credit packs price pay as you go).
     */
    async function loadPricing(authenticated: boolean): Promise<void> {
      patchState(store, { pageLoading: true });
      const [plans, subscription, credits] = await Promise.all([
        loadPlans(),
        authenticated ? loadSubscription() : Promise.resolve(true),
        authenticated ? loadCredits() : Promise.resolve(true),
        authenticated ? loadRegion() : Promise.resolve(),
        authenticated ? loadProducts() : Promise.resolve()
      ]);

      finishPageLoad({ plans, subscription, credits });
    }

    /**
     * Settings page: subscription + invoices + payment method + usage +
     * credits + plans + region. Requests settle independently so a single
     * failure keeps the slices that did load; the first failure is reported
     * once.
     */
    async function loadSettings(): Promise<void> {
      patchState(store, { pageLoading: true });
      // Opening the page always restarts the invoice list at its first page.
      void store.loadFirstPage(invoicePage);
      const results = await Promise.allSettled([
        read(billing.getSubscription()),
        read(billing.getPaymentMethod()),
        read(billing.getUsage()),
        read(billing.getCredits()),
        read(billing.getPlans()),
        read(billing.getRegion())
      ]);

      if (destroyRef.destroyed) return;

      const [subscription, paymentMethod, usage, credits, plans, region] =
        results;
      const patch: Partial<BillingState> = {
        usageFailed: usage.status === 'rejected',
        paymentMethodFailed: paymentMethod.status === 'rejected',
        paymentMethod:
          paymentMethod.status === 'fulfilled' ? paymentMethod.value : null
      };

      if (subscription.status === 'fulfilled')
        patch.subscription = subscription.value;

      if (usage.status === 'fulfilled') patch.usage = usage.value;

      if (credits.status === 'fulfilled') patch.credits = credits.value;

      if (plans.status === 'fulfilled') patch.plans = plans.value;

      if (region.status === 'fulfilled') storeRegion(region.value);

      patchState(store, patch);
      finishPageLoad({
        plans: plans.status === 'fulfilled',
        subscription: subscription.status === 'fulfilled',
        credits: credits.status === 'fulfilled'
      });
      const failed = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected'
      );

      if (failed) reportLoadFailure(failed.reason);
    }

    /** Refresh just the subscription (e.g. after a checkout return). */
    async function refreshSubscription(): Promise<SubscriptionResponse | null> {
      await loadSubscription();

      return store.subscription();
    }

    /**
     * After a refusal that says the subscription on screen is out of date,
     * read it again, so that the page stops offering the refused action.
     */
    async function rereadAfterRefusal(error: unknown): Promise<void> {
      if (isStaleStateRefusal(error)) await refreshSubscription();
    }

    /**
     * Start a checkout for a plan and return the provider session (the caller
     * performs the redirect). Returns `null` on failure (error is surfaced).
     */
    async function checkout(
      planKey: string,
      acceptedTermsVersion?: string
    ): Promise<CheckoutSessionResponse | null> {
      patchState(store, { working: true });

      try {
        return await act(billing.checkout(planKey, acceptedTermsVersion));
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorCheckoutFailed'
        );
        await Promise.all([
          rereadAfterRefusal(error),
          isTermsRefusal(error) ? loadRegion() : Promise.resolve(),
          (error as HttpErrorResponse).error?.errorKey ===
          ErrorKeys.BILLING.PLAN_NOT_FOUND
            ? loadPlans()
            : Promise.resolve()
        ]);

        return null;
      } finally {
        patchState(store, { working: false });
      }
    }

    /**
     * Start a one-time purchase and return the provider session (the caller
     * persists the pending ref and performs the redirect). `null` on failure.
     */
    async function purchase(
      request: PurchaseRequest
    ): Promise<PurchaseSessionResponse | null> {
      patchState(store, { working: true });

      try {
        return await act(billing.purchase(request));
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorPurchaseFailed'
        );

        // The catalog depends on the provider of the region, so a product
        // that is gone or has no price for that provider re-reads both.
        if (
          isStaleStateRefusal(error) ||
          (error as HttpErrorResponse).error?.errorKey ===
            ErrorKeys.BILLING.PRODUCT_NOT_FOUND
        ) {
          await Promise.all([loadProducts(), loadRegion()]);
        } else if (isTermsRefusal(error)) {
          await loadRegion();
        }

        return null;
      } finally {
        patchState(store, { working: false });
      }
    }

    /**
     * Re-reads the invoice list from its first page (a purchase or plan change
     * lands at the top, and a cursor already handed out cannot see it).
     */
    async function refreshInvoices(): Promise<InvoiceResponse[]> {
      await store.loadFirstPage(invoicePage);

      return store.entities();
    }

    /** Appends the next page; wired to the list's scroll sentinel. */
    function loadMoreInvoices(): void {
      void store.loadNextPage(invoicePage);
    }

    /**
     * Instantly switch the subscription to another plan (prorated server-side),
     * then quietly refresh the artifacts the switch produces: the proration
     * receipt rows in the invoice history, the usage summary (the billing
     * mode may have changed) and the credit balance (a switch from a usage
     * plan bills the closing window with credits).
     */
    async function changePlan(planKey: string): Promise<boolean> {
      patchState(store, { working: true });

      try {
        const subscription = await act(billing.changePlan(planKey));

        patchState(store, { subscription });
        notify.success('billing.changePlan.successChanged');
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorChangeFailed'
        );
        await Promise.all([
          rereadAfterRefusal(error),
          // The refused switch may have charged the caller; the message
          // sends them to the invoices, so the list must show that charge.
          (error as HttpErrorResponse).error?.errorKey ===
          ErrorKeys.BILLING.PLAN_CHANGE_PAYMENT_CONFLICT
            ? refreshInvoices()
            : Promise.resolve()
        ]);

        return false;
      } finally {
        patchState(store, { working: false });
      }

      try {
        const [usage, credits] = await Promise.all([
          read(billing.getUsage()),
          read(billing.getCredits()),
          refreshInvoices()
        ]);

        patchState(store, {
          usage,
          credits,
          usageFailed: false,
          creditsFailed: false
        });
      } catch {
        // The switch itself succeeded and was reported; a stale slice
        // self-heals on the next settings load.
      }

      return true;
    }

    /**
     * Start the provider-hosted payment-method update flow and return the
     * session (the caller performs the redirect). `null` on failure.
     */
    async function startPaymentMethodUpdate(): Promise<CheckoutSessionResponse | null> {
      patchState(store, { working: true });

      try {
        return await act(billing.updatePaymentMethod());
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorPaymentMethodFailed'
        );
        await rereadAfterRefusal(error);

        return null;
      } finally {
        patchState(store, { working: false });
      }
    }

    async function removePaymentMethod(): Promise<boolean> {
      patchState(store, { working: true });

      try {
        const subscription = await act(billing.removePaymentMethod());

        patchState(store, { subscription, paymentMethod: null });
        notify.success('billing.settings.successCardRemoved');

        return true;
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorRemoveCardFailed'
        );
        await rereadAfterRefusal(error);

        return false;
      } finally {
        patchState(store, { working: false });
      }
    }

    async function cancel(mode: CancelMode = 'period_end'): Promise<boolean> {
      patchState(store, { working: true });

      try {
        const subscription = await act(billing.cancel(mode));

        patchState(store, { subscription });
        notify.success('billing.settings.successCancelled');

        return true;
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorCancelFailed'
        );
        await rereadAfterRefusal(error);

        return false;
      } finally {
        patchState(store, { working: false });
      }
    }

    async function setRegion(region: BillingRegion): Promise<boolean> {
      patchState(store, { working: true });

      try {
        storeRegion(await act(billing.setRegion(region)));

        return true;
      } catch (error) {
        notify.error(
          error as HttpErrorResponse,
          'billing.store.errorRegionFailed'
        );

        if (isStaleStateRefusal(error)) {
          await Promise.all([refreshSubscription(), loadRegion()]);
        }

        return false;
      } finally {
        patchState(store, { working: false });
      }
    }

    return {
      loadPlans,
      loadRegion,
      loadProducts,
      loadPricing,
      loadSettings,
      refreshSubscription,
      refreshInvoices,
      loadMoreInvoices,
      checkout,
      purchase,
      changePlan,
      startPaymentMethodUpdate,
      removePaymentMethod,
      cancel,
      setRegion
    };
  })
);
