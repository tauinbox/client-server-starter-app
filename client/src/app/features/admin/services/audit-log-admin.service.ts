import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import type { Observable } from 'rxjs';
import type { AuditLogListQuery } from '@app/shared/constants';
import type {
  AuditLogResponse,
  CursorPaginatedResponse
} from '@app/shared/types';
import { silentContext } from '@core/context-tokens/error-notifications';
import {
  cursorParams,
  listQueryParams,
  type CursorPageRequest
} from '@shared/utils/pagination.utils';

const ADMIN_AUDIT_LOGS_API_V1 = '/api/v1/admin/audit-logs';

/**
 * The audit log of the pool that serves the page. The store shows a failed
 * load, so the request is silent for the global error interceptor.
 */
@Injectable({ providedIn: 'root' })
export class AuditLogAdminService {
  readonly #http = inject(HttpClient);

  list(
    request: CursorPageRequest,
    query: AuditLogListQuery = {}
  ): Observable<CursorPaginatedResponse<AuditLogResponse>> {
    return this.#http.get<CursorPaginatedResponse<AuditLogResponse>>(
      ADMIN_AUDIT_LOGS_API_V1,
      {
        params: listQueryParams(cursorParams(request), query),
        context: silentContext()
      }
    );
  }
}
