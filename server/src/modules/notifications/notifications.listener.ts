import { Injectable, Logger } from '@nestjs/common';
import { subject } from '@casl/ability';
import { OnEvent } from '@nestjs/event-emitter';
import { NotificationsService } from './notifications.service';
import { UserDeletedEvent } from '../users/events/user-deleted.event';
import { UserCreatedEvent } from '../users/events/user-created.event';
import { UserUpdatedEvent } from '../users/events/user-updated.event';
import { UserRestoredEvent } from '../users/events/user-restored.event';
import { RolePermissionsChangedEvent } from '../auth/events/role-permissions-changed.event';
import { SettingsChangedEvent } from '../core/settings-change-log/settings-changed.event';
import { touches } from '../core/settings-change-log/settings-change.types';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { UsersService } from '../users/services/users.service';
import type { User } from '../users/entities/user.entity';
import type { NotificationEvent } from '@app/shared/types';

type UserCrudAction = Extract<
  NotificationEvent,
  { type: 'user_crud_events' }
>['action'];

const SEARCH_USER = { action: 'search', subject: 'User' } as const;

/**
 * Turns the user, role and settings events into pushes. `user_crud_events`
 * only drive the admin user list, so they go only to the clients whose list
 * shows the user: a broadcast would leak user IDs and the fact that an account
 * was created, updated or deleted to every client. A shutdown waits for each
 * push, because it reads the database first.
 */
@Injectable()
export class NotificationsListener {
  readonly #logger = new Logger(NotificationsListener.name);

  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly usersService: UsersService,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @OnEvent(UserDeletedEvent.name)
  async handleUserDeleted(event: UserDeletedEvent): Promise<void> {
    await this.#pushUserCrudEvent('deleted', event.userId);
  }

  @OnEvent(UserCreatedEvent.name)
  async handleUserCreated(event: UserCreatedEvent): Promise<void> {
    await this.#pushUserCrudEvent('created', event.userId);
  }

  @OnEvent(UserUpdatedEvent.name)
  async handleUserUpdated(event: UserUpdatedEvent): Promise<void> {
    await this.#pushUserCrudEvent('updated', event.userId, event.previous);
  }

  @OnEvent(UserRestoredEvent.name)
  async handleUserRestored(event: UserRestoredEvent): Promise<void> {
    await this.#pushUserCrudEvent('restored', event.userId);
  }

  /**
   * Runs inside the apply of the settings change log, after the settings
   * write committed. The pushes do not wait: they read on their own
   * connections, and the apply holds a lock that other requests wait for. A
   * role change shows in the role column of the user list; a change of the
   * resources can change the abilities of any user, so it is one broadcast
   * and not a search for the holders.
   */
  @OnEvent(SettingsChangedEvent.name, { suppressErrors: false })
  handleSettingsChanged({ change }: SettingsChangedEvent): void {
    if (touches(change, 'roles')) this.#pushUserListStale();

    if (touches(change, 'resources', 'permissions', 'actions')) {
      this.notificationsService.pushToAll({ type: 'permissions_updated' });
    }
  }

  #pushUserListStale(): void {
    const push = this.notificationsService
      .pushToAuthorized(
        { type: 'user_list_stale' },
        (ability) => ability.can('search', 'User'),
        SEARCH_USER
      )
      .catch((error: unknown) =>
        this.#logger.warn(
          `user_list_stale push failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      );

    this.shutdownWait.track(push);
  }

  @OnEvent(RolePermissionsChangedEvent.name)
  async handleRolePermissionsChanged(
    event: RolePermissionsChangedEvent
  ): Promise<void> {
    const push = this.notificationsService.pushToUsers(event.userIds, {
      type: 'permissions_updated'
    });

    this.shutdownWait.track(push);
    await push;
  }

  async #pushUserCrudEvent(
    action: UserCrudAction,
    userId: string,
    previous?: User
  ): Promise<void> {
    const push = this.#pushToViewers(action, userId, previous);

    this.shutdownWait.track(push);
    await push;
  }

  async #pushToViewers(
    action: UserCrudAction,
    userId: string,
    previous?: User
  ): Promise<void> {
    // A `search` grant can carry conditions, so the check runs on the record:
    // a type-level check is true for any conditional rule. A viewer that saw
    // the record before the change must learn of it, so that its list can
    // drop a user that left its scope.
    const user = await this.usersService.findByIdWithDeleted(userId);

    if (!user) return;

    const records = [user, ...(previous ? [previous] : [])].map((row) =>
      subject('User', row)
    );

    await this.notificationsService.pushToAuthorized(
      { type: 'user_crud_events', action, userId },
      (ability) => records.some((record) => ability.can('search', record)),
      SEARCH_USER
    );
  }
}
