import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { changedFields } from '@app/shared/utils/changed-fields';
import { maskEmail } from '@app/shared/utils/email';
import { ApiError } from '../../../common/errors/api-error';
import { AuditService, type SignedInActor } from '../../audit/audit.service';
import { SYSTEM_ABILITY, type AppAbility } from '../../auth/casl/app-ability';
import { AccountSecurityChangedEvent } from '../../auth/events/account-security-changed.event';
import { AuthService } from '../../auth/services/auth.service';
import { MfaService } from '../../auth/services/mfa.service';
import type { StepUpFactorsDto } from '../../auth/dtos/step-up-factors.dto';
import { MailService } from '../../mail/mail.service';
import type { UpdateUserDto } from '../dtos/update-user.dto';
import { User } from '../entities/user.entity';
import { UserSessionRevocationRequiredEvent } from '../events/user-session-revocation-required.event';
import { UserUpdatedEvent } from '../events/user-updated.event';
import { UsersService } from './users.service';

/** The administrator that acts, with the grants of the request. */
interface AdminRequest {
  ability: AppAbility;
  actor: SignedInActor;
}

/** The factors of the CALLER, never of the target. */
interface AdminStepUpRequest extends AdminRequest {
  stepUp: StepUpFactorsDto;
}

/**
 * The administrator flows on the account of another user that also decide its
 * audit rows, its notices and the end of its sessions. A provider of
 * `UsersApiModule`, because it needs the step-up of `AuthModule`.
 */
@Injectable()
export class UserAdminService {
  private readonly logger = new Logger(UserAdminService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
    private readonly mfaService: MfaService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2
  ) {}

