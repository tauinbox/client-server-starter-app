import { inject, Pipe, type PipeTransform } from '@angular/core';
import { LanguageService } from '@core/services/language.service';

const UNITS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1]
];

const formatters = new Map<string, Intl.RelativeTimeFormat>();

function formatterFor(lang: string): Intl.RelativeTimeFormat {
  let formatter = formatters.get(lang);

  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(lang, {
      numeric: 'auto',
      style: 'short'
    });
    formatters.set(lang, formatter);
  }

  return formatter;
}

/** The time from `now` to `value` in the largest whole unit, in `lang`. */
export function relativeTime(
  value: string | number | Date,
  { lang, now }: { lang: string; now: number }
): string {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const [unit, size] = UNITS.find(
    ([, length]) => Math.abs(seconds) >= length
  ) ?? ['second', 1];

  return formatterFor(lang).format(Math.trunc(seconds / size), unit);
}

/**
 * "3 min ago" in the active UI language, from the time of the last change
 * detection. Impure for the language signal, as `LocalizedDatePipe` is.
 */
@Pipe({
  name: 'relativeTime',
  standalone: true,
  pure: false
})
export class RelativeTimePipe implements PipeTransform {
  readonly #language = inject(LanguageService).language;

  transform(value: string | number | Date | null | undefined): string {
    if (value === null || value === undefined) return '';

    return relativeTime(value, { lang: this.#language(), now: Date.now() });
  }
}
