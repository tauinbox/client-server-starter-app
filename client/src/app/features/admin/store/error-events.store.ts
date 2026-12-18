import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import { ERROR_EVENT_LIST_QUERY } from '@app/shared/constants';
import { withList } from '@shared/store/with-list';
import { ErrorTrackingAdminService } from '../services/error-tracking-admin.service';
import { ErrorIssueStore } from './error-issue.store';

/** The events of the issue that `ErrorIssueStore` holds. */
export const ErrorEventsStore = signalStore(
  withList({
    spec: ERROR_EVENT_LIST_QUERY,
    urlKey: 'events',
    fallbackKey: 'admin.errorTracking.events.errorLoadFailed',
    fetcher: () => {
      const service = inject(ErrorTrackingAdminService);
      const issue = inject(ErrorIssueStore);

      return (request, query) =>
        service.listEvents(issue.issueId(), { request, query });
    }
  })
);
