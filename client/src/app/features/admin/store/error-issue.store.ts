import { inject } from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { EMPTY, map, pipe, switchMap, tap } from 'rxjs';
import { tapResponse } from '@ngrx/operators';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { rxMethod } from '@ngrx/signals/rxjs-interop';
import type { ErrorIssueStatus } from '@app/shared/constants';
import type {
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueSummaryResponse
} from '@app/shared/types';
import { NotifyService } from '@core/services/notify.service';
import { RunningWritesService } from '@shared/services/running-writes.service';
import { ErrorTrackingAdminService } from '../services/error-tracking-admin.service';

type ErrorIssueState = {
  /** The issue of the page; the event list of the page reads it. */
  issueId: string;
  issue: ErrorIssueResponse | null;
  issueLoading: boolean;
  /** HTTP status of the failed issue load; 0 when no response arrived. */
  issueError: number | null;
  /** The id of `?event=`; null asks for the latest event. */
  eventId: string | null;
  /** The event that the tabs show: `?event=`, or the latest one. */
  event: ErrorEventResponse | null;
  eventLoading: boolean;
  eventFailed: boolean;
  /** The events beside `event`; null until they load. */
  neighbors: ErrorEventNeighborsResponse | null;
  /** The distribution of the events and the status history. */
  summary: ErrorIssueSummaryResponse | null;
  summaryFailed: boolean;
  /** The status that a request in progress sets. */
  pendingStatus: ErrorIssueStatus | null;
};

const initialState: ErrorIssueState = {
  issueId: '',
  issue: null,
  issueLoading: false,
  issueError: null,
  eventId: null,
  event: null,
  eventLoading: false,
  eventFailed: false,
  neighbors: null,
  summary: null,
  summaryFailed: false,
  pendingStatus: null
};

/** One error issue, the event that its page shows, and its status. */
export const ErrorIssueStore = signalStore(
  withState(initialState),
  withMethods((store) => {
    const service = inject(ErrorTrackingAdminService);
    const notify = inject(NotifyService);
    const writes = inject(RunningWritesService);

    const loadIssue = rxMethod<string>(
      pipe(
        switchMap((id) =>
          writes.after(service.getIssue(id)).pipe(
            tapResponse({
              next: (issue) =>
                patchState(store, { issue, issueLoading: false }),
              error: (error: HttpErrorResponse) =>
                patchState(store, {
                  issueLoading: false,
                  issueError: error.status
                })
            })
          )
        )
      )
    );

    const loadEvent = rxMethod<{ issueId: string; eventId: string | null }>(
      pipe(
        tap(() =>
          patchState(store, { eventLoading: true, eventFailed: false })
        ),
        switchMap(({ issueId, eventId }) =>
          service
            .listEvents(issueId, {
              request: { limit: 1 },
              query: eventId === null ? {} : { ids: [eventId] }
            })
            .pipe(
              map(({ data }) => data.at(0) ?? null),
              tapResponse({
                next: (event) =>
                  patchState(store, {
                    event,
                    eventLoading: false,
                    neighbors: null
                  }),
                error: () =>
                  patchState(store, {
                    event: null,
                    eventLoading: false,
                    eventFailed: true,
                    neighbors: null
                  })
              }),
              // In the same chain, so the neighbors of an old event never
              // arrive after a new one.
              switchMap((event) =>
                event === null
                  ? EMPTY
                  : service.getEventNeighbors(issueId, event.id).pipe(
                      tapResponse({
                        next: (neighbors) => patchState(store, { neighbors }),
                        error: (error: HttpErrorResponse) =>
                          notify.error(
                            error,
                            'admin.errorTracking.issue.errorNeighborsFailed'
                          )
                      })
                    )
              )
            )
        )
      )
    );

    const loadSummary = rxMethod<string>(
      pipe(
        switchMap((issueId) =>
          writes.after(service.getSummary(issueId)).pipe(
            tapResponse({
              next: (summary) =>
                patchState(store, { summary, summaryFailed: false }),
              error: () =>
                patchState(store, { summary: null, summaryFailed: true })
            })
          )
        )
      )
    );

    return {
      /** Opens an issue; the tabs show `eventId`, or its latest event. */
      open(issueId: string, eventId: string | null): void {
        if (issueId !== store.issueId()) {
          patchState(store, {
            ...initialState,
            issueId,
            issueLoading: true
          });
          loadIssue(issueId);
          loadSummary(issueId);
        } else if (
          eventId !== null &&
          store.event()?.id === eventId &&
          // A pending load of another event must not replace the shown one.
          !store.eventLoading()
        ) {
          return;
        }

        patchState(store, { eventId });
        loadEvent({ issueId, eventId });
      },

      /** Asks again for the event whose load failed. */
      retryEvent(): void {
        loadEvent({ issueId: store.issueId(), eventId: store.eventId() });
      },

      /** Forgets the issue, so the next `open` loads it again. */
      reset(): void {
        patchState(store, initialState);
      },

      setStatus(status: ErrorIssueStatus): void {
        const issue = store.issue();

        if (
          !issue ||
          store.pendingStatus() !== null ||
          issue.status === status
        ) {
          return;
        }

        patchState(store, { pendingStatus: status });
        writes.run(service.setStatus(issue.id, status)).subscribe({
          next: (updated) => {
            patchState(store, { issue: updated, pendingStatus: null });
            loadSummary(store.issueId());
            notify.success('admin.errorTracking.issue.successStatusChanged');
          },
          error: (error: HttpErrorResponse) => {
            patchState(store, { pendingStatus: null });
            notify.error(error, 'admin.errorTracking.issue.errorStatusFailed');
          }
        });
      }
    };
  })
);
