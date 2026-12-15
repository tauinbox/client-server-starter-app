import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiError } from '../../../common/errors/api-error';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, IsNull, Repository } from 'typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import {
  crossesZero,
  type BalanceChange
} from '@app/shared/utils/billing-rules';
import { Money } from '@app/shared/utils/money';
import {
  ErrorKeys,
  INVOICE_LIST_QUERY,
  SUBSCRIPTION_LIST_QUERY
} from '@app/shared/constants';
import type { CancelMode } from '@app/shared/types';
import type { CursorPaginatedResponseDto } from '../../../common/dtos';
import { applyList } from '../../../common/utils/apply-list-query.util';
import { withTransaction } from '../../../common/utils/with-transaction.util';
import { Customer } from '../entities/customer.entity';
import { CustomerGrant } from '../entities/customer-grant.entity';
import { Invoice } from '../entities/invoice.entity';
import { Product } from '../entities/product.entity';
import { Subscription } from '../entities/subscription.entity';
import { WebhookEvent } from '../entities/webhook-event.entity';
import {
  CreditBalanceCrossedEvent,
  InvoiceRefundedEvent,
  RefundIssuedEvent
} from '../events/billing.events';
import { cancelOpenSubscription } from '../utils/cancel-subscription.util';
import {
  INVOICE_LIST_COLUMNS,
  SUBSCRIPTION_LIST_COLUMNS
} from '../utils/list-order.util';
import {
  lockInvoice,
  releaseRefund,
  remainingRefundable,
  reserveRefund
} from '../utils/refund-reservation.util';
import type {
  InvoiceCursorQueryDto,
  SubscriptionCursorQueryDto
} from '../dtos/billing-cursor-query.dto';
import { BillingService } from '../billing.service';
import { CreditService } from './credit.service';

const ZERO = Money.fromMinor(0);

const invoiceNotFound = () =>
  new ApiError(ErrorKeys.BILLING.INVOICE_NOT_FOUND, 'Invoice not found');

/**
 * Admin-facing billing operations. Unlike `BillingUserService`,
 * reads and mutations here are addressed by entity id across all customers —
 * the CASL `manage Billing` permission, not per-caller scoping, is the access
 * boundary. Cancel/refund delegate the money side to the resolved provider and
 * mirror the self-service cancel semantics so entitlements stay consistent.
 */
@Injectable()
export class BillingAdminService {
  private readonly logger = new Logger(BillingAdminService.name);

  constructor(
    @InjectRepository(Subscription)
    private readonly subscriptions: Repository<Subscription>,
    @InjectRepository(Invoice)
    private readonly invoices: Repository<Invoice>,
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
    @InjectRepository(WebhookEvent)
    private readonly webhookEvents: Repository<WebhookEvent>,
    @InjectRepository(Product, SETTINGS_DATA_SOURCE)
    private readonly products: Repository<Product>,
    private readonly billing: BillingService,
    private readonly credits: CreditService,
    private readonly events: EventEmitter2,
    @InjectDataSource() private readonly dataSource: DataSource
  ) {}

  async listSubscriptions(
    query: SubscriptionCursorQueryDto
  ): Promise<CursorPaginatedResponseDto<Subscription>> {
    return applyList(
      this.subscriptions.createQueryBuilder('subscription'),
      { spec: SUBSCRIPTION_LIST_QUERY, columns: SUBSCRIPTION_LIST_COLUMNS },
      query
    );
  }

  async listInvoices(
    query: InvoiceCursorQueryDto
  ): Promise<CursorPaginatedResponseDto<Invoice>> {
    return applyList(
      this.invoices.createQueryBuilder('invoice'),
      { spec: INVOICE_LIST_QUERY, columns: INVOICE_LIST_COLUMNS },
      query
    );
  }

  /**
   * Requeues a quarantined webhook delivery: resets a `dead_letter` row to
   * `received` (and zeroes its failure history) so the reconciliation sweep
   * picks it up again. The reduce is idempotent, so this can never double-apply
   * an effect. Only `dead_letter` rows are eligible — a `received` row is still
   * being swept and a `processed` one is already settled.
   */
  async replayWebhookEvent(
    id: string
  ): Promise<{ id: string; status: string }> {
    const { affected } = await this.webhookEvents.update(
      { id, status: 'dead_letter' },
      { status: 'received', attempts: 0, lastError: null }
    );

    if (affected === 1) return { id, status: 'received' };

    if (!(await this.webhookEvents.existsBy({ id }))) {
      throw new ApiError(
        ErrorKeys.BILLING.WEBHOOK_EVENT_NOT_FOUND,
        'Webhook event not found'
      );
    }

    throw new ApiError(
      ErrorKeys.BILLING.WEBHOOK_EVENT_NOT_REPLAYABLE,
      'Only dead-lettered webhook events can be replayed'
    );
  }

