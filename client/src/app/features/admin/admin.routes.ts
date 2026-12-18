import { inject } from '@angular/core';
import type { Routes } from '@angular/router';
import { permissionGuard } from '@features/auth/guards/permission.guard';
import { adminPanelGuard } from './guards/admin-panel.guard';
import { UsersStore } from '@features/users/store/users.store';
import { userRoutes } from '@features/users/users.routes';
import { RolesStore } from './store/roles.store';
import { ResourcesStore } from './store/resources.store';
import { FeatureFlagsAdminStore } from './store/feature-flags-admin.store';
import { BillingInvoicesStore } from './store/billing-invoices.store';
import { BillingSubscriptionsStore } from './store/billing-subscriptions.store';
import { AuditLogStore } from './store/audit-log.store';
import { ErrorIssuesStore } from './store/error-issues.store';
import { ErrorIssueStore } from './store/error-issue.store';
import { ErrorEventsStore } from './store/error-events.store';
import { ERROR_ISSUE_LIST_QUERY } from '@app/shared/constants';
import { listUrlDefaultsGuard } from '@shared/store/list-url-defaults.guard';
import { AuthStore } from '@features/auth/store/auth.store';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { AppRouteSegmentEnum } from '../../app.route-segment.enum';
import { openAdminSections } from './utils/admin-sections';
import { navExempt } from '@core/services/nav-tree';

export const adminRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./components/admin-panel/admin-panel.component').then(
        (c) => c.AdminPanelComponent
      ),
    canActivate: [adminPanelGuard],
    providers: [
      UsersStore,
      RolesStore,
      ResourcesStore,
      FeatureFlagsAdminStore,
      BillingSubscriptionsStore,
      BillingInvoicesStore
    ],
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: () => {
          const authStore = inject(AuthStore);
          const flagsStore = inject(FeatureFlagsStore);
          const [first] = openAdminSections({
            hasPermissions: (check) => authStore.hasPermissions(check),
            isFlagEnabled: (key) => flagsStore.isEnabled(key)()
          });

          return first?.segment ?? `/${AppRouteSegmentEnum.Forbidden}`;
        }
      },
      {
        path: 'users',
        children: [
          ...userRoutes,
          {
            path: ':id/permissions',
            data: navExempt('detail'),
            loadComponent: () =>
              import('@features/users/components/user-permissions/user-permissions.component').then(
                (c) => c.UserPermissionsComponent
              ),
            canActivate: [permissionGuard('read', 'User')]
          }
        ]
      },
      {
        path: 'roles',
        loadComponent: () =>
          import('./components/roles/role-list/role-list.component').then(
            (c) => c.RoleListComponent
          ),
        canActivate: [permissionGuard('read', 'Role')]
      },
      {
        path: 'resources',
        loadComponent: () =>
          import('./components/resources/resource-list/resource-list.component').then(
            (c) => c.ResourceListComponent
          ),
        canActivate: [permissionGuard('read', 'Permission')]
      },
      {
        path: 'feature-flags',
        loadComponent: () =>
          import('./components/feature-flags/feature-flag-list/feature-flag-list.component').then(
            (c) => c.FeatureFlagListComponent
          ),
        canActivate: [permissionGuard('search', 'FeatureFlag')]
      },
      {
        path: 'billing',
        loadComponent: () =>
          import('./components/billing/billing-admin-list.component').then(
            (c) => c.BillingAdminListComponent
          ),
        canActivate: [permissionGuard('search', 'Billing')]
      },
      {
        path: AppRouteSegmentEnum.AuditLog,
        loadComponent: () =>
          import('./components/audit-log/audit-log-list.component').then(
            (c) => c.AuditLogListComponent
          ),
        providers: [AuditLogStore],
        canActivate: [permissionGuard('search', 'AuditLog')]
      },
      {
        // The address of the page before its rename; a saved link still opens it.
        path: 'error-logs',
        pathMatch: 'full',
        data: navExempt('alias'),
        redirectTo: AppRouteSegmentEnum.ErrorTracking
      },
      {
        path: AppRouteSegmentEnum.ErrorTracking,
        canActivate: [permissionGuard('search', 'ErrorTracking')],
        children: [
          {
            path: '',
            loadComponent: () =>
              import('./components/error-tracking/error-issue-list/error-issue-list.component').then(
                (c) => c.ErrorIssueListComponent
              ),
            providers: [ErrorIssuesStore],
            // The page opens on the open errors; a 4xx refusal is a warning.
            canActivate: [
              listUrlDefaultsGuard({
                key: 'errors',
                spec: ERROR_ISSUE_LIST_QUERY,
                filters: { level: 'error', status: 'unresolved' }
              })
            ]
          },
          {
            path: ':id',
            data: navExempt('detail'),
            loadComponent: () =>
              import('./components/error-tracking/error-issue-page/error-issue-page.component').then(
                (c) => c.ErrorIssuePageComponent
              ),
            providers: [ErrorIssueStore, ErrorEventsStore],
            children: [
              { path: '', pathMatch: 'full', redirectTo: 'stack' },
              {
                path: 'stack',
                loadComponent: () =>
                  import('./components/error-tracking/error-event-stack/error-event-stack.component').then(
                    (c) => c.ErrorEventStackComponent
                  )
              },
              {
                path: 'actions',
                loadComponent: () =>
                  import('./components/error-tracking/error-event-actions/error-event-actions.component').then(
                    (c) => c.ErrorEventActionsComponent
                  )
              },
              {
                path: 'context',
                loadComponent: () =>
                  import('./components/error-tracking/error-event-context/error-event-context.component').then(
                    (c) => c.ErrorEventContextComponent
                  )
              },
              {
                path: 'events',
                loadComponent: () =>
                  import('./components/error-tracking/error-event-list/error-event-list.component').then(
                    (c) => c.ErrorEventListComponent
                  )
              }
            ]
          }
        ]
      }
    ]
  }
];
