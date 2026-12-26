import {
  COUNTRY_CODES,
  ErrorKeys,
  isCountryCode,
  type CountryCode,
  type ErrorKey
} from '@app/shared/constants';

/**
 * The refusals of the country of a sign-up. Not the one of a country of another
 * region: a sign-up gets it when the region registry did not load, so the same
 * country can pass at the next submission, and an invalid field would stop it.
 */
export const SIGN_UP_COUNTRY_REFUSALS: readonly ErrorKey[] = [
  ErrorKeys.AUTH.RESIDENCE_REGION_NOT_SERVED
];

/** The refusals of the country of an account, whose region is already set. */
export const COUNTRY_REFUSALS: readonly ErrorKey[] = [
  ...SIGN_UP_COUNTRY_REFUSALS,
  ErrorKeys.AUTH.RESIDENCE_OTHER_REGION
];

export type CountryOption = {
  code: CountryCode;
  name: string;
};

/** Every country, named in `lang` and sorted by that name. */
export function countryOptions(lang: string): CountryOption[] {
  const names = new Intl.DisplayNames([lang], { type: 'region' });
  const collator = new Intl.Collator(lang);

  return COUNTRY_CODES.map((code) => ({
    code,
    name: names.of(code) ?? code
  })).toSorted((a, b) => collator.compare(a.name, b.name));
}

/**
 * The first explicit region of the browser languages (`de-AT` gives `AT`).
 * A language with no region names no country, so the user picks one.
 */
export function presetResidenceCountry(
  languages: readonly string[]
): CountryCode | '' {
  for (const language of languages) {
    let region: string | undefined;

    try {
      ({ region } = new Intl.Locale(language));
    } catch {
      // A malformed language tag names no country.
      continue;
    }

    if (isCountryCode(region)) return region;
  }

  return '';
}
