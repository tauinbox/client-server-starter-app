import type { AuditActor } from '../src/modules/audit/audit.service';

export function flagAuditActor(actorId: string | null = null): AuditActor {
  return { actorId, actorEmail: null, context: {} };
}
