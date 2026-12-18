import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, type EntityManager } from 'typeorm';
import {
  POOL_LOCK_KEYS,
  runOncePerPool
} from '../../common/utils/pool-lock.util';
import { ShutdownWaitService } from '../core/shutdown-wait.service';

/** The newest events of one issue that the cleanup keeps. */
export const EVENTS_KEPT_PER_ISSUE = 200;

const DELETE_EXPIRED_EVENTS = `
  DELETE FROM "error_events" WHERE "created_at" < $1`;

const DELETE_SURPLUS_EVENTS = `
  DELETE FROM "error_events" e
  USING (
    SELECT "id", row_number() OVER (
      PARTITION BY "issue_id" ORDER BY "created_at" DESC, "id" DESC
    ) AS "rank"
    FROM "error_events"
  ) r
  WHERE e."id" = r."id" AND r."rank" > $1`;

/**
 * A resolved or ignored issue stays, so its next event is a regression or
 * stays ignored. The `last_seen` condition keeps an issue that a concurrent
 * flush updated: the delete re-reads that row after the flush commits.
 */
const DELETE_EMPTY_ISSUES = `
  DELETE FROM "error_issues" i
  WHERE i."status" = 'unresolved'
    AND i."last_seen" < $1
    AND NOT EXISTS (
      SELECT 1 FROM "error_events" e WHERE e."issue_id" = i."id"
    )`;

@Injectable()
export class ErrorTrackingCleanupService {
  readonly #logger = new Logger(ErrorTrackingCleanupService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_1AM, { timeZone: 'UTC' })
  handleDailyErrorTrackingCleanup(): Promise<void> {
    return this.shutdownWait.run(async () => {
      try {
        await runOncePerPool(
          this.dataSource,
          POOL_LOCK_KEYS.errorTrackingCleanup,
          (manager) => this.deleteExpired(manager)
        );
      } catch (error) {
        this.#logger.error('Error during error tracking cleanup', error);
      }
    });
  }

  async deleteExpired(manager: EntityManager): Promise<void> {
    const retentionDays = this.configService.getOrThrow<number>(
      'ERROR_TRACKING_RETENTION_DAYS'
    );
    const cutoff = new Date();

    cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays);

    const [, expired] = await manager.query<[unknown, number]>(
      DELETE_EXPIRED_EVENTS,
      [cutoff]
    );
    const [, surplus] = await manager.query<[unknown, number]>(
      DELETE_SURPLUS_EVENTS,
      [EVENTS_KEPT_PER_ISSUE]
    );
    const [, issues] = await manager.query<[unknown, number]>(
      DELETE_EMPTY_ISSUES,
      [cutoff]
    );

    this.#logger.log(
      `Error tracking cleanup: removed ${expired + surplus} events and ${issues} issues older than ${retentionDays} days`
    );
  }
}
