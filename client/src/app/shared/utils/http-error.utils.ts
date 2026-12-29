import { HttpErrorResponse } from '@angular/common/http';
import type { TranslocoService } from '@jsverse/transloco';

/**
 * True when the server refused a request because the target is gone or its
 * current state refuses it. The data on screen is then out of date, so the
 * caller reads it again.
 */
export function isStaleStateRefusal(error: unknown): boolean {
  return (
    error instanceof HttpErrorResponse &&
    (error.status === 404 || error.status === 409)
  );
}

type ServerErrorBody = {
  message?: string | string[];
  errors?: string[];
  errorKey?: string;
};

/**
 * Single funnel for turning a server error payload into a user-facing string.
 *
 * Resolution order:
 * 1. `errorKey` when it maps to an actual translation entry;
 * 1a. a 429: the throttle sends no key, and the fallback of a form would not
 *    tell the user to slow down;
 * 2. a validation payload - either an `errors` string array, which is how
 *    `GlobalExceptionFilter` forwards ValidationPipe failures, or a `message`
 *    string array, the raw ValidationPipe shape. Both carry raw English
 *    class-validator texts, so a generic translated message is used instead of
 *    leaking them (per-field errors are already rendered by forms);
 * 3. `fallbackKey` - a translated caller-specific message always beats the
 *    untranslated server text below it. It shows when the cause is not known,
 *    so its text says what failed and names no cause;
 * 4. `message` as a single string - server text, the last resort before the
 *    transport-level message / status code.
 */
export function parseHttpErrorMessage(
  error: HttpErrorResponse,
  transloco: TranslocoService,
  fallbackKey?: string
): string {
  const body =
    typeof error.error === 'object' && error.error !== null
      ? (error.error as ServerErrorBody)
      : null;

  if (body?.errorKey) {
    // The one place allowed to translate a server key: the line below compares
    // the result against the key and falls through when nothing translated it.
    // eslint-disable-next-line no-restricted-syntax -- the funnel itself
    const translated = transloco.translate(body.errorKey);

    if (translated !== body.errorKey) {
      return translated;
    }
  }

  if (error.status === 429) {
    return transloco.translate('errors.general.tooManyRequests');
  }

  if (Array.isArray(body?.errors) || Array.isArray(body?.message)) {
    return transloco.translate('errors.general.validationFailed');
  }

  if (fallbackKey) {
    return transloco.translate(fallbackKey);
  }

  if (typeof body?.message === 'string' && body.message) {
    return body.message;
  }

  return error.message || `Error Code: ${error.status}`;
}
