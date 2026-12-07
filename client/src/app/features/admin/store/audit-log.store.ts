import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import { AUDIT_LOG_LIST_QUERY } from '@app/shared/constants';
import { withList } from '@shared/store/with-list';
import { AuditLogAdminService } from '../services/audit-log-admin.service';

export const AuditLogStore = signalStore(
  withList({
    spec: AUDIT_LOG_LIST_QUERY,
    urlKey: 'audit',
    fallbackKey: 'admin.auditLog.errorLoadFailed',
    fetcher: () => {
      const service = inject(AuditLogAdminService);

      return (request, filters) => service.list(request, filters);
    }
  })
);
