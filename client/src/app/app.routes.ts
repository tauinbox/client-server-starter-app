import { inject } from '@angular/core';
import type { Routes } from '@angular/router';
import { authGuard } from '@features/auth/guards/auth.guard';
import { guestGuard } from '@features/auth/guards/guest.guard';
import { residenceGuard } from '@features/auth/guards/residence.guard';
import { SidenavStateService } from '@core/services/sidenav-state.service';
import { navExempt } from '@core/services/nav-tree';
import { AuthStore } from '@features/auth/store/auth.store';
import { legalDocumentGuard } from '@features/legal/guards/legal-document.guard';
import { AppRouteSegmentEnum } from './app.route-segment.enum';
import { UsersStore } from '@features/users/store/users.store';
import { userRoutes } from '@features/users/users.routes';

export const routes: Routes = [
  {
    path: '',
    // Anonymous → /login without returnUrl, so post-login the root re-resolves
    // with full permissions instead of baking /profile into the query string.
    redirectTo: () => {
      const authStore = inject(AuthStore);

      if (!authStore.isAuthenticated()) {
        return `/${AppRouteSegmentEnum.Login}`;
      }

      return inject(SidenavStateService).defaultRoute();
    },
    pathMatch: 'full'
  },
  {
    path: AppRouteSegmentEnum.Login,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/login/login.component').then(
        (c) => c.LoginComponent
      ),
    canActivate: [guestGuard]
  },
  {
    path: AppRouteSegmentEnum.Register,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/register/register.component').then(
        (c) => c.RegisterComponent
      ),
    canActivate: [guestGuard]
  },
  {
    path: AppRouteSegmentEnum.Profile,
    data: navExempt('entry'),
    loadComponent: () =>
      import('./features/auth/components/profile/profile.component').then(
        (c) => c.ProfileComponent
      ),
    canActivate: [authGuard]
  },
  {
    path: AppRouteSegmentEnum.Residence,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/residence/residence.component').then(
        (c) => c.ResidenceComponent
      ),
    canActivate: [residenceGuard]
  },
  {
    path: AppRouteSegmentEnum.Users,
    data: navExempt('alias'),
    providers: [UsersStore],
    children: userRoutes
  },
  {
    path: AppRouteSegmentEnum.Admin,
    loadChildren: () =>
      import('./features/admin/admin.routes').then((r) => r.adminRoutes)
  },
  {
    path: AppRouteSegmentEnum.Billing,
    loadChildren: () =>
      import('./features/billing/billing.routes').then((r) => r.billingRoutes)
  },
  {
    // Reached through the bell of the header.
    path: AppRouteSegmentEnum.Notifications,
    data: navExempt('entry'),
    loadComponent: () =>
      import('./features/notifications/components/notifications-page/notifications-page.component').then(
        (c) => c.NotificationsPageComponent
      ),
    canActivate: [authGuard]
  },
  {
    path: AppRouteSegmentEnum.OAuthCallback,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/oauth-callback/oauth-callback.component').then(
        (c) => c.OAuthCallbackComponent
      )
  },
  {
    path: AppRouteSegmentEnum.VerifyEmail,
    data: { action: 'verifyEmail', ...navExempt('flow') },
    loadComponent: () =>
      import('./features/auth/components/mailed-token/mailed-token.component').then(
        (c) => c.MailedTokenComponent
      )
  },
  {
    path: AppRouteSegmentEnum.ConfirmEmailChange,
    data: { action: 'confirmEmailChange', ...navExempt('flow') },
    loadComponent: () =>
      import('./features/auth/components/mailed-token/mailed-token.component').then(
        (c) => c.MailedTokenComponent
      )
  },
  {
    path: AppRouteSegmentEnum.ForgotPassword,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/forgot-password/forgot-password.component').then(
        (c) => c.ForgotPasswordComponent
      ),
    canActivate: [guestGuard]
  },
  {
    path: AppRouteSegmentEnum.ResetPassword,
    data: navExempt('flow'),
    loadComponent: () =>
      import('./features/auth/components/reset-password/reset-password.component').then(
        (c) => c.ResetPasswordComponent
      ),
    canActivate: [guestGuard]
  },
  {
    path: AppRouteSegmentEnum.Forbidden,
    data: navExempt('fallback'),
    loadComponent: () =>
      import('./features/auth/components/forbidden/forbidden.component').then(
        (c) => c.ForbiddenComponent
      )
  },
  {
    path: `${AppRouteSegmentEnum.Legal}/:jurisdiction/:kind`,
    data: navExempt('entry'),
    canMatch: [legalDocumentGuard],
    loadComponent: () =>
      import('./features/legal/components/legal-document/legal-document.component').then(
        (c) => c.LegalDocumentComponent
      )
  },
  {
    path: AppRouteSegmentEnum.Any,
    data: navExempt('fallback'),
    loadComponent: () =>
      import('./core/components/page-not-found/page-not-found.component').then(
        (c) => c.PageNotFoundComponent
      )
  }
];
