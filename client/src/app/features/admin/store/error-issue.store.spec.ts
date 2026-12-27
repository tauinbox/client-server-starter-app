import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, Subject, throwError } from 'rxjs';
import type {
  CursorPaginatedResponse,
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse,
  ErrorIssueSummaryResponse
} from '@app/shared/types';
import { NotifyService } from '@core/services/notify.service';
import { ErrorTrackingAdminService } from '../services/error-tracking-admin.service';
import { ErrorIssueStore } from './error-issue.store';

const ISSUE: ErrorIssueResponse = {
  id: 'issue-1',
  fingerprint: 'a91f3c0d',
  source: 'server_http',
  level: 'error',
  type: 'TypeError',
  message: 'boom',
  culprit: null,
  status: 'unresolved',
  eventCount: 3,
  createdAt: '2026-12-09T14:05:00.000Z',
  lastSeen: '2026-12-15T10:27:41.000Z',
  firstRelease: '7ed4e7a',
  lastRelease: '7ed4e7a',
  regressedAt: null,
  regressedRelease: null
};

const SUMMARY: ErrorIssueSummaryResponse = {
  distribution: { eventCount: 3, userCount: 1, releases: [], browsers: [] },
  history: []
};

const NEIGHBORS: ErrorEventNeighborsResponse = {
  previousId: 'event-older',
  nextId: null
};

function event(id: string): ErrorEventResponse {
  return {
    id,
    issueId: ISSUE.id,
    createdAt: '2026-12-15T10:27:41.000Z',
    release: '7ed4e7a',
    requestId: null,
    userId: null,
    payload: { message: 'boom' }
  };
}

function page(
  data: ErrorEventResponse[]
): CursorPaginatedResponse<ErrorEventResponse> {
  return { data, meta: { nextCursor: null, hasMore: false, limit: 1 } };
}

