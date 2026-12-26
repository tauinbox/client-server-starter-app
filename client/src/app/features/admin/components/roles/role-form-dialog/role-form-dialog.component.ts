import type { OnDestroy, OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import type { HttpErrorResponse } from '@angular/common/http';
import {
  form,
  FormRoot,
  maxLength,
  readonly as readonlyField,
  submit as submitForm
} from '@angular/forms/signals';
import {
  fieldRefusal,
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { ErrorKeys } from '@app/shared/constants';
import { MatButtonModule } from '@angular/material/button';
import {
  MatDialogModule,
  MatDialogRef,
  MAT_DIALOG_DATA
} from '@angular/material/dialog';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import type { RoleAdminResponse } from '@app/shared/types';
import { KeyboardShortcutsService } from '@core/services/keyboard-shortcuts.service';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { requiredNotBlank } from '@shared/forms/required-not-blank';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { RolesStore } from '../../../store/roles.store';

export type RoleFormDialogData = {
  role?: RoleAdminResponse;
};

type RoleFormData = {
  name: string;
  description: string;
};

@Component({
  selector: 'nxs-role-form-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatProgressSpinner,
    FormRoot,
    TranslocoDirective,
    NxsFormFieldComponent
  ],
  templateUrl: './role-form-dialog.component.html',
  styleUrl: './role-form-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class RoleFormDialogComponent implements OnInit, OnDestroy {
  readonly #dialogRef = inject(
    MatDialogRef<RoleFormDialogComponent, RoleAdminResponse>
  );

  readonly #rolesStore = inject(RolesStore);
  readonly #shortcuts = inject(KeyboardShortcutsService);
  readonly #translocoService = inject(TranslocoService);
  readonly #destroyRef = inject(DestroyRef);
  protected readonly data = inject<RoleFormDialogData>(MAT_DIALOG_DATA);

  #cleanupSave: (() => void) | null = null;

  protected readonly isEdit = !!this.data.role;
  protected readonly isSystemRole = this.data.role?.isSystem ?? false;
  protected readonly errorMessage = signal<string | null>(null);

  readonly roleModel = signal<RoleFormData>({
    name: this.data.role?.name ?? '',
    description: this.data.role?.description ?? ''
  });

  readonly roleForm = form(
    this.roleModel,
    (path) => {
      requiredNotBlank(path.name);
      maxLength(path.name, 50);
      maxLength(path.description, 255);
      readonlyField(path.name, { when: () => this.isSystemRole });
      readonlyField(path.description, { when: () => this.isSystemRole });
    },
    { submission: { action: () => this.#save() } }
  );

  protected get formChanged(): boolean {
    const current = this.roleModel();
    const { role } = this.data;

    if (!role) return true;

    return (
      current.name !== role.name ||
      current.description !== (role.description ?? '')
    );
  }

  ngOnInit(): void {
    this.#cleanupSave = this.#shortcuts.registerSave(
      'shortcuts.labelSave',
      'shortcuts.groupForms',
      () => this.submit()
    );
  }

  ngOnDestroy(): void {
    this.#cleanupSave?.();
  }

  submit(): void {
    void submitForm(this.roleForm);
  }

  async #save(): Promise<FieldRefusal | undefined> {
    if (this.isSystemRole || !this.formChanged) return;

    const { name, description } = this.roleModel();
    const dto = {
      name: name.trim(),
      description: description.trim() || null
    };
    const { role } = this.data;
    const save$ = role
      ? this.#rolesStore.updateRole(role.id, dto)
      : this.#rolesStore.createRole(dto);

    this.errorMessage.set(null);

    return submitRequest(save$, this.#destroyRef, {
      next: (saved) => this.#dialogRef.close(saved),
      refusal: (err) =>
        fieldRefusal(err, this.roleForm.name, [ErrorKeys.ROLES.NAME_EXISTS]),
      error: (err: HttpErrorResponse) => {
        this.errorMessage.set(
          parseHttpErrorMessage(
            err,
            this.#translocoService,
            role
              ? 'admin.roles.errorUpdateFailed'
              : 'admin.roles.errorCreateFailed'
          )
        );
      }
    });
  }

  cancel(): void {
    this.#dialogRef.close();
  }
}
