import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject
} from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { AppRouteSegmentEnum } from '../../../../app.route-segment.enum';
import { AuthStore } from '@features/auth/store/auth.store';
import { canAccessAdminPanel } from '../../utils/can-access-admin-panel';

// The sections are reached from the sidenav (ADMIN_SECTIONS), so the panel
// holds only the outlet and the exit on a loss of access.
@Component({
  selector: 'nxs-admin-panel',
  imports: [RouterOutlet],
  templateUrl: './admin-panel.component.html',
  styleUrl: './admin-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AdminPanelComponent {
  readonly #authStore = inject(AuthStore);
  readonly #router = inject(Router);

  // Route guard runs only on navigation; this re-evaluates after live RBAC
  // updates so the user is booted from /admin/* the moment they lose access.
  protected readonly canAccessAdmin = computed(() =>
    canAccessAdminPanel(this.#authStore)
  );

  constructor() {
    // isAuthenticated() gate avoids a /forbidden flash during logout, where
    // accessToken and ability are nulled together.
    effect(() => {
      if (this.#authStore.isAuthenticated() && !this.canAccessAdmin()) {
        void this.#router.navigate([`/${AppRouteSegmentEnum.Forbidden}`]);
      }
    });
  }
}
