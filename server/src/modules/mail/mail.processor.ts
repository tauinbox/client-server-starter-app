import { InjectQueue, OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { MailService } from './mail.service';
import {
  MAIL_JOB_FORMAT,
  MAIL_QUEUE,
  MailJobData
} from './mail-queue.constants';
import {
  MAIL_QUEUE_REF,
  type MailQueueRef
} from '../core/metrics/metrics.module';
import { MetricsService } from '../core/metrics/metrics.service';
import { maskEmail } from '../../common/utils/mask-email';
import { LoggedWorkerHost } from '../../common/utils/logged-worker-host';

/**
 * Delivers queued emails. Errors propagate so BullMQ applies the configured
 * retry/backoff; only registered when REDIS_URL is set (see MailModule), which
 * makes it the right place to wire the queue-depth gauge — the gauge stays a
 * no-op whenever no queue exists.
 */
@Processor(MAIL_QUEUE)
export class MailProcessor extends LoggedWorkerHost {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(
    private readonly mailService: MailService,
    @InjectQueue(MAIL_QUEUE) private readonly queue: Queue<MailJobData>,
    @Inject(MAIL_QUEUE_REF) private readonly mailQueueRef: MailQueueRef,
    private readonly metrics: MetricsService
  ) {
    super();
    // No `completed`: the jobs set removeOnComplete, so that count is always
    // 0. `failed` holds the last jobs that failed every attempt
    // (removeOnFail); a retry waits in `delayed`.
    this.mailQueueRef.getJobCounts = () =>
      this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
  }

  async process(job: Job<MailJobData>, token?: string): Promise<void> {
    await this.deferNewerFormat(job, token, MAIL_JOB_FORMAT);
    await this.mailService.deliver(job.data);
  }

  @OnWorkerEvent('completed')
  onCompleted(): void {
    this.metrics.recordMailJob('completed');
  }

  // BullMQ emits `failed` for each failed attempt, also for one that it will
  // retry, so only the last attempt is a mail that was not delivered.
  @OnWorkerEvent('failed')
  onFailed(job: Job<MailJobData>, err: Error): void {
    this.metrics.recordMailJob(
      job.attemptsMade < (job.opts.attempts ?? 1) ? 'retried' : 'failed'
    );
    this.logger.error(
      `Mail job ${job.id} to ${maskEmail(job.data.to)} failed (attempt ${job.attemptsMade})`,
      err
    );
  }
}
