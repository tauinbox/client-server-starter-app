import { Module } from '@nestjs/common';
import { AuthModule } from '../../auth/auth.module';
import { RegionModule } from '../region/region.module';
import { RegionRegistryModule } from './region-registry.module';
import { RegionConfigController } from './controllers/region-config.controller';
import { RegionsAdminController } from './controllers/regions-admin.controller';

/**
 * The HTTP surface of the region registry. It is a module of its own because
 * the admin route needs `AuthModule`, and `AuthModule` imports
 * `RegionRegistryModule` for the country check of a registration. Hosting the
 * controllers here keeps both edges one-way.
 */
@Module({
  imports: [RegionRegistryModule, RegionModule, AuthModule],
  controllers: [RegionConfigController, RegionsAdminController]
})
export class RegionRegistryApiModule {}
