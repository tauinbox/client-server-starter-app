import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { provideRouter, Router } from '@angular/router';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { config, of, Subject, throwError } from 'rxjs';
import { signal, type WritableSignal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import type { Sort } from '@angular/material/sort';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { UserListComponent } from './user-list.component';
import { UsersStore } from '../../store/users.store';
import { AuthStore } from '../../../auth/store/auth.store';
import { NotifyService } from '@core/services/notify.service';
import { RoleCatalogService } from '@core/services/role-catalog.service';
import { NotificationsService } from '@core/services/notifications.service';
import type { User } from '../../models/user.types';
import type { RoleAdminResponse } from '@app/shared/types';
import { ErrorKeys, USER_LIST_QUERY } from '@app/shared/constants';
import type { UserSearch } from '../../models/user.types';
import { listUrlStoreMock } from '../../../../../test-utils/list-store-mock';

const mockUserRole: RoleAdminResponse = {
  id: 'role-user',
  name: 'user',
  description: 'Regular user',
  isSystem: true,
  isSuper: false,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const mockUser: User = {
  id: 'user-1',
  email: 'test@example.com',
  name: 'Test User',
  roles: [mockUserRole],
  isActive: true,
  isEmailVerified: true,
  hasPassword: true,
  mfaEnabled: false,
  residenceCountry: 'DE',
  locale: 'en',
  lockedUntil: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  deletedAt: null
};

describe('UserListComponent', () => {
  let component: UserListComponent;
  let fixture: ComponentFixture<UserListComponent>;
  let observeSpy: ReturnType<typeof vi.fn>;
  let disconnectSpy: ReturnType<typeof vi.fn>;

  function createUsersStoreMock() {
    return {
      ...listUrlStoreMock(USER_LIST_QUERY, 'users'),
      loading: signal(false),
      loadFailed: signal(false),
      isLoadingMore: signal(false),
      totalUsers: signal(0),
      displayedUsers: signal<User[]>([]),
      hasMore: signal(false),
      stale: signal(false),
      applyUserEvent: vi.fn(),
      markStale: vi.fn(),
      filters: signal<UserSearch>({}),
      hasActiveFilters: signal(false),
      loadMore: vi.fn(),
      deleteUser: vi.fn().mockReturnValue(of(void 0)),
      restoreUser: vi.fn().mockReturnValue(of(mockUser))
    };
  }
  let usersStoreMock: ReturnType<typeof createUsersStoreMock>;
  let navigateSpy: ReturnType<typeof vi.spyOn>;
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };
  let dialogMock: { open: ReturnType<typeof vi.fn> };
  let roleCatalogMock: { getAll: ReturnType<typeof vi.fn> };
  let canReadRoles: WritableSignal<boolean>;
  let userCrudEvents$: Subject<unknown>;
  let userListStale$: Subject<unknown>;
  let reconnected$: Subject<void>;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    observeSpy = vi.fn();
    disconnectSpy = vi.fn();
    class MockIntersectionObserver {
      observe = observeSpy;
      disconnect = disconnectSpy;
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    usersStoreMock = createUsersStoreMock();

    notifyMock = {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    };
    dialogMock = { open: vi.fn() };
    roleCatalogMock = { getAll: vi.fn().mockReturnValue(of([mockUserRole])) };
    canReadRoles = signal(true);
    userCrudEvents$ = new Subject();
    userListStale$ = new Subject();
    reconnected$ = new Subject();

    await TestBed.configureTestingModule({
      imports: [UserListComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideRouter([]),
        provideNoopMaterialAnimations(),
        { provide: UsersStore, useValue: usersStoreMock },
        { provide: NotifyService, useValue: notifyMock },
        { provide: MatDialog, useValue: dialogMock },
        { provide: RoleCatalogService, useValue: roleCatalogMock },
        {
          provide: AuthStore,
          useValue: { hasPermissions: () => canReadRoles() }
        },
        {
          provide: NotificationsService,
          useValue: { userCrudEvents$, userListStale$, reconnected$ }
        }
      ]
    }).compileComponents();

    navigateSpy = vi.spyOn(TestBed.inject(Router), 'navigate');
    fixture = TestBed.createComponent(UserListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('hands a user change to the store and does not reload the list', () => {
    const event = {
      type: 'user_crud_events',
      action: 'updated',
      userId: 'u-1'
    };

    userCrudEvents$.next(event);

    expect(usersStoreMock.applyUserEvent).toHaveBeenCalledWith(event);
    expect(usersStoreMock.load).toHaveBeenCalledTimes(1); // only on init
  });

  it('marks the list stale on a stale-list event and does not reload it', () => {
    userListStale$.next({ type: 'user_list_stale' });

    expect(usersStoreMock.markStale).toHaveBeenCalledTimes(1);
    expect(usersStoreMock.load).toHaveBeenCalledTimes(1); // only on init
  });

  it('marks the list stale when the stream reconnects and does not reload it', () => {
    reconnected$.next();

    expect(usersStoreMock.markStale).toHaveBeenCalledTimes(1);
    expect(usersStoreMock.load).toHaveBeenCalledTimes(1); // only on init
  });

  it('shows the stale banner, and its refresh action reloads the list', () => {
    const banner = () =>
      (fixture.nativeElement as HTMLElement).querySelector('.stale-notice');

    expect(banner()).toBeNull();

    usersStoreMock.stale.set(true);
    fixture.detectChanges();
    expect(banner()?.textContent).toContain('The user list has changed.');

    banner()?.querySelector('button')?.click();
    expect(usersStoreMock.load).toHaveBeenCalledTimes(2);
  });

  it('tells an empty list from a filter that matches no user', () => {
    const message = () =>
      (fixture.nativeElement as HTMLElement)
        .querySelector('nxs-list-empty .empty-message')
        ?.textContent?.trim();

    expect(message()).toBe('No users yet');

    usersStoreMock.hasActiveFilters.set(true);
    fixture.detectChanges();
    expect(message()).toBe('Nothing matches these filters');
  });

  it('loads the first page once on init, with the state of the URL', () => {
    expect(usersStoreMock.setFilters).toHaveBeenCalledWith({});
    expect(usersStoreMock.setSorting).toHaveBeenCalledWith('createdAt', 'desc');
    expect(usersStoreMock.load).toHaveBeenCalledTimes(1);
  });

  it('applies a list param that the URL gets later, and loads once more', async () => {
    await TestBed.inject(Router).navigate([], {
      queryParams: { 'users.q': 'bob', 'users.sortBy': 'email' }
    });

    expect(usersStoreMock.setFilters).toHaveBeenLastCalledWith({ q: 'bob' });
    expect(usersStoreMock.setSorting).toHaveBeenLastCalledWith('email', 'desc');
    expect(usersStoreMock.load).toHaveBeenCalledTimes(2);
  });

  it('should fetch roles on init and expose them for the filter select', () => {
    expect(roleCatalogMock.getAll).toHaveBeenCalled();
    expect(component.roles()).toEqual([mockUserRole]);
  });

  it('neither requests the roles nor offers their filter without the grant', () => {
    canReadRoles.set(false);
    roleCatalogMock.getAll.mockClear();
    const limited = TestBed.createComponent(UserListComponent);

    limited.detectChanges();

    expect(roleCatalogMock.getAll).not.toHaveBeenCalled();
    expect(
      limited.componentInstance.filterControls().map(({ key }) => key)
    ).not.toContain('role');
  });

  it('offers the role of the link without the grant, so the reader can clear it', () => {
    canReadRoles.set(false);
    usersStoreMock.filters.set({ role: 'admin' });
    const limited = TestBed.createComponent(UserListComponent);

    limited.detectChanges();

    expect(
      limited.componentInstance
        .filterControls()
        .find(({ key }) => key === 'role')
    ).toMatchObject({ options: [{ value: 'admin', label: 'admin' }] });
  });

  it('loads the roles when the grant arrives on the open page, and keeps the role of the link', async () => {
    canReadRoles.set(false);
    usersStoreMock.filters.set({ role: 'admin' });
    const open = TestBed.createComponent(UserListComponent);

    await open.whenStable();
    canReadRoles.set(true);
    await open.whenStable();

    expect(
      open.componentInstance.filterControls().find(({ key }) => key === 'role')
    ).toMatchObject({ options: [{ value: 'user' }, { value: 'admin' }] });
  });

  it('reports no unhandled error when the role catalog is refused', () => {
    const unhandled = vi.fn();

    config.onUnhandledError = unhandled;
    vi.useFakeTimers();

    try {
      roleCatalogMock.getAll.mockReturnValue(
        throwError(() => new Error('503'))
      );
      const refused = TestBed.createComponent(UserListComponent);

      refused.detectChanges();
      vi.runOnlyPendingTimers();

      expect(unhandled).not.toHaveBeenCalled();
      expect(refused.componentInstance.roles()).toEqual([]);
    } finally {
      vi.useRealTimers();
      config.onUnhandledError = null;
    }
  });

  function lastNavigation(): {
    queryParams: Record<string, string | null>;
    replaceUrl: boolean;
  } {
    return navigateSpy.mock.lastCall?.[1] as {
      queryParams: Record<string, string | null>;
      replaceUrl: boolean;
    };
  }

  describe('sortData', () => {
    it('writes the default sort (no sort params) when direction is empty', () => {
      component.sortData({ active: 'email', direction: '' } satisfies Sort);

      expect(lastNavigation().queryParams).toMatchObject({
        'users.sortBy': null,
        'users.sortOrder': null
      });
      expect(lastNavigation().replaceUrl).toBe(false);
    });

    it('writes the sort of the email column', () => {
      component.sortData({ active: 'email', direction: 'asc' });

      expect(lastNavigation().queryParams).toMatchObject({
        'users.sortBy': 'email',
        'users.sortOrder': 'asc'
      });
    });

    it('maps the name column to name', () => {
      component.sortData({ active: 'name', direction: 'desc' });

      expect(lastNavigation().queryParams).toMatchObject({
        'users.sortBy': 'name',
        'users.sortOrder': null
      });
    });

    it('writes the default sort for a column with no sort key', () => {
      component.sortData({ active: 'unknown', direction: 'asc' });

      expect(lastNavigation().queryParams).toMatchObject({
        'users.sortBy': null,
        'users.sortOrder': null
      });
    });

    it('marks the sorted column in the table, and none for the default sort', () => {
      expect(component.sortView()).toEqual({ active: '', direction: '' });

      usersStoreMock.sortBy.set('name');
      usersStoreMock.sortOrder.set('asc');

      expect(component.sortView()).toEqual({
        active: 'name',
        direction: 'asc'
      });
    });
  });

  describe('filters', () => {
    it('writes the next filters to the URL and does not load by itself', () => {
      component.applyFilters({ q: 'alice', isActive: false });

      expect(lastNavigation().queryParams).toMatchObject({
        'users.q': 'alice',
        'users.isActive': 'false',
        'users.role': null
      });
      expect(lastNavigation().replaceUrl).toBe(false);
      expect(usersStoreMock.load).toHaveBeenCalledTimes(1);
    });

    it('replaces the history entry when only the search changes', () => {
      component.applyFilters({ q: 'alice' });
      fixture.detectChanges();

      expect(lastNavigation().replaceUrl).toBe(true);
    });

    it('offers the catalog roles as literal options, then the account-state selects and the deleted toggle', () => {
      const controls = component.filterControls();
      const [role, status] = controls;
      const deleted = controls.at(-1);

      expect(controls.map((control) => control.key)).toEqual([
        'role',
        'isActive',
        'isEmailVerified',
        'mfaEnabled',
        'isLocked',
        'hasPassword',
        'includeDeleted'
      ]);

      expect(role).toMatchObject({
        kind: 'select',
        key: 'role',
        options: [{ value: 'user', label: 'user', literal: true }]
      });
      expect(status).toMatchObject({
        kind: 'select',
        key: 'isActive',
        options: [
          { value: true, label: 'common.active' },
          { value: false, label: 'common.inactive' }
        ]
      });
      expect(deleted).toMatchObject({
        kind: 'checkbox',
        key: 'includeDeleted'
      });
    });

    it('renders the search box and no Search or Clear button', () => {
      const host = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('nxs-list-filters input')).not.toBeNull();
      expect(host.querySelector('button[type="submit"]')).toBeNull();
    });
  });

  describe('confirmDelete', () => {
    it('should open confirm dialog', () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete(mockUser);

      expect(dialogMock.open).toHaveBeenCalled();
    });

    it('should delete user inline (no reload) when dialog confirmed', () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete(mockUser);

      expect(usersStoreMock.deleteUser).toHaveBeenCalledWith('user-1');
      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.list.successDeleted'
      );
      expect(usersStoreMock.load).toHaveBeenCalledTimes(1); // only on init
    });

    it('should not delete when dialog is cancelled', () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete(mockUser);

      expect(usersStoreMock.deleteUser).not.toHaveBeenCalled();
    });

    it('passes the server error of a failed delete to the snackbar', () => {
      const failure = new HttpErrorResponse({
        status: 403,
        error: { errorKey: ErrorKeys.USERS.SUPER_TARGET_FORBIDDEN }
      });

      usersStoreMock.deleteUser.mockReturnValue(throwError(() => failure));
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete(mockUser);

      expect(notifyMock.error).toHaveBeenCalledWith(
        failure,
        'users.list.errorDeleteFailed'
      );
    });
  });

  describe('confirmRestore', () => {
    const deletedUser: User = {
      ...mockUser,
      deletedAt: '2024-02-01T00:00:00.000Z'
    };

    it('should restore inline (no reload) when the dialog is confirmed', () => {
      dialogMock.open.mockReturnValue({
        afterClosed: vi.fn().mockReturnValue(of(true))
      });

      component.confirmRestore(deletedUser);

      expect(usersStoreMock.restoreUser).toHaveBeenCalledWith('user-1');
      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.list.successRestored'
      );
      expect(usersStoreMock.load).toHaveBeenCalledTimes(1); // only on init
    });

    it('should not restore when the dialog is cancelled', () => {
      dialogMock.open.mockReturnValue({
        afterClosed: vi.fn().mockReturnValue(of(false))
      });

      component.confirmRestore(deletedUser);

      expect(usersStoreMock.restoreUser).not.toHaveBeenCalled();
    });

    it('passes the server error of a failed restore to the snackbar', () => {
      const failure = new HttpErrorResponse({
        status: 409,
        error: { errorKey: ErrorKeys.USERS.NOT_DELETED }
      });

      usersStoreMock.restoreUser.mockReturnValue(throwError(() => failure));
      dialogMock.open.mockReturnValue({
        afterClosed: vi.fn().mockReturnValue(of(true))
      });

      component.confirmRestore(deletedUser);

      expect(notifyMock.error).toHaveBeenCalledWith(
        failure,
        'users.list.errorRestoreFailed'
      );
    });
  });
});
