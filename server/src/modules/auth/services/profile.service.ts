import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { STEP_UP_OPERATION } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { AuditService, type SignedInActor } from '../../audit/audit.service';
import { MailService } from '../../mail/mail.service';
import { User } from '../../users/entities/user.entity';
import { UserUpdatedEvent } from '../../users/events/user-updated.event';
import { UsersService } from '../../users/services/users.service';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import type { UpdateProfileDto } from '../dtos/update-profile.dto';
import { AccountSecurityChangedEvent } from '../events/account-security-changed.event';
import { AuthService } from './auth.service';

interface ProfileUpdateOptions {
  actor: SignedInActor;
  /** The proof of a provider round trip, for an account with no password. */
  reauthProof?: string;
  /**
   * Runs as soon as a new password ended the sessions, so the caller drops
   * its cookies also when a later step fails.
   */
  onSessionsEnded: () => void;
}

/** The edit of the own profile: the name, the locale and the password. */
@Injectable()
export class ProfileService {
  private readonly logger = new Logger(ProfileService.name);

  constructor(
    private readonly authService: AuthService,
    private readonly usersService: UsersService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2
  ) {}

  async update(
    {
      currentPassword,
      code,
      removeLinkedProviders,
      ...changes
    }: UpdateProfileDto,
    { actor, reauthProof, onSessionsEnded }: ProfileUpdateOptions
  ): Promise<User> {
    const userId = actor.actorId;
    let verified: User | undefined;

    if (changes.password) {
      // A first password binds a credential that outlives the session, so it
      // needs the same fresh proof of identity an email change needs.
      verified = await this.authService.assertStepUpForUser(userId, {
        currentPassword,
        reauthProof,
        operation: STEP_UP_OPERATION.PASSWORD_SET,
        totpCode: code,
        auditContext: actor.context
      });
    }

    const previous =
      changes.name !== undefined
        ? await this.usersService.findOne(userId, SYSTEM_ABILITY)
        : undefined;
    // The target is the caller, so no instance check applies. The password is
    // keyed on the credential the step-up verified: a reset in between wins.
    const updatedUser = await this.usersService.update(userId, changes, {
      ability: SYSTEM_ABILITY,
      expected: verified && { password: verified.password }
    });

    if (previous && previous.name !== updatedUser.name) {
      this.eventEmitter.emit(
        UserUpdatedEvent.name,
        new UserUpdatedEvent(userId, previous)
      );
    }

    if (changes.password) {
      await this.authService.revokeAllUserSessions(userId);
      onSessionsEnded();
      await this.reportPasswordChange(updatedUser, {
        actor,
        // A first password replaces nothing, and the provider is the way in
        // that the owner has been using.
        removeProviders: Boolean(removeLinkedProviders && verified?.password)
      });
    }

    return updatedUser;
  }

  private async reportPasswordChange(
    user: User,
    {
      actor,
      removeProviders
    }: { actor: SignedInActor; removeProviders: boolean }
  ): Promise<void> {
    const { context, ...account } = actor;

    this.auditService.logFireAndForget({
      action: AuditAction.PASSWORD_CHANGE,
      ...actor,
      targetId: actor.actorId,
      targetType: 'User',
      details: { source: 'self' }
    });

    // For an owner who suspects that someone else knew the password: that
    // person could have linked a provider.
    if (removeProviders) {
      await this.authService.removeLinkedProviders(user, {
        source: 'self',
        actor: account,
        auditContext: context
      });
    }

    // Only the notice reads this, and the notice is best effort: a failed
    // read must not turn a completed change into an error.
    const stillLinked = await this.authService
      .linkedProviders(actor.actorId)
      .catch((err) => {
        this.logger.error('Failed to read the linked providers', err);

        return [];
      });

    this.mailService
      .sendPasswordChangedNotification(user.email, 'self', {
        locale: user.locale,
        ip: context.ip,
        stillLinked
      })
      .catch((err) =>
        this.logger.error('Failed to send password-changed notification', err)
      );
    this.eventEmitter.emit(
      AccountSecurityChangedEvent.name,
      new AccountSecurityChangedEvent(actor.actorId, {
        kind: 'password_changed',
        payload: { source: 'self' }
      })
    );
  }
}
