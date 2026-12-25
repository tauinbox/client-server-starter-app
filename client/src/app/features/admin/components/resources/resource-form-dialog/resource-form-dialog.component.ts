import type { OnDestroy, OnInit } from '@angular/core';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import {
  form,
  FormRoot,
  maxLength,
  submit as submitForm
} from '@angular/forms/signals';
import { submitRequest } from '@shared/utils/submit-request.utils';
import { MatButtonModule } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDividerModule } from '@angular/material/divider';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import type { HttpErrorResponse } from '@angular/common/http';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import type { ResourceResponse } from '@app/shared/types';
import type { UpdateResource } from '../../../services/rbac-admin.service';
import { ResourcesStore } from '../../../store/resources.store';
import { KeyboardShortcutsService } from '@core/services/keyboard-shortcuts.service';
import { NotifyService } from '@core/services/notify.service';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { requiredNotBlank } from '@shared/forms/required-not-blank';

export type ResourceFormDialogData = {
  resource: ResourceResponse;
};

type ResourceFormData = {
  displayName: string;
  description: string;
};

@Component({
  selector: 'nxs-resource-form-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatProgressSpinner,
    MatSlideToggleModule,
    MatCheckboxModule,
    MatDividerModule,
    MatIconModule,
    MatTooltipModule,
    FormRoot,
    TranslocoDirective,
    NxsFormFieldComponent
  ],
  templateUrl: './resource-form-dialog.component.html',
  styleUrl: './resource-form-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ResourceFormDialogComponent implements OnInit, OnDestroy {
  readonly #dialogRef = inject(MatDialogRef<ResourceFormDialogComponent>);
  readonly #resourcesStore = inject(ResourcesStore);
  readonly #notify = inject(NotifyService);
  readonly #translocoService = inject(TranslocoService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #shortcuts = inject(KeyboardShortcutsService);
  protected readonly data = inject<ResourceFormDialogData>(MAT_DIALOG_DATA);

  #cleanupSave: (() => void) | null = null;

  readonly resourceModel = signal<ResourceFormData>({
    displayName: this.data.resource.displayName,
    description: this.data.resource.description ?? ''
  });

  readonly resourceForm = form(
    this.resourceModel,
    (path) => {
      requiredNotBlank(path.displayName);
      maxLength(path.displayName, 100);
    },
    { submission: { action: () => this.#save() } }
  );

  protected readonly isCustomMode = signal(
    this.data.resource.allowedActionNames !== null
  );

  protected readonly selectedActionNames = signal<Set<string>>(
    new Set(this.data.resource.allowedActionNames ?? [])
  );

  protected readonly errorMessage = signal<string | null>(null);

  /** The actions the code checks on this resource: the only ones to offer. */
  protected readonly actionNames = this.data.resource.actionNames;
  protected readonly actionLabels = computed(() =>
    this.actionNames
      .map((name) => this.#translocoService.translate(`rbacActions.${name}`))
      .join(', ')
  );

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

  get isDirty(): boolean {
    const current = this.resourceModel();
    const { resource } = this.data;

    if (
      current.displayName !== resource.displayName ||
      current.description !== (resource.description ?? '')
    ) {
      return true;
    }

    const original = resource.allowedActionNames;
    const isCustom = this.isCustomMode();

    if (original === null) return isCustom;

    if (!isCustom) return true;

    const selected = this.selectedActionNames();

    if (original.length !== selected.size) return true;

    return original.some((name) => !selected.has(name));
  }

  toggleCustomMode(enabled: boolean): void {
    this.isCustomMode.set(enabled);

    if (enabled && this.data.resource.allowedActionNames === null) {
      this.selectedActionNames.set(new Set(this.actionNames));
    }
  }

  toggleAction(actionName: string): void {
    const next = new Set(this.selectedActionNames());

    if (next.has(actionName)) {
      next.delete(actionName);
    } else {
      next.add(actionName);
    }

    this.selectedActionNames.set(next);
  }

  isActionSelected(actionName: string): boolean {
    return this.selectedActionNames().has(actionName);
  }

  submit(): void {
    void submitForm(this.resourceForm);
  }

  async #save(): Promise<undefined> {
    if (!this.isDirty) return;

    const { displayName, description } = this.resourceModel();
    const dto: UpdateResource = {
      displayName: displayName.trim(),
      description: description.trim() || null,
      allowedActionNames: this.isCustomMode()
        ? Array.from(this.selectedActionNames())
        : null
    };

    this.errorMessage.set(null);

    return submitRequest(
      this.#resourcesStore.updateResource(this.data.resource.id, dto),
      this.#destroyRef,
      {
        next: () => {
          this.#notify.success('admin.resources.successUpdated');
          this.#dialogRef.close(true);
        },
        error: (err: HttpErrorResponse) => {
          this.errorMessage.set(
            parseHttpErrorMessage(
              err,
              this.#translocoService,
              'admin.resources.errorUpdateFailed'
            )
          );
        }
      }
    );
  }

  cancel(): void {
    this.#dialogRef.close();
  }
}
