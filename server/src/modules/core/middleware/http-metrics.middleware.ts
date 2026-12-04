import type { NestMiddleware } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from '../metrics/metrics.service';
import { isObservabilityPoll } from './observability-poll';

export const UNMATCHED_ROUTE = 'unmatched';

// The nginx code for a client that closed the connection before the answer.
export const CLIENT_CLOSED_REQUEST = 499;

/**
 * Records each answer when its connection closes, so a refusal of a guard, a
 * middleware or the exception filter counts with the status that the client
 * got, and a server-sent event stream counts once. The duration of a stream is
 * the life of the connection, not a latency, so it is not recorded.
 */
@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metricsService: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (isObservabilityPoll(req.originalUrl)) {
      next();

      return;
    }

    const start = performance.now();

    res.on('close', () => {
      const stream = String(res.getHeader('content-type') ?? '').startsWith(
        'text/event-stream'
      );

      this.metricsService.recordHttpRequest(
        {
          method: req.method,
          route: routeTemplate(req.route),
          statusCode: res.headersSent ? res.statusCode : CLIENT_CLOSED_REQUEST
        },
        stream ? null : performance.now() - start
      );
    });

    next();
  }
}

// The raw path holds what the caller sent (an email, an IP address, any
// string), so the label is the template that Express matched. No controller
// has a wildcard route, so a template with `*` is the catch-all of the
// middleware that answers a path with no route.
function routeTemplate(route: unknown): string {
  return typeof route === 'object' &&
    route !== null &&
    'path' in route &&
    typeof route.path === 'string' &&
    !route.path.includes('*')
    ? route.path
    : UNMATCHED_ROUTE;
}
