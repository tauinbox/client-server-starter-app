import {
  type EnvironmentProviders,
  Injectable,
  makeEnvironmentProviders
} from '@angular/core';
import {
  DefaultTranspiler,
  TRANSLOCO_TRANSPILER,
  type TranspileParams
} from '@jsverse/transloco';
import { IntlMessageFormat } from 'intl-messageformat';

/** A text with an ICU plural argument: `{count, plural, ...}`. */
export const ICU_PLURAL = /\{\s*\w+\s*,\s*plural\s*,/;

/**
 * Formats a text with an ICU plural argument through `IntlMessageFormat`, which
 * interprets the parsed message and builds no code at run time, so the
 * production Content-Security-Policy (no 'unsafe-eval') allows it. Each other
 * text goes through the default `{{ x }}` interpolation, so a value with a
 * brace or an apostrophe is never read as message syntax.
 */
@Injectable()
export class IcuTranspiler extends DefaultTranspiler {
  #locale = 'en';
  readonly #formats = new Map<string, IntlMessageFormat>();

  override transpile(params: TranspileParams): unknown {
    const { value, params: values = {} } = params;

    if (typeof value !== 'string' || !ICU_PLURAL.test(value)) {
      return super.transpile(params);
    }

    return this.#format(value).format(values);
  }

  onLangChanged(lang: string): void {
    this.#locale = lang;
  }

  #format(text: string): IntlMessageFormat {
    const key = `${this.#locale}\n${text}`;
    let format = this.#formats.get(key);

    if (!format) {
      format = new IntlMessageFormat(text, this.#locale);
      this.#formats.set(key, format);
    }

    return format;
  }
}

export function provideIcuTranspiler(): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: TRANSLOCO_TRANSPILER, useClass: IcuTranspiler }
  ]);
}
