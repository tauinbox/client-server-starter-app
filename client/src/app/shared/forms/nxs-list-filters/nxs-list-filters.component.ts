import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChildren
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { applyEach, form, maxLength } from '@angular/forms/signals';
import { debounceTime, filter } from 'rxjs';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatOptgroup, MatOption, MatSelect } from '@angular/material/select';
import { MatCheckbox } from '@angular/material/checkbox';
import { TranslocoDirective } from '@jsverse/transloco';
import { MAX_LIST_FILTER_LENGTH } from '@app/shared/constants';
import { LIST_SEARCH_DEBOUNCE_MS } from '@shared/utils/pagination.utils';
import { NxsFormFieldComponent } from '../nxs-form-field/nxs-form-field.component';

export type ListFilterOption<V> = {
  value: V;
  /** Transloco key, or the text itself when `literal` (data, such as a role name). */
  label: string;
  literal?: boolean;
  /** Transloco key of the group heading; options of one group are adjacent. */
  group?: string;
};

type ListFilterOptionGroup<V> = {
  label: string | undefined;
  items: {
    option: ListFilterOption<V>;
    index: number;
    /** A literal label cut after each `_`, so a code breaks between words. */
    parts: string[] | null;
  }[];
};

type FilterKey<F> = Exclude<keyof F, 'q'> & string;

/** A select whose first option ("all") clears the filter. */
export type ListFilterSelect<F> = {
  [K in FilterKey<F>]: {
    kind: 'select';
    key: K;
    label: string;
    allLabel: string;
    options: readonly ListFilterOption<NonNullable<F[K]>>[];
    /** The panel grows to the longest option instead of the field width. */
    fitOptions?: boolean;
  };
}[FilterKey<F>];

/** A checkbox that sets the filter to `true`, and clears it when unchecked. */
export type ListFilterCheckbox<F> = {
  [K in FilterKey<F>]: true extends F[K]
    ? { kind: 'checkbox'; key: K; label: string }
    : never;
}[FilterKey<F>];

/**
 * A text field beside the search box. Name its key in the `typed` option of
 * `bindListToUrl`, so the URL treats it like the search.
 */
export type ListFilterText<F> = {
  [K in FilterKey<F>]: NonNullable<F[K]> extends string
    ? { kind: 'text'; key: K; label: string }
    : never;
}[FilterKey<F>];

export type ListFilterControl<F> =
  ListFilterSelect<F> | ListFilterCheckbox<F> | ListFilterText<F>;

type TextValues = Readonly<Record<string, string>>;

/**
 * The search box and the filter controls of a list page. It holds no filter
 * state of its own: it renders `value` and emits the next value on each
 * change, the text fields after `LIST_SEARCH_DEBOUNCE_MS` of idle time and
 * the other controls at once. The page passes the value to its store and
 * reloads.
 */
