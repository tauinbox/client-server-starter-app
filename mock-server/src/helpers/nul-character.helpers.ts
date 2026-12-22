import type { RequestHandler } from 'express';
import { CLIENT_ERROR_REPORT_PATH, ErrorKeys } from '@app/shared/constants';
import { sendError } from './error-envelope.helpers';

// The server hashes or compares these values, so they never reach Postgres.
const NOT_STORED_FIELDS: ReadonlySet<string> = new Set([
  'acceptedTermsVersion',
  'captchaToken',
  'code',
  'currentPassword',
  'mfaToken',
  'password',
  'recoveryCode',
  'token'
]);

// The server evaluates the body of a flag preview in memory, and removes the
// character from an error report before it stores it.
const NOT_STORED_BODIES = [
  /^\/api\/v1\/admin\/feature-flags\/[^/]+\/preview$/,
  new RegExp(`^${CLIENT_ERROR_REPORT_PATH}$`)
];

const PURCHASE_PATH = '/api/v1/billing/purchase';

/** The part of the body that the server sends to Postgres as the caller wrote it. */
function storedBody(path: string, body: unknown): unknown {
  if (NOT_STORED_BODIES.some((route) => route.test(path))) return undefined;

  // The server removes control characters from the note of a purchase.
  return path === PURCHASE_PATH
    ? { ...(body as object), description: undefined }
    : body;
}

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
  const body = storedBody(req.baseUrl + req.path, req.body);

  if (holdsNul(req.query) || holdsNul(body)) {
    sendError(res, ErrorKeys.DB.INVALID_INPUT, 'Invalid input format');

    return;
  }

  next();
};
