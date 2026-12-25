import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { repositoryToken } from '../../../common/testing/repository-token';
import { isolatedConfig } from '../../../common/testing/isolated-config';
import { DEFAULT_YOOKASSA_VAT_CODE } from '../../core/config-validation.schema';
import { Logger } from '@nestjs/common';
import { expectApiRejection } from '../../../common/testing/api-error.expect';
import type { ICreatePayment, ICreateRefund } from '@a2seven/yoo-checkout';
import type { FindOneOptions } from 'typeorm';
import { ErrorKeys } from '@app/shared/constants';
import { User } from '../../users/entities/user.entity';
import { YooKassaProvider } from './yookassa.provider';
import { YOOKASSA_CLIENT } from './yookassa.client';
import { PaymentMethod } from '../entities/payment-method.entity';
import type { Customer } from '../entities/customer.entity';
import type { Plan } from '../entities/plan.entity';
import {
  ChargeDeclinedError,
  WEBHOOK_IGNORED
} from './payment-provider.interface';
import {
  ProviderTimeoutError,
  withProviderDeadline
} from './provider-deadline';
import type {
  NormalizedEvent,
  NormalizedInvoicePayload,
  ReceiptItem,
  WebhookVerificationResult
} from './payment-provider.interface';

/** Narrows the webhook seam's union to the reducible event a test asserts on. */
function reducible(result: WebhookVerificationResult): NormalizedEvent {
  if (result === null || result === WEBHOOK_IGNORED) {
    throw new Error(`Expected a normalized event, got ${String(result)}`);
  }

  return result;
}

function yooMock() {
  return {
    createPayment: jest.fn(),
    getPayment: jest.fn(),
    getPaymentList: jest.fn(),
    createRefund: jest.fn(),
    getRefundList: jest.fn().mockResolvedValue({ items: [] })
  };
}

type YooMock = ReturnType<typeof yooMock>;

const USER_EMAIL = 'buyer@example.com';

const SAVED_METHOD_REF = 'pm-token';

async function build(
  opts: { client?: YooMock | null; vatCode?: number | string } = {}
): Promise<{
  provider: YooKassaProvider;
  client: YooMock | null;
  users: { findOne: jest.Mock };
  paymentMethods: { findOne: jest.Mock };
}> {
  const client = opts.client === undefined ? yooMock() : opts.client;
  const users = { findOne: jest.fn().mockResolvedValue({ email: USER_EMAIL }) };
  const paymentMethods = {
    findOne: jest
      .fn()
      .mockResolvedValue({ providerMethodRef: SAVED_METHOD_REF })
  };
  const module = await Test.createTestingModule({
    providers: [
      YooKassaProvider,
      { provide: YOOKASSA_CLIENT, useValue: client },
      { provide: repositoryToken(User), useValue: users },
      { provide: repositoryToken(PaymentMethod), useValue: paymentMethods },
      {
        provide: ConfigService,
        useValue: isolatedConfig({
          YOOKASSA_VAT_CODE: opts.vatCode ?? DEFAULT_YOOKASSA_VAT_CODE
        })
      }
    ]
  }).compile();

  return {
    provider: module.get(YooKassaProvider),
    client,
    users,
    paymentMethods
  };
}

// The locale currency differs from the RUB prices on purpose: every charge must
// take the currency of the price, never the one of the customer.
const customer = {
  id: 'cust-1',
  userId: 'user-1',
  currency: 'USD',
  providerCustomerId: null
} as Customer;

const paidPlan = {
  key: 'pro',
  name: 'Pro',
  trialDays: 0,
  prices: { yookassa: { currency: 'RUB', amountMinor: 99000 } }
} as Plan;

const urls = {
  successUrl: 'https://app/return',
  cancelUrl: 'https://app/cancel'
};

