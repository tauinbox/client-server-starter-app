import { inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import type { Observable } from 'rxjs';
import type {
  ErrorEventListQuery,
  ErrorIssueListFilters,
  ErrorIssueStatus
} from '@app/shared/constants';
import type {
  CursorPaginatedResponse,
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueSummaryResponse,
  UpdateErrorIssueRequest
} from '@app/shared/types';
import { silentContext } from '@core/context-tokens/error-notifications';
import {
  cursorParams,
  listQueryParams,
  type CursorPageRequest
} from '@shared/utils/pagination.utils';

const ADMIN_ERROR_ISSUES_API_V1 = '/api/v1/admin/error-tracking/issues';

/**
 * The error issues of the pool that serves the page. Each caller shows its own
 * failure, so every request is silent for the global error interceptor.
 */
@Injectable({ providedIn: 'root' })
export class ErrorTrackingAdminService {
  readonly #http = inject(HttpClient);

  listIssues(
    request: CursorPageRequest,
    query: ErrorIssueListFilters = {}
  ): Observable<CursorPaginatedResponse<ErrorIssueResponse>> {
    return this.#http.get<CursorPaginatedResponse<ErrorIssueResponse>>(
      ADMIN_ERROR_ISSUES_API_V1,
      {
        params: listQueryParams(cursorParams(request), query),
        context: silentContext()
      }
    );
  }

  getIssue(id: string): Observable<ErrorIssueResponse> {
    return this.#http.get<ErrorIssueResponse>(
      `${ADMIN_ERROR_ISSUES_API_V1}/${id}`,
      { context: silentContext() }
    );
  }

  getSummary(issueId: string): Observable<ErrorIssueSummaryResponse> {
    return this.#http.get<ErrorIssueSummaryResponse>(
      `${ADMIN_ERROR_ISSUES_API_V1}/${issueId}/summary`,
      { context: silentContext() }
    );
  }

  listEvents(
    issueId: string,
    {
      request,
      query = {}
    }: { request: CursorPageRequest; query?: ErrorEventListQuery }
  ): Observable<CursorPaginatedResponse<ErrorEventResponse>> {
    return this.#http.get<CursorPaginatedResponse<ErrorEventResponse>>(
      `${ADMIN_ERROR_ISSUES_API_V1}/${issueId}/events`,
      {
        params: listQueryParams(cursorParams(request), query),
        context: silentContext()
      }
    );
  }

  getEventNeighbors(
    issueId: string,
    eventId: string
  ): Observable<ErrorEventNeighborsResponse> {
    return this.#http.get<ErrorEventNeighborsResponse>(
      `${ADMIN_ERROR_ISSUES_API_V1}/${issueId}/events/${eventId}/neighbors`,
      { context: silentContext() }
    );
  }

  setStatus(
    id: string,
    status: ErrorIssueStatus
  ): Observable<ErrorIssueResponse> {
    const body: UpdateErrorIssueRequest = { status };

    return this.#http.patch<ErrorIssueResponse>(
      `${ADMIN_ERROR_ISSUES_API_V1}/${id}`,
      body,
      { context: silentContext() }
    );
  }
}
