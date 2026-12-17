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
import { MessageFormatTranspiler } from '@jsverse/transloco-messageformat';

/** A text with an ICU argument: `{count, plural, ...}`, `select` or `selectordinal`. */
export const ICU_ARGUMENT =
  /\{\s*[\w.]+\s*,\s*(?:plural|selectordinal|select)\s*,/;

/**
 * Gives only a text with an ICU argument to MessageFormat. MessageFormat reads
 * the whole text after the `{{ x }}` values are in it, so a value with a brace
 * in a plain text would break the text or be read as message syntax. An ICU
 * text takes its values as `{x}`, which MessageFormat keeps as data.
 */
@Injectable()
export class IcuTranspiler extends MessageFormatTranspiler {
  readonly #plain = new DefaultTranspiler();

  override transpile(params: TranspileParams): unknown {
    const { value } = params;

    return typeof value === 'string' && ICU_ARGUMENT.test(value)
      ? super.transpile(params)
      : this.#plain.transpile(params);
  }
}

export function provideIcuTranspiler(): EnvironmentProviders {
  return makeEnvironmentProviders([
    { provide: TRANSLOCO_TRANSPILER, useClass: IcuTranspiler }
  ]);
}