  async update(
    id: string,
    changes: Omit<UpdateUserDto, keyof StepUpFactorsDto>,
    { ability, actor, stepUp }: AdminStepUpRequest
  ): Promise<User> {
    // The ownership grant of the seeded `user` role reaches this flow. Before
    // the step-up, so a refused request spends no factor.
    if (
      id === actor.actorId &&
      (changes.isActive !== undefined || changes.unlockAccount !== undefined)
    ) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.MODERATION_SELF,
        message:
          'You cannot deactivate or unlock your own account. Ask another administrator.'
      });
    }

    // The editor resubmits the address on every save, so only the pre-image
    // tells a real change, and a resubmit must not end the sessions.
    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);
    const previousEmail =
      changes.email !== undefined ? target.email : undefined;

    if (
      changes.password !== undefined ||
      (changes.email !== undefined && changes.email !== target.email)
    ) {
      // The profile flows own these for the caller: the address change waits
      // for a link from the new mailbox and alerts the old one.
      if (id === actor.actorId) {
        this.usersService.refuseOwnRecord(ability, {
          actorId: id,
          key: ErrorKeys.USERS.CREDENTIAL_SELF,
          message: 'Change your own email and password on your profile page'
        });
      }

      await this.assertCredentialStepUp(target, { ability, actor, stepUp });
    }

    const { password, unlockAccount, ...fields } = changes;
    const changed = changedFields(target, fields);

    if (
      unlockAccount &&
      (target.failedLoginAttempts !== 0 || target.lockedUntil !== null)
    ) {
      changed.push('unlockAccount');
    }

    const rowFields = { ...actor, targetId: id, targetType: 'User' };
    const updatedUser = await this.usersService.update(id, changes, {
      ability,
      actorId: actor.actorId,
      audit: (user) => [
        {
          ...rowFields,
          action: AuditAction.USER_UPDATE,
          details: { changedFields: changed }
        },
        ...(password
          ? [
              {
                ...rowFields,
                action: AuditAction.PASSWORD_CHANGE,
                details: { source: 'admin' }
              }
            ]
          : []),
        // The USER_UPDATE row carries field names only, on purpose, so without
        // this row the address the account moved to is unrecoverable.
        ...(previousEmail !== undefined && user.email !== previousEmail
          ? [
              {
                ...rowFields,
                action: AuditAction.USER_EMAIL_CHANGE_COMPLETE,
                details: {
                  oldEmail: previousEmail,
                  newEmail: user.email,
                  source: 'admin'
                }
              }
            ]
          : [])
      ]
    });
    const emailChanged =
      previousEmail !== undefined && updatedUser.email !== previousEmail;

    if (password) {
      this.mailService
        .sendPasswordChangedNotification(updatedUser.email, 'admin', {
          locale: updatedUser.locale,
          ip: actor.context.ip
        })
        .catch((err) =>
          this.logger.error('Failed to send password-changed notification', err)
        );
      this.eventEmitter.emit(
        AccountSecurityChangedEvent.name,
        new AccountSecurityChangedEvent(id, {
          kind: 'password_changed',
          payload: { source: 'admin' }
        })
      );
    }

    if (emailChanged) {
      // Masked: the case this flow exists for is an old mailbox that an
      // attacker holds, and it must not learn the recovered address.
      this.mailService
        .sendEmailChangeCompletedNotification(
          previousEmail,
          maskEmail(updatedUser.email),
          updatedUser.locale
        )
        .catch((err) =>
          this.logger.error(
            'Failed to send email-change notification to the old address',
            err
          )
        );
      this.eventEmitter.emit(
        AccountSecurityChangedEvent.name,
        new AccountSecurityChangedEvent(id, {
          kind: 'email_changed',
          payload: { source: 'admin' }
        })
      );
    }

    // A recovery leaves no token of the previous holder alive. A deactivation
    // too: a surviving refresh row mints tokens on re-activation.
    if (password || emailChanged || changes.isActive === false) {
      await this.endSessions(id);
    }

    // After the revocation: a later link callback is refused by its time, and
    // a running one holds the user row, so its link commits before this delete.
    if (password || emailChanged) {
      const { context, ...account } = actor;

      await this.authService.removeLinkedProviders(updatedUser, {
        source: 'admin',
        actor: account,
        auditContext: context
      });
    }

    this.eventEmitter.emit(
      UserUpdatedEvent.name,
      new UserUpdatedEvent(id, target)
    );

    return updatedUser;
  }

  /**
   * For an owner who lost the authenticator and every recovery code. A self
   * target is refused: `POST /auth/mfa/disable` demands the owner's factor.
   */
  async resetMfa(
    id: string,
    { ability, actor, stepUp }: AdminStepUpRequest
  ): Promise<User> {
    if (id === actor.actorId) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.MFA_RESET_SELF,
        message: 'Turn off your own two-factor authentication from your profile'
      });
    }

    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);

    // Before the step-up, so a request refused anyway spends no code; the
    // instance check leads so an outsider cannot probe for the factor.
    this.assertCanUpdate(target, { ability, actor });

    if (!target.mfaEnabled) {
      throw new ApiError(
        ErrorKeys.AUTH.MFA_NOT_ENABLED,
        'Two-factor authentication is not enabled'
      );
    }

    await this.assertCredentialStepUp(target, { ability, actor, stepUp });

    await this.mfaService.resetByAdmin(target, {
      actor: { id: actor.actorId, email: actor.actorEmail },
      context: actor.context,
      check: (locked) => this.assertCanUpdate(locked, { ability, actor })
    });

    // The sessions were opened with the factor the owner no longer holds, and
    // one of them may be the reason the owner asked for a reset.
    await this.endSessions(id);
    this.eventEmitter.emit(UserUpdatedEvent.name, new UserUpdatedEvent(id));

    return this.usersService.findOne(id, SYSTEM_ABILITY);
  }

  /**
   * No step-up: the same permission deactivates the account without one, and
   * a deactivation ends the sessions too. A self target is refused: it would
   * sign the caller out, and `DELETE /auth/sessions` keeps this device.
   */
  async revokeSessions(
    id: string,
    { ability, actor }: AdminRequest
  ): Promise<void> {
    if (id === actor.actorId) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.SESSION_REVOKE_SELF,
        message: 'End your own sessions from your profile'
      });
    }

    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);

    this.assertCanUpdate(target, { ability, actor });

    // The revocation cannot share the transaction of the row, so the row goes
    // first: a failed revocation is a server error, and the admin retries.
    await this.auditService.log({
      action: AuditAction.SESSION_REVOKE,
      ...actor,
      targetId: id,
      targetType: 'User',
      details: { scope: 'all', source: 'admin' }
    });
    await this.endSessions(id);
  }

  private assertCanUpdate(
    target: User,
    { ability, actor }: AdminRequest
  ): void {
    this.usersService.assertCanWrite(ability, {
      action: 'update',
      target,
      actorId: actor.actorId
    });
  }

  private async endSessions(id: string): Promise<void> {
    await this.eventEmitter.emitAsync(
      UserSessionRevocationRequiredEvent.name,
      new UserSessionRevocationRequiredEvent(id)
    );
  }

  /**
   * A stolen access token must not set a password or move the address of any
   * account, the caller's own included, so the factor is the CALLER's. The
   * instance check runs first: a request refused anyway must not spend a
   * single-use code or the step-up budget of the caller.
   *
   * The provider proof cookie is not accepted here, so an actor with neither a
   * password nor an authenticator is refused and sets one on its profile
   * first.
   */
  private async assertCredentialStepUp(
    target: User,
    { ability, actor, stepUp }: AdminStepUpRequest
  ): Promise<void> {
    this.assertCanUpdate(target, { ability, actor });
    await this.authService.assertStepUp(
      await this.usersService.findOne(actor.actorId, SYSTEM_ABILITY),
      {
        currentPassword: stepUp.currentPassword,
        operation: STEP_UP_OPERATION.USER_CREDENTIAL_CHANGE,
        totpCode: stepUp.code,
        auditContext: actor.context
      }
    );
  }
}
