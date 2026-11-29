import { inject, Injectable, signal } from '@angular/core';
import type { Observable } from 'rxjs';
import { defer, finalize, map, tap } from 'rxjs';
import {
  HOME_DATA_REGION,
  isDataRegion,
  regionForCountry,
  type DataRegion
} from '@app/shared/constants';
import { LocalStorageService } from '@core/services/local-storage.service';
import { RegionConfigService } from '@core/services/region-config.service';
import { AuthStore } from '../store/auth.store';
import { presetResidenceCountry } from '../utils/residence-country';

// The region that this browser last chose for a sign-in. It is a preference
// of the browser, not of a session, so the session teardown keeps it.
export const SIGN_IN_REGION_KEY = 'sign_in_region';

export type SignInRegionChoice = {
  /** The public regions, in the order of `DATA_REGIONS`. */
  regions: DataRegion[];
  selected: DataRegion;
};

/**
 * The region whose API takes a flow with no session that names an account: the
 * sign-in, the OAuth sign-in, the resend of the verification mail and the
 * forgot-password request.
 */
@Injectable({ providedIn: 'root' })
export class SignInRegionService {
  readonly #regionConfig = inject(RegionConfigService);
  readonly #authStore = inject(AuthStore);
  readonly #storage = inject(LocalStorageService);

  /**
   * True while `choice` loads. A page keeps its submit and provider buttons
   * disabled meanwhile: a request sent before the preset would go to the home
   * region, which does not hold an account of another region.
   */
  readonly pending = signal(false);

  /**
   * Loads the public regions and sets the preset one as the region of the
   * sign-in: the region that this browser chose last, else the region of the
   * country of the browser languages, else the home region. Each candidate
   * counts only while the registry lists it as public.
   */
  choice(languages: readonly string[]): Observable<SignInRegionChoice> {
    return defer(() => {
      this.pending.set(true);

      return this.#regionConfig.publicRegions();
    }).pipe(
      map((regions) => ({
        regions,
        selected: this.#preset(regions, languages)
      })),
      tap(({ selected }) => this.#authStore.setSignInRegion(selected)),
      finalize(() => this.pending.set(false))
    );
  }

  /** Sets `region` as the region of the sign-in and keeps it for the next one. */
  choose(region: DataRegion): void {
    this.remember(region);
    this.#authStore.setSignInRegion(region);
  }

  /** Keeps `region` as the preset of the next sign-in, after a registration. */
  remember(region: DataRegion): void {
    this.#storage.setItem(SIGN_IN_REGION_KEY, region);
  }

  #preset(regions: DataRegion[], languages: readonly string[]): DataRegion {
    const remembered = this.#storage.getItem(SIGN_IN_REGION_KEY, isDataRegion);
    const country = presetResidenceCountry(languages);
    const candidates = [remembered, country ? regionForCountry(country) : null];

    return (
      candidates.find(
        (region): region is DataRegion =>
          region !== null && regions.includes(region)
      ) ?? HOME_DATA_REGION
    );
  }
}
