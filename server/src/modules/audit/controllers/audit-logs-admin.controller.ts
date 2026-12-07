import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse
} from '@nestjs/swagger';
import { Authorize } from '../../auth/decorators/authorize.decorator';
import { RegisterResource } from '../../auth/decorators/register-resource.decorator';
import { AuditLogListService } from '../audit-log-list.service';
import { AuditLogCursorQueryDto } from '../dtos/audit-log-cursor-query.dto';
import { AuditLogResponseDto } from '../dtos/audit-log-response.dto';

@ApiTags('Audit Log Admin API')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Unauthorized' })
@ApiExtraModels(AuditLogResponseDto)
@Controller({
  path: 'admin/audit-logs',
  version: '1'
})
@RegisterResource({
  name: 'audit',
  subject: 'AuditLog',
  displayName: 'Audit log',
  description: 'The audit log of security and administration events',
  actions: ['search'],
  conditionalActions: []
})
export class AuditLogsAdminController {
  constructor(private readonly auditLogs: AuditLogListService) {}

  @Get()
  @Authorize(['search', 'AuditLog'])
  @ApiOperation({
    summary: 'List audit rows, newest first (cursor-paginated).'
  })
  @ApiOkResponse({ description: 'Cursor-paginated list of audit rows' })
  @ApiForbiddenResponse({ description: 'Insufficient permissions' })
  list(@Query() query: AuditLogCursorQueryDto) {
    return this.auditLogs.list(query);
  }
}
