import type { SecurityNoticeContent } from '@app/shared/types';

/**
 * A credential or a sign-in method of `userId` changed. Emitted after the
 * commit of the change, once for each mail that tells the owner about it. Its
 * consumer is best effort and must never fail the change.
 */
export class AccountSecurityChangedEvent {
  constructor(
    public readonly userId: string,
    public readonly notice: SecurityNoticeContent
  ) {}
}
