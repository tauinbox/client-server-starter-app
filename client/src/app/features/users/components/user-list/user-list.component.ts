import type { OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject
} from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { merge } from 'rxjs';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatDivider } from '@angular/material/divider';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import type { Sort } from '@angular/material/sort';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { LayoutService } from '@core/services/layout.service';
import { NotificationsService } from '@core/services/notifications.service';
import { NotifyService } from '@core/services/notify.service';
import type { User, UserSearch } from '../../models/user.types';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { bindListToUrl } from '@shared/store/bind-list-to-url';
import { UsersStore } from '../../store/users.store';
import {
  COLUMN_TO_SORT_MAP,
  SORT_TO_COLUMN_MAP,
  UserTableComponent
} from '../user-table/user-table.component';
import { UserCardListComponent } from '../user-card-list/user-card-list.component';
import {
  NxsListFiltersComponent,
  type ListFilterControl
} from '@shared/forms/nxs-list-filters/nxs-list-filters.component';
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ResetFiltersButtonComponent } from '@shared/components/reset-filters-button/reset-filters-button.component';
import { RoleCatalogService } from '@core/services/role-catalog.service';
import { AuthStore } from '../../../auth/store/auth.store';
import type { RoleAdminResponse } from '@app/shared/types';

@Component({
  selector: 'nxs-user-list',
  imports: [
    MatButton,
    MatIcon,
    MatCard,
    MatCardHeader,
    MatCardContent,
    MatCardTitle,
    MatDivider,
    MatProgressSpinner,
    UserTableComponent,
    UserCardListComponent,
    TranslocoDirective,
    NxsListFiltersComponent,
    InfiniteScrollDirective,
    ListSkeletonComponent,
    ListEmptyComponent,
    ResetFiltersButtonComponent
  ],
  templateUrl: './user-list.component.html',
  styleUrl: './user-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class UserListComponent implements OnInit {
  readonly #usersStore = inject(UsersStore);
  readonly #notify = inject(NotifyService);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #notificationsService = inject(NotificationsService);
  readonly #translocoService = inject(TranslocoService);
  readonly #roleCatalog = inject(RoleCatalogService);
  readonly #authStore = inject(AuthStore);

  readonly layout = inject(LayoutService);

  readonly #list = bindListToUrl(this.#usersStore);

  readonly filters = this.#usersStore.filters;
  readonly hasActiveFilters = this.#usersStore.hasActiveFilters;

  /** The table marks a sort only when it is not the default one. */
  readonly sortView = computed(() => {
    const { active, direction } = this.#list.sortView();

    return { active: SORT_TO_COLUMN_MAP[active] ?? '', direction };
  });

  /** The server refuses the role catalog without this grant. */
  readonly #canReadRoles = computed(() =>
    this.#authStore.hasPermissions({ action: 'read', subject: 'Role' })
  );

  readonly #catalog = rxResource({
    params: () => this.#canReadRoles() || undefined,
    stream: () => this.#roleCatalog.getAll()
  });

  readonly roles = computed<RoleAdminResponse[]>(() =>
    this.#catalog.hasValue() ? this.#catalog.value() : []
  );

  // A link can carry a role that the catalog does not hold or did not load yet.
  // The reader must see it and be able to clear it.
  readonly #roleNames = computed<readonly string[]>(() => {
    const names = this.roles().map(({ name }) => name);
    const { role } = this.filters();

    return role && !names.includes(role) ? [...names, role] : names;
  });

  readonly #roleControls = computed<ListFilterControl<UserSearch>[]>(() => {
    const names = this.#roleNames();

    return this.#canReadRoles() || names.length > 0
      ? [
          {
            kind: 'select',
            key: 'role',
            label: 'users.list.filterRole',
            allLabel: 'users.list.roleAll',
            options: names.map((name) => ({
              value: name,
              label: name,
              literal: true
            }))
          }
        ]
      : [];
  });

  readonly filterControls = computed<readonly ListFilterControl<UserSearch>[]>(
    () => [
      ...this.#roleControls(),
      {
        kind: 'select',
        key: 'isActive',
        label: 'users.list.filterStatus',
        allLabel: 'users.list.statusAll',
        options: [
          { value: true, label: 'common.active' },
          { value: false, label: 'common.inactive' }
        ]
      },
      {
        kind: 'select',
        key: 'isEmailVerified',
        label: 'users.list.filterEmail',
        allLabel: 'users.list.statusAll',
        options: [
          { value: true, label: 'users.list.emailVerified' },
          { value: false, label: 'users.list.emailNotVerified' }
        ]
      },
      {
        kind: 'select',
        key: 'mfaEnabled',
        label: 'users.list.filterMfa',
        allLabel: 'users.list.statusAll',
        options: [
          { value: true, label: 'users.list.mfaOn' },
          { value: false, label: 'users.list.mfaOff' }
        ]
      },
      {
        kind: 'select',
        key: 'isLocked',
        label: 'users.list.filterLock',
        allLabel: 'users.list.statusAll',
        options: [
          { value: true, label: 'users.list.locked' },
          { value: false, label: 'users.list.notLocked' }
        ]
      },
      {
        kind: 'select',
        key: 'hasPassword',
        label: 'users.list.filterSignIn',
        allLabel: 'users.list.statusAll',
        options: [
          { value: true, label: 'users.list.signInPassword' },
          { value: false, label: 'users.list.signInOAuthOnly' }
        ]
      },
      {
        kind: 'checkbox',
        key: 'includeDeleted',
        label: 'users.list.filterIncludeDeleted'
      }
    ]
  );

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'narrow',
    'wide',
    'medium',
    'chip',
    'chip',
    'medium',
    'actions'
  ];

  readonly loading = this.#usersStore.loading;
  readonly loadFailed = this.#usersStore.loadFailed;
  readonly displayedUsers = this.#usersStore.displayedUsers;
  readonly hasMore = this.#usersStore.hasMore;
  readonly isLoadingMore = this.#usersStore.isLoadingMore;
  readonly stale = this.#usersStore.stale;
  readonly busy = computed(
    () => this.#usersStore.loading() || this.#usersStore.isLoadingMore()
  );

  loadMore(): void {
    this.#usersStore.loadMore();
  }

  ngOnInit(): void {
    this.#notificationsService.userCrudEvents$
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((event) => this.#usersStore.applyUserEvent(event));
    // The server keeps no event history, so a change made while the stream
    // was down is lost: the list can be stale after any reconnect.
    merge(
      this.#notificationsService.userListStale$,
      this.#notificationsService.reconnected$
    )
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe(() => this.#usersStore.markStale());
  }

  refresh(): void {
    this.#usersStore.load();
  }

  sortData(sort: Sort): void {
    this.#list.setSort(COLUMN_TO_SORT_MAP[sort.active] ?? '', sort.direction);
  }

  applyFilters(filters: UserSearch): void {
    this.#list.setFilters(filters);
  }

  resetFilters(): void {
    this.#list.resetFilters();
  }

  confirmDelete(user: User): void {
    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'users.list.confirmDeleteTitle'
        ),
        message: this.#translocoService.translate(
          'users.list.confirmDeleteMessage',
          { name: user.name }
        ),
        confirmButton: this.#translocoService.translate('common.delete'),
        cancelButton: this.#translocoService.translate('common.cancel'),
        icon: 'warning'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((result) => {
        if (result) {
          this.#deleteUser(user.id);
        }
      });
  }

  confirmRestore(user: User): void {
    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'users.list.confirmRestoreTitle'
        ),
        message: this.#translocoService.translate(
          'users.list.confirmRestoreMessage',
          { name: user.name }
        ),
        confirmButton: this.#translocoService.translate(
          'users.list.actionRestore'
        ),
        cancelButton: this.#translocoService.translate('common.cancel')
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((result) => {
        if (result) {
          this.#restoreUser(user.id);
        }
      });
  }

  #restoreUser(id: string): void {
    this.#usersStore
      .restoreUser(id)
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.#notify.success('users.list.successRestored');
        },
        error: (err: HttpErrorResponse) => {
          this.#notify.error(err, 'users.list.errorRestoreFailed');
        }
      });
  }

  #deleteUser(id: string): void {
    this.#usersStore
      .deleteUser(id)
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.#notify.success('users.list.successDeleted');
        },
        error: (err: HttpErrorResponse) => {
          this.#notify.error(err, 'users.list.errorDeleteFailed');
        }
      });
  }
}
