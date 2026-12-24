import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  Sse
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import { EMPTY, Observable } from 'rxjs';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { NotificationsService } from './notifications.service';
import { UserNotificationsService } from './user-notifications.service';
import { UserNotificationCursorQueryDto } from './dtos/user-notification-cursor-query.dto';
import { UserNotificationUnreadCountResponseDto } from './dtos/user-notification-response.dto';
import { JwtAuthRequest } from '../auth/types/auth.request';
import { ShutdownWaitService } from '../core/shutdown-wait.service';

@ApiTags('Notifications API')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Unauthorized' })
@Controller({
  path: 'notifications',
  version: '1'
})
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    private readonly userNotifications: UserNotificationsService,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @Get()
  @ApiOperation({
    summary: "The caller's stored notices, newest first (cursor-paginated).",
    description:
      "The caller's stored notices of billing and of account security changes, newest first (`USER_NOTIFICATION_LIST_QUERY`, cursor paginated)"
  })
  @ApiOkResponse({
    description: "Cursor-paginated list of the caller's notices"
  })
  list(
    @Req() req: JwtAuthRequest,
    @Query() query: UserNotificationCursorQueryDto
  ) {
    return this.userNotifications.list(req.user.userId, query);
  }

  @Get('unread-count')
  @ApiOperation({
    summary: "The number of the caller's unread notices.",
    description: "`{ unread }`, the number of the caller's unread notices"
  })
  @ApiOkResponse({ type: UserNotificationUnreadCountResponseDto })
  unreadCount(@Req() req: JwtAuthRequest) {
    return this.userNotifications.unreadCount(req.user.userId);
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Mark one notice of the caller as read.',
    description:
      'Mark one notice of the caller as read (204); a notice of another user answers 404 `errors.notifications.notFound`'
  })
  @ApiNoContentResponse({ description: 'The notice is read' })
  @ApiNotFoundResponse({ description: 'The caller has no notice with this id' })
  markRead(
    @Req() req: JwtAuthRequest,
    @Param('id', ParseUUIDPipe) id: string
  ): Promise<void> {
    return this.userNotifications.markRead(req.user.userId, id);
  }

  @Get('stream')
  @Sse()
  @ApiOperation({
    summary: 'Subscribe to real-time server-sent events',
    description:
      'The SSE stream. It pushes `session_invalidated`, `permissions_updated`, `user_crud_events`, `user_list_stale`, `feature_flags_updated` and `notification_created`. `user_crud_events` goes only to a client whose `users:search` covers the changed user; `user_list_stale` (a role rename or delete) goes to each client that may search users. One user can hold at most 10 open streams; the next one gets 429'
  })
  stream(
    @Req() req: JwtAuthRequest,
    @Res({ passthrough: true }) res: Response
  ): Observable<MessageEvent> {
    // The client can leave while the guard runs. The listener below misses that
    // close, and Nest skips the handler then only behind an interceptor.
    if (req.socket.destroyed) return EMPTY;

    const connectionId = randomUUID();

    res.on('close', () => {
      this.notificationsService.closeStream(req.user.userId, connectionId);
    });
    // The shutdown waits for the last frame to flush, so the HTTP server then
    // finds an idle socket and closes it at once.
    this.shutdownWait.track(
      new Promise((resolve) => {
        res.on('close', resolve);
      })
    );

    // The heartbeat also keeps nginx/proxy from closing an idle stream.
    return this.notificationsService.openStream(
      req.user.userId,
      req.user.sessionId,
      connectionId
    );
  }
}
