import { computed, effect, inject, Injectable, signal } from '@angular/core';
import { AuthStore } from '@features/auth/store/auth.store';
import { canAccessAdminPanel } from '@features/admin/utils/can-access-admin-panel';
import { isAdminSectionOpen } from '@features/admin/utils/admin-sections';
import { ADMIN_SECTIONS } from '@features/auth/casl/admin-panel-checks';
import type { PermissionCheck } from '@features/auth/casl/app-ability';
import { type NavRoot, visibleNavItems } from './nav-tree';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { BILLING_FLAG_KEY } from '@app/shared/constants';
import { AppRouteSegmentEnum } from '../../app.route-segment.enum';
import { LayoutService } from './layout.service';
import { LocalStorageService } from './local-storage.service';

const WIDE_KEY = (userId: string) => `sidenav_wide_${userId}`;

// Widths come from the custom properties published in styles/layout/_sidenav.scss
// so the drawer, the content offset and the rail itself share one definition.
const NAV_WIDTH_NARROW = 'var(--nav-width-narrow)';
const NAV_WIDTH_WIDE = 'var(--nav-width-wide)';

@Injectable({ providedIn: 'root' })
export class SidenavStateService {
  readonly #storage = inject(LocalStorageService);
  readonly #authStore = inject(AuthStore);
  readonly #layout = inject(LayoutService);
  readonly #flagsStore = inject(FeatureFlagsStore);

  readonly #isWide = signal(false);
  readonly #mobileOpen = signal(false);

  // Delegate to LayoutService so all responsive logic funnels through a single
  // source. The API name stays `isMobile` to avoid churn in sidenav callers.
  readonly isMobile = computed(() => this.#layout.isHandset());

  /** The handset drawer is always wide; the stored choice is for the rail. */
  readonly isWide = computed(() => this.isMobile() || this.#isWide());

  readonly sidenavOpened = computed(() => {
    if (this.isMobile()) return this.#mobileOpen();

    return true;
  });

  readonly width = computed(() =>
    this.isWide() ? NAV_WIDTH_WIDE : NAV_WIDTH_NARROW
  );

  readonly #billingEnabled = this.#flagsStore.isEnabled(BILLING_FLAG_KEY);

  readonly #sectionAccess = {
    hasPermissions: (check: PermissionCheck) =>
      this.#authStore.hasPermissions(check),
    isFlagEnabled: (key: string) => this.#flagsStore.isEnabled(key)()
  };

  readonly #navTree: readonly NavRoot[] = [
    {
      route: `/${AppRouteSegmentEnum.Admin}`,
      labelKey: 'sidenav.adminPanel',
      icon: 'admin_panel_settings',
      visible: computed(() => canAccessAdminPanel(this.#authStore)),
      children: ADMIN_SECTIONS.map((section) => ({
        route: `/${AppRouteSegmentEnum.Admin}/${section.segment}`,
        labelKey: section.labelKey,
        visible: computed(() =>
          isAdminSectionOpen(section, this.#sectionAccess)
        )
      }))
    },
    {
      route: `/${AppRouteSegmentEnum.Billing}`,
      labelKey: 'sidenav.billing',
      icon: 'credit_card',
      visible: this.#billingEnabled,
      children: [
        {
          route: `/${AppRouteSegmentEnum.Billing}/${AppRouteSegmentEnum.BillingPlans}`,
          labelKey: 'sidenav.billingPlans'
        },
        {
          route: `/${AppRouteSegmentEnum.Billing}/${AppRouteSegmentEnum.BillingSettings}`,
          labelKey: 'sidenav.billingSettings'
        }
      ]
    }
  ];

  /** The links of the rail that the account may open, with their subpages. */
  readonly navLinks = computed(() => visibleNavItems(this.#navTree));

  // Default post-login landing. Billing is a self-service entry, never the
  // implicit landing target — fall back to the first non-billing nav link
  // (admin panel for admins), else the profile.
  readonly defaultRoute = computed(() => {
    const billingRoute = `/${AppRouteSegmentEnum.Billing}`;
    const target = this.navLinks().find((link) => link.route !== billingRoute);

    return target?.route ?? `/${AppRouteSegmentEnum.Profile}`;
  });

  constructor() {
    effect(() => {
      const userId = this.#authStore.user()?.id;

      if (userId) {
        this.#isWide.set(
          this.#storage.getItem<boolean>(WIDE_KEY(userId)) === true
        );
      } else {
        this.#isWide.set(false);
      }
    });
  }

  toggleWide(): void {
    const next = !this.#isWide();

    this.#isWide.set(next);
    const userId = this.#authStore.user()?.id;

    if (userId) {
      this.#storage.setItem(WIDE_KEY(userId), next);
    }
  }

  toggleMobileOpen(): void {
    this.#mobileOpen.update((v) => !v);
  }

  closeMobile(): void {
    this.#mobileOpen.set(false);
  }
}
