import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { HOME_DATA_REGION, type DataRegion } from '@app/shared/constants';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { TranslocoTestingModuleWithLangs } from '../../../../../../test-utils/transloco-testing';
import { ErrorTrackingAdminService } from '../../../services/error-tracking-admin.service';
import { ErrorIssuesStore } from '../../../store/error-issues.store';
import { ErrorIssueListComponent } from './error-issue-list.component';

describe('ErrorIssueListComponent', () => {
  const region = signal<DataRegion>(HOME_DATA_REGION);

  beforeEach(() => {
    const listIssues = vi.fn().mockReturnValue(
      of({
        data: [],
        meta: { nextCursor: null, hasMore: false, limit: 20 }
      })
    );

    TestBed.configureTestingModule({
      imports: [ErrorIssueListComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        ErrorIssuesStore,
        { provide: ErrorTrackingAdminService, useValue: { listIssues } },
        { provide: NotifyService, useValue: { error: vi.fn() } },
        { provide: AuthStore, useValue: { region } }
      ]
    });
  });

  it.each<[DataRegion, string]>([
    ['intl', 'International'],
    ['ru', 'Russia']
  ])('names the region of the session %s in the subtitle', async (id, name) => {
    region.set(id);
    const fixture = TestBed.createComponent(ErrorIssueListComponent);

    await fixture.whenStable();

    const host: HTMLElement = fixture.nativeElement;

    expect(host.querySelector('mat-card-subtitle')?.textContent?.trim()).toBe(
      `Region: ${name}. Events are kept 30 days and grouped by the error signature.`
    );
  });
});
