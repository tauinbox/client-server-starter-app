import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { RegionConfigResponse } from '@app/shared/types';
import { Public } from '../../../auth/decorators/public.decorator';
import { RegionService } from '../../region/region.service';
import { RegionRegistryService } from '../region-registry.service';

@ApiTags('Config API')
@Controller({
  path: 'config/region',
  version: '1'
})
export class RegionConfigController {
  constructor(
    private readonly regionService: RegionService,
    private readonly registry: RegionRegistryService
  ) {}

  @Public()
  @Get()
  @ApiOperation({
    summary: 'Get the data region of this deployment and the public regions',
    description:
      '`{ region, publicRegions }`: `DATA_REGION` of this pool and the public regions of the settings registry (`server/src/modules/core/region-registry/`, `RegionConfigController`)'
  })
  @ApiOkResponse({ description: 'Region and public regions' })
  async getRegion(): Promise<RegionConfigResponse> {
    return {
      region: this.regionService.region,
      publicRegions: await this.registry.publicRegions()
    };
  }
}
