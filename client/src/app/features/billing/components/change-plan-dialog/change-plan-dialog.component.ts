import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal
} from '@angular/core';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import type { HttpErrorResponse } from '@angular/common/http';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatChip } from '@angular/material/chips';
import { MatIcon } from '@angular/material/icon';
import { MatRadioButton, MatRadioGroup } from '@angular/material/radio';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { rxResource } from '@angular/core/rxjs-interop';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { FREE_PLAN_KEY, PAY_AS_YOU_GO_PLAN_KEY } from '@app/shared/constants';
import type { PlanResponse, SubscriptionResponse } from '@app/shared/types';
import { renewalAnchor } from '@app/shared/utils/billing-rules';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { CatalogTextPipe } from '../../pipes/catalog-text.pipe';
import { BillingService } from '../../services/billing.service';
import { formatMoney, planPriceFor } from '../../utils/billing-format';

export type ChangePlanDialogData = {
  plans: PlanResponse[];
  subscription: SubscriptionResponse;
  currentPlan: PlanResponse | null;
};

export type ChangePlanDialogResult = {
  planKey: string;
};

type PlanOption = {
  key: string;
  name: string;
  description: string | null;
  price: string;
};

type ProrationLedger = {
  split: boolean;
  credit: string | null;
  charge: string | null;
  dueNow: string;
  refundDue: boolean;
};

// Typographic minus/plus prefixes for the ledger legs (U+2212, not a hyphen).
const MINUS = '− ';
const PLUS = '+ ';

/**
 * Change-plan dialog with a live proration preview. The target
 * is a subscription plan; every selection fetches the prorated cost
 * and renders it as an itemized mini-ledger ending in a bold "Due now". The
 * dialog only previews — it closes with the chosen plan key and the caller
 * applies the change, mirroring the cancel-confirmation pattern.
 */
@Component({
  selector: 'nxs-change-plan-dialog',
  imports: [
    LocalizedDatePipe,
    MatDialogModule,
    MatButtonModule,
    MatChip,
    MatIcon,
    MatRadioButton,
    MatRadioGroup,
    MatProgressSpinner,
    TranslocoDirective,
    CatalogTextPipe
  ],
  templateUrl: './change-plan-dialog.component.html',
  styleUrl: './change-plan-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ChangePlanDialogComponent {
  readonly #dialogRef = inject(
    MatDialogRef<ChangePlanDialogComponent, ChangePlanDialogResult>
  );

  readonly #billing = inject(BillingService);
  readonly #transloco = inject(TranslocoService);
  protected readonly data = inject<ChangePlanDialogData>(MAT_DIALOG_DATA);

  readonly #lang = this.#transloco.activeLang;

  protected readonly selectedKey = signal<string | null>(null);

  /** A new value asks for the preview of the same plan again. */
  readonly #retries = signal(0);

  readonly #preview = rxResource({
    params: () => {
      const planKey = this.selectedKey();

      return planKey ? { planKey, retry: this.#retries() } : undefined;
    },
    stream: ({ params }) => this.#billing.previewChange(params.planKey)
  });

  protected readonly previewLoading = this.#preview.isLoading;

  protected readonly previewError = computed(() => {
    const error = this.#preview.error();

    return error
      ? parseHttpErrorMessage(
          error as HttpErrorResponse,
          this.#transloco,
          'billing.changePlan.errorPreviewFailed'
        )
      : null;
  });

  protected readonly isTrial = this.data.subscription.status === 'trialing';
  protected readonly periodEnd = renewalAnchor(this.data.subscription);

  /** Valid switch targets, priced for the sub's provider. */
  protected readonly options = computed<PlanOption[]>(() => {
    const lang = this.#lang();
    const { provider, planKey } = this.data.subscription;

    return this.data.plans
      .filter(
        (plan) =>
          plan.active &&
          // Free is reached through a cancel and pay as you go through a
          // credit pack, never through a switch.
          plan.key !== FREE_PLAN_KEY &&
          plan.key !== PAY_AS_YOU_GO_PLAN_KEY &&
          plan.key !== planKey &&
          !!plan.prices[provider]
      )
      .map((plan) => {
        const price = planPriceFor(plan, provider);

        return {
          key: plan.key,
          name: plan.name,
          description: plan.description,
          price: price
            ? formatMoney(price.amountMinor, price.currency, lang)
            : ''
        };
      });
  });

  protected readonly selectedPlan = computed(() => {
    const key = this.selectedKey();

    return this.data.plans.find((plan) => plan.key === key) ?? null;
  });

  /**
   * The preview rendered as ledger lines. Split (credit/charge) legs are only
   * available from the self-managed provider; the delegated one returns just
   * the net amount. A negative net is presented as a refund of its absolute
   * value instead of a "due" with a minus sign.
   */
  protected readonly ledger = computed<ProrationLedger | null>(() => {
    if (!this.#preview.hasValue()) return null;

    const preview = this.#preview.value();
    const lang = this.#lang();
    const split = preview.creditMinor !== null && preview.chargeMinor !== null;
    const refundDue = preview.dueNowMinor < 0;

    return {
      split,
      credit: split
        ? MINUS + formatMoney(preview.creditMinor!, preview.currency, lang)
        : null,
      charge: split
        ? PLUS + formatMoney(preview.chargeMinor!, preview.currency, lang)
        : null,
      dueNow: formatMoney(
        Math.abs(preview.dueNowMinor),
        preview.currency,
        lang
      ),
      refundDue
    };
  });

  // A new selection or a retry drops the value, so a value is always the
  // preview of the selected plan.
  protected readonly canConfirm = computed(() => this.#preview.hasValue());

  select(planKey: string): void {
    this.selectedKey.set(planKey);
  }

  retry(): void {
    this.#retries.update((count) => count + 1);
  }

  confirm(): void {
    const planKey = this.selectedKey();

    if (!planKey || !this.canConfirm()) return;

    this.#dialogRef.close({ planKey });
  }

  cancel(): void {
    this.#dialogRef.close();
  }
}
