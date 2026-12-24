import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { AccountSecurityChangedEvent } from '../auth/events/account-security-changed.event';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { UserNotificationsService } from './user-notifications.service';

/**
 * Stores a notice for each change of a credential or a sign-in method. The
 * mail of the change is sent by its own flow, so this stores and pushes only.
 * A failure is only logged: a notice never blocks the change. A shutdown waits
 * for the write.
 */
@Injectable()
export class SecurityNoticesListener {
  readonly #logger = new Logger(SecurityNoticesListener.name);

  constructor(
    private readonly notices: UserNotificationsService,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @OnEvent(AccountSecurityChangedEvent.name)
  onAccountSecurityChanged(event: AccountSecurityChangedEvent): Promise<void> {
    const write = this.#store(event);

    this.shutdownWait.track(write);

    return write;
  }

  async #store({ userId, notice }: AccountSecurityChangedEvent): Promise<void> {
    try {
      await this.notices.store(userId, notice);
    } catch (error) {
      this.#logger.error(
        `Failed to store a security notice for user ${userId}`,
        error as Error
      );
    }
  }
}
