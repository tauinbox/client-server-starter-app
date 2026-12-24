import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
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
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import { bindListToUrl } from '@shared/store/bind-list-to-url';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { LayoutService } from '@core/services/layout.service';
import { ErrorEventsStore } from '../../../store/error-events.store';
import { ErrorIssueStore } from '../../../store/error-issue.store';
import { eventBrowser } from '../../../utils/error-event-view';

/** The All events tab: the stored events of the issue, newest first; a row opens it in the tabs. */
@Component({
  selector: 'nxs-error-event-list',
  imports: [
    RouterLink,
    LocalizedDatePipe,
    MatProgressSpinner,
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
    TranslocoDirective
  ],
  templateUrl: './error-event-list.component.html',
  styleUrl: './error-event-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ErrorEventListComponent {
  readonly #store = inject(ErrorEventsStore);
  readonly #issueStore = inject(ErrorIssueStore);
  protected readonly layout = inject(LayoutService);

  readonly rows = computed(() =>
    this.#store
      .entities()
      .map((event) => ({ ...event, browser: eventBrowser(event.payload) }))
  );

  readonly loading = this.#store.loading;
  readonly loadFailed = this.#store.loadFailed;
  readonly hasMore = this.#store.hasMore;
  readonly isLoadingMore = this.#store.isLoadingMore;
  readonly busy = computed(
    () => this.#store.loading() || this.#store.isLoadingMore()
  );

  readonly shownId = computed(() => this.#issueStore.event()?.id ?? null);

  readonly #list = bindListToUrl(this.#store);
  readonly sortView = this.#list.sortView;

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'medium',
    'medium',
    'medium',
    'wide',
    'wide'
  ];

  readonly displayedColumns = [
    'createdAt',
    'release',
    'browser',
    'requestId',
    'userId'
  ];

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