describe('ErrorIssueStore', () => {
  const service = {
    getIssue: vi.fn(),
    getSummary: vi.fn(),
    listEvents: vi.fn(),
    getEventNeighbors: vi.fn(),
    setStatus: vi.fn()
  };
  const notify = { success: vi.fn(), error: vi.fn() };
  let store: InstanceType<typeof ErrorIssueStore>;

  beforeEach(() => {
    vi.resetAllMocks();
    service.getIssue.mockReturnValue(of(ISSUE));
    service.getSummary.mockReturnValue(of(SUMMARY));
    service.listEvents.mockReturnValue(of(page([event('event-latest')])));
    service.getEventNeighbors.mockReturnValue(of(NEIGHBORS));
    TestBed.configureTestingModule({
      providers: [
        ErrorIssueStore,
        { provide: ErrorTrackingAdminService, useValue: service },
        { provide: NotifyService, useValue: notify }
      ]
    });
    store = TestBed.inject(ErrorIssueStore);
  });

  it('loads the issue and its latest event', () => {
    store.open(ISSUE.id, null);

    expect(service.getIssue).toHaveBeenCalledWith(ISSUE.id);
    expect(service.listEvents).toHaveBeenCalledWith(ISSUE.id, {
      request: { limit: 1 },
      query: {}
    });
    expect(store.issue()).toEqual(ISSUE);
    expect(store.issueLoading()).toBe(false);
    expect(store.event()?.id).toBe('event-latest');
  });

  it('loads the summary once for an issue', () => {
    store.open(ISSUE.id, null);
    store.open(ISSUE.id, 'event-2');

    expect(service.getSummary).toHaveBeenCalledExactlyOnceWith(ISSUE.id);
    expect(store.summary()).toEqual(SUMMARY);
  });

  it('keeps the issue when its summary does not load', () => {
    service.getSummary.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 500 }))
    );

    store.open(ISSUE.id, null);

    expect(store.issue()).toEqual(ISSUE);
    expect(store.summaryFailed()).toBe(true);
  });

  it('loads the event of the URL by its id', () => {
    service.listEvents.mockReturnValue(of(page([event('event-2')])));

    store.open(ISSUE.id, 'event-2');

    expect(service.listEvents).toHaveBeenCalledWith(ISSUE.id, {
      request: { limit: 1 },
      query: { ids: ['event-2'] }
    });
    expect(store.event()?.id).toBe('event-2');
  });

  it('loads the issue once while the event changes', () => {
    store.open(ISSUE.id, null);
    service.listEvents.mockReturnValue(of(page([event('event-2')])));
    store.open(ISSUE.id, 'event-2');

    expect(service.getIssue).toHaveBeenCalledTimes(1);
    expect(store.event()?.id).toBe('event-2');
  });

  it('does not load the event that the page already shows', () => {
    service.listEvents.mockReturnValue(of(page([event('event-2')])));
    store.open(ISSUE.id, 'event-2');
    store.open(ISSUE.id, 'event-2');

    expect(service.listEvents).toHaveBeenCalledTimes(1);
  });

  it('drops a pending event when the page returns to the shown one', () => {
    const pending = new Subject<CursorPaginatedResponse<ErrorEventResponse>>();

    service.listEvents.mockReturnValue(of(page([event('event-1')])));
    store.open(ISSUE.id, 'event-1');
    service.listEvents.mockReturnValueOnce(pending);
    store.open(ISSUE.id, 'event-2');
    store.open(ISSUE.id, 'event-1');
    pending.next(page([event('event-2')]));

    expect(store.event()?.id).toBe('event-1');
    expect(store.eventLoading()).toBe(false);
  });

  it('shows no event when the event of the URL is gone', () => {
    service.listEvents.mockReturnValue(of(page([])));

    store.open(ISSUE.id, 'event-gone');

    expect(store.event()).toBeNull();
    expect(store.eventLoading()).toBe(false);
  });

  it('reports a failed event load and asks again for the same event', () => {
    service.listEvents.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 500 }))
    );

    store.open(ISSUE.id, 'event-2');

    expect(store.eventFailed()).toBe(true);
    expect(store.eventLoading()).toBe(false);

    service.listEvents.mockReturnValue(of(page([event('event-2')])));
    store.retryEvent();

    expect(service.listEvents).toHaveBeenLastCalledWith(ISSUE.id, {
      request: { limit: 1 },
      query: { ids: ['event-2'] }
    });
    expect(store.eventFailed()).toBe(false);
    expect(store.event()?.id).toBe('event-2');
  });

  it('loads the neighbors of the latest event', () => {
    store.open(ISSUE.id, null);

    expect(service.getEventNeighbors).toHaveBeenCalledExactlyOnceWith(
      ISSUE.id,
      'event-latest'
    );
    expect(store.neighbors()).toEqual(NEIGHBORS);
  });

  it('drops the neighbors of an event that is no longer shown', () => {
    const stale = new Subject<ErrorEventNeighborsResponse>();

    service.getEventNeighbors.mockReturnValue(stale);
    store.open(ISSUE.id, null);
    service.listEvents.mockReturnValue(of(page([event('event-2')])));
    service.getEventNeighbors.mockReturnValue(
      new Subject<ErrorEventNeighborsResponse>()
    );
    store.open(ISSUE.id, 'event-2');
    stale.next(NEIGHBORS);

    expect(store.event()?.id).toBe('event-2');
    expect(store.neighbors()).toBeNull();
  });

  it('keeps the event when its neighbors do not load', () => {
    const error = new HttpErrorResponse({ status: 500 });

    service.getEventNeighbors.mockReturnValue(throwError(() => error));
    store.open(ISSUE.id, null);

    expect(store.event()?.id).toBe('event-latest');
    expect(store.neighbors()).toBeNull();
    expect(notify.error).toHaveBeenCalledExactlyOnceWith(
      error,
      'admin.errorTracking.issue.errorNeighborsFailed'
    );
  });

  it('keeps the status of a failed issue load', () => {
    service.getIssue.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 404 }))
    );

    store.open(ISSUE.id, null);

    expect(store.issue()).toBeNull();
    expect(store.issueError()).toBe(404);
    expect(store.issueLoading()).toBe(false);
  });

  it('forgets the old issue when another one opens', () => {
    store.open(ISSUE.id, null);
    service.getIssue.mockReturnValue(new Subject<ErrorIssueResponse>());

    store.open('issue-2', null);

    expect(store.issue()).toBeNull();
    expect(store.issueLoading()).toBe(true);
  });

  it('loads the issue again after reset', () => {
    store.open(ISSUE.id, null);
    store.reset();
    store.open(ISSUE.id, null);

    expect(service.getIssue).toHaveBeenCalledTimes(2);
  });

  describe('setStatus', () => {
    beforeEach(() => store.open(ISSUE.id, null));

    it('sets the status and reports the change', () => {
      const answer = new Subject<ErrorIssueResponse>();

      service.setStatus.mockReturnValue(answer);

      store.setStatus('resolved');

      expect(service.setStatus).toHaveBeenCalledWith(ISSUE.id, 'resolved');
      expect(store.pendingStatus()).toBe('resolved');

      answer.next({ ...ISSUE, status: 'resolved' });

      expect(store.issue()?.status).toBe('resolved');
      expect(store.pendingStatus()).toBeNull();
      expect(notify.success).toHaveBeenCalledWith(
        'admin.errorTracking.issue.successStatusChanged'
      );
      // The history shows the change.
      expect(service.getSummary).toHaveBeenCalledTimes(2);
    });

    it('a page opened again waits for the change that still runs', () => {
      const answer = new Subject<ErrorIssueResponse>();

      service.setStatus.mockReturnValue(answer);
      store.setStatus('resolved');
      service.getIssue.mockReturnValue(of({ ...ISSUE, status: 'resolved' }));

      const reopened = createEnvironmentInjector(
        [ErrorIssueStore],
        TestBed.inject(EnvironmentInjector)
      ).get(ErrorIssueStore);

      reopened.open(ISSUE.id, null);

      expect(reopened.issueLoading()).toBe(true);

      answer.next({ ...ISSUE, status: 'resolved' });

      expect(reopened.issue()?.status).toBe('resolved');
      expect(reopened.summary()).toEqual(SUMMARY);
    });

    it('refuses a second change while one is in progress', () => {
      service.setStatus.mockReturnValue(new Subject<ErrorIssueResponse>());

      store.setStatus('resolved');
      store.setStatus('ignored');

      expect(service.setStatus).toHaveBeenCalledTimes(1);
    });

    it('sends nothing when the status already holds', () => {
      store.setStatus('unresolved');

      expect(service.setStatus).not.toHaveBeenCalled();
    });

    it('reports a failed change and keeps the old status', () => {
      const error = new HttpErrorResponse({ status: 500 });

      service.setStatus.mockReturnValue(throwError(() => error));

      store.setStatus('ignored');

      expect(store.issue()?.status).toBe('unresolved');
      expect(store.pendingStatus()).toBeNull();
      expect(notify.error).toHaveBeenCalledWith(
        error,
        'admin.errorTracking.issue.errorStatusFailed'
      );
    });
  });
});
