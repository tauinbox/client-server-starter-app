import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Route, Routes } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '../../app.routes';
import { adminRoutes } from '@features/admin/admin.routes';
import { billingRoutes } from '@features/billing/billing.routes';
import { AuthStore } from '@features/auth/store/auth.store';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';
import { LayoutService } from './layout.service';
import { LocalStorageService } from './local-storage.service';
import { type NavItem, NAV_EXEMPTIONS } from './nav-tree';
import { SidenavStateService } from './sidenav-state.service';

// The lazy route sets, by the path that loads them. A new `loadChildren`
// fails the test until it is listed here, so no set escapes the check.
const LAZY_CHILDREN: Readonly<Record<string, Routes>> = {
  admin: adminRoutes,
  billing: billingRoutes
};

// A redirect is no page, but a node of the tree may point at one: the admin
// link opens the first section that the account may open.
type Page = { url: string; exemption: unknown; redirect: boolean };

function join(base: string, path = ''): string {
  return path === '' ? base : `${base}/${path}`;
}

function pages(
  config: Routes,
  { base, exemption }: { base: string; exemption?: unknown }
): Page[] {
  return config.flatMap((route: Route) => {
    const url = join(base, route.path);

    if (route.redirectTo !== undefined) {
      return [{ url: url || '/', exemption, redirect: true }];
    }

    const own = route.data?.['nav'] ?? exemption;
    const lazy = route.loadChildren ? LAZY_CHILDREN[route.path ?? ''] : [];

    if (route.loadChildren && !lazy) {
      throw new Error(`No route set for the lazy path "${route.path}"`);
    }

    const children = [...(route.children ?? []), ...(lazy ?? [])];

    if (children.length > 0) {
      return pages(children, { base: url, exemption: own });
    }

    return [{ url: url || '/', exemption: own, redirect: false }];
  });
}

function treeRoutes(items: readonly NavItem[]): string[] {
  return items.flatMap(({ route, children }) => [
    route,
    ...treeRoutes(children)
  ]);
}

function fullTree(): string[] {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: AuthStore,
        useValue: {
          hasPermissions: vi.fn(() => true),
          mustEnrolMfa: vi.fn(() => false),
          user: signal(null)
        }
      },
      {
        provide: FeatureFlagsStore,
        useValue: { isEnabled: vi.fn(() => signal(true)) }
      },
      {
        provide: LocalStorageService,
        useValue: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
      },
      {
        provide: LayoutService,
        useValue: {
          isHandset: signal(false),
          isTablet: signal(false),
          isWeb: signal(true)
        }
      }
    ]
  });

  return treeRoutes(TestBed.inject(SidenavStateService).navLinks());
}

describe('every page is in the sidenav tree or says why not', () => {
  const all = pages(routes, { base: '' });
  const tree = new Set(fullTree());

  it.each(all.filter(({ redirect }) => !redirect))(
    '$url',
    ({ url, exemption }) => {
      if (exemption === undefined) {
        expect(
          tree.has(url),
          `${url} has no sidenav node and no navExempt(...) in its route data`
        ).toBe(true);
      } else {
        expect(NAV_EXEMPTIONS).toContain(exemption);
        expect(tree.has(url), `${url} is in the sidenav tree and exempt`).toBe(
          false
        );
      }
    }
  );

  it('has a page for every node of the tree', () => {
    const urls = new Set(all.map(({ url }) => url));

    expect([...tree].filter((route) => !urls.has(route))).toEqual([]);
  });
});
