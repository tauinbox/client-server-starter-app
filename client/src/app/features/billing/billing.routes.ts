import type { Routes } from '@angular/router';
import { authGuard } from '@features/auth/guards/auth.guard';
import { navExempt } from '@core/services/nav-tree';
import { AppRouteSegmentEnum } from '../../app.route-segment.enum';
import { billingAvailableGuard } from './guards/billing-available.guard';
import { SubscriptionCancelService } from './services/subscription-cancel.service';
import { BillingStore } from './store/billing.store';

export const billingRoutes: Routes = [
  {
    path: '',
    canActivate: [billingAvailableGuard],
    providers: [BillingStore, SubscriptionCancelService],
    children: [
      {
        path: '',
        pathMatch: 'full',
        redirectTo: AppRouteSegmentEnum.BillingPlans
      },
      {
        // Public pricing page (anonymous pricing included).
        path: AppRouteSegmentEnum.BillingPlans,
        loadComponent: () =>
          import('./components/pricing-page/pricing-page.component').then(
            (c) => c.PricingPageComponent
          )
      },
      {
        // Reached through the bell of the header.
        path: AppRouteSegmentEnum.BillingNotifications,
        data: navExempt('entry'),
        canActivate: [authGuard],
        loadComponent: () =>
          import('./components/notifications-page/notifications-page.component').then(
            (c) => c.NotificationsPageComponent
          )
      },
      {
        path: AppRouteSegmentEnum.BillingSettings,
        canActivate: [authGuard],
        loadComponent: () =>
          import('./components/billing-settings/billing-settings.component').then(
            (c) => c.BillingSettingsComponent
          )
      },
      {
        path: AppRouteSegmentEnum.BillingSuccess,
        canActivate: [authGuard],
        data: { mode: 'success', ...navExempt('flow') },
        loadComponent: () =>
          import('./components/checkout-return/checkout-return.component').then(
            (c) => c.CheckoutReturnComponent
          )
      },
      {
        path: AppRouteSegmentEnum.BillingCancel,
        canActivate: [authGuard],
        data: { mode: 'cancel', ...navExempt('flow') },
        loadComponent: () =>
          import('./components/checkout-return/checkout-return.component').then(
            (c) => c.CheckoutReturnComponent
          )
      }
    ]
  }
];
