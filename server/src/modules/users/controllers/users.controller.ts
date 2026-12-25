import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
import { UserAdminService } from '../services/user-admin.service';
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
import type { AppAbility } from '../../auth/casl/app-ability';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { UserDeletedEvent } from '../events/user-deleted.event';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { extractAuditActor } from '../../../common/utils/audit-context.util';
import { JwtAuthRequest } from '../../auth/types/auth.request';
import { UserSessionRevocationRequiredEvent } from '../events/user-session-revocation-required.event';
import { UserCreatedEvent } from '../events/user-created.event';
import { UserRestoredEvent } from '../events/user-restored.event';
import { CHALLENGE_THROTTLE } from '../../auth/constants/throttle.constants';
import { CountFailuresOnlyWhenBody } from '../../core/failure-counter.decorator';
import { StepUpRoute } from '../../auth/decorators/step-up-route.decorator';
import { Throttle } from '@nestjs/throttler';
import { StepUpFactorsDto } from '../../auth/dtos/step-up-factors.dto';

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
  constructor(
    private readonly usersService: UsersService,
    private readonly userAdmin: UserAdminService,
    private readonly eventEmitter: EventEmitter2,
    private readonly caslAbilityFactory: CaslAbilityFactory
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

    return this.userAdmin.update(id, changes, {
      ability,
      actor: extractAuditActor(req),
      stepUp: { currentPassword, code }
    });
  }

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
    return this.userAdmin.resetMfa(id, {
      ability,
      actor: extractAuditActor(req),
      stepUp: dto
    });
  }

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
    await this.userAdmin.revokeSessions(id, {
      ability,
      actor: extractAuditActor(req)
    });

    return { message: 'Every session of the user has ended' };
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
