import type {
  AuditActor,
  AuditContext,
  SignedInActor
} from '../../modules/audit/audit.service';

/**
 * Only the sanitised id that RequestIdMiddleware writes on the request is read.
 * The raw X-Request-Id header is attacker-controlled and must never reach a row.
 */
interface AuditRequest {
  ip?: string;
  requestId?: string;
}

interface AuditActorRequest extends AuditRequest {
  user?: { userId?: string; email?: string };
}

interface SignedInRequest extends AuditRequest {
  user: { userId: string; email: string };
}

export function extractAuditContext(req: AuditRequest): AuditContext {
  return {
    ip: req.ip,
    requestId: req.requestId
  };
}

/** The signed-in account of the request and its audit context. */
export function extractAuditActor(req: SignedInRequest): SignedInActor;
export function extractAuditActor(req: AuditActorRequest): AuditActor;
export function extractAuditActor(req: AuditActorRequest): AuditActor {
  return {
    actorId: req.user?.userId ?? null,
    actorEmail: req.user?.email ?? null,
    context: extractAuditContext(req)
  };
}
