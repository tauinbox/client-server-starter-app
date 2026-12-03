import type { Response } from 'express';
import {
  ErrorKeys,
  regionForCountry,
  writesSettings,
  type CountryCode,
  type ErrorKey
} from '@app/shared/constants';
import type { RegionConfigResponse } from '@app/shared/types';
import { publicRegions } from '@app/shared/utils/public-regions';
import { mockRegion } from '../instance';
import { getState } from '../state';
import { sendError } from './error-envelope.helpers';

/**
 * Mirrors `SettingsChangeLogService.assertWritesSettings`: an instance of
 * another region than home refuses a settings write. Sends the refusal and
 * answers true when it refused.
 */
export function refuseSettingsWrite(res: Response): boolean {
  if (writesSettings(mockRegion())) return false;

  sendError(
    res,
    ErrorKeys.REGIONS.SETTINGS_READ_ONLY,
    'Settings are changed only in the home region'
  );

  return true;
}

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
