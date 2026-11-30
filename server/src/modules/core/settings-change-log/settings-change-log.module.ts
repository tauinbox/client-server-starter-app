import { Module } from '@nestjs/common';
import { SettingsChangeLogService } from './settings-change-log.service';
import { SettingsHeartbeatService } from './settings-heartbeat.service';
import { RegionModule } from '../region/region.module';

/**
 * The apply of the settings change log. Each module that writes settings
 * imports it and calls `applyPending` after the commit; Nest keeps one
 * instance of the module, so one poll and one heartbeat run in each process.
 */
@Module({
  imports: [RegionModule],
  providers: [SettingsChangeLogService, SettingsHeartbeatService],
  exports: [SettingsChangeLogService]
})
export class SettingsChangeLogModule {}
