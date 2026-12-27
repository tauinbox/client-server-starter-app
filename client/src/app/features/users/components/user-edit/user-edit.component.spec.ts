import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { provideAnyUrlRouter } from '../../../../../test-utils/any-url-router';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { NEVER, of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopMaterialAnimations } from '../../../../../test-utils/material-animations';
import { signal } from '@angular/core';
import type { WritableSignal } from '@angular/core';
import { TranslocoTestingModuleWithLangs } from '../../../../../test-utils/transloco-testing';

import { UserEditComponent } from './user-edit.component';
import { UserService } from '../../services/user.service';
import { RoleCatalogService } from '@core/services/role-catalog.service';
import { UserRoleService } from '../../services/user-role.service';
import { UsersStore } from '../../store/users.store';
import { AuthStore } from '../../../auth/store/auth.store';
import { NotifyService } from '@core/services/notify.service';
import type { User } from '../../models/user.types';
import type { RoleAdminResponse } from '@app/shared/types';
import { ErrorKeys, SYSTEM_ROLES } from '@app/shared/constants';

const mockUserRole: RoleAdminResponse = {
  id: 'role-user',
  name: SYSTEM_ROLES.USER,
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

describe('UserEditComponent', () => {
  let component: UserEditComponent;
  let fixture: ComponentFixture<UserEditComponent>;
  let userServiceMock: {
    getById: ReturnType<typeof vi.fn>;
    revokeSessions: ReturnType<typeof vi.fn>;
  };
  let roleCatalogMock: { getAll: ReturnType<typeof vi.fn> };
  let userRoleServiceMock: {
    assignRole: ReturnType<typeof vi.fn>;
    removeRole: ReturnType<typeof vi.fn>;
  };
  let usersStoreMock: {
    updateUser: ReturnType<typeof vi.fn>;
    deleteUser: ReturnType<typeof vi.fn>;
  };
  let permittedSignal: WritableSignal<boolean>;
  let currentUserSignal: WritableSignal<{
    id: string;
    hasPassword?: boolean;
    mfaEnabled?: boolean;
  } | null>;
  let authStoreMock: {
    hasPermissions: ReturnType<typeof vi.fn>;
    user: WritableSignal<{
      id: string;
      hasPassword?: boolean;
      mfaEnabled?: boolean;
    } | null>;
    updateCurrentUser: ReturnType<typeof vi.fn>;
  };
  let notifyMock: {
    success: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
  };
  let dialogMock: { open: ReturnType<typeof vi.fn> };
  let router: Router;

  function patchForm(
    patch: Partial<ReturnType<UserEditComponent['userModel']>>
  ): void {
    component.userModel.update((m) => ({ ...m, ...patch }));
  }

  beforeEach(async () => {
    permittedSignal = signal(true);
    currentUserSignal = signal<{
      id: string;
      hasPassword?: boolean;
      mfaEnabled?: boolean;
    } | null>({ id: 'admin-id' });

    userServiceMock = {
      getById: vi.fn().mockReturnValue(of(mockUser)),
      revokeSessions: vi.fn().mockReturnValue(of({ message: 'ok' }))
    };

    roleCatalogMock = { getAll: vi.fn().mockReturnValue(of([])) };

    userRoleServiceMock = {
      assignRole: vi.fn().mockReturnValue(of(void 0)),
      removeRole: vi.fn().mockReturnValue(of(void 0))
    };

    usersStoreMock = {
      updateUser: vi.fn().mockReturnValue(of(mockUser)),
      deleteUser: vi.fn().mockReturnValue(of(void 0))
    };

    authStoreMock = {
      hasPermissions: vi.fn().mockImplementation(() => permittedSignal()),
      user: currentUserSignal,
      updateCurrentUser: vi.fn()
    };

    notifyMock = {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn()
    };
    dialogMock = { open: vi.fn() };

    await TestBed.configureTestingModule({
      imports: [UserEditComponent, TranslocoTestingModuleWithLangs],
      providers: [
        provideAnyUrlRouter(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopMaterialAnimations(),
        { provide: UserService, useValue: userServiceMock },
        { provide: RoleCatalogService, useValue: roleCatalogMock },
        { provide: UserRoleService, useValue: userRoleServiceMock },
        { provide: UsersStore, useValue: usersStoreMock },
        { provide: AuthStore, useValue: authStoreMock },
        { provide: NotifyService, useValue: notifyMock },
        { provide: MatDialog, useValue: dialogMock }
      ]
    }).compileComponents();

    fixture = TestBed.createComponent(UserEditComponent);
    component = fixture.componentInstance;
    router = TestBed.inject(Router);
    fixture.componentRef.setInput('id', 'user-1');
  });

  it('marks the password field as a new password for password managers', () => {
    fixture.detectChanges();

    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[type="password"]'
    );

    expect(input.getAttribute('autocomplete')).toBe('new-password');
  });

  describe('ngOnInit / loadUser', () => {
    it('should load user on init and set model', () => {
      fixture.detectChanges();

      expect(userServiceMock.getById).toHaveBeenCalledWith('user-1');
      expect(component['user']()).toEqual(mockUser);
      expect(component['loading']()).toBe(false);
      expect(component.userModel()).toEqual({
        email: 'test@example.com',
        name: 'Test User',
        password: '',
        isActive: true,
        roleIds: ['role-user']
      });
    });

    it('should reset form dirty state after loading', () => {
      fixture.detectChanges();
      expect(component.userForm().dirty()).toBe(false);
    });

    it('shows the not-found card when the user does not exist', () => {
      const httpError = new HttpErrorResponse({
        error: { errorKey: ErrorKeys.USERS.NOT_FOUND, message: 'Not found' },
        status: 404
      });

      userServiceMock.getById.mockReturnValue(throwError(() => httpError));

      fixture.detectChanges();

      expect(component.loading()).toBe(false);
      expect(component.loadFailed()).toBe(false);
      const text = (fixture.nativeElement as HTMLElement).textContent;

      expect(text).toContain('User not found');
      expect(text).not.toContain('Retry');
    });

    it('does not request the role catalog without read:Role', () => {
      authStoreMock.hasPermissions.mockImplementation(
        (check: { action: string; subject: string }) =>
          !(check.action === 'read' && check.subject === 'Role')
      );

      fixture.detectChanges();

      expect(roleCatalogMock.getAll).not.toHaveBeenCalled();
      expect(component['user']()).toEqual(mockUser);
    });

    it.each([500, 0])(
      'shows the load-failed card with a retry, not "User not found", for status %i',
      (status) => {
        userServiceMock.getById.mockReturnValue(
          throwError(() => new HttpErrorResponse({ error: null, status }))
        );

        fixture.detectChanges();

        expect(component.loadFailed()).toBe(true);
        const text = (fixture.nativeElement as HTMLElement).textContent;

        expect(text).toContain(
          'Failed to load user details. Please try again.'
        );
        expect(text).not.toContain('User not found');
        expect(notifyMock.error).not.toHaveBeenCalled();
      }
    );

    it('loads the user again on retry', () => {
      userServiceMock.getById.mockReturnValueOnce(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      fixture.detectChanges();

      const retry = Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button')
      ).find((button) => button.textContent?.trim() === 'Retry');

      expect(retry).toBeDefined();
      retry?.click();
      fixture.detectChanges();

      expect(userServiceMock.getById).toHaveBeenCalledTimes(2);
      expect(component.loadFailed()).toBe(false);
      expect(component.user()).toEqual(mockUser);
    });
  });

  describe('form validation', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should be valid after loading user data', () => {
      expect(component.userForm().valid()).toBe(true);
    });

    it('should require email', async () => {
      patchForm({
        email: '',
        name: 'Test User',
        password: ''
      });
      await fixture.whenStable();
      const errors = component.userForm.email().errors();

      expect(errors.some((e) => e.kind === 'required')).toBe(true);
    });

    it('should validate email format', async () => {
      patchForm({
        email: 'not-an-email',
        name: 'Test User',
        password: ''
      });
      await fixture.whenStable();
      const errors = component.userForm.email().errors();

      expect(errors.some((e) => e.kind === 'email')).toBe(true);
    });

    it.each(['', '   '])('should refuse the name %j', async (name) => {
      patchForm({
        email: 'test@example.com',
        name,
        password: ''
      });
      await fixture.whenStable();
      const errors = component.userForm.name().errors();

      expect(errors.map((e) => [e.kind, e.message])).toContainEqual([
        'required',
        'users.edit.nameRequired'
      ]);
    });

    it('names the minLength rule instead of the generic unknown message', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Test User',
        password: 'short'
      });
      await fixture.whenStable();

      const errors = component.userForm.password().errors();

      expect(errors.find((e) => e.kind === 'minLength')?.message).toBe(
        'users.edit.passwordMinLength'
      );
    });

    it('accepts a password made only of lower-case letters', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Test User',
        password: 'passwordonly'
      });
      await fixture.whenStable();

      expect(component.userForm.password().errors()).toEqual([]);
      expect(component.userForm.password().valid()).toBe(true);
    });

    it('rejects a password longer than the server ceiling', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Test User',
        password: `Aa1${'x'.repeat(126)}`
      });
      await fixture.whenStable();

      const errors = component.userForm.password().errors();

      expect(errors.some((e) => e.kind === 'maxLength')).toBe(true);
      expect(errors.find((e) => e.kind === 'maxLength')?.message).toBe(
        'users.edit.passwordMaxLength'
      );
    });
  });

  describe('canSubmit', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should be false when form is pristine (not dirty)', () => {
      expect(component['canSubmit']()).toBe(false);
    });

    it('should be true when form is valid and dirty', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      expect(component['canSubmit']()).toBe(true);
    });

    it('should be false when form is invalid', async () => {
      patchForm({
        email: '',
        name: 'Test User',
        password: ''
      });
      await fixture.whenStable();
      expect(component['canSubmit']()).toBe(false);
    });

    it('should be false while an unlock or a session revocation is out', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.moderating.set(true);
      expect(component['canSubmit']()).toBe(false);
    });
  });

  describe('a target the editor may not update', () => {
    it('returns to the detail page with a notice instead of the form', () => {
      permittedSignal.set(false);
      const navigateSpy = vi.spyOn(router, 'navigate');

      fixture.detectChanges();

      expect(notifyMock.info).toHaveBeenCalledWith('users.edit.errorNoAccess');
      expect(navigateSpy).toHaveBeenCalledWith(['/admin', 'users', 'user-1']);
      expect(component.user()).toBeNull();
    });

    it('names the super role when the target holds one', () => {
      permittedSignal.set(false);
      userServiceMock.getById.mockReturnValue(
        of({ ...mockUser, roles: [{ ...mockUserRole, isSuper: true }] })
      );

      fixture.detectChanges();

      expect(notifyMock.info).toHaveBeenCalledWith(
        'users.edit.superTargetReadOnly'
      );
    });

    it('sends a load that the server refuses to the forbidden page', () => {
      const navigateSpy = vi.spyOn(router, 'navigate');

      userServiceMock.getById.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 403 }))
      );

      fixture.detectChanges();

      expect(navigateSpy).toHaveBeenCalledWith(['/forbidden'], {
        replaceUrl: true
      });
      expect(component['error']()).toBeNull();
      expect(notifyMock.error).not.toHaveBeenCalled();
    });
  });

  describe('canAssignRole (instance-level)', () => {
    it('passes the role as the instance', () => {
      const role = { id: 'role-2', name: 'editor' };

      // @ts-expect-error a partial role is enough for the permission check
      component.canAssignRole(role);
      expect(authStoreMock.hasPermissions).toHaveBeenCalledWith({
        action: 'assign',
        subject: 'Role',
        instance: role
      });
    });

    it('refuses a super role even when the ability allows it', () => {
      expect(
        component.canAssignRole({
          ...mockUserRole,
          id: 'role-x',
          isSuper: true
        })
      ).toBe(false);
    });
  });

  describe('super role in the role select', () => {
    const superRole: RoleAdminResponse = {
      ...mockUserRole,
      id: 'role-super',
      name: 'admin',
      isSuper: true
    };

    function hint(): string | undefined {
      fixture.detectChanges();

      return (fixture.nativeElement as HTMLElement)
        .querySelector('mat-hint')
        ?.textContent?.trim();
    }

    it('explains why a super role is disabled', () => {
      roleCatalogMock.getAll.mockReturnValue(of([mockUserRole, superRole]));

      expect(hint()).toBe('Super roles are assigned only by the system');
    });

    it('shows no hint when the catalog has no super role', () => {
      roleCatalogMock.getAll.mockReturnValue(of([mockUserRole]));

      expect(hint()).toBeUndefined();
    });
  });

  describe('canManageUser (instance-level)', () => {
    it('should return false when user is not loaded', () => {
      expect(component['canManageUser']()).toBe(false);
    });

    it('should return true when hasPermissions returns true for instance', () => {
      fixture.detectChanges();
      permittedSignal.set(true);
      expect(component['canManageUser']()).toBe(true);
    });

    it('should return false when hasPermissions returns false for instance', () => {
      fixture.detectChanges();
      permittedSignal.set(false);
      expect(component['canManageUser']()).toBe(false);
    });

    it('passes the whole loaded user as the instance', () => {
      fixture.detectChanges();
      component['canManageUser']();

      const updateChecks = authStoreMock.hasPermissions.mock.calls
        .map(([check]) => check)
        .filter((check) => check.action === 'update');

      expect(updateChecks.length).toBeGreaterThan(1);

      for (const check of updateChecks) {
        expect(check).toEqual({
          action: 'update',
          subject: 'User',
          instance: mockUser
        });
      }
    });
  });

  describe('canDelete (instance-level)', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should be true when permitted editing another user', () => {
      permittedSignal.set(true);
      currentUserSignal.set({ id: 'admin-id' });
      expect(component['canDelete']()).toBe(true);
    });

    it('should be false when editing own account', () => {
      permittedSignal.set(true);
      currentUserSignal.set({ id: 'user-1' });
      expect(component['canDelete']()).toBe(false);
    });

    it('should be false when lacking delete permission', () => {
      permittedSignal.set(false);
      currentUserSignal.set({ id: 'admin-id' });
      expect(component['canDelete']()).toBe(false);
    });

    it('should return false when user is not loaded', () => {
      component['user'].set(null);
      permittedSignal.set(true);
      currentUserSignal.set({ id: 'admin-id' });
      expect(component['canDelete']()).toBe(false);
    });

    it('passes the whole loaded user as the instance', () => {
      permittedSignal.set(true);
      currentUserSignal.set({ id: 'admin-id' });
      component['canDelete']();

      expect(authStoreMock.hasPermissions).toHaveBeenCalledWith({
        action: 'delete',
        subject: 'User',
        instance: mockUser
      });
    });
  });

  describe('onSubmit', () => {
    beforeEach(async () => {
      fixture.detectChanges();
      // Make form dirty by changing a value
      patchForm({
        email: 'test@example.com',
        name: 'Test User',
        password: ''
      });
      await fixture.whenStable();
    });

    it('should not submit when form is invalid', async () => {
      patchForm({
        email: '',
        name: 'Test User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();
      expect(usersStoreMock.updateUser).not.toHaveBeenCalled();
    });

    it('should call updateUser with form values (no password)', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith('user-1', {
        email: 'test@example.com',
        name: 'Changed User',
        isActive: true
      });
    });

    it('sends one update when the form is submitted again while it runs', async () => {
      usersStoreMock.updateUser.mockReturnValue(NEVER);
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      const formEl: HTMLFormElement =
        fixture.nativeElement.querySelector('form');

      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));

      expect(usersStoreMock.updateUser).toHaveBeenCalledTimes(1);
      expect(component.userForm().submitting()).toBe(true);
    });

    it('should include password when provided', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: 'newPassword1'
      });
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          password: 'newPassword1',
          currentPassword: 'AdminPass1'
        })
      );
    });

    it('should not include isActive when lacking update permission', async () => {
      permittedSignal.set(false);
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith('user-1', {
        email: 'test@example.com',
        name: 'Changed User'
      });
    });

    it('should show snackbar and navigate to user detail on success', async () => {
      const navigateSpy = vi.spyOn(router, 'navigate');

      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.edit.successUpdated'
      );
      expect(navigateSpy).toHaveBeenCalledWith(['/admin', 'users', 'user-1']);
    });

    it('should call updateCurrentUser when editing own account', async () => {
      currentUserSignal.set({ id: 'user-1' });
      const updatedUser = { ...mockUser, name: 'Updated' };

      usersStoreMock.updateUser.mockReturnValue(of(updatedUser));

      patchForm({
        email: 'test@example.com',
        name: 'Updated User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(authStoreMock.updateCurrentUser).toHaveBeenCalledWith(updatedUser);
    });

    it('should not call updateCurrentUser when editing another user', async () => {
      currentUserSignal.set({ id: 'admin-id' });
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(authStoreMock.updateCurrentUser).not.toHaveBeenCalled();
    });

    it('should reset password field after successful update', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: 'OldPassword1'
      });
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();

      expect(component.userModel().password).toBe('');
      expect(component.stepUpPasswordModel().currentPassword).toBe('');
    });

    it('should set error on update failure', async () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Update failed' },
        status: 400
      });

      usersStoreMock.updateUser.mockReturnValue(throwError(() => httpError));

      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(component['error']()).toBe(
        'Failed to update user. Please try again.'
      );
      await fixture.whenStable();
      expect(component.userForm().submitting()).toBe(false);
    });

    it('should show fallback error when no server message on failure', async () => {
      const httpError = new HttpErrorResponse({ error: null, status: 500 });

      usersStoreMock.updateUser.mockReturnValue(throwError(() => httpError));

      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(component['error']()).toBe(
        'Failed to update user. Please try again.'
      );
    });
  });

  describe('unlockAccount', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should call updateUser with unlockAccount flag', () => {
      component.unlockAccount();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith('user-1', {
        unlockAccount: true
      });
    });

    it('should update user signal and show success snackbar', () => {
      const unlockedUser = { ...mockUser, lockedUntil: null };

      usersStoreMock.updateUser.mockReturnValue(of(unlockedUser));

      component.unlockAccount();

      expect(component['user']()).toEqual(unlockedUser);
      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.edit.successUnlocked'
      );
      expect(component.moderating()).toBe(false);
    });

    it('should show error snackbar on unlock failure', () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Unlock failed' },
        status: 400
      });

      usersStoreMock.updateUser.mockReturnValue(throwError(() => httpError));

      component.unlockAccount();

      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'users.edit.errorUnlockFailed'
      );
      expect(component.moderating()).toBe(false);
    });

    it('should show fallback message when no server error message', () => {
      const httpError = new HttpErrorResponse({ error: null, status: 500 });

      usersStoreMock.updateUser.mockReturnValue(throwError(() => httpError));

      component.unlockAccount();

      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'users.edit.errorUnlockFailed'
      );
    });
  });

  describe('two-factor reset', () => {
    const enrolledUser: User = { ...mockUser, mfaEnabled: true };

    function resetButton(): HTMLButtonElement | undefined {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button')
      ).find((b) => b.textContent?.includes('Reset two-factor'));
    }

    it('offers the reset for an enrolled user who is not the current one', () => {
      userServiceMock.getById.mockReturnValue(of(enrolledUser));
      fixture.detectChanges();

      expect(component['canResetMfa']()).toBe(true);
      expect(resetButton()).toBeTruthy();
    });

    it('hides the reset for a user without the factor', () => {
      fixture.detectChanges();

      expect(component['canResetMfa']()).toBe(false);
      expect(resetButton()).toBeUndefined();
    });

    it('hides the reset on the own record, which the profile owns', () => {
      userServiceMock.getById.mockReturnValue(of(enrolledUser));
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();

      expect(component['canResetMfa']()).toBe(false);
      expect(resetButton()).toBeUndefined();
    });

    it('opens the dialog with the caller factor and keeps the record it returns', () => {
      userServiceMock.getById.mockReturnValue(of(enrolledUser));
      currentUserSignal.set({
        id: 'admin-id',
        hasPassword: false,
        mfaEnabled: true
      });
      const resetUser = { ...enrolledUser, mfaEnabled: false };

      dialogMock.open.mockReturnValue({ afterClosed: () => of(resetUser) });
      fixture.detectChanges();

      component.openMfaReset();

      expect(dialogMock.open).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          data: { user: enrolledUser, factor: 'code' }
        })
      );
      expect(component['user']()).toEqual(resetUser);
    });

    it('keeps the record when the dialog is dismissed', () => {
      userServiceMock.getById.mockReturnValue(of(enrolledUser));
      dialogMock.open.mockReturnValue({ afterClosed: () => of(undefined) });
      fixture.detectChanges();

      component.openMfaReset();

      expect(component['user']()).toEqual(enrolledUser);
    });
  });

  describe('session revocation', () => {
    function revokeButton(): HTMLButtonElement | undefined {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button')
      ).find((b) => b.textContent?.includes('Sign out everywhere'));
    }

    it('offers the action for another user', () => {
      fixture.detectChanges();

      expect(revokeButton()).toBeTruthy();
    });

    it('hides the action on the own record', () => {
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();

      expect(revokeButton()).toBeUndefined();
    });

    it('hides the action without update:User', () => {
      permittedSignal.set(false);
      fixture.detectChanges();

      expect(revokeButton()).toBeUndefined();
    });

    it('ends the sessions after the confirmation and reports success', () => {
      dialogMock.open.mockReturnValue({ afterClosed: () => of(true) });
      fixture.detectChanges();

      component.confirmRevokeSessions();

      const dialogData = dialogMock.open.mock.calls[0][1]['data'];

      expect(dialogData['message']).toContain('Test User');
      expect(userServiceMock.revokeSessions).toHaveBeenCalledWith('user-1');
      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.edit.successSessionsRevoked'
      );
      expect(component.moderating()).toBe(false);
    });

    it('does nothing when the confirmation is dismissed', () => {
      dialogMock.open.mockReturnValue({ afterClosed: () => of(false) });
      fixture.detectChanges();

      component.confirmRevokeSessions();

      expect(userServiceMock.revokeSessions).not.toHaveBeenCalled();
    });

    it('reports a failure with the fallback key', () => {
      const httpError = new HttpErrorResponse({ error: null, status: 500 });

      userServiceMock.revokeSessions.mockReturnValue(
        throwError(() => httpError)
      );
      dialogMock.open.mockReturnValue({ afterClosed: () => of(true) });
      fixture.detectChanges();

      component.confirmRevokeSessions();

      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'users.edit.errorRevokeSessionsFailed'
      );
      expect(component.moderating()).toBe(false);
    });
  });

  describe('moderation on the own record', () => {
    const lockedUser: User = {
      ...mockUser,
      lockedUntil: new Date(Date.now() + 60_000).toISOString()
    };

    function activeCheckbox(): Element | null {
      return (fixture.nativeElement as HTMLElement).querySelector(
        'mat-checkbox'
      );
    }

    function unlockButton(): HTMLButtonElement | undefined {
      return Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll('button')
      ).find((b) => b.textContent?.includes('Unlock'));
    }

    it('offers the active checkbox and the unlock on another record', () => {
      userServiceMock.getById.mockReturnValue(of(lockedUser));
      fixture.detectChanges();

      expect(activeCheckbox()).not.toBeNull();
      expect(unlockButton()).toBeTruthy();
    });

    it('counts the active checkbox as a change until it is put back, and saves it', async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      const input = activeCheckbox()?.querySelector('input');

      expect(input?.checked).toBe(true);
      input?.click();
      expect(component['canSubmit']()).toBe(true);
      input?.click();
      expect(component['canSubmit']()).toBe(false);

      input?.click();
      component.onSubmit();
      expect(usersStoreMock.updateUser).toHaveBeenCalledExactlyOnceWith(
        'user-1',
        { email: 'test@example.com', name: 'Test User', isActive: false }
      );
    });

    it('hides the active checkbox and the unlock on the own record', () => {
      userServiceMock.getById.mockReturnValue(of(lockedUser));
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();

      expect(activeCheckbox()).toBeNull();
      expect(unlockButton()).toBeUndefined();
    });

    it('leaves isActive out of the update of the own record', async () => {
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();

      component.onSubmit();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith('user-1', {
        email: 'test@example.com',
        name: 'Changed User'
      });
    });
  });

  describe('credentials on the own record', () => {
    function host(): HTMLElement {
      return fixture.nativeElement as HTMLElement;
    }

    it('offers the email and the new password on another record', () => {
      fixture.detectChanges();

      expect(host().querySelector('input[type="email"]')).not.toBeNull();
      expect(host().querySelector('input[type="password"]')).not.toBeNull();
      expect(
        host().querySelector('[data-testid="credentials-on-profile"]')
      ).toBeNull();
    });

    it('shows the email as text, hides the new password and links the profile', async () => {
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();
      await fixture.whenStable();

      expect(host().querySelector('input[type="email"]')).toBeNull();
      expect(host().querySelector('input[type="password"]')).toBeNull();
      const block = host().querySelector(
        '[data-testid="credentials-on-profile"]'
      );

      expect(block?.textContent).toContain('test@example.com');
      expect(block?.querySelector('a')?.getAttribute('href')).toBe('/profile');
    });

    it('saves a name edit of the own record with the stored address and no factor', async () => {
      currentUserSignal.set({ id: 'user-1' });
      fixture.detectChanges();
      component.userModel.update((m) => ({ ...m, name: 'Changed User' }));
      await fixture.whenStable();

      component.onSubmit();

      expect(dialogMock.open).not.toHaveBeenCalled();
      expect(usersStoreMock.updateUser).toHaveBeenCalledWith('user-1', {
        email: 'test@example.com',
        name: 'Changed User'
      });
    });
  });

  describe('role assignment', () => {
    const mockRoles = [
      {
        id: 'role-user',
        name: SYSTEM_ROLES.USER,
        description: null,
        isSystem: true,
        isSuper: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z'
      },
      {
        id: 'role-admin',
        name: SYSTEM_ROLES.ADMIN,
        description: null,
        isSystem: true,
        isSuper: false,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z'
      }
    ];

    beforeEach(() => {
      roleCatalogMock.getAll.mockReturnValue(of(mockRoles));
      fixture.detectChanges();
    });

    function roleSelect(): HTMLElement {
      return fixture.nativeElement.querySelector('mat-select');
    }

    async function toggleRole(name: string): Promise<void> {
      if (roleSelect().getAttribute('aria-expanded') !== 'true') {
        roleSelect().click();
        await fixture.whenStable();
      }

      Array.from(document.querySelectorAll<HTMLElement>('mat-option'))
        .find((option) => option.textContent?.trim() === name)
        ?.click();
      await fixture.whenStable();
    }

    it('counts a role picked in the select as a change until it is put back', async () => {
      await fixture.whenStable();
      expect(roleSelect().textContent).toContain(SYSTEM_ROLES.USER);

      await toggleRole(SYSTEM_ROLES.ADMIN);
      expect(component.userModel().roleIds).toEqual([
        'role-user',
        'role-admin'
      ]);
      expect(component['canSubmit']()).toBe(true);
      // The picked row stays the active one, so the keyboard goes on from it.
      expect(
        document.querySelector('.mat-mdc-option-active')?.textContent
      ).toContain(SYSTEM_ROLES.ADMIN);

      await toggleRole(SYSTEM_ROLES.ADMIN);
      expect(component['canSubmit']()).toBe(false);
    });

    it('does not count another order of the same roles as a change', () => {
      userServiceMock.getById.mockReturnValue(
        of({ ...mockUser, roles: mockRoles.toReversed() })
      );
      component.loadUser();
      patchForm({ roleIds: ['role-user', 'role-admin'] });

      expect(component['canSubmit']()).toBe(false);
    });

    it('sends only the role requests when only the roles changed', () => {
      patchForm({ roleIds: ['role-admin'] });
      component.onSubmit();

      expect(userRoleServiceMock.assignRole).toHaveBeenCalledOnce();
      expect(userRoleServiceMock.removeRole).toHaveBeenCalledOnce();
      expect(usersStoreMock.updateUser).not.toHaveBeenCalled();
    });

    it('locks the select while a session revocation is out', async () => {
      await fixture.whenStable();
      expect(roleSelect().getAttribute('aria-disabled')).toBe('false');

      component.moderating.set(true);
      await fixture.whenStable();
      expect(roleSelect().getAttribute('aria-disabled')).toBe('true');
    });

    it('should call assignRoleToUser for newly added roles on submit', () => {
      patchForm({ roleIds: ['role-user', 'role-admin'] });
      component.onSubmit();

      expect(userRoleServiceMock.assignRole).toHaveBeenCalledWith(
        'user-1',
        'role-admin'
      );
    });

    it('should call removeRoleFromUser for removed roles on submit', () => {
      patchForm({ roleIds: [] });
      component.onSubmit();

      expect(userRoleServiceMock.removeRole).toHaveBeenCalledWith(
        'user-1',
        'role-user'
      );
    });

    it('starts again from the saved roles after a role save', async () => {
      patchForm({ roleIds: ['role-admin'] });
      component.onSubmit();
      await fixture.whenStable();

      expect(component.userModel().roleIds).toEqual(['role-admin']);
      expect(component['canSubmit']()).toBe(false);
      patchForm({ roleIds: ['role-user'] });
      expect(component['canSubmit']()).toBe(true);
    });

    function refusal(errorKey: string, status: number): HttpErrorResponse {
      return new HttpErrorResponse({ status, error: { errorKey } });
    }

    it('reads the roles again and drops a gone role after unknownRole', () => {
      userRoleServiceMock.assignRole.mockReturnValue(
        throwError(() => refusal(ErrorKeys.ROLES.UNKNOWN_ROLE, 422))
      );
      roleCatalogMock.getAll.mockReturnValue(of([mockRoles[0]]));
      patchForm({ roleIds: ['role-user', 'role-admin'] });
      component.onSubmit();

      expect(roleCatalogMock.getAll).toHaveBeenCalledTimes(2);
      expect(component.availableRoles()).toEqual([mockRoles[0]]);
      expect(component.userModel().roleIds).toEqual(['role-user']);
      expect(component.error()).not.toBeNull();
    });

    it('keeps the roles after another refusal', () => {
      userRoleServiceMock.assignRole.mockReturnValue(
        throwError(() =>
          refusal(ErrorKeys.ROLES.SUPER_ROLE_ASSIGN_FORBIDDEN, 403)
        )
      );
      patchForm({ roleIds: ['role-user', 'role-admin'] });
      component.onSubmit();

      expect(roleCatalogMock.getAll).toHaveBeenCalledOnce();
      expect(component.userModel().roleIds).toEqual([
        'role-user',
        'role-admin'
      ]);
    });

    it('keeps the selection when the second read fails', () => {
      userRoleServiceMock.assignRole.mockReturnValue(
        throwError(() => refusal(ErrorKeys.ROLES.UNKNOWN_ROLE, 422))
      );
      roleCatalogMock.getAll.mockReturnValue(
        throwError(() => new HttpErrorResponse({ status: 500 }))
      );
      patchForm({ roleIds: ['role-user', 'role-admin'] });
      component.onSubmit();

      expect(component.availableRoles()).toEqual(mockRoles);
      expect(component.userModel().roleIds).toEqual([
        'role-user',
        'role-admin'
      ]);
    });
  });

  describe('credential step-up', () => {
    beforeEach(async () => {
      fixture.detectChanges();
      await fixture.whenStable();
    });

    function changePassword(): void {
      patchForm({
        email: 'test@example.com',
        name: 'Test User',
        password: 'NewPassword1'
      });
    }

    function rendered(): string {
      fixture.detectChanges();

      return (fixture.nativeElement as HTMLElement).textContent ?? '';
    }

    it('asks for nothing while neither the email nor the password changes', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Renamed User',
        password: ''
      });
      await fixture.whenStable();

      expect(component['credentialChanged']()).toBe(false);
      expect(component['canSubmit']()).toBe(true);
      expect(rendered()).not.toContain('Your current password');
    });

    it('blocks a password change until the caller enters its own password', async () => {
      changePassword();
      await fixture.whenStable();

      expect(rendered()).toContain('Your current password');
      expect(component['canSubmit']()).toBe(false);
      component.onSubmit();
      expect(usersStoreMock.updateUser).not.toHaveBeenCalled();

      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      expect(component['canSubmit']()).toBe(true);
    });

    it('sends an authenticator code for an account without a password', async () => {
      currentUserSignal.set({
        id: 'admin-id',
        hasPassword: false,
        mfaEnabled: true
      });
      changePassword();
      component.stepUpCodeModel.set({ code: ' 123456 ' });
      await fixture.whenStable();

      expect(rendered()).toContain('Code from your authenticator app');
      component.onSubmit();

      const sent = usersStoreMock.updateUser.mock.calls[0][1] as Record<
        string,
        unknown
      >;

      expect(sent['code']).toBe('123456');
      expect(sent).not.toHaveProperty('currentPassword');
    });

    it('explains the change is unavailable to an account with no factor', async () => {
      currentUserSignal.set({
        id: 'admin-id',
        hasPassword: false,
        mfaEnabled: false
      });
      changePassword();
      await fixture.whenStable();

      expect(rendered()).toContain('first set a password');
      expect(component['canSubmit']()).toBe(false);
    });

    it('shows a wrong password of the caller on its field', async () => {
      usersStoreMock.updateUser.mockReturnValue(
        throwError(
          () =>
            new HttpErrorResponse({
              error: { errorKey: ErrorKeys.AUTH.INVALID_CURRENT_PASSWORD },
              status: 403
            })
        )
      );
      changePassword();
      component.stepUpPasswordModel.set({ currentPassword: 'Wrong-Pass-00' });
      await fixture.whenStable();
      component.onSubmit();
      await fixture.whenStable();

      const host = fixture.nativeElement as HTMLElement;

      expect(host.querySelector('mat-error')?.textContent).toBe(
        'Current password is incorrect'
      );
      expect(component.error()).toBeNull();
      expect(component['canSubmit']()).toBe(false);

      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      expect(component['canSubmit']()).toBe(true);
    });

    it.each([
      [ErrorKeys.USERS.EMAIL_EXISTS, 'email'],
      [ErrorKeys.AUTH.PASSWORD_BREACHED, 'password']
    ] as const)('shows %s on the %s field', async (errorKey, field) => {
      usersStoreMock.updateUser.mockReturnValue(
        throwError(
          () => new HttpErrorResponse({ error: { errorKey }, status: 409 })
        )
      );
      changePassword();
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();
      await fixture.whenStable();

      expect(component.userForm[field]().errors()).toEqual([
        expect.objectContaining({ kind: 'server', message: errorKey })
      ]);
      expect(component.error()).toBeNull();
    });

    it.each([{ name: 'Other Name' }, { email: 'other@example.com' }])(
      'lets a refused password go again after a change of %o',
      async (change) => {
        usersStoreMock.updateUser.mockReturnValue(
          throwError(
            () =>
              new HttpErrorResponse({
                error: { errorKey: ErrorKeys.AUTH.PASSWORD_TOO_COMMON },
                status: 400
              })
          )
        );
        changePassword();
        component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
        await fixture.whenStable();
        component.onSubmit();
        await fixture.whenStable();
        expect(component.userForm().invalid()).toBe(true);

        component.userModel.update((m) => ({ ...m, ...change }));

        expect(component.userForm().invalid()).toBe(false);
      }
    );
  });

  describe('email change confirmation', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should open confirm dialog when email changes on submit', async () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      patchForm({
        email: 'new@example.com',
        name: 'Test User',
        password: ''
      });
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();

      expect(dialogMock.open).toHaveBeenCalled();
      const dialogData = dialogMock.open.mock.calls[0][1]['data'];

      expect(dialogData['message']).toContain('new@example.com');
      expect(dialogData['message']).toContain('Test User');
    });

    it('should not call updateUser when email-change dialog is cancelled', async () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      patchForm({
        email: 'new@example.com',
        name: 'Test User',
        password: ''
      });
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();

      expect(usersStoreMock.updateUser).not.toHaveBeenCalled();
    });

    it('should call updateUser with new email when dialog is confirmed', async () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      patchForm({
        email: 'new@example.com',
        name: 'Test User',
        password: ''
      });
      component.stepUpPasswordModel.set({ currentPassword: 'AdminPass1' });
      await fixture.whenStable();
      component.onSubmit();

      expect(usersStoreMock.updateUser).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ email: 'new@example.com' })
      );
    });

    it('should not open dialog when only non-email fields changed', async () => {
      patchForm({
        email: 'test@example.com',
        name: 'Changed User',
        password: ''
      });
      await fixture.whenStable();
      component.onSubmit();

      expect(dialogMock.open).not.toHaveBeenCalled();
      expect(usersStoreMock.updateUser).toHaveBeenCalled();
    });
  });

  describe('confirmDelete', () => {
    beforeEach(() => {
      fixture.detectChanges();
    });

    it('should not open dialog when user is null', () => {
      component['user'].set(null);
      component.confirmDelete();

      expect(dialogMock.open).not.toHaveBeenCalled();
    });

    it('should open confirm dialog with user name in message', () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete();

      expect(dialogMock.open).toHaveBeenCalled();
      const dialogData = dialogMock.open.mock.calls[0][1]['data'];

      expect(dialogData['message']).toContain('Test User');
    });

    it('should delete user and navigate to list when dialog confirmed', () => {
      const navigateSpy = vi.spyOn(router, 'navigate');
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete();

      expect(usersStoreMock.deleteUser).toHaveBeenCalledWith('user-1');
      expect(notifyMock.success).toHaveBeenCalledWith(
        'users.edit.successDeleted'
      );
      expect(navigateSpy).toHaveBeenCalledWith(['/admin', 'users']);
    });

    it('should not delete when dialog is cancelled', () => {
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(false))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete();

      expect(usersStoreMock.deleteUser).not.toHaveBeenCalled();
    });

    it('should show error snackbar when delete fails', () => {
      const httpError = new HttpErrorResponse({
        error: { message: 'Delete failed' },
        status: 500
      });

      usersStoreMock.deleteUser.mockReturnValue(throwError(() => httpError));
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete();

      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'users.edit.errorDeleteFailed'
      );
    });

    it('should show fallback message when delete fails without server message', () => {
      const httpError = new HttpErrorResponse({ error: null, status: 500 });

      usersStoreMock.deleteUser.mockReturnValue(throwError(() => httpError));
      const dialogRefMock = {
        afterClosed: vi.fn().mockReturnValue(of(true))
      };

      dialogMock.open.mockReturnValue(dialogRefMock);

      component.confirmDelete();

      expect(notifyMock.error).toHaveBeenCalledWith(
        httpError,
        'users.edit.errorDeleteFailed'
      );
    });
  });

  // The delete button must carry the `app-btn-danger` utility class so the
  // M3 destructive tone (mapped to `--mat-sys-error`) is applied. Without
  // the class, the button silently renders in the default neutral text tone
  // — the exact silent regression this guards against. Computed-style verification
  // against the resolved palette runs in the Playwright visual regression
  // spec (jsdom does not load global stylesheets).
  describe('destructive button class regression', () => {
    it('renders the delete button with the app-btn-danger class', () => {
      permittedSignal.set(true);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      const buttons = Array.from(root.querySelectorAll<HTMLElement>('button'));
      const deleteButton = buttons.find(
        (b) => b.querySelector('mat-icon')?.textContent?.trim() === 'delete'
      );

      expect(deleteButton).toBeTruthy();
      expect(deleteButton?.classList.contains('app-btn-danger')).toBe(true);
    });
  });
});
