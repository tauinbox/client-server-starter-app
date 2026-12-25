import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { SidenavStateService } from './sidenav-state.service';
import { LayoutService } from './layout.service';
import { LocalStorageService } from './local-storage.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { FeatureFlagsStore } from '@features/feature-flags/store/feature-flags.store';

describe('SidenavStateService — nav-link source and defaultRoute', () => {
  let adminAccessSignal: ReturnType<typeof signal<boolean>>;
  let billingSignal: ReturnType<typeof signal<boolean>>;
  let userSignal: ReturnType<typeof signal<{ id: string } | null>>;
  let handsetSignal: ReturnType<typeof signal<boolean>>;

  function setup(storedWide: unknown = null): SidenavStateService {
    adminAccessSignal = signal(false);
    billingSignal = signal(false);
    userSignal = signal<{ id: string } | null>(null);
    handsetSignal = signal(false);

    const authStoreMock = {
      hasPermissions: vi.fn(() => adminAccessSignal()),
      mustEnrolMfa: vi.fn(() => false),
      user: userSignal
    };

    const storageMock = {
      getItem: vi.fn().mockReturnValue(storedWide),
      setItem: vi.fn(),
      removeItem: vi.fn()
    };

    const layoutMock = {
      isHandset: handsetSignal,
      isTablet: signal(false),
      isWeb: signal(true)
    };

    const flagsStoreMock = {
      isEnabled: vi.fn((key: string) =>
        key === 'billing' ? billingSignal : signal(false)
      )
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: AuthStore, useValue: authStoreMock },
        { provide: LocalStorageService, useValue: storageMock },
        { provide: LayoutService, useValue: layoutMock },
        { provide: FeatureFlagsStore, useValue: flagsStoreMock }
      ]
    });

    return TestBed.inject(SidenavStateService);
  }

  beforeEach(() => {
    adminAccessSignal = signal(false);
    billingSignal = signal(false);
  });

  describe('navLinks', () => {
    it('is empty when user has no admin permissions', () => {
      const service = setup();

      expect(service.navLinks()).toEqual([]);
    });

    it('contains the admin link when user can access the admin panel', () => {
      const service = setup();

      adminAccessSignal.set(true);

      expect(service.navLinks()).toHaveLength(1);
      expect(service.navLinks()[0]).toMatchObject({
        route: '/admin',
        labelKey: 'sidenav.adminPanel',
        icon: 'admin_panel_settings'
      });
    });

    it('reactively updates when permissions change', () => {
      const service = setup();

      expect(service.navLinks()).toEqual([]);

      adminAccessSignal.set(true);
      expect(service.navLinks()).toHaveLength(1);

      adminAccessSignal.set(false);
      expect(service.navLinks()).toEqual([]);
    });

    it('contains the billing link only when the billing flag is enabled', () => {
      const service = setup();

      expect(service.navLinks()).toEqual([]);

      billingSignal.set(true);
      expect(service.navLinks()).toHaveLength(1);
      expect(service.navLinks()[0]).toMatchObject({
        route: '/billing',
        labelKey: 'sidenav.billing',
        icon: 'credit_card'
      });
    });

    it('lists the plans page and the billing settings under the billing link', () => {
      const service = setup();

      billingSignal.set(true);
      const [billing] = service.navLinks();

      expect(billing.children).toEqual([
        {
          route: '/billing/plans',
          labelKey: 'sidenav.billingPlans',
          children: []
        },
        {
          route: '/billing/settings',
          labelKey: 'sidenav.billingSettings',
          children: []
        }
      ]);
    });

    it('lists the admin sections that the account may open under the admin link', () => {
      const service = setup();

      adminAccessSignal.set(true);
      const [admin] = service.navLinks();

      expect(admin.children).toEqual([
        {
          route: '/admin/users',
          labelKey: 'sidenav.admin.users',
          children: []
        },
        {
          route: '/admin/roles',
          labelKey: 'sidenav.admin.roles',
          children: []
        },
        {
          route: '/admin/resources',
          labelKey: 'sidenav.admin.resources',
          children: []
        },
        {
          route: '/admin/feature-flags',
          labelKey: 'sidenav.admin.featureFlags',
          children: []
        },
        {
          route: '/admin/audit-log',
          labelKey: 'sidenav.admin.auditLog',
          children: []
        },
        {
          route: '/admin/error-tracking',
          labelKey: 'sidenav.admin.errorTracking',
          children: []
        }
      ]);

      billingSignal.set(true);
      expect(service.navLinks()[0].children.at(-3)).toEqual({
        route: '/admin/billing',
        labelKey: 'sidenav.admin.billing',
        children: []
      });
    });

    it('orders admin before billing when both are visible', () => {
      const service = setup();

      adminAccessSignal.set(true);
      billingSignal.set(true);

      expect(service.navLinks().map((l) => l.route)).toEqual([
        '/admin',
        '/billing'
      ]);
    });
  });

  describe('defaultRoute', () => {
    it('falls back to /profile when no nav links are accessible', () => {
      const service = setup();

      expect(service.defaultRoute()).toBe('/profile');
    });

    it('returns the first accessible nav link route', () => {
      const service = setup();

      adminAccessSignal.set(true);
      expect(service.defaultRoute()).toBe('/admin');
    });

    it('flips between first nav link and /profile as permissions change', () => {
      const service = setup();

      expect(service.defaultRoute()).toBe('/profile');

      adminAccessSignal.set(true);
      expect(service.defaultRoute()).toBe('/admin');

      adminAccessSignal.set(false);
      expect(service.defaultRoute()).toBe('/profile');
    });

    it('never lands on billing — falls back to /profile when only billing is visible', () => {
      const service = setup();

      billingSignal.set(true);
      expect(service.navLinks()).toHaveLength(1);
      expect(service.defaultRoute()).toBe('/profile');
    });
  });
  describe('isWide (persisted, user-writable)', () => {
    it('restores a stored true', () => {
      const service = setup(true);

      userSignal.set({ id: 'u1' });
      TestBed.tick();

      expect(service.isWide()).toBe(true);
    });

    it('is wide on a handset and keeps the narrow choice for the rail', () => {
      const service = setup(false);

      userSignal.set({ id: 'u1' });
      TestBed.tick();
      handsetSignal.set(true);

      expect(service.isWide()).toBe(true);
      expect(service.width()).toBe('var(--nav-width-wide)');

      handsetSignal.set(false);

      expect(service.isWide()).toBe(false);
    });

    it('keeps the choice when the same account loads again', () => {
      const service = setup(false);

      userSignal.set({ id: 'u1' });
      service.toggleWide();
      userSignal.set({ id: 'u1' });
      TestBed.tick();

      expect(service.isWide()).toBe(true);
    });

    it('takes the stored choice of the next account, and none after sign-out', () => {
      const service = setup(false);

      userSignal.set({ id: 'u1' });
      service.toggleWide();
      userSignal.set({ id: 'u2' });
      TestBed.tick();

      expect(service.isWide()).toBe(false);

      service.toggleWide();
      userSignal.set(null);
      TestBed.tick();

      expect(service.isWide()).toBe(false);
    });

    it('ignores a stored value that is not a boolean', () => {
      const service = setup('yes');

      userSignal.set({ id: 'u1' });
      TestBed.tick();

      expect(service.isWide()).toBe(false);
    });
  });
});
