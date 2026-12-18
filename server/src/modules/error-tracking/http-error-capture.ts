import { hostname } from 'node:os';
import { HttpStatus } from '@nestjs/common';
import type { Request } from 'express';
import { redactSensitiveQuery } from '@app/shared/utils/redact-url';
import { serializeLoggedRequest } from '../core/logger-options';
import type { CapturedError } from './error-tracking.types';

/** How a request failed, as the filter that answers it resolved it. */
export interface HttpFailure {
  /** True when the server failed, not the caller. */
  fault: boolean;
  /** Null for an answer that is a redirect. */
  status: number | null;
  errorKey?: string;
  message: string;
  error: unknown;
}

interface RefusalFields {
  status: number | null;
  errorKey?: string;
  route: string | null;
}

/**
 * The refusals that say nothing about a defect: a request with no token, a
 * path that no route matches (the catch-all route of Nest has a `*` in its
 * template) and a throttled request.
 */
export function isNoiseRefusal({
  status,
  errorKey,
  route
}: RefusalFields): boolean {
  return (
    (status === HttpStatus.UNAUTHORIZED && errorKey === undefined) ||
    status === HttpStatus.TOO_MANY_REQUESTS ||
    (route?.includes('*') ?? false)
  );
}

// Null when the request failed before routing (a middleware refused it).
function routeTemplate(request: Request): string | null {
  const { route } = request as { route?: { path?: unknown } };

  return typeof route?.path === 'string' ? route.path : null;
}

// Set only by the JWT strategy after it verified the session.
function verifiedUserId(request: Request): string | null {
  const { user } = request as { user?: { userId?: unknown } };

  return typeof user?.userId === 'string' ? user.userId : null;
}

function requestIdOf(request: Request): string | null {
  const { requestId } = request as { requestId?: unknown };

  return typeof requestId === 'string' ? requestId : null;
}

function headersOf(request: Request): unknown {
  const serialized = serializeLoggedRequest({ headers: request.headers }) as {
    headers: Record<string, string>;
  };

  return serialized.headers;
}

/**
 * The captured error of a failed request, or null for a noise refusal. A
 * fault keeps the class, the message and the stack of the error; a refusal
 * has no stack and groups by its status, error key and route.
 */
export function httpCapturedError(
  request: Request,
  failure: HttpFailure
): CapturedError | null {
  const { fault, status, errorKey, message, error } = failure;
  const route = routeTemplate(request);

  // eslint-disable-next-line no-restricted-syntax -- reads the key of an answer; builds no answer
  if (!fault && isNoiseRefusal({ status, errorKey, route })) return null;

  const context = {
    method: request.method,
    route,
    url: redactSensitiveQuery(request.originalUrl),
    status,
    // eslint-disable-next-line no-restricted-syntax -- the key of the answer, stored with the event
    errorKey: errorKey ?? null,
    headers: headersOf(request),
    node: hostname()
  };
  const base = {
    source: 'server_http' as const,
    requestId: requestIdOf(request),
    userId: verifiedUserId(request),
    context
  };

  if (fault) {
    return error instanceof Error
      ? {
          ...base,
          level: 'error',
          type: error.name,
          message: error.message,
          stack: error.stack ?? null
        }
      : {
          ...base,
          level: 'error',
          type: typeof error,
          message,
          stack: null
        };
  }

  return {
    ...base,
    level: 'warning',
    type: errorKey ?? `http_${status ?? 'redirect'}`,
    message,
    stack: null,
    groupBy: [String(status ?? 'redirect'), request.method, route ?? 'none']
  };
}
