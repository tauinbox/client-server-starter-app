import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  ViewContainerRef
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LayoutService } from '@core/services/layout.service';
import { TemplateRowOfDirective } from '@shared/directives/template-row-of.directive';
import { LocalizedDatePipe } from '@shared/pipes/localized-date.pipe';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatIconButton } from '@angular/material/button';
import { CreateButtonComponent } from '@shared/components/create-button/create-button.component';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { MatChip } from '@angular/material/chips';
import { MatDialog } from '@angular/material/dialog';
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
import { InfiniteScrollDirective } from '@shared/directives/infinite-scroll.directive';
import { bindListToUrl } from '@shared/store/bind-list-to-url';
import {
  ListSkeletonComponent,
  type ListSkeletonCell
} from '@shared/components/list-skeleton/list-skeleton.component';
import { ListEmptyComponent } from '@shared/components/list-empty/list-empty.component';
import { ResetFiltersButtonComponent } from '@shared/components/reset-filters-button/reset-filters-button.component';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import type { RoleAdminResponse } from '@app/shared/types';
import type { RoleListQuery } from '@app/shared/constants';
import {
  NxsListFiltersComponent,
  type ListFilterControl
} from '@shared/forms/nxs-list-filters/nxs-list-filters.component';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { AuthService } from '@features/auth/services/auth.service';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { DialogSize, dialogSizeConfig } from '@shared/utils/dialog.utils';
import { RolesStore } from '../../../store/roles.store';
import type { RoleFormDialogData } from '../role-form-dialog/role-form-dialog.component';
import { RoleFormDialogComponent } from '../role-form-dialog/role-form-dialog.component';
import type { RolePermissionsDialogData } from '../role-permissions-dialog/role-permissions-dialog.component';
import { RolePermissionsDialogComponent } from '../role-permissions-dialog/role-permissions-dialog.component';

@Component({
  selector: 'nxs-role-list',
  imports: [
    NgTemplateOutlet,
    TemplateRowOfDirective,
    LocalizedDatePipe,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardContent,
    MatIconButton,
    CreateButtonComponent,
    MatIcon,
    MatProgressSpinner,
    MatTooltip,
    MatChip,
    MatTable,
    MatColumnDef,
    MatHeaderCell,
    MatCellDef,
    MatHeaderRow,
    MatRow,
    MatHeaderCellDef,
    MatHeaderRowDef,
    MatRowDef,
    MatCell,
    MatSort,
    MatSortHeader,
    InfiniteScrollDirective,
    ListSkeletonComponent,
    ListEmptyComponent,
    ResetFiltersButtonComponent,
    NxsListFiltersComponent,
    TranslocoDirective
  ],
  templateUrl: './role-list.component.html',
  styleUrl: './role-list.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RoleListComponent {
  readonly #rolesStore = inject(RolesStore);
  readonly #dialog = inject(MatDialog);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #notify = inject(NotifyService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #authService = inject(AuthService);
  readonly #translocoService = inject(TranslocoService);
  readonly #viewContainerRef = inject(ViewContainerRef);
  protected readonly authStore = inject(AuthStore);

  protected readonly layout = inject(LayoutService);

  readonly loading = this.#rolesStore.loading;
  readonly loadFailed = this.#rolesStore.loadFailed;
  readonly hasMore = this.#rolesStore.hasMore;
  readonly isLoadingMore = this.#rolesStore.isLoadingMore;
  readonly busy = computed(
    () => this.#rolesStore.loading() || this.#rolesStore.isLoadingMore()
  );

  reload(): void {
    this.#rolesStore.load();
  }

  loadMore(): void {
    this.#rolesStore.loadMore();
  }

  readonly roles = this.#rolesStore.entities;
  readonly filters = this.#rolesStore.filters;
  readonly hasActiveFilters = this.#rolesStore.hasActiveFilters;

  readonly filterControls: readonly ListFilterControl<RoleListQuery>[] = [
    {
      kind: 'select',
      key: 'isSystem',
      label: 'admin.roles.tableHeaderType',
      allLabel: 'common.all',
      options: [
        { value: true, label: 'admin.roles.typeSystem' },
        { value: false, label: 'admin.roles.typeCustom' }
      ]
    }
  ];

  readonly #list = bindListToUrl(this.#rolesStore);
  readonly sortView = this.#list.sortView;

  applyFilters(filters: RoleListQuery): void {
    this.#list.setFilters(filters);
  }

  resetFilters(): void {
    this.#list.resetFilters();
  }

  sortData(sort: Sort): void {
    this.#list.setSort(sort.active, sort.direction);
  }

  readonly skeletonCells: readonly ListSkeletonCell[] = [
    'medium',
    'wide',
    'chip',
    'medium',
    'actions'
  ];

  /** On a handset the type stands under the name: three columns do not fit. */
  readonly displayedColumns = computed(() =>
    this.layout.isHandset()
      ? ['name', 'description', 'createdAt', 'actions']
      : ['name', 'description', 'type', 'createdAt', 'actions']
  );

  readonly canCreate = computed(() =>
    this.authStore.hasPermissions({ action: 'create', subject: 'Role' })
  );

  canUpdate(role: RoleAdminResponse): boolean {
    return this.authStore.hasPermissions({
      action: 'update',
      subject: 'Role',
      instance: role
    });
  }

  canDelete(role: RoleAdminResponse): boolean {
    return this.authStore.hasPermissions({
      action: 'delete',
      subject: 'Role',
      instance: role
    });
  }

  openCreateDialog(): void {
    this.#openFormDialog({}, 'admin.roles.successCreated');
  }

  openEditDialog(role: RoleAdminResponse): void {
    this.#openFormDialog({ role }, 'admin.roles.successUpdated');
  }

  #openFormDialog(data: RoleFormDialogData, successKey: string): void {
    this.#dialog
      .open(RoleFormDialogComponent, {
        ...dialogSizeConfig(DialogSize.Form),
        viewContainerRef: this.#viewContainerRef,
        data
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((saved: RoleAdminResponse | undefined) => {
        if (saved) this.#notify.success(successKey);
      });
  }

  openPermissionsDialog(role: RoleAdminResponse): void {
    const data: RolePermissionsDialogData = {
      role,
      readonly: !this.canUpdate(role)
    };

    this.#dialog
      .open(RolePermissionsDialogComponent, {
        ...dialogSizeConfig(DialogSize.Wide),
        panelClass: 'app-dialog-flush-content',
        data
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((changed: boolean | undefined) => {
        if (changed) {
          this.#notify.success('admin.roles.permissionsUpdated');
          void this.#authService.fetchPermissions();
        }
      });
  }

  confirmDelete(role: RoleAdminResponse): void {
    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'admin.roles.confirmDeleteTitle'
        ),
        message: this.#translocoService.translate(
          'admin.roles.confirmDeleteMessage',
          { name: role.name }
        ),
        confirmButton: this.#translocoService.translate('common.delete'),
        cancelButton: this.#translocoService.translate('common.cancel'),
        icon: 'warning'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed: boolean | undefined) => {
        if (confirmed) {
          this.#rolesStore
            .deleteRole(role.id)
            .pipe(takeUntilDestroyed(this.#destroyRef))
            .subscribe({
              next: () => {
                this.#notify.success('admin.roles.successDeleted');
              },
              error: (err) => {
                this.#notify.error(err, 'admin.roles.errorDeleteFailed');
              }
            });
        }
      });
  }
}