  /**
   * Unlike the self-service route, which reaches its subscription through an
   * open-status lookup, this one is addressed by id and so can be handed a
   * canceled row — the open-status guard inside the shared tail is what refuses
   * it.
   */
  async cancelSubscription(
    id: string,
    mode: CancelMode = 'period_end'
  ): Promise<Subscription> {
    const subscription = await this.subscriptions.findOne({ where: { id } });

    if (!subscription) {
      throw new ApiError(
        ErrorKeys.BILLING.SUBSCRIPTION_NOT_FOUND,
        'Subscription not found'
      );
    }

    return cancelOpenSubscription(
      {
        subscriptions: this.subscriptions,
        billing: this.billing,
        events: this.events
      },
      subscription,
      { mode, resolveUserId: (saved) => this.resolveUserId(saved.customerId) }
    );
  }

  /**
   * Refunds a leg of an invoice through its provider, in three steps: reserve,
   * call, settle.
   *
   * The row lock cannot be held across the provider call - an HTTP round-trip
   * inside an open transaction pins a pool connection for its whole duration -
   * so the leg first commits its amount onto `refundedMinor`. That reservation
   * is what makes concurrency safe: a second leg prices against the reserved
   * total and fails its own remaining-amount check before any funds move.
   * Reserving amounts that never move is the deliberate failure direction; the
   * compensating release gives them back.
   *
   * Known gap, left as an operator task rather than papered over: a crash
   * between a successful provider call and the settling transaction leaves the
   * invoice `paid` with `refunded_minor` at the full amount, so the grant
   * revoke never runs and a retry is refused (nothing left to refund). That
   * pair of values is the signature to reconcile on.
   */
  async refundInvoice(id: string, amountMinor?: number): Promise<Invoice> {
    const {
      refundAmount,
      cumulativeRefunded,
      providerRef,
      owner,
      purchasedProductId
    } = await withTransaction(this.dataSource, async (manager) => {
      const invoice = await lockInvoice(manager, { where: { id } });

      if (!invoice) {
        throw invoiceNotFound();
      }

      const remaining = remainingRefundable(invoice);

      if (invoice.status !== 'paid' || remaining.compare(ZERO) <= 0) {
        throw new ApiError(
          ErrorKeys.BILLING.INVOICE_NOT_REFUNDABLE,
          'Only a paid invoice with an amount left can be refunded'
        );
      }

      // Rejecting rather than capping is this route's policy: an admin who
      // asked for more than is left gets told, not quietly given less.
      const requested =
        amountMinor != null ? Money.fromMinor(amountMinor) : remaining;

      if (requested.compare(ZERO) <= 0 || requested.compare(remaining) > 0) {
        throw new ApiError(
          ErrorKeys.BILLING.REFUND_AMOUNT_OUT_OF_RANGE,
          'Refund amount must be between 1 and the remaining refundable total'
        );
      }

      const { reserved: refundAmount, cumulative: cumulativeRefunded } =
        await reserveRefund(manager, invoice, requested);

      return {
        refundAmount,
        cumulativeRefunded,
        providerRef: {
          provider: invoice.provider,
          invoiceRef: invoice.providerInvoiceRef
        },
        owner: { customerId: invoice.customerId, currency: invoice.currency },
        purchasedProductId:
          invoice.kind === 'one_time' ? invoice.productId : null
      };
    });

    try {
      const provider = this.billing.getProviderById(providerRef.provider);

      // Keying on the cumulative-after total makes a post-crash retry reuse
      // the same key and dedup at the provider.
      await provider.refund(
        providerRef.invoiceRef,
        refundAmount.toNumber(),
        `refund-${id}-${cumulativeRefunded.toMinorString()}`
      );
    } catch (error) {
      await this.releaseReservation(id, refundAmount);
      throw error;
    }

    // The money moved at the provider, so the notice does not wait for the
    // status flip below, which can fail on its own.
    const refundedUserId = await this.resolveUserId(owner.customerId);

    if (refundedUserId) {
      this.events.emit(
        RefundIssuedEvent.name,
        new RefundIssuedEvent(refundedUserId, id, {
          amountMinor: refundAmount.toNumber(),
          currency: owner.currency
        })
      );
    }

    // The catalog is settings data, read outside the transaction that writes
    // the invoice and the credits.
    const product = purchasedProductId
      ? await this.products.findOne({ where: { id: purchasedProductId } })
      : null;

    // The money side is already recorded, so settling is only the status flip.
    const { saved, revokedUserId, crossed } = await withTransaction(
      this.dataSource,
      async (manager) => {
        const invoice = await lockInvoice(manager, { where: { id } });

        if (!invoice) {
          throw invoiceNotFound();
        }

        // The one-way `paid -> refunded` flip keeps grant revoke / credit
        // clawback exactly-once. Gating it on this leg's own cumulative rather
        // than on the row keeps a concurrent leg's still-in-flight reservation
        // from revoking access for money that may never move.
        if (
          cumulativeRefunded.compare(invoice.amountMinor) < 0 ||
          invoice.status !== 'paid'
        ) {
          return { saved: invoice, revokedUserId: null, crossed: null };
        }

        invoice.status = 'refunded';
        const revokedUserId = await this.revokeOneTimeGrants(manager, invoice);
        const clawback = await this.clawbackCreditPurchase(manager, {
          invoice,
          product
        });
        const crossed =
          clawback && crossesZero(clawback)
            ? {
                userId: await this.resolveUserId(invoice.customerId),
                balanceAfter: clawback.after
              }
            : null;
        const saved = await manager.save(Invoice, invoice);

        return { saved, revokedUserId, crossed };
      }
    );

    // Emitted only after a durable commit: the listener drops the cached
    // entitlements, then tells the client.
    if (revokedUserId) {
      this.events.emit(
        InvoiceRefundedEvent.name,
        new InvoiceRefundedEvent(revokedUserId, id)
      );
    }

    if (crossed?.userId) {
      this.events.emit(
        CreditBalanceCrossedEvent.name,
        new CreditBalanceCrossedEvent(crossed.userId, crossed.balanceAfter)
      );
    }

    return saved;
  }

