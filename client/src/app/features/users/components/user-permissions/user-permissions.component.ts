import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal
} from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle,
  MatCardSubtitle
} from '@angular/material/card';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatChip, MatChipSet } from '@angular/material/chips';
import { MatDivider } from '@angular/material/divider';
import {
  MatAccordion,
  MatExpansionPanel,
  MatExpansionPanelHeader,
  MatExpansionPanelTitle,
  MatExpansionPanelDescription
} from '@angular/material/expansion';
import { TranslocoDirective } from '@jsverse/transloco';
import type {
  PermissionCondition,
  ResolvedPermission,
  RoleAdminResponse
} from '@app/shared/types';
import { UserService } from '../../services/user.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { RbacAdminService } from '@features/admin/services/rbac-admin.service';

type ResourceGroup = {
  name: string;
  displayName: string;
  allowCount: number;
  denyCount: number;
  hasDeny: boolean;
  permissions: ResolvedPermission[];
};

@Component({
  selector: 'nxs-user-permissions',
  imports: [
    RouterLink,
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatCardSubtitle,
    MatCardContent,
    MatButton,
    MatIconButton,
    MatIcon,
    MatProgressSpinner,
    MatChip,
    MatChipSet,
    MatDivider,
    MatAccordion,
    MatExpansionPanel,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatExpansionPanelDescription,
    TranslocoDirective
  ],
  templateUrl: './user-permissions.component.html',
  styleUrl: './user-permissions.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class UserPermissionsComponent {
  readonly #userService = inject(UserService);
  readonly #authStore = inject(AuthStore);
  readonly #rbacAdminService = inject(RbacAdminService);

  readonly id = input.required<string>();

  /** A new value loads both resources again. */
  readonly #loads = signal(0);

  readonly #permissions = rxResource({
    params: () => ({ id: this.id(), load: this.#loads() }),
    stream: ({ params }) => this.#userService.getPermissions(params.id)
  });

  readonly #data = computed(() =>
    this.#permissions.hasValue() ? this.#permissions.value() : null
  );

  // The route needs `read User` only; a viewer without `read Permission` would
  // get a 403 here, so the groups keep the resource names.
  readonly #resources = rxResource({
    params: () =>
      this.#authStore.hasPermissions({ action: 'read', subject: 'Permission' })
        ? this.#loads()
        : undefined,
    stream: () => this.#rbacAdminService.getResources()
  });

  readonly #expanded = signal(false);

  readonly loading = this.#permissions.isLoading;
  readonly error = computed(() => this.#permissions.status() === 'error');
  readonly expanded = this.#expanded.asReadonly();
  readonly roles = computed<RoleAdminResponse[]>(
    () => this.#data()?.roles ?? []
  );

  readonly isSuper = computed(() => this.roles().some((r) => r.isSuper));

  readonly groups = computed<ResourceGroup[]>(() => {
    const data = this.#data();

    if (!data) return [];

    const resources = this.#resources.hasValue() ? this.#resources.value() : [];
    const displayNameByName = new Map(
      resources.map((r) => [r.name, r.displayName])
    );

    const byResource = new Map<string, ResolvedPermission[]>();

    for (const p of data.permissions) {
      const list = byResource.get(p.resource) ?? [];

      list.push(p);
      byResource.set(p.resource, list);
    }

    const groups: ResourceGroup[] = [];

    for (const [name, perms] of byResource) {
      const allowCount = perms.filter(
        (p) => p.conditions?.effect !== 'deny'
      ).length;
      const denyCount = perms.length - allowCount;

      groups.push({
        name,
        displayName: displayNameByName.get(name) ?? name,
        allowCount,
        denyCount,
        hasDeny: denyCount > 0,
        permissions: perms.toSorted((a, b) => a.action.localeCompare(b.action))
      });
    }

    return groups.toSorted((a, b) =>
      a.displayName.localeCompare(b.displayName)
    );
  });

  readonly summary = computed(() => {
    const perms = this.#data()?.permissions ?? [];
    let allow = 0;
    let deny = 0;
    let conditional = 0;

    for (const p of perms) {
      const isDeny = p.conditions?.effect === 'deny';

      if (isDeny) deny++;
      else allow++;

      if (p.conditions) {
        const { effect: _e, ...rest } = p.conditions;

        if (Object.keys(rest).length > 0) conditional++;
      }
    }

    return { allow, deny, conditional };
  });

  toggleAll(): void {
    this.#expanded.update((v) => !v);
  }

  formatConditions(conditions: PermissionCondition): string {
    const { effect: _e, ...rest } = conditions;

    return JSON.stringify(rest, null, 2);
  }

  hasRenderableConditions(conditions: PermissionCondition | null): boolean {
    if (!conditions) return false;

    const { effect: _e, ...rest } = conditions;

    return Object.keys(rest).length > 0;
  }

  load(): void {
    this.#loads.update((count) => count + 1);
  }
}
