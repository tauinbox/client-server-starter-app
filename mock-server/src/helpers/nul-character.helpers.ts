import type { RequestHandler } from 'express';
import { CLIENT_ERROR_REPORT_PATH, ErrorKeys } from '@app/shared/constants';
import { sendError } from './error-envelope.helpers';

// The server hashes or compares these values, so they never reach Postgres.
const NOT_STORED_FIELDS: ReadonlySet<string> = new Set([
  'captchaToken',
  'code',
  'currentPassword',
  'mfaToken',
  'password',
  'recoveryCode',
  'token'
]);

function holdsNul(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\u0000');

  if (typeof value !== 'object' || value === null) return false;

  return Object.entries(value).some(
    ([name, field]) =>
      holdsNul(name) || (!NOT_STORED_FIELDS.has(name) && holdsNul(field))
  );
}

/**
 * Mirrors the refusal of a NUL character by Postgres, which the server answers
 * through `GlobalExceptionFilter`. The mock has no database, so it refuses the
 * request before the access and validation checks of the route.
 */
export const refuseNulCharacter: RequestHandler = (req, res, next) => {
  // The server removes the character from an error report and stores the rest.
  const stored = req.originalUrl !== CLIENT_ERROR_REPORT_PATH;

  if (stored && (holdsNul(req.query) || holdsNul(req.body))) {
    sendError(res, ErrorKeys.DB.INVALID_INPUT, 'Invalid input format');

    return;
  }

  next();
};
