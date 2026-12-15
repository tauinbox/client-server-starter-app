import type { Request } from 'express';

/** Where a request came from, as the server `AuditContext`. */
export interface AuditContext {
  ip: string | undefined;
  requestId: string | undefined;
}

/**
 * Mirrors `extractAuditContext` of the server: the request id is the value
 * that the request id middleware validated and sent back in `X-Request-Id`,
 * never the raw header of the caller.
 */
export function auditContext(req: Request): AuditContext {
  const requestId = req.res?.getHeader('X-Request-Id');

  return {
    ip: req.ip,
    requestId: typeof requestId === 'string' ? requestId : undefined
  };
}
