import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardSubtitle,
  MatCardTitle
} from '@angular/material/card';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import {
  MatCell,
  MatCellDef,
  MatColumnDef,
  MatHeaderCell,
  MatHeaderCellDef,
  MatHeaderRow,
  MatHeaderRowDef,
  MatRow,
  MatRowDef,
  MatTable
} from '@angular/material/table';
import { MatSort, MatSortHeader, type Sort } from '@angular/material/sort';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  ERROR_ISSUE_STATUSES,
  ERROR_LEVELS,
  ERROR_SOURCES,
  type ErrorIssueListFilters
} from '@app/shared/constants';
import type { ErrorIssueResponse } from '@app/shared/types';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { RelativeTimePipe } from '@shared/pipes/relative-time.pipe';
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import { bindListToUrl } from '@shared/store/bind-list-to-url';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ResetFiltersButtonComponent } from '@shared/components/reset-filters-button/reset-filters-button.component';
import {
  NxsListFiltersComponent,
  type ListFilterControl
} from '@shared/forms/nxs-list-filters/nxs-list-filters.component';
import { DATA_REGION_LABEL_KEYS } from '@shared/utils/data-region.utils';
import { LayoutService } from '@core/services/layout.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { ErrorIssuesStore } from '../../../store/error-issues.store';
import { issueTags } from '../../../utils/error-event-view';

/**
 * The error issues of the pool that serves the page. A row opens
 * the issue page.
 */
@Component({
  selector: 'nxs-error-issue-list',
  imports: [
    RouterLink,
    LocalizedDatePipe,
    RelativeTimePipe,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardSubtitle,
    MatCardContent,
    MatProgressSpinner,
    MatTooltip,
    MatTable,
    MatColumnDef,
    MatHeaderCell,
    MatHeaderCellDef,
    MatCell,
    MatCellDef,
    MatHeaderRow,
    MatHeaderRowDef,
    MatRow,
    MatRowDef,
    MatSort,
    MatSortHeader,
    InfiniteScrollDirective,
    ListSkeletonComponent,
    ListEmptyComponent,
    ResetFiltersButtonComponent,
    NxsListFiltersComponent,
    TranslocoDirective
  ],
  templateUrl: './error-issue-list.component.html',
  styleUrl: './error-issue-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorIssueListComponent {
  readonly #store = inject(ErrorIssuesStore);
  readonly #authStore = inject(AuthStore);
  protected readonly layout = inject(LayoutService);

  protected readonly regionLabelKey = computed(
    () => DATA_REGION_LABEL_KEYS[this.#authStore.region()]
  );

  readonly rows = this.#store.entities;
  readonly loading = this.#store.loading;
  readonly loadFailed = this.#store.loadFailed;
  readonly hasMore = this.#store.hasMore;
  readonly isLoadingMore = this.#store.isLoadingMore;
  readonly filters = this.#store.filters;
  readonly hasActiveFilters = this.#store.hasActiveFilters;
  readonly busy = computed(
    () => this.#store.loading() || this.#store.isLoadingMore()
  );

  readonly filterControls: readonly ListFilterControl<ErrorIssueListFilters>[] =
    [
      {
        kind: 'text',
        key: 'requestId',
        label: 'admin.errorTracking.filterRequestId'
      },
      {
        kind: 'select',
        key: 'status',
        label: 'admin.errorTracking.filterStatus',
        allLabel: 'common.all',
        options: ERROR_ISSUE_STATUSES.map((value) => ({
          value,
          label: `admin.errorTracking.status.${value}`
        }))
      },
      {
        kind: 'select',
        key: 'level',
        label: 'admin.errorTracking.filterLevel',
        allLabel: 'common.all',
        options: ERROR_LEVELS.map((value) => ({
          value,
          label: `admin.errorTracking.level.${value}`
        }))
      },
      {
        kind: 'select',
        key: 'source',
        label: 'admin.errorTracking.filterSource',
        allLabel: 'common.all',
        options: ERROR_SOURCES.map((value) => ({
          value,
          label: `admin.errorTracking.source.${value}`
        })),
        fitOptions: true
      },
      {
        kind: 'checkbox',
        key: 'regressed',
        label: 'admin.errorTracking.filterRegressed'
      }
    ];

  readonly #list = bindListToUrl(this.#store, { typed: ['requestId'] });
  readonly sortView = this.#list.sortView;

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'chip',
    'wide',
    'medium',
    'narrow',
    'medium',
    'medium',
    'medium'
  ];

  readonly displayedColumns = [
    'level',
    'issue',
    'source',
    'eventCount',
    'lastSeen',
    'createdAt',
    'status'
  ];

  tagsOf(issue: ErrorIssueResponse): { regressed: boolean; isNew: boolean } {
    return issueTags(issue, Date.now());
  }

  applyFilters(filters: ErrorIssueListFilters): void {
    this.#list.setFilters(filters);
  }

  resetFilters(): void {
    this.#list.resetFilters();
  }

  sortData(sort: Sort): void {
    this.#list.setSort(sort.active, sort.direction);
  }

  reload(): void {
    this.#store.load();
  }

  loadMore(): void {
    this.#store.loadMore();
  }
}
