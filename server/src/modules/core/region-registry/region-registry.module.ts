import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SETTINGS_DATA_SOURCE } from '../../../data-sources';
import { RegionModule } from '../region/region.module';
import { SettingsChangeLogModule } from '../settings-change-log/settings-change-log.module';
import { RegionRegistryEntry } from './entities/region-registry-entry.entity';
import { RegionRegistryService } from './region-registry.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([RegionRegistryEntry], SETTINGS_DATA_SOURCE),
    RegionModule,
    SettingsChangeLogModule
  ],
  providers: [RegionRegistryService],
  exports: [RegionRegistryService]
})
export class RegionRegistryModule {}
