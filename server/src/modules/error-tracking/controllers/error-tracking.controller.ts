import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiNoContentResponse,
  ApiOperation,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';
import { normalizeUserAgent } from '@app/shared/utils/user-agent';
import { OptionalAuth } from '../../auth/decorators/optional-auth.decorator';
import { ClientErrorBodyGuard } from '../client-error-body.guard';
import { ErrorCaptureService } from '../error-capture.service';
import { ClientErrorReportRequestDto } from '../dtos/client-error-report.dto';

/** The requests of one IP in a minute; a page load sends a few. */
export const CLIENT_ERROR_THROTTLE = { ttl: 60_000, limit: 10 };

type OptionalUserRequest = Request & { user?: { userId?: string } };

@ApiTags('Error Tracking API')
@Controller({
  path: 'error-tracking',
  version: '1'
})
export class ErrorTrackingController {
  constructor(private readonly capture: ErrorCaptureService) {}

  @Post('client')
  @OptionalAuth()
  @ApiBearerAuth()
  @Throttle({ default: CLIENT_ERROR_THROTTLE })
  @UseGuards(ClientErrorBodyGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Report the errors of the browser.',
    description: `Takes at most ${CLIENT_ERROR_LIMITS.reports} reports of uncaught errors, unhandled rejections and failed network calls, and stores each as an event of a \`client\` issue. A caller with no session may report. The user of an event is the user of a valid access token, never a field of the body. The browser of an event comes from the \`User-Agent\` header. The body is at most ${CLIENT_ERROR_LIMITS.bodyBytes} bytes. When the capture buffer is half full, one report in ten is kept. The answer has no body`
  })
  @ApiBody({ type: ClientErrorReportRequestDto })
  @ApiNoContentResponse({ description: 'The reports were accepted' })
  @ApiUnprocessableEntityResponse({ description: 'A report broke a limit' })
  @ApiTooManyRequestsResponse({ description: 'Too many reports from the IP' })
  report(
    @Body() dto: ClientErrorReportRequestDto,
    @Req() req: OptionalUserRequest
  ): Promise<void> {
    return this.capture.captureClient(dto.reports, {
      userId: req.user?.userId ?? null,
      userAgent: normalizeUserAgent(req.headers['user-agent'])
    });
  }
}
