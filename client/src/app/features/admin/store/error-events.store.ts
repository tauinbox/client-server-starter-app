import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import { ERROR_EVENT_LIST_QUERY } from '@app/shared/constants';
import { withList } from '@shared/store/with-list';
import { ErrorLogAdminService } from '../services/error-log-admin.service';
import { ErrorIssueStore } from './error-issue.store';

/** The events of the issue that `ErrorIssueStore` holds. */
export const ErrorEventsStore = signalStore(
  withList({
    spec: ERROR_EVENT_LIST_QUERY,
    urlKey: 'errorEvents',
    fallbackKey: 'admin.errorLogs.events.errorLoadFailed',
    fetcher: () => {
      const service = inject(ErrorLogAdminService);
      const issue = inject(ErrorIssueStore);

      return (request, query) =>
        service.listEvents(issue.issueId(), { request, query });
    }
  })
);
