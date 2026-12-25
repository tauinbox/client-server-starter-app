import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  SerializeOptions
} from '@nestjs/common';
import { packRules } from '@casl/ability/extra';
import { UsersService } from '../services/users.service';
import { MailService } from '../../mail/mail.service';
import { ApiError } from '../../../common/errors/api-error';
import { CreateUserDto } from '../dtos/create-user.dto';
import { UpdateUserDto } from '../dtos/update-user.dto';
import { SearchUsersCursorQueryDto } from '../dtos/search-users-cursor-query.dto';
import { CaslAbilityFactory } from '../../auth/casl/casl-ability.factory';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import { AdminUserResponseDto } from '../dtos/admin-user-response.dto';
import { Authorize } from '../../auth/decorators/authorize.decorator';
import { CurrentAbility } from '../../auth/decorators/current-ability.decorator';
import { RegisterResource } from '../../auth/decorators/register-resource.decorator';
import { SYSTEM_ABILITY } from '../../auth/casl/app-ability';
import type { AppAbility } from '../../auth/casl/app-ability';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserDeletedEvent } from '../events/user-deleted.event';
import { AuditService } from '../../audit/audit.service';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import {
  extractAuditActor,
  extractAuditContext
} from '../../../common/utils/audit-context.util';
import { AccountSecurityChangedEvent } from '../../auth/events/account-security-changed.event';
import { JwtAuthRequest } from '../../auth/types/auth.request';
import { UserSessionRevocationRequiredEvent } from '../events/user-session-revocation-required.event';
import { UserCreatedEvent } from '../events/user-created.event';
import { UserUpdatedEvent } from '../events/user-updated.event';
import { UserRestoredEvent } from '../events/user-restored.event';
import { User } from '../entities/user.entity';
import { AuthService } from '../../auth/services/auth.service';
import { CHALLENGE_THROTTLE } from '../../auth/constants/throttle.constants';
import { CountFailuresOnlyWhenBody } from '../../core/failure-counter.decorator';
import { StepUpRoute } from '../../auth/decorators/step-up-route.decorator';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { changedFields } from '@app/shared/utils/changed-fields';
import { Throttle } from '@nestjs/throttler';
import { MfaService } from '../../auth/services/mfa.service';
import { StepUpFactorsDto } from '../../auth/dtos/step-up-factors.dto';
import { maskEmail } from '@app/shared/utils/email';

@ApiTags('Users API')
@Controller({
  path: 'users',
  version: '1'
})
@RegisterResource({
  name: 'users',
  subject: 'User',
  displayName: 'Users',
  description: 'User accounts management',
  actions: ['create', 'read', 'update', 'delete', 'search'],
  conditionalActions: ['create', 'read', 'update', 'delete', 'search']
})
@SerializeOptions({ groups: ['privileged'] })
export class UsersController {
  private readonly logger = new Logger(UsersController.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly mailService: MailService,
    private readonly eventEmitter: EventEmitter2,
    private readonly auditService: AuditService,
    private readonly caslAbilityFactory: CaslAbilityFactory,
    private readonly authService: AuthService,
    private readonly mfaService: MfaService
  ) {}

