import { signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { Component } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideNoopMaterialAnimations } from '../../../../test-utils/material-animations';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { SidenavStateService } from '@core/services/sidenav-state.service';
import type { NavItem } from '@core/services/nav-tree';
import { AuthStore } from '@features/auth/store/auth.store';
import { SidenavComponent } from './sidenav.component';

@Component({ template: '' })
class EmptyPageComponent {}

// Labels are translation keys of the root scope, so the test reads English.
const NAV: NavItem[] = [
  {
    route: '/admin',
    labelKey: 'sidenav.adminPanel',
    icon: 'admin_panel_settings',
    children: [
      { route: '/admin/users', labelKey: 'sidenav.admin.users', children: [] },
      {
        route: '/admin/roles',
        labelKey: 'sidenav.admin.roles',
        children: [
          {
            route: '/admin/roles/resources',
            labelKey: 'sidenav.admin.resources',
            children: []
          }
        ]
      }
    ]
  },
  {
    route: '/billing',
    labelKey: 'sidenav.billing',
    icon: 'credit_card',
    children: []
  }
];

describe('SidenavComponent - subpages of a link', () => {
  let fixture: ComponentFixture<SidenavComponent>;
  let isWide: ReturnType<typeof signal<boolean>>;
  let isMobile: ReturnType<typeof signal<boolean>>;

  beforeEach(async () => {
    vi.useFakeTimers();
    // jsdom has no popover API, and without it the CDK puts a panel in the
    // global overlay container. The stubs make it render inline, next to its
    // link, as a browser does, so the events of a panel reach its entry.
    HTMLElement.prototype.showPopover = vi.fn();
    HTMLElement.prototype.hidePopover = vi.fn();
    isWide = signal(false);
    isMobile = signal(false);

    await TestBed.configureTestingModule({
      imports: [SidenavComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideNoopMaterialAnimations(),
        provideRouter([{ path: '**', component: EmptyPageComponent }]),
        {
          provide: SidenavStateService,
          useValue: {
            isWide,
            isMobile,
            navLinks: signal(NAV),
            toggleWide: vi.fn()
          }
        },
        { provide: AuthStore, useValue: { user: signal(null) } }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(SidenavComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    vi.useRealTimers();
    // @ts-expect-error The stubs are removed so no other spec sees them.
    delete HTMLElement.prototype.showPopover;
    // @ts-expect-error The stubs are removed so no other spec sees them.
    delete HTMLElement.prototype.hidePopover;
  });

  function labelOf(a: HTMLAnchorElement): string {
    return (
      a.getAttribute('aria-label') ??
      a.querySelector('.nav-child-label')?.textContent?.trim() ??
      ''
    );
  }

  function link(label: string): HTMLAnchorElement {
    const found = [...document.querySelectorAll('a')].find(
      (a) => labelOf(a) === label
    );

    if (!found) throw new Error(`no link "${label}"`);

    return found;
  }

  function childLabels(): string[] {
    return [...document.querySelectorAll<HTMLAnchorElement>('a.nav-child')].map(
      labelOf
    );
  }

  function entryOf(element: HTMLElement): HTMLElement {
    return element.closest('.nav-entry') as HTMLElement;
  }

  function settle(ms = 0): void {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  }

  describe('narrow rail', () => {
    it('opens the panel of a link after a short hover', () => {
      const admin = link('Admin panel');

      entryOf(admin).dispatchEvent(new MouseEvent('mouseenter'));
      settle(50);
      expect(admin.getAttribute('aria-expanded')).toBe('false');
      expect(childLabels()).toEqual([]);

      settle(100);
      expect(admin.getAttribute('aria-expanded')).toBe('true');
      expect(childLabels()).toEqual(['Users', 'Roles']);
    });

    it('closes the panel after the pointer leaves, unless it comes back', () => {
      const entry = entryOf(link('Admin panel'));

      entry.dispatchEvent(new MouseEvent('mouseenter'));
      settle(150);
      entry.dispatchEvent(new MouseEvent('mouseleave'));
      settle(100);
      entry.dispatchEvent(new MouseEvent('mouseenter'));
      settle(300);
      expect(childLabels()).toEqual(['Users', 'Roles']);

      entry.dispatchEvent(new MouseEvent('mouseleave'));
      settle(250);
      expect(childLabels()).toEqual([]);
    });

    it('cascades the tabs of a page into a second panel', () => {
      link('Admin panel').dispatchEvent(new FocusEvent('focus'));
      settle();
      const roles = link('Roles');

      expect(roles.getAttribute('aria-expanded')).toBe('false');

      entryOf(roles).dispatchEvent(new MouseEvent('mouseenter'));
      settle(150);
      expect(roles.getAttribute('aria-expanded')).toBe('true');
      expect(childLabels()).toEqual(['Users', 'Roles', 'Resources']);

      // A sibling closes the cascade of the page.
      entryOf(link('Users')).dispatchEvent(new MouseEvent('mouseenter'));
      settle(150);
      expect(childLabels()).toEqual(['Users', 'Roles']);
    });

    it('closes one panel per Escape and gives the focus back', () => {
      const admin = link('Admin panel');

      admin.dispatchEvent(new FocusEvent('focus'));
      settle();
      const roles = link('Roles');

      roles.dispatchEvent(new FocusEvent('focus'));
      settle();
      expect(childLabels()).toEqual(['Users', 'Roles', 'Resources']);

      link('Resources').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      settle();
      expect(roles.getAttribute('aria-expanded')).toBe('false');
      expect(childLabels()).toEqual(['Users', 'Roles']);

      roles.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      settle();
      expect(admin.getAttribute('aria-expanded')).toBe('false');
      expect(childLabels()).toEqual([]);
    });

    it('renders each panel inside the entry of its link', () => {
      const admin = link('Admin panel');

      admin.dispatchEvent(new FocusEvent('focus'));
      settle();
      link('Roles').dispatchEvent(new FocusEvent('focus'));
      settle();

      expect(entryOf(admin).contains(link('Resources'))).toBe(true);
    });

    it('closes every panel when the focus leaves the entry', () => {
      const admin = link('Admin panel');

      admin.dispatchEvent(new FocusEvent('focus'));
      settle();
      link('Users').dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: admin })
      );
      settle();
      expect(childLabels()).toEqual(['Users', 'Roles']);

      link('Users').dispatchEvent(
        new FocusEvent('focusout', {
          bubbles: true,
          relatedTarget: link('Billing')
        })
      );
      settle();
      expect(childLabels()).toEqual([]);
    });

    it('gives a link with no subpages no panel state', () => {
      expect(link('Billing').hasAttribute('aria-expanded')).toBe(false);
    });

    it('drops an open panel when the rail turns wide', () => {
      link('Admin panel').dispatchEvent(new FocusEvent('focus'));
      settle();
      isWide.set(true);
      settle();
      isWide.set(false);
      settle();

      expect(link('Admin panel').getAttribute('aria-expanded')).toBe('false');
      expect(childLabels()).toEqual([]);
    });
  });

  describe.each([
    ['wide rail', () => isWide.set(true)],
    [
      'handset drawer',
      () => {
        isMobile.set(true);
        isWide.set(true);
      }
    ]
  ])('tree in the %s', (_mode, apply) => {
    beforeEach(() => {
      apply();
      settle();
    });

    function toggle(): HTMLButtonElement {
      return fixture.nativeElement.querySelector('button.nav-toggle');
    }

    it('lists the pages under their link and keeps the tabs closed', () => {
      const group = fixture.nativeElement.querySelector(
        '.nav-children[role="group"]'
      );

      expect(group?.getAttribute('aria-label')).toBe('Admin panel');
      expect(childLabels()).toEqual(['Users', 'Roles']);
      expect(link('Admin panel').hasAttribute('aria-expanded')).toBe(false);
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
    });

    it('opens and closes the tabs of a page with its toggle', () => {
      toggle().click();
      settle();
      expect(childLabels()).toEqual(['Users', 'Roles', 'Resources']);
      expect(toggle().getAttribute('aria-expanded')).toBe('true');

      toggle().click();
      settle();
      expect(childLabels()).toEqual(['Users', 'Roles']);
    });

    it('opens the branch of the page that shows', async () => {
      await TestBed.inject(Router).navigateByUrl('/admin/roles/resources?x=1');
      settle();

      expect(childLabels()).toEqual(['Users', 'Roles', 'Resources']);
    });
  });
});
