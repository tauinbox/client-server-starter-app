import { listUrlParam } from '@shared/store/list-url-state';
import { AppRouteSegmentEnum } from '../../../app.route-segment.enum';

/** The audit log filtered by the id of a request or of a target: its search covers both. */
export function auditLogLink(id: string): {
  commands: string[];
  queryParams: Record<string, string>;
} {
  return {
    commands: ['/', AppRouteSegmentEnum.Admin, AppRouteSegmentEnum.AuditLog],
    queryParams: { [listUrlParam('audit', 'q')]: id }
  };
}
