import type { MockInstance } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { MatSnackBar } from '@angular/material/snack-bar';
import { DEFAULT_CURSOR_PAGE_SIZE } from '@app/shared/constants';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { errorInterceptor } from '@core/interceptors/error.interceptor';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { ErrorEventsStore } from './error-events.store';
import { ErrorIssueStore } from './error-issue.store';
import { ErrorIssuesStore } from './error-issues.store';

const ISSUES_API = '/api/v1/admin/error-tracking/issues';
const ISSUE_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';

describe('Error tracking requests through the error interceptor', () => {
  let httpMock: HttpTestingController;
  let notifyError: MockInstance<NotifyService['error']>;

  const emptyPage = {
    data: [],
    meta: { nextCursor: null, hasMore: false, limit: DEFAULT_CURSOR_PAGE_SIZE }
  };

  function refuse(method: string, url: string): void {
    httpMock
      .expectOne((request) => request.method === method && request.url === url)
      .flush(
        { message: 'Refused', statusCode: 409 },
        { status: 409, statusText: 'Conflict' }
      );
  }

  function answerSummary(): void {
    httpMock.expectOne(`${ISSUES_API}/${ISSUE_ID}/summary`).flush({});
  }

  // The interceptor shows its message in a later macrotask.
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve));
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TranslocoTestingModuleWithLangs],
      providers: [
        provideHttpClient(withInterceptors([errorInterceptor])),
        provideHttpClientTesting(),
        ErrorIssuesStore,
        ErrorIssueStore,
        ErrorEventsStore,
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        {
          provide: AuthStore,
          useValue: { setRules: vi.fn(), setMfaMandatory: vi.fn() }
        }
      ]
    });
    httpMock = TestBed.inject(HttpTestingController);
    notifyError = vi.spyOn(TestBed.inject(NotifyService), 'error');
  });

  afterEach(() => httpMock.verify());

  it('a refused issue list shows one notification', async () => {
    TestBed.inject(ErrorIssuesStore).load();
    refuse('GET', ISSUES_API);
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 409 }),
      'admin.errorTracking.errorLoadFailed'
    );
  });

  it('opens the event of the URL by its id', () => {
    TestBed.inject(ErrorIssueStore).open(ISSUE_ID, EVENT_ID);
    answerSummary();

    httpMock.expectOne(`${ISSUES_API}/${ISSUE_ID}`).flush({});
    const events = httpMock.expectOne(
      (request) => request.url === `${ISSUES_API}/${ISSUE_ID}/events`
    );

    expect(events.request.params.get('ids')).toBe(EVENT_ID);
    expect(events.request.params.get('limit')).toBe('1');
    events.flush(emptyPage);
  });

  it('lists the events of the open issue', async () => {
    TestBed.inject(ErrorIssueStore).open(ISSUE_ID, null);
    answerSummary();
    httpMock.expectOne(`${ISSUES_API}/${ISSUE_ID}`).flush({});
    httpMock
      .expectOne(
        (request) => request.url === `${ISSUES_API}/${ISSUE_ID}/events`
      )
      .flush(emptyPage);

    TestBed.inject(ErrorEventsStore).load();
    refuse('GET', `${ISSUES_API}/${ISSUE_ID}/events`);
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 409 }),
      'admin.errorTracking.events.errorLoadFailed'
    );
  });

  it('a refused status change shows one notification', async () => {
    const issue = TestBed.inject(ErrorIssueStore);

    issue.open(ISSUE_ID, null);
    answerSummary();
    httpMock
      .expectOne(`${ISSUES_API}/${ISSUE_ID}`)
      .flush({ id: ISSUE_ID, status: 'unresolved' });
    httpMock
      .expectOne(
        (request) => request.url === `${ISSUES_API}/${ISSUE_ID}/events`
      )
      .flush(emptyPage);

    issue.setStatus('resolved');
    const patch = httpMock.expectOne(`${ISSUES_API}/${ISSUE_ID}`);

    expect(patch.request.method).toBe('PATCH');
    expect(patch.request.body).toEqual({ status: 'resolved' });
    patch.flush(
      { message: 'Refused', statusCode: 409 },
      { status: 409, statusText: 'Conflict' }
    );
    await settle();

    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError).toHaveBeenCalledWith(
      expect.objectContaining({ status: 409 }),
      'admin.errorTracking.issue.errorStatusFailed'
    );
  });
});
