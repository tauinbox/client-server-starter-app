import type { OnDestroy, OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  signal,
  ViewContainerRef
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardTitle
} from '@angular/material/card';
import { MatButton, MatIconButton } from '@angular/material/button';
import { PasswordToggleComponent } from '@shared/components/password-toggle/password-toggle.component';
import { Router, RouterLink } from '@angular/router';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import {
  email,
  form,
  maxLength,
  minLength,
  required,
  submit,
  validate
} from '@angular/forms/signals';
import {
  MatFormField,
  MatHint,
  MatLabel,
  MatPrefix
} from '@angular/material/form-field';
import { MatCheckbox } from '@angular/material/checkbox';
import { MatChipSet, MatChip, MatChipAvatar } from '@angular/material/chips';
import { MatSelect } from '@angular/material/select';
import { MatOption } from '@angular/material/core';
import { MatDialog } from '@angular/material/dialog';
import { UserService } from '../../services/user.service';
import { RoleCatalogService } from '@core/services/role-catalog.service';
import { UserRoleService } from '../../services/user-role.service';
import { NotifyService } from '@core/services/notify.service';
import { AuthStore } from '../../../auth/store/auth.store';
import {
  createStepUpFactorForm,
  stepUpFactorOf
} from '../../../auth/utils/step-up-factor-form';
import type { UpdateUser, User } from '../../models/user.types';
import type { HttpErrorResponse } from '@angular/common/http';
import type { Observable } from 'rxjs';
import { catchError, concatMap, EMPTY, forkJoin, of, tap } from 'rxjs';
import {
  fieldRefusal,
  PASSWORD_REFUSALS,
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { HeldRefusal } from '@shared/forms/held-refusal';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { AppRouteSegmentEnum } from '../../../../app.route-segment.enum';
import { UsersStore } from '../../store/users.store';
import type { RoleAdminResponse } from '@app/shared/types';
import {
  ErrorKeys,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH
} from '@app/shared/constants';
import { KeyboardShortcutsService } from '@core/services/keyboard-shortcuts.service';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { requiredNotBlank } from '@shared/forms/required-not-blank';
import { DialogSize, dialogSizeConfig } from '@shared/utils/dialog.utils';
import type { MfaResetDialogData } from '../mfa-reset-dialog/mfa-reset-dialog.component';
import { MfaResetDialogComponent } from '../mfa-reset-dialog/mfa-reset-dialog.component';

type UserFormData = {
  email: string;
  name: string;
  password: string;
};

const INITIAL_USER_FORM: UserFormData = {
  email: '',
  name: '',
  password: ''
};

@Component({
  selector: 'nxs-user-edit',
  imports: [
    MatCard,
    MatCardHeader,
    MatCardTitle,
    MatLabel,
    MatIconButton,
    RouterLink,
    MatIcon,
    MatCardContent,
    MatProgressSpinner,
    MatFormField,
    MatHint,
    MatCheckbox,
    MatChipSet,
    MatChip,
    MatChipAvatar,
    MatButton,
    PasswordToggleComponent,
    MatPrefix,
    MatSelect,
    MatOption,
    TranslocoDirective,
    NxsFormFieldComponent
  ],
  templateUrl: './user-edit.component.html',
  styleUrl: './user-edit.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class UserEditComponent implements OnInit, OnDestroy {
  readonly #userService = inject(UserService);
  readonly #roleCatalog = inject(RoleCatalogService);
  readonly #userRoleService = inject(UserRoleService);
  readonly #usersStore = inject(UsersStore);
  readonly #authStore = inject(AuthStore);
  readonly #router = inject(Router);
  readonly #notify = inject(NotifyService);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #translocoService = inject(TranslocoService);
  readonly #shortcuts = inject(KeyboardShortcutsService);
  readonly #dialog = inject(MatDialog);
  readonly #viewContainerRef = inject(ViewContainerRef);

  readonly id = input.required<string>();
  readonly user = signal<User | null>(null);
  readonly loading = signal(true);
  /** An unlock or a session revocation is out. */
  readonly moderating = signal(false);
  readonly error = signal<string | null>(null);
  /** A load that failed for a reason other than a missing user. */
  readonly loadFailed = signal(false);
  readonly availableRoles = signal<RoleAdminResponse[]>([]);
  readonly selectedRoleIds = signal<string[]>([]);
  readonly #initialRoleIds = signal<string[]>([]);
  readonly isActive = signal(true);
  readonly #initialIsActive = signal(true);

  #cleanupSave: (() => void) | null = null;

  readonly userModel = signal<UserFormData>({ ...INITIAL_USER_FORM });
  readonly #initialFormData = signal<UserFormData>({ ...INITIAL_USER_FORM });
  readonly #refusedPassword = new HeldRefusal<UserFormData>(PASSWORD_REFUSALS, [
    'password',
    'name',
    'email'
  ]);

  readonly userForm = form(
    this.userModel,
    (path) => {
      required(path.email, { message: 'users.edit.emailRequired' });
      email(path.email, { message: 'users.edit.emailInvalid' });
      requiredNotBlank(path.name, { message: 'users.edit.nameRequired' });
      minLength(path.password, MIN_PASSWORD_LENGTH, {
        message: 'users.edit.passwordMinLength'
      });
      maxLength(path.password, MAX_PASSWORD_LENGTH, {
        message: 'users.edit.passwordMaxLength'
      });
      validate(path.password, () =>
        this.#refusedPassword.error(this.userModel())
      );
    },
    { submission: { action: () => this.#performSave() } }
  );

  /** A write of the record is out, so no second write starts. */
  protected readonly busy = computed(
    () => this.userForm().submitting() || this.moderating()
  );

  protected readonly formChanged = computed(() => {
    const current = this.userModel();
    const initial = this.#initialFormData();

    return (
      current.email !== initial.email ||
      current.name !== initial.name ||
      current.password !== initial.password
    );
  });

  /** The server demands a step-up exactly for these two changes. */
  protected readonly credentialChanged = computed(() => {
    const current = this.userModel();

    return (
      current.email !== this.#initialFormData().email ||
      current.password.trim() !== ''
    );
  });

  /**
   * The factor the CALLER proves itself with before a password or email
   * change. The provider proof never reaches the users route, so an account
   * with factor `none` cannot change them here.
   */
  protected readonly stepUpFactor = computed(() =>
    stepUpFactorOf(this.#authStore.user())
  );

  readonly #stepUp = createStepUpFactorForm(this.stepUpFactor, {
    passwordRequired: 'users.edit.currentPasswordRequired',
    codeRequired: 'users.edit.stepUpCodeRequired'
  });

  readonly stepUpPasswordModel = this.#stepUp.passwordModel;
  readonly stepUpPasswordForm = this.#stepUp.passwordForm;
  readonly stepUpCodeModel = this.#stepUp.codeModel;
  readonly stepUpCodeForm = this.#stepUp.codeForm;

  protected readonly rolesChanged = computed(() => {
    const initial = this.#initialRoleIds();
    const selected = this.selectedRoleIds();

    if (initial.length !== selected.length) return true;

    return selected.some((id) => !initial.includes(id));
  });

  protected readonly isActiveChanged = computed(
    () => this.isActive() !== this.#initialIsActive()
  );

  protected readonly canSubmit = computed(() => {
    const state = this.userForm();

    return (
      state.valid() &&
      !this.busy() &&
      (!this.credentialChanged() || !this.#stepUp.invalid()) &&
      (this.formChanged() || this.rolesChanged() || this.isActiveChanged())
    );
  });

  protected readonly canManageUser = computed(() => {
    const u = this.user();

    if (!u) return false;

    return this.#authStore.hasPermissions({
      action: 'update',
      subject: 'User',
      instance: u
    });
  });

  protected readonly canAssignRoles = computed(() =>
    this.#authStore.hasPermissions({ action: 'assign', subject: 'Role' })
  );

  /**
   * A grant on `assign` can be limited to some roles. A role outside it stays
   * visible but cannot be added or removed. The server refuses to add or remove
   * a super role for every caller.
   */
  canAssignRole(role: RoleAdminResponse): boolean {
    return (
      !role.isSuper &&
      this.#authStore.hasPermissions({
        action: 'assign',
        subject: 'Role',
        instance: role
      })
    );
  }

  protected readonly hasSuperRole = computed(() =>
    this.availableRoles().some((role) => role.isSuper)
  );

  readonly #isSelf = computed(() => this.id() === this.#authStore.user()?.id);

  /**
   * The server refuses a password and a changed email on the caller's own
   * record: the profile flows own them.
   */
  protected readonly canChangeCredentials = computed(() => !this.#isSelf());

  protected readonly canDelete = computed(() => {
    const u = this.user();

    if (!u) return false;

    return (
      this.#authStore.hasPermissions({
        action: 'delete',
        subject: 'User',
        instance: u
      }) && !this.#isSelf()
    );
  });

  /** The owner turns the factor off on the profile, with the owner's factor. */
  protected readonly canResetMfa = computed(
    () =>
      this.user()?.mfaEnabled === true &&
      this.canManageUser() &&
      !this.#isSelf()
  );

  /**
   * The server refuses `isActive`, `unlockAccount` and the session revocation
   * on the caller's own record.
   */
  protected readonly canModerate = computed(
    () => this.canManageUser() && !this.#isSelf()
  );

  ngOnInit(): void {
    this.loadUser();
    this.#cleanupSave = this.#shortcuts.registerSave(
      'shortcuts.labelSave',
      'shortcuts.groupForms',
      () => this.onSubmit()
    );
  }

  ngOnDestroy(): void {
    this.#cleanupSave?.();
  }

  loadUser(): void {
    this.loading.set(true);
    this.error.set(null);
    this.loadFailed.set(false);

    forkJoin({
      user: this.#userService.getById(this.id()),
      roles: this.#authStore.hasPermissions({ action: 'read', subject: 'Role' })
        ? this.#roleCatalog.getAll().pipe(catchError(() => of([])))
        : of([])
    })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: ({ user, roles }) => {
          if (
            !this.#authStore.hasPermissions({
              action: 'update',
              subject: 'User',
              instance: user
            })
          ) {
            this.#notify.info(
              user.roles.some((role) => role.isSuper)
                ? 'users.edit.superTargetReadOnly'
                : 'users.edit.errorNoAccess'
            );
            void this.#router.navigate([
              `/${AppRouteSegmentEnum.Admin}`,
              AppRouteSegmentEnum.Users,
              user.id
            ]);

            return;
          }

          this.availableRoles.set(roles);
          this.user.set(user);

          const formData: UserFormData = {
            email: user.email,
            name: user.name,
            password: ''
          };

          this.userModel.set(formData);
          this.#initialFormData.set({ ...formData });
          this.isActive.set(user.isActive);
          this.#initialIsActive.set(user.isActive);
          this.userForm().reset();

          const roleIds = user.roles.map((role) => role.id);

          this.#initialRoleIds.set(roleIds);
          this.selectedRoleIds.set([...roleIds]);

          this.loading.set(false);
        },
        error: (err: HttpErrorResponse) => {
          // The route guard checks the type only; the server decides on the record.
          if (err.status === 403) {
            void this.#router.navigate([`/${AppRouteSegmentEnum.Forbidden}`], {
              replaceUrl: true
            });

            return;
          }

          this.loading.set(false);
          this.loadFailed.set(err.status !== 404);
        }
      });
  }

  onRolesChange(roleIds: string[]): void {
    this.selectedRoleIds.set(roleIds);
  }

  onSubmit(): void {
    if (!this.canSubmit()) return;

    const newEmail = this.userModel().email;
    const emailChanged = newEmail !== this.#initialFormData().email;
    const u = this.user();

    if (!emailChanged || !u) {
      void submit(this.userForm);

      return;
    }

    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'users.edit.confirmEmailChangeTitle'
        ),
        message: this.#translocoService.translate(
          'users.edit.confirmEmailChangeMessage',
          {
            name: u.name,
            newEmail
          }
        ),
        confirmButton: this.#translocoService.translate(
          'users.edit.confirmEmailChangeButton'
        ),
        cancelButton: this.#translocoService.translate('common.cancel'),
        icon: 'mark_email_unread'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed) => {
        if (confirmed) {
          void submit(this.userForm);
        }
      });
  }

  #performSave(): Promise<FieldRefusal | undefined> {
    this.error.set(null);

    const sent = this.userModel();
    const ops: Observable<unknown>[] = [];
    let updatedUser: User | null = null;

    if (this.formChanged() || this.isActiveChanged()) {
      const updateData = this.#prepareUpdateData();

      ops.push(
        this.#usersStore.updateUser(this.id(), updateData).pipe(
          tap((user) => {
            updatedUser = user;
          })
        )
      );
    }

    if (this.rolesChanged()) {
      const initial = this.#initialRoleIds();
      const selected = this.selectedRoleIds();
      const toAdd = selected.filter((id) => !initial.includes(id));
      const toRemove = initial.filter((id) => !selected.includes(id));

      for (const roleId of toAdd) {
        ops.push(this.#userRoleService.assignRole(this.id(), roleId));
      }

      for (const roleId of toRemove) {
        ops.push(this.#userRoleService.removeRole(this.id(), roleId));
      }
    }

    return submitRequest(
      (ops.length ? forkJoin(ops) : of([null])).pipe(
        concatMap(() => {
          if (updatedUser) {
            this.user.set(updatedUser);

            if (this.#isSelf()) {
              this.#authStore.updateCurrentUser(updatedUser);
            }
          }

          this.#initialRoleIds.set([...this.selectedRoleIds()]);
          this.#initialIsActive.set(this.isActive());
          this.userModel.update((m) => ({ ...m, password: '' }));
          this.#initialFormData.set({ ...this.userModel() });
          this.userForm().reset();
          this.#stepUp.reset();

          this.#notify.success('users.edit.successUpdated');

          return this.#router.navigate([
            `/${AppRouteSegmentEnum.Admin}`,
            AppRouteSegmentEnum.Users,
            this.id()
          ]);
        })
      ),
      this.#destroyRef,
      {
        refusal: (err) =>
          fieldRefusal(err, this.userForm.email, [
            ErrorKeys.USERS.EMAIL_EXISTS
          ]),
        error: (err: HttpErrorResponse) => {
          if (this.credentialChanged() && this.#stepUp.hold(err)) return;

          if (!this.#refusedPassword.hold(err, this.userForm.password, sent))
            this.#handleUpdateError(err);
        }
      }
    );
  }

  #prepareUpdateData(): UpdateUser {
    const { email: emailVal, name, password } = this.userModel();
    const updateData: UpdateUser = { email: emailVal, name };

    if (password?.trim()) {
      updateData.password = password;
    }

    if (this.canModerate()) {
      updateData.isActive = this.isActive();
    }

    return this.credentialChanged()
      ? { ...updateData, ...this.#stepUp.request() }
      : updateData;
  }

  #handleUpdateError(err: HttpErrorResponse): void {
    this.error.set(
      parseHttpErrorMessage(
        err,
        this.#translocoService,
        'users.edit.errorUpdateFailed'
      )
    );

    if (err.error?.errorKey === ErrorKeys.ROLES.UNKNOWN_ROLE) {
      this.#reloadRoleCatalog();
    }
  }

  /** A failed read keeps the current state; the error interceptor reports it. */
  #reloadRoleCatalog(): void {
    this.#roleCatalog
      .getAll()
      .pipe(
        catchError(() => EMPTY),
        takeUntilDestroyed(this.#destroyRef)
      )
      .subscribe((roles) => {
        this.availableRoles.set(roles);
        this.selectedRoleIds.update((ids) =>
          ids.filter((id) => roles.some((role) => role.id === id))
        );
      });
  }

  unlockAccount(): void {
    if (this.busy()) return;

    this.moderating.set(true);
    this.#usersStore
      .updateUser(this.id(), { unlockAccount: true })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: (user) => {
          this.moderating.set(false);
          this.user.set(user);
          this.#notify.success('users.edit.successUnlocked');
        },
        error: (err: HttpErrorResponse) => {
          this.moderating.set(false);
          this.#notify.error(err, 'users.edit.errorUnlockFailed');
        }
      });
  }

  confirmRevokeSessions(): void {
    const u = this.user();

    if (!u) return;

    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'users.edit.confirmRevokeSessionsTitle'
        ),
        message: this.#translocoService.translate(
          'users.edit.confirmRevokeSessionsMessage',
          { name: u.name }
        ),
        confirmButton: this.#translocoService.translate(
          'users.edit.confirmRevokeSessionsButton'
        ),
        cancelButton: this.#translocoService.translate('common.cancel'),
        icon: 'logout'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((confirmed) => {
        if (confirmed) {
          this.#revokeSessions();
        }
      });
  }

  #revokeSessions(): void {
    this.moderating.set(true);
    this.#userService
      .revokeSessions(this.id())
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.moderating.set(false);
          this.#notify.success('users.edit.successSessionsRevoked');
        },
        error: (err: HttpErrorResponse) => {
          this.moderating.set(false);
          this.#notify.error(err, 'users.edit.errorRevokeSessionsFailed');
        }
      });
  }

  openMfaReset(): void {
    const u = this.user();

    if (!u) return;

    const data: MfaResetDialogData = { user: u, factor: this.stepUpFactor() };

    this.#dialog
      .open<MfaResetDialogComponent, MfaResetDialogData, User>(
        MfaResetDialogComponent,
        {
          ...dialogSizeConfig(DialogSize.Form),
          viewContainerRef: this.#viewContainerRef,
          data
        }
      )
      .afterClosed()
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((updated) => {
        if (updated) {
          this.user.set(updated);
        }
      });
  }

  confirmDelete(): void {
    if (!this.user()) return;

    this.#adaptiveDialog
      .openConfirm({
        title: this.#translocoService.translate(
          'users.edit.confirmDeleteTitle'
        ),
        message: this.#translocoService.translate(
          'users.edit.confirmDeleteMessage',
          {
            name: this.user()!.name
          }
        ),
        confirmButton: this.#translocoService.translate('common.delete'),
        cancelButton: this.#translocoService.translate('common.cancel'),
        icon: 'warning'
      })
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe((result) => {
        if (result) {
          this.#deleteUser();
        }
      });
  }

  #deleteUser(): void {
    this.#usersStore
      .deleteUser(this.id())
      .pipe(takeUntilDestroyed(this.#destroyRef))
      .subscribe({
        next: () => {
          this.#notify.success('users.edit.successDeleted');
          void this.#router.navigate([
            `/${AppRouteSegmentEnum.Admin}`,
            AppRouteSegmentEnum.Users
          ]);
        },
        error: (err: HttpErrorResponse) => {
          this.#notify.error(err, 'users.edit.errorDeleteFailed');
        }
      });
  }
}
