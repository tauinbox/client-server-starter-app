import {
  CorsOptions,
  CorsOptionsDelegate
} from '@nestjs/common/interfaces/external/cors-options.interface';
import { Request } from 'express';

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
      origin: [requiredOrigin],
      credentials: true,
      preflightContinue: false,
      optionsSuccessStatus: 204
    };
  }

  if (originsString) {
    if (originsString === '*') {
      if (process.env['ENVIRONMENT'] === 'production') {
        throw new Error('CORS_ORIGINS=* is not allowed in production');
      }

      return {
        origin: '*',
        credentials: false,
        preflightContinue: false,
        optionsSuccessStatus: 204
      };
    }

    return {
      origin: originsString.split(','),
      credentials: true,
      preflightContinue: false,
      optionsSuccessStatus: 204
    };
  }

  if (process.env['ENVIRONMENT'] === 'local') {
    return {
      origin: ['http://localhost:4200', 'http://localhost:3000'],
      credentials: true,
      preflightContinue: false,
      optionsSuccessStatus: 204
    };
  }

  return { origin: false };
};