describe('YooKassaProvider', () => {
  describe('constructor VAT code guard', () => {
    // Regression: the pre-fix code put NaN (or any out-of-range value)
    // straight into the 54-FZ receipt vat_code.
    it('rejects a non-numeric YOOKASSA_VAT_CODE', async () => {
      await expect(build({ vatCode: 'not-a-number' })).rejects.toThrow(
        'YOOKASSA_VAT_CODE'
      );
    });

    it('rejects an out-of-range YOOKASSA_VAT_CODE', async () => {
      await expect(build({ vatCode: '0' })).rejects.toThrow(
        'YOOKASSA_VAT_CODE'
      );
      await expect(build({ vatCode: '7' })).rejects.toThrow(
        'YOOKASSA_VAT_CODE'
      );
    });

    it('accepts a valid YOOKASSA_VAT_CODE', async () => {
      const { provider } = await build({ vatCode: '6' });

      expect(provider).toBeDefined();
    });
  });

  describe('startCheckout', () => {
    it('creates a paid first payment with a 54-FZ receipt and returns the redirect url', async () => {
      const { provider, client, users } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-1',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-1' }
      });

      const session = await provider.startCheckout(customer, paidPlan, {
        urls,
        trial: false
      });

      const [payload, idempotencyKey] = client!.createPayment.mock.calls[0] as [
        ICreatePayment,
        string
      ];

      expect(payload).toMatchObject({
        amount: { value: '990.00', currency: 'RUB' },
        capture: true,
        save_payment_method: true,
        confirmation: { type: 'redirect', return_url: urls.successUrl },
        description: 'Pro',
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          planKey: 'pro',
          receiptPaymentMode: 'full_payment'
        },
        merchant_customer_id: 'cust-1'
      });
      expect(payload.receipt).toEqual({
        customer: { email: USER_EMAIL },
        email: USER_EMAIL,
        items: [
          {
            description: 'Pro',
            quantity: '1',
            amount: { value: '990.00', currency: 'RUB' },
            vat_code: 1,
            payment_subject: 'service',
            payment_mode: 'full_payment'
          }
        ]
      });
      expect(users.findOne).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        select: { email: true }
      });
      expect(typeof idempotencyKey).toBe('string');
      expect(session).toEqual({
        url: 'https://yoomoney/checkout/pay-1',
        sessionRef: 'pay-1'
      });
    });

    it('binds the card with a zero-amount payment and no receipt for a trial plan', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-2',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-2' }
      });

      await provider.startCheckout(
        customer,
        { ...paidPlan, trialDays: 14 },
        { urls, trial: true }
      );

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.amount).toEqual({ value: '0.00', currency: 'RUB' });
      expect(payload.save_payment_method).toBe(true);
      expect(payload.receipt).toBeUndefined();
    });

    it('binds the card with a zero-amount payment and no receipt for a usage plan', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-5',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-5' }
      });

      await provider.startCheckout(
        customer,
        {
          key: 'usage',
          name: 'Pay as you go',
          trialDays: 0,
          billingMode: 'usage',
          prices: {
            yookassa: { currency: 'RUB', amountMinor: 0 }
          }
        } as Plan,
        { urls, trial: false }
      );

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.amount).toEqual({ value: '0.00', currency: 'RUB' });
      expect(payload.save_payment_method).toBe(true);
      expect(payload.receipt).toBeUndefined();
    });

    it('charges the full price with a receipt when the trial is not given', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-4',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-4' }
      });

      await provider.startCheckout(
        customer,
        { ...paidPlan, trialDays: 14 },
        { urls, trial: false }
      );

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.amount).toEqual({ value: '990.00', currency: 'RUB' });
      expect(payload.receipt).toBeDefined();
    });

    it('throws when the plan has no YooKassa price', async () => {
      const { provider } = await build();

      await expectApiRejection(
        provider.startCheckout(
          customer,
          { ...paidPlan, prices: {} },
          { urls, trial: false }
        ),
        ErrorKeys.BILLING.PLAN_NOT_CONFIGURED
      );
    });

    it('throws when YooKassa returns no confirmation url', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-3',
        confirmation: {}
      });
      await expectApiRejection(
        provider.startCheckout(customer, paidPlan, { urls, trial: false }),
        ErrorKeys.BILLING.PROVIDER_CHECKOUT_FAILED
      );
    });

    it('throws when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      await expectApiRejection(
        provider.startCheckout(customer, paidPlan, { urls, trial: false }),
        ErrorKeys.BILLING.PROVIDER_NOT_CONFIGURED
      );
    });
  });

  describe('updatePaymentMethod', () => {
    it('re-binds the card with a zero-amount payment, no receipt, and the method-update marker', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-mu',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-mu' }
      });

      const session = await provider.updatePaymentMethod(null, customer, {
        currency: 'RUB',
        urls
      });

      const [payload, idempotencyKey] = client!.createPayment.mock.calls[0] as [
        ICreatePayment,
        string
      ];

      expect(payload).toMatchObject({
        amount: { value: '0.00', currency: 'RUB' },
        capture: true,
        save_payment_method: true,
        confirmation: { type: 'redirect', return_url: urls.successUrl },
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'method_update'
        },
        merchant_customer_id: 'cust-1'
      });
      expect(payload.receipt).toBeUndefined();
      expect(typeof idempotencyKey).toBe('string');
      expect(session).toEqual({
        url: 'https://yoomoney/checkout/pay-mu',
        sessionRef: 'pay-mu'
      });
    });

    it('throws when YooKassa returns no confirmation url', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-mu',
        confirmation: {}
      });
      await expectApiRejection(
        provider.updatePaymentMethod(null, customer, { currency: 'RUB', urls }),
        ErrorKeys.BILLING.PROVIDER_CHECKOUT_FAILED
      );
    });

    it('throws when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      await expectApiRejection(
        provider.updatePaymentMethod(null, customer, { currency: 'RUB', urls }),
        ErrorKeys.BILLING.PROVIDER_NOT_CONFIGURED
      );
    });
  });

  describe('createOneTimePayment', () => {
    const params = {
      amountMinor: 50000,
      currency: 'RUB',
      description: 'Pro report pack',
      receiptItems: [
        {
          description: 'Pro report pack',
          amountMinor: 50000,
          quantity: 1,
          paymentMode: 'full_payment' as const
        }
      ],
      productId: 'prod-1',
      urls
    };

    it('creates a plain payment with a receipt and the one-time marker, without saving the card', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-ot',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-ot' }
      });

      const session = await provider.createOneTimePayment(customer, params);

      const [payload, idempotencyKey] = client!.createPayment.mock.calls[0] as [
        ICreatePayment,
        string
      ];

      expect(payload).toMatchObject({
        amount: { value: '500.00', currency: 'RUB' },
        capture: true,
        confirmation: { type: 'redirect', return_url: urls.successUrl },
        description: 'Pro report pack',
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'one_time',
          productId: 'prod-1'
        },
        merchant_customer_id: 'cust-1'
      });
      expect(payload.save_payment_method).toBeUndefined();
      expect(payload.receipt!.items[0]).toMatchObject({
        description: 'Pro report pack',
        quantity: '1',
        amount: { value: '500.00', currency: 'RUB' },
        vat_code: 1
      });
      expect(typeof idempotencyKey).toBe('string');
      expect(session).toEqual({
        url: 'https://yoomoney/checkout/pay-ot',
        sessionRef: 'pay-ot'
      });
    });

    it('states the 54-FZ subject and settlement method on each line and keeps the method in metadata', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-cr',
        status: 'pending',
        confirmation: { confirmation_url: 'https://yoomoney/checkout/pay-cr' }
      });

      await provider.createOneTimePayment(customer, {
        ...params,
        description: '500 credits',
        receiptItems: [
          {
            description: '500 credits',
            amountMinor: 50000,
            quantity: 1,
            paymentMode: 'full_prepayment'
          }
        ]
      });

      const [[payload]] = client!.createPayment.mock.calls as [
        [ICreatePayment]
      ];

      expect(payload.receipt!.items).toEqual([
        {
          description: '500 credits',
          quantity: '1',
          amount: { value: '500.00', currency: 'RUB' },
          vat_code: 1,
          payment_subject: 'service',
          payment_mode: 'full_prepayment'
        }
      ]);
      expect(payload.metadata).toMatchObject({
        receiptPaymentMode: 'full_prepayment'
      });
    });

    it('throws when YooKassa returns no confirmation url', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-ot',
        confirmation: {}
      });
      await expectApiRejection(
        provider.createOneTimePayment(customer, params),
        ErrorKeys.BILLING.PROVIDER_CHECKOUT_FAILED
      );
    });

    it('throws when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      await expectApiRejection(
        provider.createOneTimePayment(customer, params),
        ErrorKeys.BILLING.PROVIDER_NOT_CONFIGURED
      );
    });
  });

  describe('chargeOffSession', () => {
    const savedCustomer = {
      ...customer,
      defaultPaymentMethodId: 'pmrow-1'
    } as Customer;
    const items: ReceiptItem[] = [
      {
        description: 'Pro renewal',
        amountMinor: 99000,
        quantity: 1,
        paymentMode: 'full_payment'
      }
    ];

    it('gives up on a charge the SDK never settles', async () => {
      const { provider, client } = await build();

      // The SDK issues bare axios calls with no timeout, so a stalled socket
      // would otherwise block the whole sequential renewal scan.
      client!.createPayment.mockImplementation(
        () => new Promise<never>(() => {})
      );
      const bounded = withProviderDeadline(provider, 20);

      await expect(
        bounded.chargeOffSession(savedCustomer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items,
          idempotencyKey: 'idem-hung'
        })
      ).rejects.toBeInstanceOf(ProviderTimeoutError);
    });

    it('charges the saved method with a receipt and forwards the idempotency key', async () => {
      const { provider, client, paymentMethods } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-4',
        status: 'succeeded'
      });

      const result = await provider.chargeOffSession(savedCustomer, {
        amountMinor: 99000,
        currency: 'RUB',
        receiptItems: items,
        idempotencyKey: 'idem-key-1'
      });

      expect(paymentMethods.findOne).toHaveBeenCalledWith({
        where: { id: 'pmrow-1', customerId: 'cust-1', provider: 'yookassa' }
      });
      const [payload, idempotencyKey] = client!.createPayment.mock.calls[0] as [
        ICreatePayment,
        string
      ];

      expect(payload).toMatchObject({
        amount: { value: '990.00', currency: 'RUB' },
        capture: true,
        payment_method_id: SAVED_METHOD_REF,
        merchant_customer_id: 'cust-1'
      });
      expect(payload.receipt!.items[0]).toMatchObject({
        description: 'Pro renewal',
        quantity: '1',
        amount: { value: '990.00', currency: 'RUB' },
        vat_code: 1
      });
      expect(idempotencyKey).toBe('idem-key-1');
      expect(result).toEqual({
        providerInvoiceRef: 'pay-4',
        status: 'captured'
      });
    });

    it('formats a large minor amount without float drift (bigint money path)', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-big',
        status: 'succeeded'
      });

      // 2_500_000_000 minor exceeds the old int32 ceiling; the bigint Money path
      // formats it with integer-string math, never `(amount / 100).toFixed`.
      await provider.chargeOffSession(savedCustomer, {
        amountMinor: 2_500_000_000,
        currency: 'RUB',
        receiptItems: [
          {
            description: 'Bulk',
            amountMinor: 2_500_000_000,
            quantity: 1,
            paymentMode: 'full_payment'
          }
        ],
        idempotencyKey: 'idem-big'
      });

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.amount.value).toBe('25000000.00');
      expect(payload.receipt!.items[0].amount.value).toBe('25000000.00');
    });

    it('formats the amount at the currency scale, not a fixed two decimals', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-jpy',
        status: 'succeeded'
      });

      // JPY has no minor unit: 1500 minor is 1500 yen. A hardcoded scale of 2
      // would send '15.00' and undercharge by two orders of magnitude.
      await provider.chargeOffSession(savedCustomer, {
        amountMinor: 1500,
        currency: 'JPY',
        receiptItems: [
          {
            description: 'Pro renewal',
            amountMinor: 1500,
            quantity: 1,
            paymentMode: 'full_payment'
          }
        ],
        idempotencyKey: 'idem-jpy'
      });

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.amount).toEqual({ value: '1500', currency: 'JPY' });
      expect(payload.receipt!.items[0].amount).toEqual({
        value: '1500',
        currency: 'JPY'
      });
    });

    it('reports a pending (payment-after-receipt) charge as accepted but uncaptured', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-5',
        status: 'pending'
      });

      await expect(
        provider.chargeOffSession(savedCustomer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items
        })
      ).resolves.toEqual({ providerInvoiceRef: 'pay-5', status: 'pending' });
    });

    it('throws a keyed decline that names no customer when the charge is declined (canceled)', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-6',
        status: 'canceled'
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const error: unknown = await provider
        .chargeOffSession(savedCustomer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ChargeDeclinedError);
      expect((error as ChargeDeclinedError).getResponse()).toEqual({
        message: 'The payment was declined',
        errorKey: ErrorKeys.BILLING.PAYMENT_DECLINED
      });
      expect(warn).toHaveBeenCalledWith(
        'YooKassa charge pay-6 for customer cust-1 was declined'
      );
      warn.mockRestore();
    });

    it('generates an idempotency key when the caller omits one', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-7',
        status: 'succeeded'
      });

      await provider.chargeOffSession(savedCustomer, {
        amountMinor: 99000,
        currency: 'RUB',
        receiptItems: items
      });

      const [, idempotencyKey] = client!.createPayment.mock.calls[0] as [
        ICreatePayment,
        string
      ];

      expect(typeof idempotencyKey).toBe('string');
      expect(idempotencyKey.length).toBeGreaterThan(0);
    });

    it('throws when the customer has no saved payment method', async () => {
      const { provider } = await build();

      await expectApiRejection(
        provider.chargeOffSession(customer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items
        }),
        ErrorKeys.BILLING.PAYMENT_METHOD_MISSING
      );
    });

    it('throws when the saved payment method row is missing', async () => {
      const { provider, paymentMethods } = await build();

      paymentMethods.findOne.mockResolvedValue(null);
      await expectApiRejection(
        provider.chargeOffSession(savedCustomer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items
        }),
        ErrorKeys.BILLING.PAYMENT_METHOD_MISSING
      );
    });

    it('never charges a saved method that belongs to another customer', async () => {
      const { provider, client, paymentMethods } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-foreign',
        status: 'succeeded'
      });
      const foreignMethod = {
        id: 'pmrow-1',
        customerId: 'cust-2',
        provider: 'yookassa',
        providerMethodRef: 'foreign-token'
      };

      // Behaves like the real repository: the row is returned only when every
      // predicate matches, so an unscoped lookup would resolve the foreign card.
      paymentMethods.findOne.mockImplementation(
        ({ where }: FindOneOptions<PaymentMethod>) =>
          Object.entries(where as Record<string, unknown>).every(
            ([key, value]) =>
              foreignMethod[key as keyof typeof foreignMethod] === value
          )
            ? foreignMethod
            : null
      );

      await expectApiRejection(
        provider.chargeOffSession(savedCustomer, {
          amountMinor: 99000,
          currency: 'RUB',
          receiptItems: items
        }),
        ErrorKeys.BILLING.PAYMENT_METHOD_MISSING
      );
      expect(client!.createPayment).not.toHaveBeenCalled();
    });

    it('stamps the off-session marker carrying the invoice key so the webhook is reconcilable', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-8',
        status: 'succeeded'
      });

      await provider.chargeOffSession(savedCustomer, {
        amountMinor: 99000,
        currency: 'RUB',
        receiptItems: items,
        idempotencyKey: 'renewal:sub-1:123'
      });

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.metadata).toMatchObject({
        customerId: 'cust-1',
        userId: 'user-1',
        purpose: 'off_session',
        chargeKey: 'renewal:sub-1:123'
      });
    });

    it('omits the off-session marker when no idempotency key is supplied', async () => {
      const { provider, client } = await build();

      client!.createPayment.mockResolvedValue({
        id: 'pay-9',
        status: 'succeeded'
      });

      await provider.chargeOffSession(savedCustomer, {
        amountMinor: 99000,
        currency: 'RUB',
        receiptItems: items
      });

      const [payload] = client!.createPayment.mock.calls[0] as [ICreatePayment];

      expect(payload.metadata).not.toHaveProperty('purpose');
      expect(payload.metadata).not.toHaveProperty('chargeKey');
    });
  });

  describe('findOffSessionCharge', () => {
    const CHARGE_KEY = 'renewal:sub-1:123';
    const CREATED_AFTER = new Date('2026-06-01T00:00:00Z');
    const offSession = (
      id: string,
      status: string,
      chargeKey = CHARGE_KEY
    ) => ({
      id,
      status,
      metadata: { purpose: 'off_session', chargeKey }
    });

    it('returns the non-canceled payment matching the charge key', async () => {
      const { provider, client } = await build();

      client!.getPaymentList.mockResolvedValue({
        items: [
          offSession('pay-other', 'succeeded', 'renewal:sub-9:456'),
          { id: 'pay-plain', status: 'succeeded', metadata: {} },
          offSession('pay-hit', 'succeeded')
        ]
      });

      await expect(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER)
      ).resolves.toEqual({ providerInvoiceRef: 'pay-hit', status: 'captured' });
      expect(client!.getPaymentList).toHaveBeenCalledWith({
        created_at: { value: CREATED_AFTER.toISOString(), mode: 'gte' },
        limit: 100
      });
    });

    it('ignores a canceled attempt (a hard decline legitimately re-charges)', async () => {
      const { provider, client } = await build();

      client!.getPaymentList.mockResolvedValue({
        items: [offSession('pay-declined', 'canceled')]
      });

      await expect(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER)
      ).resolves.toBeNull();
    });

    it('follows the cursor to a match on a later page', async () => {
      const { provider, client } = await build();

      client!.getPaymentList
        .mockResolvedValueOnce({ items: [], next_cursor: 'cur-2' })
        .mockResolvedValueOnce({
          items: [offSession('pay-deep', 'succeeded')]
        });

      await expect(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER)
      ).resolves.toEqual({
        providerInvoiceRef: 'pay-deep',
        status: 'captured'
      });
      expect(client!.getPaymentList).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ cursor: 'cur-2' })
      );
    });

    it('returns null when the scan exhausts without a match', async () => {
      const { provider, client } = await build();

      client!.getPaymentList.mockResolvedValue({ items: [] });

      await expect(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER)
      ).resolves.toBeNull();
    });

    it('fails loudly instead of green-lighting a charge when the page cap is hit', async () => {
      const { provider, client } = await build();

      client!.getPaymentList.mockResolvedValue({
        items: [],
        next_cursor: 'more'
      });

      await expectApiRejection(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER),
        ErrorKeys.BILLING.PROVIDER_STATE_UNCERTAIN
      );
      expect(client!.getPaymentList).toHaveBeenCalledTimes(20);
    });

    it('throws when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      await expectApiRejection(
        provider.findOffSessionCharge(CHARGE_KEY, CREATED_AFTER),
        ErrorKeys.BILLING.PROVIDER_NOT_CONFIGURED
      );
    });
  });

  describe('getOffSessionCharge', () => {
    const CHARGE_KEY = 'renewal:sub-1:123';
    const offSession = (
      status: string,
      chargeKey: string | null = CHARGE_KEY
    ) => ({
      id: 'pay-ref',
      status,
      metadata: chargeKey
        ? { purpose: 'off_session', chargeKey }
        : { customerId: 'cus-1' }
    });

    it('reads the recorded payment without scanning the shop', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue(offSession('succeeded'));

      await expect(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY)
      ).resolves.toEqual({ providerInvoiceRef: 'pay-ref', status: 'captured' });
      expect(client!.getPayment).toHaveBeenCalledWith('pay-ref');
      expect(client!.getPaymentList).not.toHaveBeenCalled();
    });

    it('reports a charge still settling as pending', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue(offSession('waiting_for_capture'));

      await expect(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY)
      ).resolves.toEqual({ providerInvoiceRef: 'pay-ref', status: 'pending' });
    });

    it('reports a canceled payment as no charge (a hard decline re-charges)', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue(offSession('canceled'));

      await expect(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY)
      ).resolves.toBeNull();
    });

    it('fails loudly when the payment carries a different charge key', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue(
        offSession('succeeded', 'renewal:sub-9:456')
      );

      await expectApiRejection(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY),
        ErrorKeys.BILLING.PROVIDER_STATE_UNCERTAIN
      );
    });

    it('fails loudly when the payment carries no off-session marker', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue(offSession('succeeded', null));

      await expectApiRejection(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY),
        ErrorKeys.BILLING.PROVIDER_STATE_UNCERTAIN
      );
    });

    it('throws when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      await expectApiRejection(
        provider.getOffSessionCharge('pay-ref', CHARGE_KEY),
        ErrorKeys.BILLING.PROVIDER_NOT_CONFIGURED
      );
    });
  });

  describe('cancel', () => {
    it('is a no-op (self-managed lifecycle)', async () => {
      const { provider } = await build();

      await expect(
        provider.cancel('sub-x', 'period_end')
      ).resolves.toBeUndefined();
    });
  });

  describe('refund', () => {
    it('re-fetches the payment and refunds the given amount with a refund receipt', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-8',
        amount: { value: '990.00', currency: 'RUB' },
        description: 'Pro',
        metadata: { userId: 'user-1' }
      });
      client!.createRefund.mockResolvedValue({ id: 'ref-1' });

      await provider.refund('pay-8', 50000, 'idem-refund-1');

      const [payload, idempotencyKey] = client!.createRefund.mock.calls[0] as [
        ICreateRefund,
        string
      ];

      expect(payload).toMatchObject({
        payment_id: 'pay-8',
        amount: { value: '500.00', currency: 'RUB' }
      });
      expect(payload.receipt!.items[0]).toMatchObject({
        description: 'Pro',
        amount: { value: '500.00', currency: 'RUB' },
        vat_code: 1
      });
      expect(payload.receipt!.email).toBe(USER_EMAIL);
      expect(idempotencyKey).toBe('idem-refund-1');
    });

    it.each([
      [
        'a prepayment',
        { receiptPaymentMode: 'full_prepayment' },
        'full_prepayment'
      ],
      [
        'a full payment',
        { receiptPaymentMode: 'full_payment' },
        'full_payment'
      ],
      ['a payment made before the key existed', {}, 'full_payment'],
      [
        'an unknown stored value',
        { receiptPaymentMode: 'credit' },
        'full_payment'
      ]
    ])(
      'states the settlement method of the original receipt on the refund receipt: %s',
      async (_case, stored, expected) => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue({
          id: 'pay-10',
          amount: { value: '500.00', currency: 'RUB' },
          description: '500 credits',
          metadata: { userId: 'user-1', ...stored }
        });
        client!.createRefund.mockResolvedValue({ id: 'ref-3' });

        await provider.refund('pay-10', 0);

        const [payload] = client!.createRefund.mock.calls[0] as [ICreateRefund];

        expect(payload.receipt!.items[0]).toMatchObject({
          payment_subject: 'service',
          payment_mode: expected
        });
      }
    );

    it('refunds the full payment amount when amount is zero', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-9',
        amount: { value: '990.00', currency: 'RUB' },
        description: 'Pro',
        metadata: { userId: 'user-1' }
      });
      client!.createRefund.mockResolvedValue({ id: 'ref-2' });

      await provider.refund('pay-9', 0);

      const [payload] = client!.createRefund.mock.calls[0] as [ICreateRefund];

      expect(payload.amount).toEqual({ value: '990.00', currency: 'RUB' });
    });

    it('parses a large refund amount exactly on the round-trip (bigint money path)', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-big',
        amount: { value: '25000000.00', currency: 'RUB' },
        description: 'Bulk',
        metadata: { userId: 'user-1' }
      });
      client!.createRefund.mockResolvedValue({ id: 'ref-big' });

      // amount 0 → refund the whole payment: the decimal is parsed to minor and
      // re-formatted. A float parse would drift; the bigint Money path round-trips.
      await provider.refund('pay-big', 0);

      const [payload] = client!.createRefund.mock.calls[0] as [ICreateRefund];

      expect(payload.amount).toEqual({ value: '25000000.00', currency: 'RUB' });
    });

    describe('app-level idempotency', () => {
      const paidPayment = {
        id: 'pay-idem',
        amount: { value: '990.00', currency: 'RUB' },
        description: 'Pro',
        metadata: { userId: 'user-1' }
      };

      it('carries the idempotency key in the refund description', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.createRefund.mockResolvedValue({ id: 'ref-1' });

        await provider.refund('pay-idem', 50000, 'idem-refund-1');

        const [payload] = client!.createRefund.mock.calls[0] as [ICreateRefund];

        expect(payload.description).toBe('Refund idem-refund-1');
        expect(client!.getRefundList).toHaveBeenCalledWith({
          payment_id: 'pay-idem',
          limit: 100
        });
      });

      it('no-ops when a refund with the same key already exists (stale key window)', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.getRefundList.mockResolvedValue({
          items: [
            {
              id: 'ref-other',
              status: 'succeeded',
              description: 'Refund idem-refund-9'
            },
            {
              id: 'ref-done',
              status: 'succeeded',
              description: 'Refund idem-refund-1'
            }
          ]
        });

        await provider.refund('pay-idem', 50000, 'idem-refund-1');

        expect(client!.createRefund).not.toHaveBeenCalled();
      });

      it('re-issues when the only matching refund was canceled (no money moved)', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.createRefund.mockResolvedValue({ id: 'ref-2' });
        client!.getRefundList.mockResolvedValue({
          items: [
            {
              id: 'ref-canceled',
              status: 'canceled',
              description: 'Refund idem-refund-1'
            }
          ]
        });

        await provider.refund('pay-idem', 50000, 'idem-refund-1');

        expect(client!.createRefund).toHaveBeenCalledTimes(1);
      });

      it('follows the cursor to a match on a later page', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.getRefundList
          .mockResolvedValueOnce({ items: [], next_cursor: 'cur-2' })
          .mockResolvedValueOnce({
            items: [
              {
                id: 'ref-deep',
                status: 'succeeded',
                description: 'Refund idem-refund-1'
              }
            ]
          });

        await provider.refund('pay-idem', 50000, 'idem-refund-1');

        expect(client!.getRefundList).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ cursor: 'cur-2' })
        );
        expect(client!.createRefund).not.toHaveBeenCalled();
      });

      it('fails loudly instead of refunding again when the page cap is hit', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.getRefundList.mockResolvedValue({
          items: [],
          next_cursor: 'more'
        });

        await expectApiRejection(
          provider.refund('pay-idem', 50000, 'idem-refund-1'),
          ErrorKeys.BILLING.PROVIDER_STATE_UNCERTAIN
        );
        expect(client!.getRefundList).toHaveBeenCalledTimes(20);
        expect(client!.createRefund).not.toHaveBeenCalled();
      });

      it('skips the scan when no idempotency key is supplied', async () => {
        const { provider, client } = await build();

        client!.getPayment.mockResolvedValue(paidPayment);
        client!.createRefund.mockResolvedValue({ id: 'ref-3' });

        await provider.refund('pay-idem', 50000);

        expect(client!.getRefundList).not.toHaveBeenCalled();
        const [payload] = client!.createRefund.mock.calls[0] as [ICreateRefund];

        expect(payload.description).toBe('Refund');
      });
    });
  });

  describe('verifyAndParseWebhook', () => {
    function notification(event: string, id = 'pay-w'): Buffer {
      return Buffer.from(
        JSON.stringify({ type: 'notification', event, object: { id } })
      );
    }

    it('returns null when YooKassa is not configured', async () => {
      const { provider } = await build({ client: null });

      expect(
        await provider.verifyAndParseWebhook(notification('payment.succeeded'))
      ).toBeNull();
    });

    it('returns null for an unparseable body', async () => {
      const { provider } = await build();

      expect(
        await provider.verifyAndParseWebhook(Buffer.from('not-json'))
      ).toBeNull();
    });

    it('returns null when the event or object id is missing', async () => {
      const { provider } = await build();

      expect(
        await provider.verifyAndParseWebhook(
          Buffer.from(JSON.stringify({ event: 'payment.succeeded' }))
        )
      ).toBeNull();
    });

    it('rejects an event outside the payment pair (nothing re-fetched, so unverified)', async () => {
      const { provider, client } = await build();

      expect(
        await provider.verifyAndParseWebhook(notification('refund.succeeded'))
      ).toBeNull();
      expect(client!.getPayment).not.toHaveBeenCalled();
    });

    it('re-fetches the payment and maps a succeeded payment to invoice.paid', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-w',
        status: 'succeeded',
        amount: { value: '990.00', currency: 'RUB' },
        captured_at: '2026-06-01T00:05:00Z',
        created_at: '2026-06-01T00:00:00Z',
        metadata: { customerId: 'cust-1', userId: 'user-1', planKey: 'pro' }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.succeeded')
      );

      expect(client!.getPayment).toHaveBeenCalledWith('pay-w');
      expect(result).toMatchObject({
        provider: 'yookassa',
        providerEventId: 'payment.succeeded:pay-w',
        type: 'invoice.paid'
      });
      const payload = reducible(result).payload as NormalizedInvoicePayload;

      expect(payload).toMatchObject({
        ref: { customerId: 'cust-1', userId: 'user-1' },
        planKey: 'pro',
        providerInvoiceRef: 'pay-w',
        providerSubscriptionId: null,
        amountMinor: 99000,
        currency: 'RUB',
        paidAt: '2026-06-01T00:05:00Z'
      });
    });

    it('parses the webhook amount at the currency scale', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-jpy',
        status: 'succeeded',
        amount: { value: '1500', currency: 'JPY' },
        captured_at: '2026-06-01T00:05:00Z',
        created_at: '2026-06-01T00:00:00Z',
        metadata: { customerId: 'cust-1', userId: 'user-1', planKey: 'pro' }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.succeeded')
      );

      // A fixed scale of 2 would reject '1500' as unparseable-with-decimals or
      // read it as 150000 minor; the currency scale keeps it 1500.
      const payload = reducible(result).payload as NormalizedInvoicePayload;

      expect(payload).toMatchObject({ amountMinor: 1500, currency: 'JPY' });
    });

    it('maps a succeeded method-update re-bind to payment_method.updated', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-mu',
        status: 'succeeded',
        amount: { value: '0.00', currency: 'RUB' },
        created_at: '2026-06-01T00:00:00Z',
        payment_method: {
          id: 'tok-new',
          saved: true,
          card: { card_type: 'MasterCard', last4: '4444' }
        },
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'method_update'
        }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.succeeded', 'pay-mu')
      );

      // The creation time of the payment orders the card against a removal.
      expect(result).toMatchObject({
        provider: 'yookassa',
        providerEventId: 'payment.succeeded:pay-mu',
        type: 'payment_method.updated',
        payload: {
          ref: { customerId: 'cust-1', userId: 'user-1' },
          savedPaymentMethod: {
            providerMethodRef: 'tok-new',
            brand: 'MasterCard',
            last4: '4444',
            consentedAt: '2026-06-01T00:00:00Z'
          }
        }
      });
    });

    it('ignores a canceled method-update re-bind (no payment.failed)', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-mu',
        status: 'canceled',
        amount: { value: '0.00', currency: 'RUB' },
        metadata: { customerId: 'cust-1', purpose: 'method_update' }
      });

      expect(
        await provider.verifyAndParseWebhook(
          notification('payment.canceled', 'pay-mu')
        )
      ).toBe(WEBHOOK_IGNORED);
    });

    it('maps a succeeded one-time purchase to invoice.paid with kind + product id and no saved method', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-ot',
        status: 'succeeded',
        amount: { value: '500.00', currency: 'RUB' },
        captured_at: '2026-06-11T10:00:00Z',
        payment_method: {
          id: 'tok-stray',
          saved: true,
          card: { card_type: 'Visa', last4: '1111' }
        },
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'one_time',
          productId: 'prod-1'
        }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.succeeded', 'pay-ot')
      );

      expect(result).toMatchObject({ type: 'invoice.paid' });
      const payload = reducible(result).payload as NormalizedInvoicePayload;

      expect(payload).toMatchObject({
        kind: 'one_time',
        productId: 'prod-1',
        providerSubscriptionId: null,
        amountMinor: 50000
      });
      // A one-time purchase never persists a payment method, even if the
      // provider reports the card as saved.
      expect(payload.savedPaymentMethod).toBeNull();
    });

    it('ignores a canceled one-time purchase (nothing pending to fail)', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-ot',
        status: 'canceled',
        amount: { value: '500.00', currency: 'RUB' },
        metadata: { customerId: 'cust-1', purpose: 'one_time' }
      });

      expect(
        await provider.verifyAndParseWebhook(
          notification('payment.canceled', 'pay-ot')
        )
      ).toBe(WEBHOOK_IGNORED);
    });

    it('maps a canceled payment to payment.failed', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-w',
        status: 'canceled',
        amount: { value: '990.00', currency: 'RUB' },
        metadata: { customerId: 'cust-1', userId: 'user-1' }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.canceled')
      );

      expect(result).toMatchObject({
        type: 'payment.failed',
        payload: { providerSubscriptionId: null }
      });
    });

    it('keys the event by the re-fetched status, so a forged event name dedups onto the real one', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-w',
        status: 'succeeded',
        amount: { value: '990.00', currency: 'RUB' },
        metadata: { customerId: 'cust-1', userId: 'user-1', planKey: 'pro' }
      });

      const honest = await provider.verifyAndParseWebhook(
        notification('payment.succeeded')
      );
      const forged = await provider.verifyAndParseWebhook(
        notification('payment.canceled')
      );

      expect(honest).toMatchObject({
        providerEventId: 'payment.succeeded:pay-w',
        type: 'invoice.paid'
      });
      expect(forged).toMatchObject({
        providerEventId: 'payment.succeeded:pay-w',
        type: 'invoice.paid'
      });
    });

    it('ignores a non-terminal re-fetched status (authentic, nothing to reduce)', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-w',
        status: 'pending',
        amount: { value: '990.00', currency: 'RUB' },
        metadata: {}
      });

      expect(
        await provider.verifyAndParseWebhook(notification('payment.succeeded'))
      ).toBe(WEBHOOK_IGNORED);
    });

    it.each([400, 404])(
      'returns null for a payment id that the API refuses with %d',
      async (status) => {
        const { provider, client } = await build();

        client!.getPayment.mockRejectedValue({ response: { status } });

        expect(
          await provider.verifyAndParseWebhook(
            notification('payment.succeeded')
          )
        ).toBeNull();
      }
    );

    it.each([
      ['no answer', new Error('network')],
      ['refused credentials', { response: { status: 401 } }],
      ['a rate limit', { response: { status: 429 } }],
      ['a server error', { response: { status: 503 } }]
    ])('passes on a re-fetch that fails with %s', async (_label, failure) => {
      const { provider, client } = await build();

      client!.getPayment.mockRejectedValue(failure);

      await expect(
        provider.verifyAndParseWebhook(notification('payment.succeeded'))
      ).rejects.toBe(failure);
    });

    it('maps a succeeded off-session charge to invoice.paid with the reconcile key and no saved method', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-os',
        status: 'succeeded',
        amount: { value: '990.00', currency: 'RUB' },
        captured_at: '2026-06-08T00:01:00Z',
        payment_method: {
          id: 'tok-x',
          saved: true,
          card: { card_type: 'Visa', last4: '4242' }
        },
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'off_session',
          chargeKey: 'renewal:sub-1:123:0'
        }
      });

      const result = await provider.verifyAndParseWebhook(
        notification('payment.succeeded', 'pay-os')
      );

      expect(result).toMatchObject({ type: 'invoice.paid' });
      const payload = reducible(result).payload as NormalizedInvoicePayload;

      expect(payload.offSessionChargeKey).toBe('renewal:sub-1:123:0');
      expect(payload.providerInvoiceRef).toBe('pay-os');
      // The card is already saved from the first payment; a renewal must not
      // re-persist it.
      expect(payload.savedPaymentMethod).toBeNull();
    });

    it('maps a canceled off-session charge to payment.failed with the reconcile key', async () => {
      const { provider, client } = await build();

      client!.getPayment.mockResolvedValue({
        id: 'pay-os',
        status: 'canceled',
        amount: { value: '990.00', currency: 'RUB' },
        metadata: {
          customerId: 'cust-1',
          userId: 'user-1',
          purpose: 'off_session',
          chargeKey: 'renewal:sub-1:123:0'
        }
      });

      // A pending charge later declined at capture must surface, so the core
      // can fail the pending invoice instead of leaving it paid forever.
      const result = await provider.verifyAndParseWebhook(
        notification('payment.canceled', 'pay-os')
      );

      expect(result).toMatchObject({
        type: 'payment.failed',
        payload: {
          providerSubscriptionId: null,
          offSessionChargeKey: 'renewal:sub-1:123:0',
          ref: { customerId: 'cust-1', userId: 'user-1' }
        }
      });
    });
  });
});
