import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { repositoryToken } from '../../../common/testing/repository-token';
import { In } from 'typeorm';
import { OPEN_SUBSCRIPTION_STATUSES } from '@app/shared/constants';
import { ShutdownWaitService } from '../../core/shutdown-wait.service';
import { expectShutdownWaits } from '../../core/testing/expect-shutdown-waits';
import { UserDeletedEvent } from '../../users/events/user-deleted.event';
import { Customer } from '../entities/customer.entity';
import { Subscription } from '../entities/subscription.entity';
import { SubscriptionCanceledEvent } from '../events/billing.events';
import { BILLING_PROVIDERS } from '../providers/payment-provider.interface';
import { BillingUserDeletedListener } from './billing-user-deleted.listener';

describe('BillingUserDeletedListener', () => {
  let listener: BillingUserDeletedListener;
  let customers: { findOne: jest.Mock };
  let subscriptions: {
    find: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let paddleCancel: jest.Mock;
  let yookassaCancel: jest.Mock;
  let emit: jest.Mock;
  let shutdownWait: ShutdownWaitService;

  beforeEach(async () => {
    customers = { findOne: jest.fn().mockResolvedValue(null) };
    subscriptions = {
      find: jest.fn().mockResolvedValue([]),
      save: jest
        .fn()
        .mockImplementation((s: Subscription) => Promise.resolve(s)),
      update: jest.fn().mockResolvedValue({ affected: 1 })
    };
    paddleCancel = jest.fn().mockResolvedValue(undefined);
    yookassaCancel = jest.fn().mockResolvedValue(undefined);
    emit = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingUserDeletedListener,
        { provide: repositoryToken(Customer), useValue: customers },
        { provide: repositoryToken(Subscription), useValue: subscriptions },
        {
          provide: BILLING_PROVIDERS,
          useValue: [
            { id: 'paddle', cancel: paddleCancel },
            { id: 'yookassa', cancel: yookassaCancel }
          ]
        },
        { provide: EventEmitter2, useValue: { emit } },
        ShutdownWaitService
      ]
    }).compile();

    listener = module.get(BillingUserDeletedListener);
    shutdownWait = module.get(ShutdownWaitService);
  });

  it('makes the shutdown wait for an open provider cancel', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-1',
        provider: 'paddle',
        status: 'active',
        providerSubscriptionId: 'pad_123'
      }
    ]);

    await expectShutdownWaits(shutdownWait, (cancel) => {
      paddleCancel.mockReturnValue(cancel);
      void listener.handleUserDeleted(new UserDeletedEvent('user-1'));
    });
    expect(paddleCancel).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the user is not a billing customer', async () => {
    await listener.handleUserDeleted(new UserDeletedEvent('user-1'));
    expect(subscriptions.find).not.toHaveBeenCalled();
    expect(paddleCancel).not.toHaveBeenCalled();
  });

  it('cancels an active subscription at its own provider', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-1',
        provider: 'paddle',
        status: 'active',
        providerSubscriptionId: 'pad_123'
      }
    ]);
    await listener.handleUserDeleted(new UserDeletedEvent('user-1'));
    expect(paddleCancel).toHaveBeenCalledWith('pad_123', 'immediate');
    expect(yookassaCancel).not.toHaveBeenCalled();
  });

  it('skips already-canceled subscriptions', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-1',
        provider: 'paddle',
        status: 'canceled',
        providerSubscriptionId: 'pad_123'
      },
      {
        id: 'sub-2',
        provider: 'yookassa',
        status: 'canceled',
        providerSubscriptionId: null
      }
    ]);
    await listener.handleUserDeleted(new UserDeletedEvent('user-1'));
    expect(paddleCancel).not.toHaveBeenCalled();
    expect(yookassaCancel).not.toHaveBeenCalled();
    expect(subscriptions.update).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('locally cancels a self-managed subscription so the renewal scheduler stops charging it', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    const sub = {
      id: 'sub-2',
      provider: 'yookassa',
      status: 'active',
      providerSubscriptionId: null,
      cancelAtPeriodEnd: true,
      nextRenewalAttemptAt: new Date()
    };

    subscriptions.find.mockResolvedValue([sub]);

    await listener.handleUserDeleted(new UserDeletedEvent('user-1'));

    // A targeted write, not the whole entity: the row is older than the
    // database by however long the provider cancel took.
    expect(subscriptions.save).not.toHaveBeenCalled();
    expect(subscriptions.update).toHaveBeenCalledWith(
      { id: 'sub-2', status: In([...OPEN_SUBSCRIPTION_STATUSES]) },
      {
        status: 'canceled',
        cancelAtPeriodEnd: false,
        nextRenewalAttemptAt: null
      }
    );
    expect(emit).toHaveBeenCalledWith(
      SubscriptionCanceledEvent.name,
      new SubscriptionCanceledEvent('user-1', 'sub-2', true)
    );
    expect(yookassaCancel).not.toHaveBeenCalled();
  });

  it('emits nothing when a cancel committed between the read and the write', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-2',
        provider: 'yookassa',
        status: 'active',
        providerSubscriptionId: null
      }
    ]);
    subscriptions.update.mockResolvedValue({ affected: 0 });

    await listener.handleUserDeleted(new UserDeletedEvent('user-1'));

    expect(emit).not.toHaveBeenCalled();
  });

  it('swallows a local-cancel write failure so account deletion is not blocked', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-2',
        provider: 'yookassa',
        status: 'past_due',
        providerSubscriptionId: null
      }
    ]);
    subscriptions.update.mockRejectedValue(new Error('db down'));
    const logSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      listener.handleUserDeleted(new UserDeletedEvent('user-1'))
    ).resolves.toBeUndefined();

    expect(emit).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it('swallows a provider cancel failure so account deletion is not blocked', async () => {
    customers.findOne.mockResolvedValue({ id: 'cust-1', userId: 'user-1' });
    subscriptions.find.mockResolvedValue([
      {
        id: 'sub-1',
        provider: 'paddle',
        status: 'active',
        providerSubscriptionId: 'pad_123'
      }
    ]);
    paddleCancel.mockRejectedValue(new Error('provider down'));
    const logSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      listener.handleUserDeleted(new UserDeletedEvent('user-1'))
    ).resolves.toBeUndefined();
    expect(logSpy).toHaveBeenCalled();
    logSpy.mockRestore();
  });
});
