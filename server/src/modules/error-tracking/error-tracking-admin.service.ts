import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  ERROR_EVENT_LIST_QUERY,
  ERROR_ISSUE_LIST_QUERY,
  ErrorKeys,
  type ErrorIssueStatus
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { ApiError } from '../../common/errors/api-error';
import type { CursorPaginatedResponseDto } from '../../common/dtos';
import {
  applyList,
  type ListColumns
} from '../../common/utils/apply-list-query.util';
import { withTransaction } from '../../common/utils/with-transaction.util';
import { AuditService, type AuditActor } from '../audit/audit.service';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import type {
  ErrorEventCursorQueryDto,
  ErrorIssueCursorQueryDto
} from './dtos/error-tracking-cursor-query.dto';

const ISSUE_LIST_COLUMNS: ListColumns<typeof ERROR_ISSUE_LIST_QUERY> = {
  search: {
    type: 'issue.type',
    message: 'issue.message',
    culprit: 'issue.culprit'
  },
  filters: {
    status: 'issue.status',
    level: 'issue.level',
    source: 'issue.source',
    regressed: 'issue.regressedAt'
  },
  sort: {
    createdAt: 'issue.createdAt',
    lastSeen: 'issue.lastSeen',
    eventCount: 'issue.eventCount'
  },
  id: 'issue.id'
};

const EVENT_LIST_COLUMNS: ListColumns<typeof ERROR_EVENT_LIST_QUERY> = {
  search: {},
  filters: { ids: 'event.id' },
  sort: { createdAt: 'event.createdAt' },
  id: 'event.id'
};

function issueNotFound(): ApiError {
  return new ApiError(
    ErrorKeys.ERROR_TRACKING.ISSUE_NOT_FOUND,
    'Error issue not found'
  );
}

/** The admin reads of the error issues of this pool, and the issue status. */
@Injectable()
export class ErrorTrackingAdminService {
  constructor(
    @InjectRepository(ErrorIssue)
    private readonly issues: Repository<ErrorIssue>,
    @InjectRepository(ErrorEvent)
    private readonly events: Repository<ErrorEvent>,
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService
  ) {}

  listIssues(
    query: ErrorIssueCursorQueryDto
  ): Promise<CursorPaginatedResponseDto<ErrorIssue>> {
    const qb = this.issues.createQueryBuilder('issue');

    if (query.requestId) {
      // A browser event names its requests only in the actions of its payload.
      qb.andWhere(
        `EXISTS (SELECT 1 FROM error_events ev WHERE ev.issue_id = issue.id AND (ev.request_id = :requestId
          OR ev.payload @> jsonb_build_object('breadcrumbs', jsonb_build_array(jsonb_build_object('requestId', CAST(:requestId AS text))))))`,
        { requestId: query.requestId }
      );
    }

    return applyList(
      qb,
      { spec: ERROR_ISSUE_LIST_QUERY, columns: ISSUE_LIST_COLUMNS },
      query
    );
  }

  async findIssue(id: string): Promise<ErrorIssue> {
    const issue = await this.issues.findOneBy({ id });

    if (!issue) throw issueNotFound();

    return issue;
  }

  async listEvents(
    issueId: string,
    query: ErrorEventCursorQueryDto
  ): Promise<CursorPaginatedResponseDto<ErrorEvent>> {
    await this.findIssue(issueId);

    return applyList(
      this.events
        .createQueryBuilder('event')
        .where('event.issueId = :issueId', { issueId }),
      { spec: ERROR_EVENT_LIST_QUERY, columns: EVENT_LIST_COLUMNS },
      query
    );
  }

  /** A repeat of the current status changes nothing and writes no audit row. */
  setStatus(
    id: string,
    { status, actor }: { status: ErrorIssueStatus; actor: AuditActor }
  ): Promise<ErrorIssue> {
    return withTransaction(this.dataSource, async (manager) => {
      // The lock orders the change after a flush that reopens the issue, so
      // the audit row records the status that the change replaced.
      const issue = await manager.findOne(ErrorIssue, {
        where: { id },
        lock: { mode: 'pessimistic_write' }
      });

      if (!issue) throw issueNotFound();

      if (issue.status === status) return issue;

      const previousStatus = issue.status;

      await manager.update(ErrorIssue, { id }, { status });
      await this.auditService.log(
        {
          action: AuditAction.ERROR_ISSUE_STATUS_UPDATE,
          actorId: actor.actorId,
          actorEmail: actor.actorEmail,
          targetId: id,
          targetType: 'ErrorIssue',
          details: { status, previousStatus },
          context: actor.context
        },
        manager
      );

      return { ...issue, status };
    });
  }
}