  /**
   * Gives back a reservation whose provider call failed. A refund that reached
   * the provider despite the error is not lost: the retry prices from the
   * released total, so it recomputes the same idempotency key and the
   * providers' key scans collapse it into the original money move. A release
   * that itself fails leaves the reservation standing - the invoice then shows
   * more refunded than was paid out until an operator reconciles it, which is
   * the safe direction to fail in.
   */
  private async releaseReservation(
    id: string,
    refundAmount: Money
  ): Promise<void> {
    try {
      await withTransaction(this.dataSource, async (manager) => {
        const invoice = await releaseRefund(manager, id, refundAmount);

        if (invoice?.status === 'refunded') {
          this.logger.error(
            `Invoice ${id} is marked refunded but a leg of ${refundAmount.toMinorString()} was released; reconcile against the provider`
          );
        }
      });
    } catch (error) {
      this.logger.error(
        `Failed to release refund reservation of ${refundAmount.toMinorString()} on invoice ${id}: ${(error as Error).message}`,
        error
      );
    }
  }

  /**
   * Refunding a one-time purchase in full takes back what it granted: the
   * sku's `CustomerGrant` is revoked and the buyer's cached
   * entitlements are dropped. A `custom` purchase has no grants — nothing
   * matches and the refund stays a plain money move. Partial refunds keep the
   * invoice `paid`, so the grant survives them by construction.
   */
  private async revokeOneTimeGrants(
    manager: EntityManager,
    invoice: Invoice
  ): Promise<string | null> {
    if (invoice.kind !== 'one_time') {
      return null;
    }

    const revoked = await manager.update(
      CustomerGrant,
      { sourceInvoiceId: invoice.id, revokedAt: IsNull() },
      { revokedAt: new Date() }
    );

    if (!revoked.affected) {
      return null;
    }

    return this.resolveUserId(invoice.customerId);
  }

  /**
   * Refunding a credit-pack purchase in full takes the granted units back:
   * the balance is decremented by the pack size and the deduction journaled
   * as a `refund` ledger entry. Already-spent credits drive the balance
   * negative, which refuses further metered use until topped up; there is no
   * auto-debt write-off. Exactly-once application is guaranteed by the
   * invoice's one-way `paid → refunded` flip guarded above. Null when the
   * invoice is not a credit pack.
   */
  private async clawbackCreditPurchase(
    manager: EntityManager,
    { invoice, product }: { invoice: Invoice; product: Product | null }
  ): Promise<BalanceChange | null> {
    if (product?.type !== 'credits' || !product.grant?.credits) {
      return null;
    }

    return this.credits.clawbackPurchase(
      manager,
      { customerId: invoice.customerId, invoiceId: invoice.id },
      product.grant.credits
    );
  }

  private async resolveUserId(customerId: string): Promise<string | null> {
    const customer = await this.customers.findOne({
      where: { id: customerId },
      select: { id: true, userId: true }
    });

    return customer?.userId ?? null;
  }
}
