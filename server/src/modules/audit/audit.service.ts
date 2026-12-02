import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { AuditAction } from '@app/shared/enums/audit-action.enum';
import { capAuditField } from '@app/shared/utils/audit-field';
import { MetricsService } from '../core/metrics/metrics.service';
import { AuditLog } from './entities/audit-log.entity';
import type { SettingsWriteOutcome } from './entities/audit-log.entity';

export interface AuditContext {
  ip?: string;
  requestId?: string;
}

export interface AuditLogParams {
  action: AuditAction;
  actorId?: string | null;
  actorEmail?: string | null;
  targetId?: string | null;
  targetType?: string | null;
  details?: Record<string, unknown> | null;
  context?: AuditContext;
}

function auditFields(params: AuditLogParams) {
  return {
    action: params.action,
    actorId: params.actorId ?? null,
    actorEmail: capAuditField(params.actorEmail),
    targetId: capAuditField(params.targetId),
    targetType: capAuditField(params.targetType),
    details: params.details ?? null,
    ipAddress: capAuditField(params.context?.ip),
    requestId: capAuditField(params.context?.requestId)
  };
}

/** Below the stop grace of Docker (10 s), so the shutdown ends before the kill. */
export const SHUTDOWN_WRITE_TIMEOUT_MS = 5000;

@Injectable()
export class AuditService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(AuditService.name);
  private readonly openWrites = new Set<Promise<void>>();

  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogRepository: Repository<AuditLog>,
    private readonly metricsService: MetricsService
  ) {}

  /** With a manager, the row is written in the transaction of that manager. */
  async log(params: AuditLogParams, manager?: EntityManager): Promise<void> {
    const repository =
      manager?.getRepository(AuditLog) ?? this.auditLogRepository;

    await repository.save(repository.create(auditFields(params)));
  }

  /**
   * Commits the row of a settings write before the write starts, so no
   * settings change exists without its row. Returns the id that the write
   * puts into its change log entries.
   */
  async openSettingsWrite(params: AuditLogParams): Promise<string> {
    const { id } = await this.auditLogRepository.save(
      this.auditLogRepository.create({
        ...auditFields(params),
        settingsOutcome: 'pending'
      })
    );

    return id;
  }

  /**
   * Records the outcome of a settings write. A failure is logged, not thrown:
   * the write has already committed or failed, and the row stays `pending`
   * until `SettingsWriteSettleService` reads the outcome from the change log.
   */
  async closeSettingsWrite(
    id: string,
    {
      outcome,
      params
    }: {
      outcome: Exclude<SettingsWriteOutcome, 'pending'>;
      params: AuditLogParams;
    }
  ): Promise<void> {
    const { details, ...fields } = auditFields(params);

    try {
      // `details` goes as a parameter: the typed `set` cannot take a jsonb
      // value of an open record type.
      await this.auditLogRepository
        .createQueryBuilder()
        .update(AuditLog)
        .set({ ...fields, settingsOutcome: outcome, details: () => ':details' })
        .setParameter('details', details && JSON.stringify(details))
        .where('id = :id', { id })
        .execute();
    } catch (err) {
      this.metricsService.recordAuditWriteFailure(params.action);
      this.logger.error('Failed to close a settings audit row', err);
    }
  }

  /**
   * Deletes the row of a settings write that was refused, because the refusal
   * changed nothing. A failure is logged, not thrown; the row then stays
   * `pending` until the settle job marks it `not_applied`.
   */
  async discardSettingsWrite(id: string): Promise<void> {
    try {
      await this.auditLogRepository.delete({
        id,
        settingsOutcome: 'pending'
      });
    } catch (err) {
      this.logger.error('Failed to discard a settings audit row', err);
    }
  }

  /**
   * The row is lost on a fault, and the loss is counted. A shutdown waits for
   * the write (`beforeApplicationShutdown`).
   */
  logFireAndForget(params: AuditLogParams): void {
    const write = this.log(params).catch((err: unknown) => {
      this.metricsService.recordAuditWriteFailure(params.action);
      this.logger.error('Failed to write audit log', err);
    });

    this.openWrites.add(write);
    void write.finally(() => this.openWrites.delete(write));
  }

  /**
   * Nest runs this hook before `onApplicationShutdown`, where TypeORM destroys
   * the data source, so the open writes can still finish. The wait has a
   * limit: with a database that is down, each write waits for a pool
   * connection.
   */
  async beforeApplicationShutdown(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<true>((resolve) => {
      timer = setTimeout(() => resolve(true), SHUTDOWN_WRITE_TIMEOUT_MS);
    });
    const finished = (async (): Promise<false> => {
      while (this.openWrites.size > 0) {
        await Promise.allSettled(this.openWrites);
      }

      return false;
    })();

    const timedOut = await Promise.race([finished, expired]);

    clearTimeout(timer);

    if (timedOut) {
      this.logger.error(
        `${this.openWrites.size} audit rows were not written before the shutdown`
      );
    }
  }
}
