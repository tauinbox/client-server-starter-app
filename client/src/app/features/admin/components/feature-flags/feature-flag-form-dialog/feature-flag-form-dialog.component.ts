import type { OnDestroy, OnInit } from '@angular/core';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  signal,
  viewChild
} from '@angular/core';
import {
  applyEach,
  form,
  FormField,
  maxLength,
  minLength,
  pattern,
  readonly,
  required,
  submit as submitForm,
  validate
} from '@angular/forms/signals';
import {
  submitRequest,
  type FieldRefusal
} from '@shared/utils/submit-request.utils';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckbox } from '@angular/material/checkbox';
import {
  MatDialogModule,
  MatDialogRef,
  MAT_DIALOG_DATA
} from '@angular/material/dialog';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { HttpErrorResponse } from '@angular/common/http';
import { catchError, of } from 'rxjs';
import { parseHttpErrorMessage } from '@shared/utils/http-error.utils';
import { FeatureFlagsAdminService } from '../../../services/feature-flags-admin.service';
import { FeatureFlagsAdminStore } from '../../../store/feature-flags-admin.store';
import type {
  PreviewFlagDraft,
  UpdateFeatureFlag
} from '../../../services/feature-flags-admin.service';
import type { FeatureFlagResponse } from '@app/shared/types';
import {
  APP_ENVIRONMENTS,
  ErrorKeys,
  FEATURE_FLAG_DESCRIPTION_MAX_LENGTH,
  FEATURE_FLAG_KEY_MAX_LENGTH,
  FEATURE_FLAG_KEY_MIN_LENGTH,
  FEATURE_FLAG_KEY_PATTERN
} from '@app/shared/constants';
import { KeyboardShortcutsService } from '@core/services/keyboard-shortcuts.service';
import { RoleCatalogService } from '@core/services/role-catalog.service';
import { AuthStore } from '@features/auth/store/auth.store';
import { AdaptiveDialogService } from '@shared/services/adaptive-dialog.service';
import { NxsFormFieldComponent } from '@shared/forms/nxs-form-field/nxs-form-field.component';
import { deepEqual } from '@shared/utils/deep-equal.utils';
import { featureFlagRuleError } from '../../../utils/feature-flag-rule-validation';
import { roleToChip } from '../../../utils/user-chip-search';
import {
  confirmEnableForEveryone,
  hasIncludeRule
} from '../../../utils/feature-flag-enable-confirm';
import {
  NxsChipsAutocompleteComponent,
  type ChipOption
} from '@shared/forms/nxs-chips-autocomplete/nxs-chips-autocomplete.component';
import type { FeatureFlagRuleDraft } from '../feature-flag-rule-row/feature-flag-rule-row.component';
import { FeatureFlagRuleRowComponent } from '../feature-flag-rule-row/feature-flag-rule-row.component';
import { FeatureFlagPreviewComponent } from '../feature-flag-preview/feature-flag-preview.component';

export type FeatureFlagFormDialogData = {
  flag?: FeatureFlagResponse;
};

type FlagFormData = {
  key: string;
  description: string;
  enabled: boolean;
  public: boolean;
  environments: ChipOption[];
  rules: FeatureFlagRuleDraft[];
};

function envToChip(name: string): ChipOption {
  return { value: name, label: name };
}

