import type { Routes } from '@angular/router';
import { permissionGuard } from '@features/auth/guards/permission.guard';
import { navExempt } from '@core/services/nav-tree';

export const userRoutes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./components/user-list/user-list.component').then(
        (c) => c.UserListComponent
      ),
    canActivate: [permissionGuard('search', 'User')]
  },
  {
    path: ':id',
    data: navExempt('detail'),
    loadComponent: () =>
      import('./components/user-detail/user-detail.component').then(
        (c) => c.UserDetailComponent
      ),
    canActivate: [permissionGuard('read', 'User')]
  },
  {
    path: ':id/edit',
    data: navExempt('detail'),
    loadComponent: () =>
      import('./components/user-edit/user-edit.component').then(
        (c) => c.UserEditComponent
      ),
    canActivate: [permissionGuard('update', 'User')]
  }
];
