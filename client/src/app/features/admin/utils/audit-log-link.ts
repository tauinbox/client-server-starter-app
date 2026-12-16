import { listUrlParam } from '@shared/store/list-url-state';
import { AppRouteSegmentEnum } from '../../../app.route-segment.enum';

/** The audit log filtered by one request id: its search covers the request id. */
export function auditLogLink(requestId: string): {
  commands: string[];
  queryParams: Record<string, string>;
} {
  return {
    commands: ['/', AppRouteSegmentEnum.Admin, AppRouteSegmentEnum.AuditLog],
    queryParams: { [listUrlParam('audit', 'q')]: requestId }
  };
}
