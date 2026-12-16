import {
  CorsOptions,
  CorsOptionsDelegate
} from '@nestjs/common/interfaces/external/cors-options.interface';
import { Request } from 'express';

// The SPA on another origin reads the request id of an answer for the
// breadcrumbs of its error reports; the browser hides an unlisted header.
const ALLOWED_ORIGIN_OPTIONS: CorsOptions = {
  exposedHeaders: ['X-Request-Id'],
  preflightContinue: false,
  optionsSuccessStatus: 204
};

/**
 * `requiredOrigin` is the SPA origin when the API of this pool has a host of
 * its own (`RegionService.requiredOrigin`, MR-16). That host answers CORS for
 * the SPA origin only, from the same value as the `Origin` guard, so a pool
 * cannot serve the SPA without a second setting that a deploy can forget.
 */
export const corsOptions = (
  requiredOrigin: string | null
): CorsOptions | CorsOptionsDelegate<Request> => {
  const originsString = process.env['CORS_ORIGINS'];

  if (requiredOrigin !== null) {
    if (originsString) {
      throw new Error(
        'CORS_ORIGINS must be unset on a pool whose API has a host of its own: CORS allows only the origin of CLIENT_URL'
      );
    }

    return {
      ...ALLOWED_ORIGIN_OPTIONS,
      origin: [requiredOrigin],
      credentials: true
    };
  }

  if (originsString) {
    if (originsString === '*') {
      if (process.env['ENVIRONMENT'] === 'production') {
        throw new Error('CORS_ORIGINS=* is not allowed in production');
      }

      return {
        ...ALLOWED_ORIGIN_OPTIONS,
        origin: '*',
        credentials: false
      };
    }

    return {
      ...ALLOWED_ORIGIN_OPTIONS,
      origin: originsString.split(','),
      credentials: true
    };
  }

  if (process.env['ENVIRONMENT'] === 'local') {
    return {
      ...ALLOWED_ORIGIN_OPTIONS,
      origin: ['http://localhost:4200', 'http://localhost:3000'],
      credentials: true
    };
  }

  return { origin: false };
};
