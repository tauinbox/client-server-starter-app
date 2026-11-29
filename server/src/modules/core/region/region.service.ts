import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  REGIONS,
  writesSettings,
  type DataRegion
} from '@app/shared/constants';
import { validateClientUrl } from '../../auth/providers/client-url.provider';

/**
 * The data region of this pool. The other regions come from the region
 * constants, and their public status from the settings registry
 * (`RegionRegistryService`).
 */
@Injectable()
export class RegionService {
  readonly region: DataRegion;
  /**
   * True on the pool of the settings primary. A settings write that no
   * request makes (the resource sync, the log retention) runs only there.
   */
  readonly writesSettings: boolean;
  /**
   * The one `Origin` that a request other than GET, HEAD or OPTIONS may carry,
   * when the API of this pool has a host of its own (MR-16); null when the
   * API is on the origin of the SPA.
   */
  readonly requiredOrigin: string | null;

  constructor(configService: ConfigService) {
    this.region = configService.getOrThrow<DataRegion>('DATA_REGION');
    this.writesSettings = writesSettings(this.region);
    this.requiredOrigin =
      REGIONS[this.region].apiSubdomain === null
        ? null
        : new URL(validateClientUrl(configService.get<string>('CLIENT_URL')))
            .origin;
  }
}
