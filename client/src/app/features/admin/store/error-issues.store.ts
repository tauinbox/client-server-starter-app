import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import { ERROR_ISSUE_LIST_QUERY } from '@app/shared/constants';
import { RunningWritesService } from '@shared/services/running-writes.service';
import { withList } from '@shared/store/with-list';
import { ErrorTrackingAdminService } from '../services/error-tracking-admin.service';

export const ErrorIssuesStore = signalStore(
  withList({
    spec: ERROR_ISSUE_LIST_QUERY,
    urlKey: 'errors',
    fallbackKey: 'admin.errorTracking.errorLoadFailed',
    fetcher: () => {
      const service = inject(ErrorTrackingAdminService);
      const writes = inject(RunningWritesService);

      return (request, filters) =>
        writes.after(service.listIssues(request, filters));
    }
  })
);
