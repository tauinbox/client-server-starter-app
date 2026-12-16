import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  PayloadTooLargeException,
  type RawBodyRequest
} from '@nestjs/common';
import type { Request } from 'express';
import { CLIENT_ERROR_LIMITS } from '@app/shared/constants';

/**
 * Refuses a report body over `CLIENT_ERROR_LIMITS.bodyBytes`. The global JSON
 * parser allows more, and it keeps the raw bytes of each body, so the guard
 * reads their length before the validation of the body.
 */
@Injectable()
export class ClientErrorBodyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { rawBody } = context
      .switchToHttp()
      .getRequest<RawBodyRequest<Request>>();

    if ((rawBody?.length ?? 0) > CLIENT_ERROR_LIMITS.bodyBytes) {
      // eslint-disable-next-line no-restricted-syntax -- the text of the body parser refusal; the reporter reads no answer
      throw new PayloadTooLargeException('request entity too large');
    }

    return true;
  }
}
