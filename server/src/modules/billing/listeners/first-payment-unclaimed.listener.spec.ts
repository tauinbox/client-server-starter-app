import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ShutdownWaitService } from '../../core/shutdown-wait.service';
import { expectShutdownWaits } from '../../core/testing/expect-shutdown-waits';
import { FirstPaymentUnclaimedEvent } from '../events/billing.events';
import { BillingAdminService } from '../services/billing-admin.service';
import { FirstPaymentUnclaimedListener } from './first-payment-unclaimed.listener';

describe('FirstPaymentUnclaimedListener', () => {
  const refundInvoice = jest.fn();
  let listener: FirstPaymentUnclaimedListener;
  let shutdownWait: ShutdownWaitService;

  beforeEach(async () => {
    refundInvoice.mockReset();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const module = await Test.createTestingModule({
      providers: [
        FirstPaymentUnclaimedListener,
        { provide: BillingAdminService, useValue: { refundInvoice } },
        ShutdownWaitService
      ]
    }).compile();

    listener = module.get(FirstPaymentUnclaimedListener);
    shutdownWait = module.get(ShutdownWaitService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('makes the shutdown wait for an open refund', async () => {
    await expectShutdownWaits(shutdownWait, (refund) => {
      refundInvoice.mockReturnValue(refund);
      void listener.handle(new FirstPaymentUnclaimedEvent('user-1', 'inv-2'));
    });
  });

  it('refunds the whole invoice', async () => {
    refundInvoice.mockResolvedValue({});

    await listener.handle(new FirstPaymentUnclaimedEvent('user-1', 'inv-2'));

    expect(refundInvoice).toHaveBeenCalledWith('inv-2');
  });

  it('logs a failed refund and does not throw', async () => {
    const failure = new Error('provider down');

    refundInvoice.mockRejectedValue(failure);

    await expect(
      listener.handle(new FirstPaymentUnclaimedEvent('user-1', 'inv-2'))
    ).resolves.toBeUndefined();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('inv-2'),
      failure
    );
  });
});
