import { geoDefault, geoFromLocale } from '@app/shared/utils/billing-rules';
import { minorUnitScale } from '@app/shared/utils/money';
import type {
  BillingProviderId,
  InvoiceStatus,
  PlanPrice,
  PlanResponse,
  ProductPrice,
  ProductResponse,
  SubscriptionStatus
} from '@app/shared/types';

/** How a status chip shows a subscription or invoice status. */
export type StatusChipTone = 'positive' | 'negative' | 'neutral';

const STATUS_CHIP_TONES: Record<
  SubscriptionStatus | InvoiceStatus,
  StatusChipTone
> = {
  active: 'positive',
  paid: 'positive',
  past_due: 'negative',
  failed: 'negative',
  trialing: 'neutral',
  pending: 'neutral',
  incomplete: 'neutral',
  canceled: 'neutral',
  refunded: 'neutral'
};

/**
 * The tone of the `mat-chip` of a status: a positive status is a highlighted
 * chip, a negative one an `app-chip-danger` chip, the others a plain chip.
 */
export function statusChipTone(
  status: SubscriptionStatus | InvoiceStatus
): StatusChipTone {
  return STATUS_CHIP_TONES[status];
}

/**
 * Format an integer minor-unit amount as a localized currency string. Money is
 * stored in minor units; this divides by the currency's minor-unit
 * scale (2 for RUB/USD; 0 for zero-decimal currencies like JPY) and renders via
 * `Intl.NumberFormat`. `locale` follows the active UI language.
 */
export function formatMoney(
  amountMinor: number,
  currency: string,
  locale: string
): string {
  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency
  });
  const fractionDigits = formatter.resolvedOptions().maximumFractionDigits ?? 2;

  return formatter.format(amountMinor / 10 ** fractionDigits);
}

/**
 * The provider whose price/currency should be shown. Authenticated callers have
 * a resolved provider from `GET /billing/region`; anonymous visitors fall back
 * to the geo default of the server for that language.
 */
export function resolveDisplayProvider(
  effectiveProvider: BillingProviderId | null,
  lang: string
): BillingProviderId {
  return effectiveProvider ?? geoDefault(geoFromLocale(lang).country);
}

/**
 * Pick a plan's price for the resolved provider, falling back to any available
 * price so a plan never renders priceless if only one provider is priced.
 */
export function planPriceFor(
  plan: PlanResponse,
  provider: BillingProviderId
): PlanPrice | null {
  return plan.prices[provider] ?? Object.values(plan.prices)[0] ?? null;
}

/**
 * Pick a one-time product's price entry for the resolved provider (fixed
 * amount for sku/credits; amount bounds for custom), with the same any-price
 * fallback as `planPriceFor`.
 */
export function productPriceFor(
  product: ProductResponse,
  provider: BillingProviderId
): ProductPrice | null {
  return product.prices[provider] ?? Object.values(product.prices)[0] ?? null;
}

/**
 * The lowest price of one credit unit among the credit packs, in minor units
 * (a fraction is kept: a unit can cost less than one minor unit), with its
 * currency. Pay as you go has no price of its own: a unit costs what the packs
 * charge for it. Null when no pack carries a price for the provider.
 */
export function lowestUnitPrice(
  products: readonly ProductResponse[],
  provider: BillingProviderId
): { amountMinor: number; currency: string } | null {
  const perUnit = products
    .filter((product) => product.type === 'credits' && product.grant?.credits)
    .flatMap((product) => {
      const price = productPriceFor(product, provider);
      const credits = product.grant?.credits ?? 0;

      return price?.amountMinor
        ? [
            {
              amountMinor: price.amountMinor / credits,
              currency: price.currency
            }
          ]
        : [];
    })
    .toSorted((a, b) => a.amountMinor - b.amountMinor);

  return perUnit[0] ?? null;
}

/**
 * Format the price of one unit, which can be a fraction of a minor unit
 * ($0.008): up to two digits more than the currency uses.
 */
export function formatUnitPrice(
  amountMinor: number,
  currency: string,
  locale: string
): string {
  const scale =
    new Intl.NumberFormat(locale, {
      style: 'currency',
      currency
    }).resolvedOptions().maximumFractionDigits ?? 2;

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: scale,
    maximumFractionDigits: scale + 2
  }).format(amountMinor / 10 ** scale);
}

/**
 * Format a credit-unit count with locale-aware digit grouping (e.g. 1240 →
 * "1,240" / "1 240"). Negative balances keep their sign — a refund clawback
 * may overdraw the balance and the figure must say so.
 */
export function formatUnits(units: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(units);
}

/**
 * Parse a user-typed major-unit amount ("1500", "1500.50", RU "1500,50")
 * into integer minor units, or `null` when the text is not a plain positive
 * number. The accepted number of fraction digits follows the currency's own
 * scale, so a zero-decimal currency rejects "1500.5" instead of silently
 * rounding it, and a three-decimal one accepts "1.234". Validation against the
 * product bounds is the caller's.
 */
export function parseAmountToMinor(
  text: string,
  currency: string
): number | null {
  const scale = minorUnitScale(currency);
  const normalized = text.trim().replace(',', '.');
  const pattern =
    scale > 0 ? new RegExp(`^\\d+(\\.\\d{1,${scale}})?$`) : /^\d+$/;

  if (!pattern.test(normalized)) return null;

  const major = Number(normalized);

  if (!Number.isFinite(major) || major <= 0) return null;

  return Math.round(major * 10 ** scale);
}
