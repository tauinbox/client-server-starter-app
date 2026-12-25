import { Controller, Get } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorFunction,
  TypeOrmHealthIndicator
} from '@nestjs/terminus';
import {
  ApiOperation,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import { SmtpHealthIndicator } from './smtp.health';
import { RedisHealthIndicator } from './redis.health';
import { MailService } from '../../mail/mail.service';
import { Public } from '../../auth/decorators/public.decorator';

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    private readonly smtp: SmtpHealthIndicator,
    private readonly redis: RedisHealthIndicator,
    // eslint-disable-next-line no-restricted-syntax -- reads the state of the mail transport and sends nothing
    private readonly mailService: MailService,
    private readonly config: ConfigService,
    @InjectDataSource(SETTINGS_DATA_SOURCE)
    private readonly settingsDataSource: DataSource
  ) {}

  @Get('live')
  @ApiOperation({ summary: 'Liveness: the process runs' })
  @ApiOkResponse({ description: 'Process is running' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness: the service can accept traffic' })
  @ApiOkResponse({ description: 'Service is ready' })
  @ApiServiceUnavailableResponse({ description: 'Service is not ready' })
  ready() {
    // Each data source has its own pool, so one can fail while the other works.
    const checks: HealthIndicatorFunction[] = [
      () => this.db.pingCheck('database'),
      () =>
        this.db.pingCheck('settingsDatabase', {
          connection: this.settingsDataSource
        })
    ];

    // A production node does not start without REDIS_URL (main.ts), so only
    // a run with no Redis at all skips the probe.
    if (this.config.get<string>('REDIS_URL')) {
      checks.push(() => this.redis.isHealthy('redis'));
    }

    if (this.mailService.isSmtpConfigured()) {
      checks.push(() => this.smtp.isHealthy('smtp'));
    }

    return this.health.check(checks);
  }
}
