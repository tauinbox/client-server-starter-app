import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Request,
  Res
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags
} from '@nestjs/swagger';
import { Response } from 'express';
import { ErrorKeys, STEP_UP_OPERATION } from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { AuthService } from '../services/auth.service';
import { RefreshTokenService } from '../services/refresh-token.service';
import { UsersService } from '../../users/services/users.service';
import { AuditService } from '../../audit/audit.service';
import { JwtAuthRequest } from '../types/auth.request';
import { StepUpFactorsDto } from '../dtos/step-up-factors.dto';
import { ActiveSessionResponseDto } from '../dtos/active-session-response.dto';
import { extractAuditContext } from '../../../common/utils/audit-context.util';
import { AuthCookies } from '../utils/auth-cookies';
import { StepUpRoute } from '../decorators/step-up-route.decorator';
import { SYSTEM_ABILITY } from '../casl/app-ability';
import { ApiError } from '../../../common/errors/api-error';

/**
 * The signed-in devices of the caller. The list is bounded by the plan
 * allowance that prunes sessions at sign-in, so it is returned whole rather
 * than through a cursor.
 *
 * Ending a session demands a step-up, the same one the credential routes
 * demand: a stolen access token alone must not be able to evict the owner.
 */
@ApiTags('Auth API')
@Controller({
  path: 'auth/sessions',
  version: '1'
})
export class SessionsController {
  constructor(
    private readonly authService: AuthService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly userService: UsersService,
    private readonly auditService: AuditService,
    private readonly cookies: AuthCookies
  ) {}

  @Get()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'List the signed-in devices of the current user',
    description:
      'List the signed-in devices of the caller: session id, `current`, the User-Agent sent at sign-in, the IP address of the latest sign-in or refresh with its country code and city (null without a GeoIP database), start time and last refresh'
  })
  @ApiOkResponse({ type: ActiveSessionResponseDto, isArray: true })
  async list(
    @Request() req: JwtAuthRequest
  ): Promise<ActiveSessionResponseDto[]> {
    const rows = await this.refreshTokenService.findLiveSessions(
      req.user.userId
    );

    return rows.map((row) => ({
      id: row.sessionId,
      current: row.sessionId === req.user.sessionId,
      userAgent: row.userAgent,
      ipAddress: row.ipAddress,
      countryCode: row.countryCode,
      city: row.city,
      startedAt: row.sessionStartedAt.toISOString(),
      lastActiveAt: row.createdAt.toISOString()
    }));
  }

  /**
   * The session of the calling device is refused: ending it here would leave
   * the refresh cookie in the browser, and the sign-out route already ends it
   * and clears the cookie.
   */
  @StepUpRoute(StepUpFactorsDto)
  @Delete(':sessionId')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'End one other session of the current user',
    description:
      'End one other device. An unknown id and an id of another account both answer 404; the own session answers 403'
  })
  @ApiParam({ name: 'sessionId', format: 'uuid' })
  @ApiOkResponse({ description: 'The session has ended' })
  @ApiNotFoundResponse({ description: 'No such session for this user' })
  async revokeOne(
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Request() req: JwtAuthRequest,
    @Body() dto: StepUpFactorsDto,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ message: string }> {
    // Ahead of the step-up: the caller already knows its own session id, and a
    // request refused anyway must not spend a single-use provider proof.
    if (sessionId === req.user.sessionId) {
      throw new ApiError(
        ErrorKeys.AUTH.SESSION_IS_CURRENT,
        'Use sign out to end the session of this device'
      );
    }

    await this.assertStepUp(req, dto);

    const ended = await this.refreshTokenService.deleteUserSession(
      req.user.userId,
      sessionId
    );

    if (!ended) {
      throw new ApiError(ErrorKeys.AUTH.SESSION_NOT_FOUND, 'Session not found');
    }

    this.cookies.clearReauthProof(res);
    this.logRevoke(req, 'one', 1);

    return { message: 'Session has ended' };
  }

  @StepUpRoute(StepUpFactorsDto)
  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'End every session of the current user except this one',
    description: 'End every device of the account except the caller'
  })
  @ApiOkResponse({ description: 'Every other session has ended' })
  async revokeOthers(
    @Request() req: JwtAuthRequest,
    @Body() dto: StepUpFactorsDto,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ message: string; count: number }> {
    await this.assertStepUp(req, dto);

    const count = await this.refreshTokenService.deleteOtherSessions(
      req.user.userId,
      req.user.sessionId
    );

    this.cookies.clearReauthProof(res);
    this.logRevoke(req, 'others', count);

    return { message: 'Other sessions have ended', count };
  }

  /**
   * Runs before the session lookup, so a caller without a fresh proof learns
   * nothing about which session ids exist.
   */
  private async assertStepUp(
    req: JwtAuthRequest,
    dto: StepUpFactorsDto
  ): Promise<void> {
    const user = await this.userService.findOne(
      req.user.userId,
      SYSTEM_ABILITY
    );

    await this.authService.assertStepUp(user, {
      currentPassword: dto.currentPassword,
      reauthProof: this.cookies.readReauthProof(req),
      operation: STEP_UP_OPERATION.SESSION_REVOKE,
      totpCode: dto.code,
      auditContext: extractAuditContext(req)
    });
  }

  /** The device label is client data, so it never enters the audit row. */
  private logRevoke(
    req: JwtAuthRequest,
    scope: 'one' | 'others',
    count: number
  ): void {
    this.auditService.logFireAndForget({
      action: AuditAction.SESSION_REVOKE,
      actorId: req.user.userId,
      actorEmail: req.user.email,
      targetId: req.user.userId,
      targetType: 'User',
      details: { scope, count },
      context: extractAuditContext(req)
    });
  }
}
