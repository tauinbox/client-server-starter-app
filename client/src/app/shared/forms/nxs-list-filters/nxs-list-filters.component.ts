import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  output,
  signal,
  untracked
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { form, maxLength } from '@angular/forms/signals';
import { debounceTime, distinctUntilChanged, filter, map } from 'rxjs';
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

export type ListFilterControl<F> = ListFilterSelect<F> | ListFilterCheckbox<F>;

/**
 * The search box and the filter controls of a list page. It holds no filter
 * state of its own: it renders `value` and emits the next value on each
 * change, the search after `LIST_SEARCH_DEBOUNCE_MS` of idle time and a
 * control at once. The page passes the value to its store and reloads.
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
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class NxsListFiltersComponent<F extends { q?: string }> {
  /** The filters the list shows now. */
  readonly value = input.required<F>();

  readonly controls = input<readonly ListFilterControl<F>[]>([]);

  /** Transloco key of the search field label. */
  readonly searchLabel = input('common.search');

  readonly valueChange = output<F>();

  readonly searchModel = signal({ q: '' });
  readonly searchForm = form(this.searchModel, (path) => {
    maxLength(path.q, MAX_LIST_FILTER_LENGTH);
  });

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

  /** The search term this field last emitted or last took from `value`. */
  #searchTerm: string | null = null;

  constructor() {
    // `value` changes after each emit and also on its own (Back, a link). The
    // field takes the term only in the second case, so it never overwrites
    // what the user is typing.
    const valueTerm = computed(() => this.value().q ?? '');

    effect(() => {
      const q = valueTerm();

      if (q === untracked(() => this.#searchTerm)) return;

      this.#searchTerm = q;
      this.searchModel.set({ q });
    });

    toObservable(this.searchModel)
      .pipe(
        map((model) => model.q.trim()),
        debounceTime(LIST_SEARCH_DEBOUNCE_MS),
        distinctUntilChanged(),
        // An over-long term is a 400 on the server; the field shows the error.
        filter(() => this.searchForm().valid()),
        takeUntilDestroyed()
      )
      .subscribe((q) => {
        // Not compared with `value`, which can still lack the last emitted term.
        if (q === this.#searchTerm) return;

        this.#searchTerm = q;
        this.valueChange.emit({ ...this.value(), q: q || undefined });
      });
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