  @Post()
  @Authorize(['create', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Create a new user (admin only)',
    description: 'Create a user'
  })
  @ApiBody({ type: CreateUserDto })
  @ApiCreatedResponse({
    description: 'The user has been successfully created.',
    type: AdminUserResponseDto
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'User with this email already exists'
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async create(
    @Body() createUserDto: CreateUserDto,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    const createdUser = await this.usersService.create(createUserDto, {
      ability,
      actorId: req.user.userId,
      audit: (user) => [
        {
          action: AuditAction.USER_CREATE,
          ...extractAuditActor(req),
          targetId: user.id,
          targetType: 'User'
        }
      ]
    });

    this.eventEmitter.emit(
      UserCreatedEvent.name,
      new UserCreatedEvent(createdUser.id)
    );

    return createdUser;
  }

  @Get('cursor')
  @Authorize(['search', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get cursor-paginated list of users (admin only)',
    description:
      'List the users with cursor (keyset) pagination. `includeDeleted=true` adds the soft-deleted rows'
  })
  @ApiOkResponse({
    description: 'Cursor-paginated list of users'
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  findAllCursor(
    @Query() query: SearchUsersCursorQueryDto,
    @CurrentAbility() ability: AppAbility
  ) {
    return this.usersService.findCursorPaginated(query, ability);
  }

  @Get('search/cursor')
  @Authorize(['search', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Search users with cursor pagination (admin only)',
    description:
      'Search the users with cursor pagination. The filters are `q` (a substring across the id, email and name), `email`, `name`, `role` (an exact role name), `ids` (a comma-separated list of at most 100 user ids), `isActive`, `isEmailVerified`, `mfaEnabled`, `hasPassword` and `isLocked` (`lockedUntil` later than now). `includeDeleted=true` adds the soft-deleted rows. A string filter has a cap of 255 characters. The boolean filters accept `true` or `false` only, and each other value is a 400'
  })
  @ApiOkResponse({
    description: 'Cursor-paginated list of filtered users'
  })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  searchUsersCursor(
    @Query() query: SearchUsersCursorQueryDto,
    @CurrentAbility() ability: AppAbility
  ) {
    return this.usersService.findCursorPaginated(query, ability);
  }

  @Get(':id')
  @Authorize(['read', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get a user by ID (admin only)',
    description: 'Get a user by ID'
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({
    description: 'The user has been found',
    type: AdminUserResponseDto
  })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    return this.usersService.findOne(id, ability, req.user.userId);
  }

  @Get(':id/permissions')
  @Authorize(['read', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Get effective permissions for a user: roles, resolved DB permissions and compiled CASL rules (admin only)',
    description:
      'Get the effective permissions of a user: the roles, the resolved permissions and the packed CASL rules'
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({ description: 'Effective permissions for the user' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async getPermissions(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() callerAbility: AppAbility
  ) {
    const user = await this.usersService.findOne(
      id,
      callerAbility,
      req.user.userId
    );
    const { ability, permissions } =
      await this.caslAbilityFactory.resolveForUser(id);

    return {
      roles: user.roles,
      permissions,
      rules: packRules(ability.rules)
    };
  }

  // A credential edit verifies a secret of the caller, so a refused attempt
  // costs the budget a refused sign-in costs. Only the long window is taken:
  // the per-minute limit of the challenge routes applies to every request,
  // and a name or status edit presents no secret.
  @Throttle({ 'login-long-window': CHALLENGE_THROTTLE['login-long-window'] })
  @CountFailuresOnlyWhenBody('currentPassword', 'code')
  @Patch(':id')
  @Authorize(['update', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Update a user (admin only)',
    description:
      "Update a user: the email, the name, the password, `isActive` to deactivate or reactivate, and `unlockAccount`. `isActive` and `unlockAccount` on the caller's own record answer 403 `errors.users.moderationSelf`, before the step-up. `password` and a changed `email` on the caller's own record answer 403 `errors.users.credentialSelf`, before the step-up; the profile flows change them. A password change, a real email move and a deactivation each revoke each session of the target. A real email move also writes a second audit row, `USER_EMAIL_CHANGE_COMPLETE` with `details: { oldEmail, newEmail, source: 'admin' }`, because the `USER_UPDATE` row records field names only. The server mails the previous address that the account moved, with the new address masked, because this path recovers an account whose old address an attacker can hold. A password change also clears `passwordResetToken`, `passwordResetExpiresAt` and the `pendingEmail` trio on the target, and a real email move or a deactivation clears the same five fields. A password change or an email change also removes every linked sign-in provider of the target, with one `OAUTH_UNLINK` audit row each (`source: 'admin'`). A password change or a change to a different email of another account needs a step-up of the CALLER in the same body: `currentPassword`, or `code` from the authenticator of the caller, and an email change mails the old address with the new one masked"
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiBody({ type: UpdateUserDto })
  @ApiOkResponse({
    description: 'The user has been successfully updated',
    type: AdminUserResponseDto
  })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateUserDto: UpdateUserDto,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    const { currentPassword, code, ...changes } = updateUserDto;

    // The ownership grant of the seeded `user` role reaches this route, and a
    // bare access token must not lock its owner out or lift a login lock.
    // Before the step-up, so a refused request spends no factor.
    if (
      id === req.user.userId &&
      (changes.isActive !== undefined || changes.unlockAccount !== undefined)
    ) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.MODERATION_SELF,
        message:
          'You cannot deactivate or unlock your own account. Ask another administrator.'
      });
    }

    // The service rewrites the address only when it actually differs, so the
    // pre-image is the only way to tell a real change from a form resubmit -
    // and revoking on a resubmit would log the target out for nothing.
    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);
    let previousEmail: string | undefined;

    if (changes.email !== undefined || changes.password !== undefined) {
      if (changes.email !== undefined) {
        previousEmail = target.email;
      }

      // The profile flows own these for the caller: the address change waits
      // for a link from the new mailbox and alerts the old one, and neither
      // happens here. Compared with the stored address because the editor
      // resubmits it on every save.
      if (
        id === req.user.userId &&
        (changes.password !== undefined || changes.email !== target.email)
      ) {
        this.usersService.refuseOwnRecord(ability, {
          actorId: id,
          key: ErrorKeys.USERS.CREDENTIAL_SELF,
          message: 'Change your own email and password on your profile page'
        });
      }

      if (changes.password !== undefined || changes.email !== target.email) {
        await this.assertCredentialStepUp(req, ability, {
          target,
          currentPassword,
          code
        });
      }
    }

    const { password, unlockAccount, ...fields } = changes;
    const changed = changedFields(target, fields);

    if (
      unlockAccount &&
      (target.failedLoginAttempts !== 0 || target.lockedUntil !== null)
    ) {
      changed.push('unlockAccount');
    }

    const rowFields = {
      ...extractAuditActor(req),
      targetId: id,
      targetType: 'User'
    };
    const updatedUser = await this.usersService.update(id, changes, {
      ability,
      actorId: req.user.userId,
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
        // The USER_UPDATE row carries field names only, on purpose, so the
        // address the account moved to would otherwise be unrecoverable. This
        // is the administrator counterpart of the self-service confirm row,
        // and `source` is what separates the two.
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
          ip: req.ip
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

    if (previousEmail !== undefined && emailChanged) {
      // Masked: the case this route exists for is an old mailbox that an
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

    // An admin email change exists to recover an account whose address is
    // attacker-controlled; leaving the holder's issued tokens alive would
    // defeat it. Mirrors the self-service confirm path, which revokes too.
    // Deactivation too: a surviving refresh row mints tokens on re-activation.
    if (changes.password || emailChanged || changes.isActive === false) {
      await this.eventEmitter.emitAsync(
        UserSessionRevocationRequiredEvent.name,
        new UserSessionRevocationRequiredEvent(id)
      );
    }

    // After the revocation: a link callback that starts later is refused by
    // the new revocation time, and one already running holds the user row,
    // so its row is committed before this delete runs.
    if (changes.password || emailChanged) {
      await this.authService.removeLinkedProviders(updatedUser, {
        source: 'admin',
        actor: { actorId: rowFields.actorId, actorEmail: rowFields.actorEmail },
        auditContext: rowFields.context
      });
    }

    this.eventEmitter.emit(
      UserUpdatedEvent.name,
      new UserUpdatedEvent(id, target)
    );

    return updatedUser;
  }

  // For an owner who lost the authenticator and every recovery code. A self
  // target is refused: `POST /auth/mfa/disable` demands the owner's factor.
  @StepUpRoute(StepUpFactorsDto, {
    'login-long-window': CHALLENGE_THROTTLE['login-long-window']
  })
  @Post(':id/mfa/reset')
  @HttpCode(HttpStatus.OK)
  @Authorize(['update', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reset the two-factor enrolment of another user (admin only)',
    description:
      "Reset the two-factor enrolment of another user who lost the authenticator and the recovery codes. Needs a step-up of the CALLER (`currentPassword` or `code`). Refused for the caller's own account and for an account with no factor. Ends every session of the target, audits `MFA_RESET_BY_ADMIN` and mails the owner"
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({
    description: 'Two-factor has been reset and every session ended',
    type: AdminUserResponseDto
  })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async resetMfa(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: StepUpFactorsDto,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    if (id === req.user.userId) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.MFA_RESET_SELF,
        message: 'Turn off your own two-factor authentication from your profile'
      });
    }

    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);

    // Before the step-up, so a request refused anyway spends no code; the
    // instance check leads so an outsider cannot probe for the factor.
    this.usersService.assertCanWrite(ability, {
      action: 'update',
      target,
      actorId: req.user.userId
    });

    if (!target.mfaEnabled) {
      throw new ApiError(
        ErrorKeys.AUTH.MFA_NOT_ENABLED,
        'Two-factor authentication is not enabled'
      );
    }

    await this.assertCredentialStepUp(req, ability, {
      target,
      currentPassword: dto.currentPassword,
      code: dto.code
    });

    await this.mfaService.resetByAdmin(target, {
      actor: { id: req.user.userId, email: req.user.email },
      context: extractAuditContext(req),
      check: (locked) =>
        this.usersService.assertCanWrite(ability, {
          action: 'update',
          target: locked,
          actorId: req.user.userId
        })
    });

    // The sessions were opened with the factor the owner no longer holds, and
    // one of them may be the reason the owner asked for a reset.
    await this.eventEmitter.emitAsync(
      UserSessionRevocationRequiredEvent.name,
      new UserSessionRevocationRequiredEvent(id)
    );
    this.eventEmitter.emit(UserUpdatedEvent.name, new UserUpdatedEvent(id));

    return this.usersService.findOne(id, SYSTEM_ABILITY);
  }

  // No step-up: the same permission deactivates the account without one, and
  // a deactivation ends the sessions too. A self target is refused: it would
  // sign the caller out, and `DELETE /auth/sessions` keeps this device.
  @Post(':id/sessions/revoke')
  @HttpCode(HttpStatus.OK)
  @Authorize(['update', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'End every session of another user (admin only)',
    description:
      "End every session of another user on every device. No step-up and no body. Refused for the caller's own account, who uses `DELETE /auth/sessions`. Audits `SESSION_REVOKE` with `details: { scope: 'all', source: 'admin' }`"
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({ description: 'Every session of the user has ended' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async revokeSessions(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ): Promise<{ message: string }> {
    if (id === req.user.userId) {
      this.usersService.refuseOwnRecord(ability, {
        actorId: id,
        key: ErrorKeys.USERS.SESSION_REVOKE_SELF,
        message: 'End your own sessions from your profile'
      });
    }

    const target = await this.usersService.findOne(id, SYSTEM_ABILITY);

    this.usersService.assertCanWrite(ability, {
      action: 'update',
      target,
      actorId: req.user.userId
    });

    // The row goes first: the revocation runs in the auth module and cannot
    // share its transaction. A revocation never happens without its row; a
    // row whose revocation failed gets a server error and the admin retries.
    await this.auditService.log({
      action: AuditAction.SESSION_REVOKE,
      ...extractAuditActor(req),
      targetId: id,
      targetType: 'User',
      details: { scope: 'all', source: 'admin' }
    });
    await this.eventEmitter.emitAsync(
      UserSessionRevocationRequiredEvent.name,
      new UserSessionRevocationRequiredEvent(id)
    );

    return { message: 'Every session of the user has ended' };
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
    req: JwtAuthRequest,
    ability: AppAbility,
    {
      target,
      currentPassword,
      code
    }: { target: User; currentPassword?: string; code?: string }
  ): Promise<void> {
    this.usersService.assertCanWrite(ability, {
      action: 'update',
      target,
      actorId: req.user.userId
    });
    await this.authService.assertStepUp(
      await this.usersService.findOne(req.user.userId, SYSTEM_ABILITY),
      {
        currentPassword,
        operation: STEP_UP_OPERATION.USER_CREDENTIAL_CHANGE,
        totpCode: code,
        auditContext: extractAuditContext(req)
      }
    );
  }

  @Delete(':id')
  @Authorize(['delete', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Soft-delete a user (admin only)',
    description:
      'Soft-delete a user. It sets `deleted_at` and revokes each active session'
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({ description: 'The user has been successfully deleted' })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    await this.usersService.remove(id, {
      ability,
      actorId: req.user.userId,
      audit: (user) => [
        {
          action: AuditAction.USER_DELETE,
          ...extractAuditActor(req),
          targetId: id,
          targetType: 'User',
          details: { targetEmail: user.email }
        }
      ]
    });
    this.eventEmitter.emit(UserDeletedEvent.name, new UserDeletedEvent(id));
    await this.eventEmitter.emitAsync(
      UserSessionRevocationRequiredEvent.name,
      new UserSessionRevocationRequiredEvent(id)
    );

    return {};
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @Authorize(['delete', 'User'])
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Restore a soft-deleted user (admin only)',
    description:
      'Restore a soft-deleted user. Clears `deleted_at` and does not change `isActive`'
  })
  @ApiParam({ name: 'id', description: 'The user ID' })
  @ApiOkResponse({
    description: 'The user has been successfully restored',
    type: AdminUserResponseDto
  })
  @ApiNotFoundResponse({ description: 'User not found' })
  @ApiUnauthorizedResponse({ description: 'Unauthorized' })
  @ApiForbiddenResponse({ description: 'Forbidden - insufficient permissions' })
  async restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Request() req: JwtAuthRequest,
    @CurrentAbility() ability: AppAbility
  ) {
    const restoredUser = await this.usersService.restore(id, {
      ability,
      actorId: req.user.userId,
      audit: (user) => [
        {
          action: AuditAction.USER_RESTORE,
          ...extractAuditActor(req),
          targetId: id,
          targetType: 'User',
          details: { targetEmail: user.email }
        }
      ]
    });

    this.eventEmitter.emit(UserRestoredEvent.name, new UserRestoredEvent(id));

    return restoredUser;
  }
}
