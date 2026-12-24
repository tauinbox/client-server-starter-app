import type { SubscriptionStatus } from './billing.types';

/** An amount of money as the invoices send it: minor units and an ISO code. */
export interface NoticeAmount {
  amountMinor: number;
  currency: string;
}

/** Who changed a credential: the owner, a mailed reset link, an administrator. */
export type CredentialChangeSource = 'self' | 'reset' | 'admin';

/**
 * The notices of the billing area. A notice records one moment, so it keeps
 * the plan name of that moment, not a key to look up. Instants are ISO 8601
 * strings.
 */
export interface BillingNoticePayloads {
  invoice_paid: NoticeAmount & { invoiceId: string };
  /**
   * The dunning state after the failure: `past_due` waits for another
   * attempt (at `nextAttemptAt` when this server charges, at a time of the
   * provider when it is null), `canceled` means the attempts are finished.
   * Null fields: the failed payment belongs to no subscription.
   */
  payment_failed: {
    subscriptionId: string | null;
    planName: string | null;
    subscriptionStatus: SubscriptionStatus | null;
    nextAttemptAt: string | null;
  };
  subscription_cancel_scheduled: {
    subscriptionId: string;
    planName: string;
    accessEndsAt: string;
  };
  subscription_canceled: { subscriptionId: string; planName: string };
  /**
   * The saved card is charged at `renewsAt` for the next period, at the
   * amount of the plan at the time of the notice.
   */
  renewal_upcoming: NoticeAmount & {
    subscriptionId: string;
    planName: string;
    renewsAt: string;
  };
  refund_issued: NoticeAmount & { invoiceId: string };
  credit_balance_depleted: Record<string, never>;
}

/**
 * A change of a credential or a sign-in method. Its mail has a text of its
 * own. The caller may be an intruder, so a payload holds no IP address, no
 * email address and no secret.
 */
export interface SecurityNoticePayloads {
  password_changed: { source: CredentialChangeSource };
  email_changed: { source: Exclude<CredentialChangeSource, 'reset'> };
  provider_linked: { provider: string };
  provider_unlinked: { provider: string; source: CredentialChangeSource };
  mfa_enabled: Record<string, never>;
  mfa_disabled: { source: Exclude<CredentialChangeSource, 'reset'> };
  mfa_recovery_codes_replaced: Record<string, never>;
  residence_changed: Record<string, never>;
}

/**
 * The content of each kind of stored notice. A payload holds only data of the
 * user it is for: no card data and no value of another user.
 */
export interface UserNotificationPayloads
  extends BillingNoticePayloads, SecurityNoticePayloads {}

export type UserNotificationKind = keyof UserNotificationPayloads;

/** The kind and the payload, typed together so that a writer cannot mix them. */
type NoticeContent<Payloads> = {
  [K in keyof Payloads]: { kind: K; payload: Payloads[K] };
}[keyof Payloads];

export type BillingNoticeContent = NoticeContent<BillingNoticePayloads>;
export type SecurityNoticeContent = NoticeContent<SecurityNoticePayloads>;
export type UserNotificationContent = NoticeContent<UserNotificationPayloads>;

export type UserNotificationResponse = UserNotificationContent & {
  id: string;
  createdAt: string;
  readAt: string | null;
};

export interface UserNotificationUnreadCountResponse {
  unread: number;
}