@Component({
  selector: 'nxs-list-filters',
  imports: [
    MatFormField,
    MatLabel,
    MatSelect,
    MatOption,
    MatOptgroup,
    MatCheckbox,
    TranslocoDirective,
    NxsFormFieldComponent
  ],
  templateUrl: './nxs-list-filters.component.html',
  styleUrl: './nxs-list-filters.component.scss',
  host: { role: 'search', tabindex: '-1' },
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NxsListFiltersComponent<F extends { q?: string }> {
  readonly #host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly selectFields = viewChildren(MatSelect);
  private readonly checkboxFields = viewChildren(MatCheckbox);

  /** The filters the list shows now. */
  readonly value = input.required<F>();

  readonly controls = input<readonly ListFilterControl<F>[]>([]);

  /** Transloco key of the search field label. */
  readonly searchLabel = input('common.search');

  readonly valueChange = output<F>();

  /** The text of the search box (`q`) and of each `text` control, by its key. */
  readonly searchModel = signal<TextValues>({ q: '' });
  readonly searchForm = form(this.searchModel, (path) => {
    applyEach(path, (text) => {
      maxLength(text, MAX_LIST_FILTER_LENGTH);
    });
  });

  readonly texts = computed(() =>
    this.controls().filter(
      (control): control is ListFilterText<F> => control.kind === 'text'
    )
  );

  readonly selects = computed(() =>
    this.controls()
      .filter(
        (control): control is ListFilterSelect<F> => control.kind === 'select'
      )
      .map((control) => ({ control, groups: groupOptions(control.options) }))
  );

  readonly checkboxes = computed(() =>
    this.controls().filter(
      (control): control is ListFilterCheckbox<F> => control.kind === 'checkbox'
    )
  );

  /** The terms the text fields last emitted or last took from `value`. */
  #terms: TextValues = {};

  /** The terms that `value` last held. */
  #valueTerms: TextValues = {};

  constructor() {
    // `value` changes after each emit and also on its own (Back, a link). A
    // field takes its term only in the second case, never over the typed text.
    effect(() => {
      const next = this.#termsOf(this.value());
      const taken = Object.fromEntries(
        Object.entries(next).filter(
          ([key, term]) =>
            term !== this.#valueTerms[key] && term !== this.#terms[key]
        )
      );

      this.#valueTerms = next;

      if (Object.keys(taken).length === 0) return;

      this.#terms = { ...this.#terms, ...taken };
      this.searchModel.update((model) => ({ ...model, ...taken }));
    });

    toObservable(this.searchModel)
      .pipe(
        debounceTime(LIST_SEARCH_DEBOUNCE_MS),
        // An over-long term is a 400 on the server; the field shows the error.
        filter(() => this.searchForm().valid()),
        takeUntilDestroyed()
      )
      .subscribe((model) => {
        const terms = Object.entries(model).map(
          ([key, text]) => [key, text.trim()] as const
        );

        // Not compared with `value`, which can still lack the last emitted term.
        if (terms.every(([key, term]) => term === this.#terms[key])) return;

        this.#terms = Object.fromEntries(terms);
        this.valueChange.emit({
          ...this.value(),
          ...Object.fromEntries(
            terms.map(([key, term]) => [key, term || undefined])
          )
        });
      });
  }

  /**
   * Empties every control for a reset of the page and emits nothing. A choice
   * that `value` does not hold yet goes too: its binding would see no change.
   * It takes the focus, because the reset button leaves the page with the
   * last filter.
   */
  clear(): void {
    const empty = Object.fromEntries(
      Object.keys(this.searchModel()).map((key) => [key, ''])
    );

    this.#terms = empty;
    this.searchModel.set(empty);
    this.selectFields().forEach((select) => (select.value = ''));
    this.checkboxFields().forEach((checkbox) => (checkbox.checked = false));
    this.#host.nativeElement.focus();
  }

  #termsOf(value: F): TextValues {
    return Object.fromEntries([
      ['q', value.q ?? ''],
      ...this.texts().map(({ key }) => [key, value[key] ?? ''])
    ]);
  }

  /** The select works on option positions, so any option value type fits it. */
  selectedIndex(control: ListFilterSelect<F>): string {
    const current = this.value()[control.key];
    const index = control.options.findIndex(
      (option) => option.value === current
    );

    return index < 0 ? '' : String(index);
  }

  onSelect(control: ListFilterSelect<F>, index: string): void {
    this.#emit(
      control.key,
      index === '' ? undefined : control.options[Number(index)]?.value
    );
  }

  isChecked(control: ListFilterCheckbox<F>): boolean {
    return this.value()[control.key] === true;
  }

  onCheck(control: ListFilterCheckbox<F>, checked: boolean): void {
    this.#emit(control.key, checked ? true : undefined);
  }

  #emit(key: keyof F, next: unknown): void {
    const current = this.value();

    if (current[key] === next) return;

    this.valueChange.emit({ ...current, [key]: next });
  }
}

/** Splits the options into runs of one group; an option index stays its position in `options`. */
function groupOptions<V>(
  options: readonly ListFilterOption<V>[]
): ListFilterOptionGroup<V>[] {
  const groups: ListFilterOptionGroup<V>[] = [];

  for (const [index, option] of options.entries()) {
    const last = groups.at(-1);
    const item = {
      option,
      index,
      parts: option.literal ? option.label.split(/(?<=_)/) : null
    };

    if (last && last.label === option.group) {
      last.items.push(item);
    } else {
      groups.push({ label: option.group, items: [item] });
    }
  }

  return groups;
}
