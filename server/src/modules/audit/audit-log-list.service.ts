import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AUDIT_LOG_LIST_QUERY } from '@app/shared/constants';
import type { CursorPaginatedResponseDto } from '../../common/dtos';
import {
  applyList,
  type ListColumns
} from '../../common/utils/apply-list-query.util';
import { AuditLog } from './entities/audit-log.entity';
import type { AuditLogCursorQueryDto } from './dtos/audit-log-cursor-query.dto';

const AUDIT_LOG_LIST_COLUMNS: ListColumns<typeof AUDIT_LOG_LIST_QUERY> = {
  search: {
    actorEmail: 'log.actorEmail',
    targetId: 'log.targetId',
    ipAddress: 'log.ipAddress',
    requestId: 'log.requestId'
  },
  filters: { action: 'log.action' },
  sort: { createdAt: 'log.createdAt' },
  id: 'log.id'
};

/** The audit rows of this pool, newest first unless the query asks otherwise. */
@Injectable()
export class AuditLogListService {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogs: Repository<AuditLog>
  ) {}

  list(
    query: AuditLogCursorQueryDto
  ): Promise<CursorPaginatedResponseDto<AuditLog>> {
    return applyList(
      this.auditLogs.createQueryBuilder('log'),
      { spec: AUDIT_LOG_LIST_QUERY, columns: AUDIT_LOG_LIST_COLUMNS },
      query
    );
  }
}
