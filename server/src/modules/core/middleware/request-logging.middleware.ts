import type { NestMiddleware } from '@nestjs/common';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response, NextFunction } from 'express';
import { redactSensitiveQuery } from '@app/shared/utils/redact-url';
import { HTTP_LOG_CONTEXT } from '../logged-error-sink';
import { isObservabilityPoll } from './observability-poll';

@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  private readonly logger = new Logger(HTTP_LOG_CONTEXT);
  private readonly logLevel: string;

  constructor(config: ConfigService) {
    this.logLevel = config
      .getOrThrow<string>('REQUEST_LOG_LEVEL')
      .toLowerCase();
  }

  use(req: Request, res: Response, next: NextFunction): void {
    if (isObservabilityPoll(req.originalUrl)) {
      next();

      return;
    }

    const start = Date.now();
    const { logLevel } = this;

    res.on('finish', () => {
      const { statusCode } = res;

      if (logLevel === 'error' && statusCode < 500) return;

      if (logLevel === 'warn' && statusCode < 400) return;

      const duration = Date.now() - start;
      const requestId = res.getHeader('X-Request-Id') as string | undefined;
      // The OAuth callback carries its authorization code in the query string.
      const url = redactSensitiveQuery(req.originalUrl);
      const message = `${req.method} ${url} ${statusCode} ${duration}ms${requestId ? ` [req-id: ${requestId}]` : ''}`;

      if (statusCode >= 500) {
        this.logger.error(message);
      } else if (statusCode >= 400) {
        this.logger.warn(message);
      } else {
        this.logger.log(message);
      }
    });

    next();
  }
}