@Component({
  selector: 'nxs-feature-flag-form-dialog',
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatCheckbox,
    MatExpansionModule,
    MatIcon,
    MatProgressSpinner,
    FormField,
    TranslocoDirective,
    NxsFormFieldComponent,
    NxsChipsAutocompleteComponent,
    FeatureFlagRuleRowComponent,
    FeatureFlagPreviewComponent
  ],
  templateUrl: './feature-flag-form-dialog.component.html',
  styleUrl: './feature-flag-form-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class FeatureFlagFormDialogComponent implements OnInit, OnDestroy {
  readonly #dialogRef = inject(
    MatDialogRef<FeatureFlagFormDialogComponent, FeatureFlagResponse>
  );

  readonly #store = inject(FeatureFlagsAdminStore);
  readonly #shortcuts = inject(KeyboardShortcutsService);
  readonly #adaptiveDialog = inject(AdaptiveDialogService);
  readonly #transloco = inject(TranslocoService);
  readonly #destroyRef = inject(DestroyRef);
  readonly #flagsAdmin = inject(FeatureFlagsAdminService);
  readonly #roleCatalog = inject(RoleCatalogService);
  readonly #authStore = inject(AuthStore);
  protected readonly data = inject<FeatureFlagFormDialogData>(MAT_DIALOG_DATA);

  #cleanupSave: (() => void) | null = null;

  protected readonly isEdit = !!this.data.flag;
  protected readonly errorMessage = signal<string | null>(null);

  private readonly formErrorEl = viewChild('formError', { read: ElementRef });

  constructor() {
    // The error line sits below the rules and the preview, out of view of a
    // long form, so it is brought on screen when it appears.
    afterRenderEffect(() => {
      const el = this.formErrorEl()?.nativeElement as HTMLElement | undefined;

      el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  readonly #initial: FlagFormData = {
    key: this.data.flag?.key ?? '',
    description: this.data.flag?.description ?? '',
    enabled: this.data.flag?.enabled ?? false,
    public: this.data.flag?.public ?? false,
    environments: (this.data.flag?.environments ?? []).map(envToChip),
    rules: (this.data.flag?.rules ?? []).map(({ effect, payload }) => ({
      effect,
      payload
    }))
  };

  readonly model = signal(this.#initial);

  // Free text is deliberately off: the API rejects anything the server cannot
  // run as, so an invented name would only surface as a save-time 400.
  protected readonly environmentOptions: ChipOption[] =
    APP_ENVIRONMENTS.map(envToChip);

  // The registered custom attribute keys, or null while the request is in
  // flight or after it failed. Null keeps the membership check off, so a
  // catalog the admin cannot see never blocks a save the server would accept.
  readonly #customKeys = signal<ReadonlySet<string> | null>(null);

  protected readonly customKeyOptions = computed<string[]>(() => [
    ...(this.#customKeys() ?? [])
  ]);

  // Loaded once for every rule row and the preview. Empty while the request
  // is in flight, or after it failed.
  protected readonly roleOptions = signal<ChipOption[]>([]);

  // The preview panel evaluates this instead of the persisted flag, so it
  // answers for the rules and toggles currently on screen.
  readonly previewDraft = computed<PreviewFlagDraft>(() => {
    const { rules, enabled, environments } = this.model();

    return {
      rules: rules.map(({ effect, payload }) => ({ effect, payload })),
      enabled,
      environments: environments.map(({ value }) => value)
    };
  });

  readonly flagForm = form(
    this.model,
    (path) => {
      required(path.key);
      minLength(path.key, FEATURE_FLAG_KEY_MIN_LENGTH);
      maxLength(path.key, FEATURE_FLAG_KEY_MAX_LENGTH);
      pattern(path.key, FEATURE_FLAG_KEY_PATTERN);
      readonly(path.key, { when: () => this.isEdit });
      maxLength(path.description, FEATURE_FLAG_DESCRIPTION_MAX_LENGTH);
      // A rules rejection fails the whole save, so the incomplete drafts the
      // editor can produce are blocked before the request.
      applyEach(path.rules, (rule) => {
        validate(rule, ({ value }) => {
          const message = featureFlagRuleError(
            value().payload,
            this.#customKeys()
          );

          return message === null ? null : { kind: 'rule', message };
        });
      });
    },
    { submission: { action: () => this.#save() } }
  );

  ngOnInit(): void {
    this.#flagsAdmin
      .getAttributeKeys()
      .pipe(
        catchError(() => of(null)),
        takeUntilDestroyed(this.#destroyRef)
      )
      .subscribe((response) => {
        if (response === null) return;

        this.#customKeys.set(new Set(response.customKeys));
      });

    // The server refuses the role catalog without this grant.
    if (this.#authStore.hasPermissions({ action: 'read', subject: 'Role' })) {
      this.#roleCatalog
        .getAll()
        .pipe(
          catchError(() => of([])),
          takeUntilDestroyed(this.#destroyRef)
        )
        .subscribe((roles) => this.roleOptions.set(roles.map(roleToChip)));
    }

    this.#cleanupSave = this.#shortcuts.registerSave(
      'shortcuts.labelSave',
      'shortcuts.groupForms',
      () => this.submit()
    );
  }

  ngOnDestroy(): void {
    this.#cleanupSave?.();
  }

  addRule(): void {
    this.flagForm
      .rules()
      .value.update((rules) => [
        ...rules,
        { effect: 'include', payload: { type: 'percentage', percent: 0 } }
      ]);
  }

  removeRule(index: number): void {
    this.flagForm.rules().value.update((rules) => rules.toSpliced(index, 1));
  }

  /**
   * The confirmation opens before the form submits, so the form shows no
   * progress while the dialog waits for the user.
   */
  submit(): void {
    if (this.flagForm().invalid() || this.flagForm().submitting()) return;

    const { key, enabled, rules } = this.model();

    if (enabled && !hasIncludeRule(rules)) {
      confirmEnableForEveryone(
        this.#adaptiveDialog,
        this.#transloco,
        key.trim()
      )
        .pipe(takeUntilDestroyed(this.#destroyRef))
        .subscribe((confirmed) => {
          if (confirmed) void submitForm(this.flagForm);
        });

      return;
    }

    void submitForm(this.flagForm);
  }

  // `key` goes to create only, because the server rejects a key on update.
  // `rules` is sent only when the rule set changed, so an unchanged set is not
  // rewritten.
  #save(): Promise<FieldRefusal | undefined> {
    const formData = this.model();
    const { rules, ...draft } = this.previewDraft();
    const flag: UpdateFeatureFlag = {
      ...draft,
      description: formData.description.trim() || null,
      public: formData.public,
      ...(deepEqual(formData.rules, this.#initial.rules) ? {} : { rules })
    };
    const existing = this.data.flag;
    const save$ = existing
      ? this.#store.updateFlag(existing.id, flag, existing.version)
      : this.#store.createFlag({ key: formData.key.trim(), ...flag });

    this.errorMessage.set(null);

    return submitRequest(save$, this.#destroyRef, {
      next: (saved) => this.#dialogRef.close(saved),
      refusal: {
        field: this.flagForm.key,
        keys: [ErrorKeys.FEATURE_FLAGS.KEY_EXISTS]
      },
      error: (err: HttpErrorResponse) => {
        this.errorMessage.set(
          parseHttpErrorMessage(
            err,
            this.#transloco,
            existing
              ? 'admin.featureFlags.errorUpdateFailed'
              : 'admin.featureFlags.errorCreateFailed'
          )
        );
      }
    });
  }

  cancel(): void {
    this.#dialogRef.close();
  }

  readonly previewPanelEl = viewChild('previewPanel', { read: ElementRef });

  onPreviewExpanded(): void {
    // Inside mat-dialog-content the form scrolls separately from the page —
    // expanding the panel adds ~400px of content below the visible fold, so
    // we explicitly reveal the bottom of the panel where the Run button lives.
    const el = this.previewPanelEl()?.nativeElement as HTMLElement | undefined;

    el?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
}
