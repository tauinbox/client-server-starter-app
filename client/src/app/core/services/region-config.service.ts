import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { API_REGION_HTTP_CONTEXT_TOKEN } from '@core/context-tokens/api-region';
import { silentContext } from '@core/context-tokens/error-notifications';
import type { Observable } from 'rxjs';
import { catchError, map, of } from 'rxjs';
import {
  HOME_DATA_REGION,
  regionForCountry,
  type CountryCode,
  type DataRegion
} from '@app/shared/constants';
import type { RegionConfigResponse } from '@app/shared/types';

export const REGION_CONFIG_API_V1 = '/api/v1/config/region';

/** The data region of this deployment and the regions that take new accounts. */
@Injectable({
  providedIn: 'root'
})
export class RegionConfigService {
  readonly #http = inject(HttpClient);

  get(): Observable<RegionConfigResponse> {
    return this.#http.get<RegionConfigResponse>(REGION_CONFIG_API_V1);
  }

  /**
   * The regions that the registry lists as public, read from the home API:
   * the region choice of the sign-in comes before the region is known. A
   * failed load gives the home region only, so no choice is shown.
   */
  publicRegions(): Observable<DataRegion[]> {
    return this.#http
      .get<RegionConfigResponse>(REGION_CONFIG_API_V1, {
        context: silentContext().set(
          API_REGION_HTTP_CONTEXT_TOKEN,
          HOME_DATA_REGION
        )
      })
      .pipe(
        map(({ publicRegions }) => publicRegions),
        catchError(() => of([HOME_DATA_REGION]))
      );
  }

  /**
   * The region whose pool creates the account of a resident of `country`:
   * the region of the country while the registry lists it as public, else
   * the home region. A country of the home region needs no request. A failed
   * load gives the home region, which refuses a country of another region
   * with its own key.
   */
  registrationRegion(country: CountryCode): Observable<DataRegion> {
    const region = regionForCountry(country);

    if (region === HOME_DATA_REGION) return of(HOME_DATA_REGION);

    return this.get().pipe(
      map(({ publicRegions }) =>
        publicRegions.includes(region) ? region : HOME_DATA_REGION
      ),
      catchError(() => of(HOME_DATA_REGION))
    );
  }
}
