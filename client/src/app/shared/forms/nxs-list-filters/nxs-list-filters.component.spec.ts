import type { ComponentFixture } from '@angular/core/testing';
import { TestBed } from '@angular/core/testing';
import { Component, signal, viewChild } from '@angular/core';
import { provideNoopMaterialAnimations } from '../../../../test-utils/material-animations';
import { MAX_LIST_FILTER_LENGTH } from '@app/shared/constants';
import { LIST_SEARCH_DEBOUNCE_MS } from '@shared/utils/pagination.utils';
import { TranslocoTestingModuleWithLangs } from '../../../../test-utils/transloco-testing';
import { By } from '@angular/platform-browser';
import { MatSelect } from '@angular/material/select';
import {
  NxsListFiltersComponent,
  type ListFilterControl
} from './nxs-list-filters.component';

type TestQuery = {
  q?: string;
  enabled?: boolean;
  tag?: string;
  archived?: boolean;
};

const CONTROLS: readonly ListFilterControl<TestQuery>[] = [
  {
    kind: 'select',
    key: 'enabled',
    label: 'common.active',
    allLabel: 'common.all',
    options: [
      { value: true, label: 'common.yes' },
      { value: false, label: 'common.no' }
    ]
  },
  {
    kind: 'select',
    key: 'tag',
    label: 'common.name',
    allLabel: 'common.all',
    options: [{ value: 'beta', label: 'beta', literal: true }]
  },
  { kind: 'checkbox', key: 'archived', label: 'common.delete' }
];

@Component({
  selector: 'nxs-test-host',
  imports: [NxsListFiltersComponent],
  template: `
    <nxs-list-filters
      [value]="value()"
      [controls]="controls()"
      (valueChange)="onChange($event)"
    />
  `
})
class TestHostComponent {
  readonly value = signal<TestQuery>({});
  readonly controls = signal<readonly ListFilterControl<TestQuery>[]>(CONTROLS);
  readonly changes: TestQuery[] = [];
  readonly filters = viewChild.required(NxsListFiltersComponent<TestQuery>);

  /** False while the page has not applied the emitted value yet. */
  echo = true;

  onChange(next: TestQuery): void {
    this.changes.push(next);

    if (this.echo) this.value.set(next);
  }
}

