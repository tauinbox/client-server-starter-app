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
      }
    ]
  }
];
