import { Test, TestingModule } from '@nestjs/testing';
import { repositoryToken } from '../../common/testing/repository-token';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { DataSource, FindOperator } from 'typeorm';
import { isolatedConfig } from '../../common/testing/isolated-config';
import { poolLockDataSource } from '../../common/testing/pool-lock.mock';
import { ShutdownWaitService } from '../core/shutdown-wait.service';
import { AuditCleanupService } from './audit-cleanup.service';
import { AuditLog } from './entities/audit-log.entity';

const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

describe('AuditCleanupService', () => {
  let service: AuditCleanupService;
  let mockRepository: { delete: jest.Mock };

  beforeEach(async () => {
    mockRepository = {
      delete: jest.fn().mockResolvedValue({ affected: 5 })
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditCleanupService,
        {
          provide: repositoryToken(AuditLog),
          useValue: mockRepository
        },
        {
          provide: ConfigService,
          useValue: isolatedConfig({ AUDIT_LOG_RETENTION_DAYS: RETENTION_DAYS })
        },
        { provide: DataSource, useValue: poolLockDataSource() },
        ShutdownWaitService
      ]
    }).compile();

    service = module.get<AuditCleanupService>(AuditCleanupService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('runs the daily audit cleanup in UTC', () => {
    // Pinned to UTC so the midnight cleanup is independent of the host TZ.
    const method = Object.getOwnPropertyDescriptor(
      AuditCleanupService.prototype,
      'handleDailyAuditLogCleanup'
    )?.value as object;
    const options = Reflect.getMetadata('SCHEDULE_CRON_OPTIONS', method) as {
      timeZone?: string;
    };

    expect(options.timeZone).toBe('UTC');
  });

  describe('handleDailyAuditLogCleanup', () => {
    it('should delete entries older than the configured retention period', async () => {
      const before = Date.now();

      await service.handleDailyAuditLogCleanup();

      const after = Date.now();
      const [[{ createdAt }]] = mockRepository.delete.mock.calls as [
        { createdAt: FindOperator<Date> }
      ][];
      const cutoff = createdAt.value.getTime();

      expect(createdAt.type).toBe('lessThan');
      // setDate moves the calendar day, so a DST change in the window of the
      // host zone shifts the cutoff by up to one hour.
      expect(cutoff).toBeGreaterThanOrEqual(
        before - RETENTION_DAYS * DAY_MS - 3_600_000
      );
      expect(cutoff).toBeLessThanOrEqual(
        after - RETENTION_DAYS * DAY_MS + 3_600_000
      );
    });

    it('should log the number of removed entries', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();

      await service.handleDailyAuditLogCleanup();

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('5'));
      logSpy.mockRestore();
    });

    it('should log an error if delete fails', async () => {
      mockRepository.delete.mockRejectedValue(new Error('DB down'));
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      await service.handleDailyAuditLogCleanup();

      expect(errorSpy).toHaveBeenCalledWith(
        'Error during audit log cleanup',
        expect.any(Error)
      );
      errorSpy.mockRestore();
    });
  });
});
