import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  ERROR_EVENT_LIST_QUERY,
  ERROR_ISSUE_DISTRIBUTION_EVENTS,
  ERROR_ISSUE_HISTORY_LIMIT,
  ERROR_ISSUE_LIST_QUERY,
  ErrorKeys,
  type ErrorIssueStatus
} from '@app/shared/constants';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import type { ErrorIssueStatusDetails } from '@app/shared/types';
import {
  errorIssueDistribution,
  errorIssueStatusChange,
  type CountedErrorEvent
} from '@app/shared/utils/error-issue-summary';
import { ApiError } from '../../common/errors/api-error';
import type { CursorPaginatedResponseDto } from '../../common/dtos';
import {
  applyList,
  type ListColumns
} from '../../common/utils/apply-list-query.util';
import { encodeCursor } from '../../common/utils/cursor.util';
import { withTransaction } from '../../common/utils/with-transaction.util';
import { AuditService, type AuditActor } from '../audit/audit.service';
import { ErrorIssue } from './entities/error-issue.entity';
import { ErrorEvent } from './entities/error-event.entity';
import type {
  ErrorEventCursorQueryDto,
  ErrorIssueCursorQueryDto
} from './dtos/error-tracking-cursor-query.dto';
import type {
  ErrorEventNeighborsResponseDto,
  ErrorIssueSummaryResponseDto
} from './dtos/error-tracking-response.dto';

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

  /** The events beside one event, in the order of the event list. */
  async findEventNeighbors(
    issueId: string,
    eventId: string
  ): Promise<ErrorEventNeighborsResponseDto> {
    await this.findIssue(issueId);

    const event = await this.events.findOne({
      select: { id: true, createdAt: true },
      where: { id: eventId, issueId }
    });

    if (!event) {
      throw new ApiError(
        ErrorKeys.ERROR_TRACKING.EVENT_NOT_FOUND,
        'Error event not found'
      );
    }

    const cursor = encodeCursor({
      sortValue: event.createdAt.toISOString(),
      id: event.id
    });
    const nearest = async (sortOrder: 'asc' | 'desc') => {
      const { data } = await applyList(
        this.events
          .createQueryBuilder('event')
          .select(['event.id', 'event.createdAt'])
          .where('event.issueId = :issueId', { issueId }),
        { spec: ERROR_EVENT_LIST_QUERY, columns: EVENT_LIST_COLUMNS },
        { cursor, limit: 1, sortBy: 'createdAt', sortOrder }
      );

      return data.at(0)?.id ?? null;
    };
    const [previousId, nextId] = await Promise.all([
      nearest('desc'),
      nearest('asc')
    ]);

    return { previousId, nextId };
  }

  /** The distribution of the newest events of an issue, and its status history. */
  async summarize(issueId: string): Promise<ErrorIssueSummaryResponseDto> {
    await this.findIssue(issueId);

    // The headers of a payload name the browser; the stack stays in the database.
    const [events, changes] = await Promise.all([
      this.events
        .createQueryBuilder('event')
        .select('event.release', 'release')
        .addSelect('event.userId', 'userId')
        .addSelect(
          `COALESCE(event.payload ->> 'userAgent', event.payload -> 'headers' ->> 'user-agent')`,
          'userAgent'
        )
        .where('event.issueId = :issueId', { issueId })
        .orderBy('event.createdAt', 'DESC')
        .addOrderBy('event.id', 'DESC')
        .limit(ERROR_ISSUE_DISTRIBUTION_EVENTS)
        .getRawMany<CountedErrorEvent>(),
      this.auditService.newestOfTarget(issueId, {
        action: AuditAction.ERROR_ISSUE_STATUS_UPDATE,
        limit: ERROR_ISSUE_HISTORY_LIMIT
      })
    ]);

    return {
      distribution: errorIssueDistribution(events),
      history: changes.map(errorIssueStatusChange)
    };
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
          details: {
            status,
            previousStatus,
            release: issue.lastRelease,
            regression: false
          } satisfies ErrorIssueStatusDetails,
          context: actor.context
        },
        manager
      );

      return { ...issue, status };
    });
  }
}