describe('NxsListFiltersComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let host: TestHostComponent;

  async function render(
    initial: TestQuery = {},
    controls: readonly ListFilterControl<TestQuery>[] = CONTROLS
  ): Promise<void> {
    fixture = TestBed.createComponent(TestHostComponent);
    host = fixture.componentInstance;
    host.value.set(initial);
    host.controls.set(controls);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  /**
   * Types a term and lets the debounce window pass. The zoneless scheduler
   * runs change detection from a timer, so the fake clock runs it too.
   */
  async function search(term: string): Promise<void> {
    host.filters().searchModel.set({ q: term });
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(LIST_SEARCH_DEBOUNCE_MS);
    await vi.runAllTimersAsync();
    await fixture.whenStable();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    await TestBed.configureTestingModule({
      imports: [TestHostComponent, TranslocoTestingModuleWithLangs],
      providers: [provideNoopMaterialAnimations()]
    }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('search', () => {
    it('emits the trimmed term once the debounce window has passed', async () => {
      await render();

      host.filters().searchModel.set({ q: '  beta ' });
      fixture.detectChanges();
      vi.advanceTimersByTime(LIST_SEARCH_DEBOUNCE_MS - 1);
      expect(host.changes).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(host.changes).toEqual([{ q: 'beta' }]);
    });

    it('sends one request for a burst of typing', async () => {
      await render();

      for (const term of ['b', 'be', 'bet', 'beta']) {
        host.filters().searchModel.set({ q: term });
        fixture.detectChanges();
        vi.advanceTimersByTime(LIST_SEARCH_DEBOUNCE_MS / 2);
      }

      vi.advanceTimersByTime(LIST_SEARCH_DEBOUNCE_MS);

      expect(host.changes).toEqual([{ q: 'beta' }]);
    });

    it('clears q when the box is emptied', async () => {
      await render({ q: 'beta', enabled: true });

      await search('   ');

      expect(host.changes).toEqual([{ q: undefined, enabled: true }]);
    });

    it('starts from the q of the value and emits nothing on its own', async () => {
      await render({ q: 'beta' });
      fixture.detectChanges();
      vi.advanceTimersByTime(LIST_SEARCH_DEBOUNCE_MS);

      expect(host.filters().searchModel()).toEqual({ q: 'beta' });
      expect(host.changes).toEqual([]);
    });

    it('shows a q that the value gets from outside (Back) and emits nothing for it', async () => {
      await render();
      await search('beta');

      host.value.set({ q: 'alpha' });
      fixture.detectChanges();
      await vi.runAllTimersAsync();
      await fixture.whenStable();

      expect(host.filters().searchModel()).toEqual({ q: 'alpha' });
      expect(host.changes).toEqual([{ q: 'beta' }]);
    });

    it('keeps what the user types while the value echoes the last emitted term', async () => {
      await render();
      await search('beta');

      host.filters().searchModel.set({ q: 'beta-2' });
      fixture.detectChanges();

      expect(host.filters().searchModel()).toEqual({ q: 'beta-2' });
    });

    it('emits a cleared term while the value does not hold the last one yet', async () => {
      await render();
      host.echo = false;

      await search('beta');
      await search('');

      expect(host.changes).toEqual([{ q: 'beta' }, { q: undefined }]);
    });

    it('keeps the emitted term when another filter reaches the value first', async () => {
      await render();
      host.echo = false;
      await search('beta');

      host.value.set({ enabled: true });
      fixture.detectChanges();

      expect(host.filters().searchModel()).toEqual({ q: 'beta' });
    });

    it('drops a text that was not emitted yet on a clear, and takes the focus', async () => {
      await render({ enabled: true });
      host.filters().searchModel.set({ q: 'bet' });
      fixture.detectChanges();

      host.filters().clear();
      fixture.detectChanges();
      await vi.runAllTimersAsync();
      await fixture.whenStable();

      expect(host.filters().searchModel()).toEqual({ q: '' });
      expect(host.changes).toEqual([]);
      expect(document.activeElement?.tagName).toBe('NXS-LIST-FILTERS');
    });

    it('does not send a term longer than the cap the API validates', async () => {
      await render();

      await search('x'.repeat(MAX_LIST_FILTER_LENGTH + 1));

      expect(host.changes).toEqual([]);
    });

    it('sends a term exactly at the cap', async () => {
      await render();

      await search('x'.repeat(MAX_LIST_FILTER_LENGTH));

      expect(host.changes).toEqual([{ q: 'x'.repeat(MAX_LIST_FILTER_LENGTH) }]);
    });
  });

  describe('text controls', () => {
    const TEXT_CONTROLS: readonly ListFilterControl<TestQuery>[] = [
      { kind: 'text', key: 'tag', label: 'common.name' }
    ];

    async function type(texts: Record<string, string>): Promise<void> {
      host.filters().searchModel.update((model) => ({ ...model, ...texts }));
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(LIST_SEARCH_DEBOUNCE_MS);
      await vi.runAllTimersAsync();
      await fixture.whenStable();
    }

    it('renders the value of the filter and emits the trimmed text', async () => {
      await render({ q: 'beta', tag: 'one' }, TEXT_CONTROLS);
      const element = fixture.nativeElement as HTMLElement;

      expect(
        [...element.querySelectorAll('input')].map(({ value }) => value)
      ).toEqual(['beta', 'one']);

      await type({ tag: ' two ' });
      await type({ tag: '' });

      expect(host.changes).toEqual([
        { q: 'beta', tag: 'two' },
        { q: 'beta', tag: undefined }
      ]);
    });

    it('sends both texts when the value does not hold the first one yet', async () => {
      await render({}, TEXT_CONTROLS);
      host.echo = false;

      await type({ q: 'beta' });
      await type({ tag: 'one' });

      expect(host.changes.at(-1)).toEqual({ q: 'beta', tag: 'one' });
    });

    it('keeps a typed text when the value takes another text first', async () => {
      await render({}, TEXT_CONTROLS);
      host.echo = false;
      await type({ q: 'beta' });
      await type({ tag: 'one' });

      host.value.set({ q: 'beta' });
      fixture.detectChanges();

      expect(host.filters().searchModel()).toEqual({ q: 'beta', tag: 'one' });
    });

    it('does not send a text longer than the cap the API validates', async () => {
      await render({}, TEXT_CONTROLS);

      await type({ tag: 'x'.repeat(MAX_LIST_FILTER_LENGTH + 1) });

      expect(host.changes).toEqual([]);
    });
  });

  function selectControls() {
    return host
      .filters()
      .selects()
      .map(({ control }) => control);
  }

  describe('selects', () => {
    it('emits the typed option value at once and keeps the other filters', async () => {
      await render({ q: 'beta' });
      const [enabled] = selectControls();

      host.filters().onSelect(enabled, '1');

      expect(host.changes).toEqual([{ q: 'beta', enabled: false }]);
    });

    it('clears the filter on the "all" option', async () => {
      await render({ enabled: true });
      const [enabled] = selectControls();

      host.filters().onSelect(enabled, '');

      expect(host.changes).toEqual([{ enabled: undefined }]);
    });

    it('shows the option of the current value, and "all" when unset', async () => {
      await render({ enabled: false });
      const [enabled, tag] = selectControls();

      expect(host.filters().selectedIndex(enabled)).toBe('1');
      expect(host.filters().selectedIndex(tag)).toBe('');
    });

    it('renders a literal option label as is', async () => {
      await render();

      expect(selectControls()[1].options[0]).toMatchObject({
        label: 'beta',
        literal: true
      });
    });

    it('puts adjacent options of one group under one heading and keeps each option index', async () => {
      await render({}, [
        {
          kind: 'select',
          key: 'tag',
          label: 'common.name',
          allLabel: 'common.all',
          options: [
            { value: 'a', label: 'a', literal: true, group: 'common.yes' },
            { value: 'b', label: 'b', literal: true, group: 'common.yes' },
            { value: 'c', label: 'c', literal: true, group: 'common.no' },
            { value: 'd', label: 'd', literal: true }
          ]
        }
      ]);
      const [{ groups }] = host.filters().selects();

      expect(
        groups.map(({ label, items }) => [
          label,
          items.map(({ option, index }) => [option.value, index])
        ])
      ).toEqual([
        [
          'common.yes',
          [
            ['a', 0],
            ['b', 1]
          ]
        ],
        ['common.no', [['c', 2]]],
        [undefined, [['d', 3]]]
      ]);
    });

    it('sizes the panel by the options only when the control asks for it', async () => {
      await render({}, [
        {
          kind: 'select',
          key: 'tag',
          label: 'common.name',
          allLabel: 'common.all',
          options: [{ value: 'beta', label: 'beta', literal: true }],
          fitOptions: true
        },
        CONTROLS[1]
      ]);
      const [fit, plain] = fixture.debugElement
        .queryAll(By.directive(MatSelect))
        .map(({ componentInstance }) => componentInstance as MatSelect);

      expect(fit.panelWidth).toBeNull();
      expect(plain.panelWidth).toBe('auto');
      expect(
        fixture.debugElement
          .queryAll(By.css('.filter-fields > mat-form-field'))
          .map(({ nativeElement }) =>
            (nativeElement as HTMLElement).classList.contains('fit-options')
          )
      ).toEqual([true, false]);
    });

    it('lets a literal code break only after an underscore, with its text unchanged', async () => {
      await render({}, [
        {
          kind: 'select',
          key: 'tag',
          label: 'common.name',
          allLabel: 'common.all',
          options: [{ value: 'a_b', label: 'MFA_CODES_USED', literal: true }]
        }
      ]);
      const [select] = fixture.debugElement
        .queryAll(By.directive(MatSelect))
        .map(({ componentInstance }) => componentInstance as MatSelect);

      select.open();
      fixture.detectChanges();
      const option = document.querySelector<HTMLElement>(
        'mat-option:not([value=""]) .mdc-list-item__primary-text'
      )!;

      expect(option.textContent).toBe('MFA_CODES_USED');
      expect(
        [...option.childNodes]
          .filter(({ nodeType }) => nodeType !== Node.COMMENT_NODE)
          .map((node) => node.textContent || node.nodeName)
      ).toEqual(['MFA_', 'WBR', 'CODES_', 'WBR', 'USED', 'WBR']);
    });
  });

  describe('checkboxes', () => {
    it('sets the filter to true when checked and clears it when unchecked', async () => {
      await render();
      const [archived] = host.filters().checkboxes();

      host.filters().onCheck(archived, true);
      fixture.detectChanges();
      host.filters().onCheck(archived, false);

      expect(host.changes).toEqual([
        { archived: true },
        { archived: undefined }
      ]);
    });
  });

  it('clears a select and a checkbox whose choice the value does not hold yet', async () => {
    await render({ q: 'beta' });
    host.echo = false;
    const element = fixture.nativeElement as HTMLElement;
    const checkbox = element.querySelector<HTMLInputElement>(
      'input[type=checkbox]'
    )!;

    element.querySelector<HTMLElement>('.mat-mdc-select-trigger')?.click();
    fixture.detectChanges();
    document.querySelector<HTMLElement>('mat-option:not([value=""])')?.click();
    checkbox.click();
    fixture.detectChanges();
    expect(host.changes).toEqual([
      { q: 'beta', enabled: true },
      { q: 'beta', archived: true }
    ]);

    host.filters().clear();
    host.value.set({});
    fixture.detectChanges();
    await vi.runAllTimersAsync();

    const { componentInstance: select } = fixture.debugElement.query(
      By.directive(MatSelect)
    ) as { componentInstance: MatSelect };

    expect(select.value).toBe('');
    expect(checkbox.checked).toBe(false);
    expect(host.changes).toHaveLength(2);
  });

  it('emits nothing when a control does not change the value', async () => {
    await render({ enabled: true });
    const [enabled] = selectControls();

    host.filters().onSelect(enabled, '0');

    expect(host.changes).toEqual([]);
  });

  it('renders the search box, one select per select control and the checkbox', async () => {
    await render();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelectorAll('nxs-form-field input').length).toBe(1);
    expect(element.querySelectorAll('mat-select').length).toBe(2);
    expect(element.querySelectorAll('mat-checkbox').length).toBe(1);
  });
});
