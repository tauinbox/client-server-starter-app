import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NEVER, of } from 'rxjs';
import type {
  CursorPaginatedResponse,
  ErrorEventNeighborsResponse,
  ErrorEventResponse,
  ErrorIssueResponse
} from '@app/shared/types';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { ErrorTrackingAdminService } from '../../../services/error-tracking-admin.service';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { ErrorIssuePageComponent } from './error-issue-page.component';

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
  firstRelease: 'b41c9d0',
  lastRelease: '7ed4e7a',
  regressedAt: null,
  regressedRelease: null
};

const EVENT: ErrorEventResponse = {
  id: '0f3a9c12-4b7e-4d21-9e8a-55c1d2e3f4a6',
  issueId: ISSUE.id,
  createdAt: '2026-12-15T10:27:41.000Z',
  release: '7ed4e7a',
  requestId: null,
  userId: null,
  payload: { message: 'boom' }
};

const EVENTS: CursorPaginatedResponse<ErrorEventResponse> = {
  data: [EVENT],
  meta: { nextCursor: null, hasMore: false, limit: 1 }
};

describe('ErrorIssuePageComponent', () => {
  const service = {
    getIssue: vi.fn(),
    getSummary: vi.fn(),
    listEvents: vi.fn(),
    getEventNeighbors: vi.fn(),
    setStatus: vi.fn()
  };

  beforeEach(() => {
    vi.resetAllMocks();
    service.getIssue.mockReturnValue(of(ISSUE));
    service.getSummary.mockReturnValue(NEVER);
    service.listEvents.mockReturnValue(of(EVENTS));
    service.getEventNeighbors.mockReturnValue(NEVER);
    TestBed.configureTestingModule({
      imports: [ErrorIssuePageComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        ErrorIssueStore,
        { provide: ErrorTrackingAdminService, useValue: service },
        {
          provide: NotifyService,
          useValue: { success: vi.fn(), error: vi.fn() }
        },
        { provide: AuthStore, useValue: { hasPermissions: () => false } }
      ]
    });
  });

  it('shows the short id of the shown event', async () => {
    const fixture = TestBed.createComponent(ErrorIssuePageComponent);

    fixture.componentRef.setInput('id', ISSUE.id);
    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;

    expect(element.querySelector('.event-id')?.textContent?.trim()).toBe(
      'event 0f3a...f4a6'
    );
  });

  it('shows the release of the first and of the last event', async () => {
    const fixture = TestBed.createComponent(ErrorIssuePageComponent);

    fixture.componentRef.setInput('id', ISSUE.id);
    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;
    const [, firstSeen, lastSeen] = [
      ...element.querySelectorAll('.issue-facts dd')
    ].map((fact) => fact.textContent);

    expect(firstSeen).toContain('release b41c9d0');
    expect(lastSeen).toContain('release 7ed4e7a');
  });

  it('opens the previous event and ignores the next button of the newest one', async () => {
    service.getEventNeighbors.mockReturnValue(
      of({
        previousId: 'event-older',
        nextId: null
      } satisfies ErrorEventNeighborsResponse)
    );
    const navigate = vi
      .spyOn(TestBed.inject(Router), 'navigate')
      .mockResolvedValue(true);
    const fixture = TestBed.createComponent(ErrorIssuePageComponent);

    fixture.componentRef.setInput('id', ISSUE.id);
    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;
    const [previous, next] =
      element.querySelectorAll<HTMLButtonElement>('.event-nav button');

    expect(next.getAttribute('aria-disabled')).toBe('true');
    next.click();
    expect(navigate).not.toHaveBeenCalled();

    previous.click();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      [],
      expect.objectContaining({
        queryParams: { event: 'event-older' },
        queryParamsHandling: 'merge'
      })
    );
  });

  it('names the release of the regression, not the last release', async () => {
    service.getIssue.mockReturnValue(
      of({
        ...ISSUE,
        lastRelease: 'rel-c',
        regressedAt: '2026-12-15T10:00:00.000Z',
        regressedRelease: 'rel-b'
      } satisfies ErrorIssueResponse)
    );
    const fixture = TestBed.createComponent(ErrorIssuePageComponent);

    fixture.componentRef.setInput('id', ISSUE.id);
    await fixture.whenStable();

    const element: HTMLElement = fixture.nativeElement;

    expect(
      element.querySelector('.issue-tag.regressed')?.textContent?.trim()
    ).toBe('Regression: came back in release rel-b');
  });
});
