import type { AuditAction } from '../enums/audit-action.enum';

/** The wire form of an audit action: a value of `AuditAction`. */
export type AuditActionName = `${AuditAction}`;

/** One row of the audit log, as the admin list shows it. */
export interface AuditLogResponse {
  id: string;
  action: AuditActionName;
  actorId: string | null;
  actorEmail: string | null;
  targetId: string | null;
  targetType: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  requestId: string | null;
  createdAt: string;
}
