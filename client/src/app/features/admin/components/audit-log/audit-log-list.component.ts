import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal
} from '@angular/core';
import { JsonPipe } from '@angular/common';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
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
  AUDIT_LOG_LIST_QUERY,
  type AuditLogListQuery
} from '@app/shared/constants';
import type { AuditLogResponse } from '@app/shared/types';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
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
import { LayoutService } from '@core/services/layout.service';
import { AuditLogStore } from '../../store/audit-log.store';
import { auditActionOptions } from './audit-action-groups';

/**
 * The audit log of the pool that serves the page, newest first. A row opens
 * its details, the actor id and the request id below it.
 */
@Component({
  selector: 'nxs-audit-log-list',
  imports: [
    JsonPipe,
    LocalizedDatePipe,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardContent,
    MatIconButton,
    MatIcon,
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
  templateUrl: './audit-log-list.component.html',
  styleUrl: './audit-log-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AuditLogListComponent {
  readonly #store = inject(AuditLogStore);
  protected readonly layout = inject(LayoutService);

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

  readonly filterControls: readonly ListFilterControl<AuditLogListQuery>[] = [
    {
      kind: 'select',
      key: 'action',
      label: 'admin.auditLog.filterAction',
      allLabel: 'common.all',
      options: auditActionOptions(AUDIT_LOG_LIST_QUERY.filters.action.values),
      fitOptions: true
    }
  ];

  readonly #list = bindListToUrl(this.#store);
  readonly sortView = this.#list.sortView;

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'medium',
    'medium',
    'wide',
    'wide',
    'narrow',
    'actions'
  ];

  readonly displayedColumns = [
    'createdAt',
    'action',
    'actor',
    'target',
    'ipAddress',
    'expand'
  ];

  /** The id of the row whose details are open. */
  readonly expandedId = signal<string | null>(null);

  applyFilters(filters: AuditLogListQuery): void {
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

  toggle(row: AuditLogResponse): void {
    this.expandedId.update((id) => (id === row.id ? null : row.id));
  }
}
