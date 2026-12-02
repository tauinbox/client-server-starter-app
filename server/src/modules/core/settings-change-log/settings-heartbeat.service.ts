import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import {
  POOL_LOCK_KEYS,
  runOncePerPool
} from '../../../common/utils/pool-lock.util';
import { RegionService } from '../region/region.service';
import { ShutdownWaitService } from '../shutdown-wait.service';

export const SETTINGS_HEARTBEAT_INTERVAL_MS = 10_000;
/** The name of the heartbeat in the `SchedulerRegistry`. */
export const SETTINGS_HEARTBEAT_INTERVAL_NAME = 'settings-heartbeat';

/**
 * Writes the heartbeat of the settings primary, on the home pool only. A
 * replica whose replication stopped, for any reason, stops receiving it; the
 * statistics of a subscription show no value for a failed one.
 */
@Injectable()
export class SettingsHeartbeatService {
  readonly #logger = new Logger(SettingsHeartbeatService.name);

  constructor(
    private readonly dataSource: DataSource,
    @InjectDataSource(SETTINGS_DATA_SOURCE)
    private readonly settingsDataSource: DataSource,
    private readonly region: RegionService,
    private readonly shutdownWait: ShutdownWaitService
  ) {}

  @Interval(SETTINGS_HEARTBEAT_INTERVAL_NAME, SETTINGS_HEARTBEAT_INTERVAL_MS)
  beat(): Promise<void> {
    return this.shutdownWait.run(async () => {
      if (!this.region.writesSettings) return;

      try {
        await runOncePerPool(
          this.dataSource,
          POOL_LOCK_KEYS.settingsHeartbeat,
          async () => {
            await this.settingsDataSource.query(
              'UPDATE "settings"."settings_change_epoch" SET "heartbeat_at" = now() WHERE "id" = 1'
            );
          }
        );
      } catch (error) {
        this.#logger.error('Settings heartbeat failed', error);
      }
    });
  }
}
