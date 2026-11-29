import type { DataRegion } from '../constants/data-region.constants';

/** The answer of `GET /api/v1/config/region`: this pool and the public regions. */
export type RegionConfigResponse = {
  region: DataRegion;
  /**
   * The regions that take new accounts, in the order of `DATA_REGIONS`. The
   * home region is always in the list.
   */
  publicRegions: DataRegion[];
};

/** The answer of `PUT /api/v1/admin/regions/:region`. */
export type RegionStatusResponse = {
  region: DataRegion;
  public: boolean;
};
