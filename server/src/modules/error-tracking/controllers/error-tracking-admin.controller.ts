import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import { Authorize } from '../../auth/decorators/authorize.decorator';
import { RegisterResource } from '../../auth/decorators/register-resource.decorator';
import { JwtAuthRequest } from '../../auth/types/auth.request';
import { extractAuditActor } from '../../../common/utils/audit-context.util';
import { ErrorTrackingAdminService } from '../error-tracking-admin.service';
import {
  ErrorEventCursorQueryDto,
  ErrorIssueCursorQueryDto
} from '../dtos/error-tracking-cursor-query.dto';
import {
  ErrorEventNeighborsResponseDto,
  ErrorEventResponseDto,
  ErrorIssueResponseDto,
  ErrorIssueSummaryResponseDto
} from '../dtos/error-tracking-response.dto';
import { UpdateErrorIssueDto } from '../dtos/update-error-issue.dto';

@ApiTags('Error Tracking Admin API')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Unauthorized' })
@ApiForbiddenResponse({ description: 'Insufficient permissions' })
@ApiExtraModels(ErrorIssueResponseDto, ErrorEventResponseDto)
@Controller({
  path: 'admin/error-tracking',
  version: '1'
})
@RegisterResource({
  name: 'error-tracking',
  subject: 'ErrorTracking',
  displayName: 'Error tracking',
  description: 'The errors of the client and the server, grouped into issues',
  actions: ['search', 'update'],
  conditionalActions: []
})
export class ErrorTrackingAdminController {
  constructor(private readonly errorTracking: ErrorTrackingAdminService) {}

  @Get('issues')
  @Authorize(['search', 'ErrorTracking'])
  @ApiOperation({
    summary: 'List the error issues (cursor-paginated).',
    description:
      'The issues of the region of the pool, cursor paginated (`ERROR_ISSUE_LIST_QUERY`). Filters: `q` (type, message or culprit), `status`, `level`, `source`, `regressed` (`true`: a new event reopened the resolved issue). `requestId` keeps the issues that hold a stored event of that exact request id, or a browser event with that request in its actions. Sort: `createdAt` (the first event), `lastSeen`, `eventCount`. No role has the grant by default, so only a super role sees it'
  })
  @ApiOkResponse({ description: 'Cursor-paginated list of error issues' })
  listIssues(@Query() query: ErrorIssueCursorQueryDto) {
    return this.errorTracking.listIssues(query);
  }

  @Get('issues/:id')
  @Authorize(['search', 'ErrorTracking'])
  @ApiOperation({
    summary: 'Get one error issue.',
    description:
      'One issue of the pool. An id of another pool answers 404 `errors.errorTracking.issueNotFound`'
  })
  @ApiParam({ name: 'id' })
  @ApiOkResponse({ type: ErrorIssueResponseDto })
  @ApiNotFoundResponse({ description: 'Error issue not found' })
  getIssue(@Param('id', ParseUUIDPipe) id: string) {
    return this.errorTracking.findIssue(id);
  }

  @Get('issues/:id/summary')
  @Authorize(['search', 'ErrorTracking'])
  @ApiOperation({
    summary: 'Get the distribution and the status history of one error issue.',
    description:
      'Counts the newest 200 stored events of the issue: the 5 most frequent releases and browser families, and the distinct signed-in users. `history` holds the newest 20 status changes that the audit log keeps, newest first, with the regressions'
  })
  @ApiParam({ name: 'id' })
  @ApiOkResponse({ type: ErrorIssueSummaryResponseDto })
  @ApiNotFoundResponse({ description: 'Error issue not found' })
  getIssueSummary(@Param('id', ParseUUIDPipe) id: string) {
    return this.errorTracking.summarize(id);
  }

  @Get('issues/:id/events')
  @Authorize(['search', 'ErrorTracking'])
  @ApiOperation({
    summary: 'List the events of one error issue (cursor-paginated).',
    description:
      'The events of the issue, newest first, cursor paginated (`ERROR_EVENT_LIST_QUERY`). Filter: `ids` (a comma-separated list of at most 100 event ids). An event is kept `ERROR_TRACKING_RETENTION_DAYS` days (default 30); the newest 200 events of each issue stay longer'
  })
  @ApiParam({ name: 'id' })
  @ApiOkResponse({ description: 'Cursor-paginated list of error events' })
  @ApiNotFoundResponse({ description: 'Error issue not found' })
  listEvents(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ErrorEventCursorQueryDto
  ) {
    return this.errorTracking.listEvents(id, query);
  }

  @Get('issues/:id/events/:eventId/neighbors')
  @Authorize(['search', 'ErrorTracking'])
  @ApiOperation({
    summary: 'Get the previous and the next event of one event.',
    description:
      'The ids of the stored events beside one event of the issue. `previousId` is the next older one and `nextId` is the next newer one. Each is null at its end of the list. An event that the issue does not hold answers 404 `errors.errorTracking.eventNotFound`'
  })
  @ApiParam({ name: 'id' })
  @ApiParam({ name: 'eventId' })
  @ApiOkResponse({ type: ErrorEventNeighborsResponseDto })
  @ApiNotFoundResponse({ description: 'Error issue or event not found' })
  getEventNeighbors(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('eventId', ParseUUIDPipe) eventId: string
  ) {
    return this.errorTracking.findEventNeighbors(id, eventId);
  }

  @Patch('issues/:id')
  @Authorize(['update', 'ErrorTracking'])
  @ApiOperation({
    summary: 'Resolve, ignore or reopen an error issue.',
    description:
      'Sets the status of the issue (`{ status }`) and writes an `ERROR_ISSUE_STATUS_UPDATE` audit row. A repeat of the current status writes nothing. A new event of a resolved issue sets it to `unresolved` again and writes the same audit row with no actor'
  })
  @ApiParam({ name: 'id' })
  @ApiBody({ type: UpdateErrorIssueDto })
  @ApiOkResponse({ type: ErrorIssueResponseDto })
  @ApiNotFoundResponse({ description: 'Error issue not found' })
  updateIssue(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateErrorIssueDto,
    @Req() req: JwtAuthRequest
  ) {
    return this.errorTracking.setStatus(id, {
      status: dto.status,
      actor: extractAuditActor(req)
    });
  }
}
