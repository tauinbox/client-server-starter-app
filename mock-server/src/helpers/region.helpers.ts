import {
  ErrorKeys,
  regionForCountry,
  type CountryCode,
  type ErrorKey
} from '@app/shared/constants';
import type { RegionConfigResponse } from '@app/shared/types';
import { publicRegions } from '@app/shared/utils/public-regions';
import { mockRegion } from '../instance';
import { getState } from '../state';

function registryPublicRegions(): RegionConfigResponse['publicRegions'] {
  const { regionRegistry } = getState();

  return publicRegions((region) => regionRegistry[region] === true);
}

/**
 * Mirrors `GET /config/region` of the server: the region of this instance and
 * the public regions of its registry.
 */
export function regionConfig(): RegionConfigResponse {
  return { region: mockRegion(), publicRegions: registryPublicRegions() };
}

/** Mirrors `RegionRegistryService.assertServesCountry`. */
export function residenceRefusal(
  country: CountryCode
): { errorKey: ErrorKey; message: string } | null {
  const region = regionForCountry(country);

  if (region === mockRegion()) return null;

  if (registryPublicRegions().includes(region)) {
    return {
      errorKey: ErrorKeys.AUTH.RESIDENCE_OTHER_REGION,
      message: 'Accounts for this country are kept in another region'
    };
  }

  return {
    errorKey: ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED,
    message: 'Accounts for this country are not available yet'
  };
}
