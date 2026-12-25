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
import { OwnSessionsService } from '../services/own-sessions.service';
import { RefreshTokenService } from '../services/refresh-token.service';
import { JwtAuthRequest } from '../types/auth.request';
import { StepUpFactorsDto } from '../dtos/step-up-factors.dto';
import { ActiveSessionResponseDto } from '../dtos/active-session-response.dto';
import { extractAuditActor } from '../../../common/utils/audit-context.util';
import { AuthCookies } from '../utils/auth-cookies';
import { StepUpRoute } from '../decorators/step-up-route.decorator';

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
    private readonly ownSessions: OwnSessionsService,
    private readonly refreshTokenService: RefreshTokenService,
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
    await this.ownSessions.revokeOne(sessionId, this.endOptions(req, dto));
    this.cookies.clearReauthProof(res);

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
    const count = await this.ownSessions.revokeOthers(
      this.endOptions(req, dto)
    );

    this.cookies.clearReauthProof(res);

    return { message: 'Other sessions have ended', count };
  }

  private endOptions(req: JwtAuthRequest, dto: StepUpFactorsDto) {
    return {
      actor: extractAuditActor(req),
      currentSessionId: req.user.sessionId,
      stepUp: { ...dto, reauthProof: this.cookies.readReauthProof(req) }
    };
  }
}
