import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  ENTITLED_SUBSCRIPTION_STATUSES,
  OPEN_SUBSCRIPTION_STATUSES
} from '@app/shared/constants';
import { ShutdownWaitService } from '../../core/shutdown-wait.service';
import { UserDeletedEvent } from '../../users/events/user-deleted.event';
import { Customer } from '../entities/customer.entity';
import { Subscription } from '../entities/subscription.entity';
import { SubscriptionCanceledEvent } from '../events/billing.events';
import {
  BILLING_PROVIDERS,
  type PaymentProvider
} from '../providers/payment-provider.interface';
import { cancelFields } from '../utils/cancel-fields.util';

/**
 * Cancels a deleted user's subscriptions: provider-managed ones at their
 * provider, self-managed ones (no provider-side subscription) locally, so the
 * renewal scheduler stops charging the deleted user's saved payment method.
 * Additive to the existing `UserDeletedEvent` consumers (notifications, auth,
 * feature-flags); those are untouched. Best-effort: a failure is logged, never
 * thrown, so account deletion cannot be blocked by a billing call. A shutdown
 * waits for the cancels, because no later run repeats them.
 */
@Injectable()
export class BillingUserDeletedListener {
  private readonly logger = new Logger(BillingUserDeletedListener.name);

  constructor(
    @InjectRepository(Customer)
    private readonly customers: Repository<Customer>,
    @InjectRepository(Subscription)
    private readonly subscriptions: Repository<Subscription>,
    @Inject(BILLING_PROVIDERS)
    private readonly providers: PaymentProvider[],
    private readonly events: EventEmitter2,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @OnEvent(UserDeletedEvent.name)
  handleUserDeleted(event: UserDeletedEvent): Promise<void> {
    const cancel = this.cancelAll(event);

    this.shutdownWait.track(cancel);

    return cancel;
  }

  private async cancelAll(event: UserDeletedEvent): Promise<void> {
    const customer = await this.customers.findOne({
      where: { userId: event.userId }
    });

    if (!customer) return;

    const subscriptions = await this.subscriptions.find({
      where: { customerId: customer.id }
    });

    for (const subscription of subscriptions) {
      if (subscription.status === 'canceled') continue;

      if (!subscription.providerSubscriptionId) {
        await this.cancelLocally(subscription, event.userId);
        continue;
      }

      const provider = this.providers.find(
        (p) => p.id === subscription.provider
      );

      if (!provider) continue;

      try {
        await provider.cancel(subscription.providerSubscriptionId, 'immediate');
      } catch (err) {
        this.logger.error(
          `Failed to cancel subscription ${subscription.id} at provider ${subscription.provider} for deleted user ${event.userId}`,
          err
        );
      }
    }
  }

  private async cancelLocally(
    subscription: Subscription,
    userId: string
  ): Promise<void> {
    try {
      // Guarded like every other cancel writer: a cancel that committed after
      // the read above wins, and this one emits nothing.
      const applied = await this.subscriptions.update(
        { id: subscription.id, status: In([...OPEN_SUBSCRIPTION_STATUSES]) },
        { ...cancelFields('immediate'), nextRenewalAttemptAt: null }
      );

      if (applied.affected !== 1) return;

      this.events.emit(
        SubscriptionCanceledEvent.name,
        new SubscriptionCanceledEvent(
          userId,
          subscription.id,
          ENTITLED_SUBSCRIPTION_STATUSES.includes(subscription.status)
        )
      );
    } catch (err) {
      this.logger.error(
        `Failed to locally cancel self-managed subscription ${subscription.id} for deleted user ${userId}`,
        err
      );
    }
  }
}
