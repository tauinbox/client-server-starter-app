import { inject } from '@angular/core';
import { signalStore } from '@ngrx/signals';
import { ERROR_ISSUE_LIST_QUERY } from '@app/shared/constants';
import { withList } from '@shared/store/with-list';
import { ErrorLogAdminService } from '../services/error-log-admin.service';

export const ErrorIssuesStore = signalStore(
  withList({
    spec: ERROR_ISSUE_LIST_QUERY,
    urlKey: 'errorIssues',
    fallbackKey: 'admin.errorLogs.errorLoadFailed',
    fetcher: () => {
      const service = inject(ErrorLogAdminService);

      return (request, filters) => service.listIssues(request, filters);
    }
  })
);
