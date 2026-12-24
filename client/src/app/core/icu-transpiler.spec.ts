import { TestBed } from '@angular/core/testing';
import {
  TRANSLOCO_TRANSPILER,
  TranslocoService,
  TranslocoTestingModule
} from '@jsverse/transloco';
import { IntlMessageFormat } from 'intl-messageformat';
import enBase from '../../assets/i18n/en.json';
import ruBase from '../../assets/i18n/ru.json';
import enAdmin from '../features/admin/i18n/en.json';
import ruAdmin from '../features/admin/i18n/ru.json';
import enAuth from '../features/auth/i18n/en.json';
import ruAuth from '../features/auth/i18n/ru.json';
import enBilling from '../features/billing/i18n/en.json';
import ruBilling from '../features/billing/i18n/ru.json';
import enNotifications from '../features/notifications/i18n/en.json';
import ruNotifications from '../features/notifications/i18n/ru.json';
import enUsers from '../features/users/i18n/en.json';
import ruUsers from '../features/users/i18n/ru.json';
import {
  ICU_PLURAL,
  IcuTranspiler,
  provideIcuTranspiler
} from './icu-transpiler';

const LANG_FILES = [
  ['en', 'root', enBase],
  ['ru', 'root', ruBase],
  ['en', 'admin', enAdmin],
  ['ru', 'admin', ruAdmin],
  ['en', 'auth', enAuth],
  ['ru', 'auth', ruAuth],
  ['en', 'billing', enBilling],
  ['ru', 'billing', ruBilling],
  ['en', 'notifications', enNotifications],
  ['ru', 'notifications', ruNotifications],
  ['en', 'users', enUsers],
  ['ru', 'users', ruUsers]
] as const;

const COUNT_PARAMS = [
  'count',
  'seconds',
  'minutes',
  'hours',
  'days',
  'minLength',
  'maxLength'
];
const PLAIN_COUNT = new RegExp(
  `\\{\\{\\s*(?:${COUNT_PARAMS.join('|')})\\s*\\}\\}`
);
const SAMPLES = [0, 1, 2, 3, 5, 11, 21, 1.5];

function texts(node: unknown, path = ''): [string, string][] {
  if (typeof node === 'string') return [[path, node]];

  if (node === null || typeof node !== 'object') return [];

  return Object.entries(node).flatMap(([key, value]) =>
    texts(value, path ? `${path}.${key}` : key)
  );
}

function pluralCases(elements: unknown[]): string[] {
  return elements.flatMap((element) => {
    if (element === null || typeof element !== 'object') return [];

    if (!('pluralType' in element) || !('options' in element)) return [];

    const options = element.options as Record<string, { value: unknown[] }>;

    return Object.entries(options).flatMap(([category, { value }]) => [
      category,
      ...pluralCases(value)
    ]);
  });
}

function setup(
  langs: Record<string, Record<string, string>>
): TranslocoService {
  TestBed.configureTestingModule({
    imports: [
      TranslocoTestingModule.forRoot({
        langs,
        translocoConfig: { availableLangs: ['en', 'ru'], defaultLang: 'en' },
        preloadLangs: true
      })
    ],
    providers: [provideIcuTranspiler()]
  });

  return TestBed.inject(TranslocoService);
}

describe('IcuTranspiler', () => {
  it('gives the three Russian plural forms for 1, 3 and 5', () => {
    const transloco = setup({
      en: { events: enAdmin.errorTracking.eventsCount },
      ru: { events: ruAdmin.errorTracking.eventsCount }
    });

    transloco.setActiveLang('ru');

    expect(
      [1, 3, 5, 21].map((count) => transloco.translate('events', { count }))
    ).toEqual(['1 событие', '3 события', '5 событий', '21 событие']);
    expect(transloco.translate('events', { count: 1.5 })).toBe('1,5 события');
  });

  it('gives the English forms after a switch back from Russian', () => {
    const transloco = setup({
      en: { events: enAdmin.errorTracking.eventsCount },
      ru: { events: ruAdmin.errorTracking.eventsCount }
    });

    transloco.setActiveLang('ru');
    transloco.setActiveLang('en');

    expect(
      [1, 2].map((count) => transloco.translate('events', { count }))
    ).toEqual(['1 event', '2 events']);
  });

  it('keeps a parameter value with a brace in a text with no ICU argument', () => {
    const transloco = setup({ en: { hello: 'Hello, {{ name }}' }, ru: {} });

    expect(transloco.translate('hello', { name: "Jo{hn} '{x}'" })).toBe(
      "Hello, Jo{hn} '{x}'"
    );
  });

  it('keeps a parameter value with a brace in an ICU text as data', () => {
    const transloco = setup({
      en: { hidden: enAdmin.errorTracking.issue.hiddenFramesOf },
      ru: {}
    });

    expect(transloco.translate('hidden', { count: 1, names: 'a{b}' })).toBe(
      '1 library frame hidden (a{b})'
    );
  });
});

describe('translation files', () => {
  const cases = LANG_FILES.flatMap(([lang, scope, file]) =>
    texts(file).map(([key, value]) => ({
      lang,
      key: `${scope}:${lang}:${key}`,
      value
    }))
  );
  const icuCases = cases.filter(({ value }) => ICU_PLURAL.test(value));

  it('finds the ICU texts', () => {
    expect(icuCases.length).toBeGreaterThan(0);
  });

  it('gives a count to an ICU plural, never to a {{ }} value', () => {
    expect(
      cases.filter(({ value }) => PLAIN_COUNT.test(value)).map(({ key }) => key)
    ).toEqual([]);
  });

  it('takes the values of an ICU text as {x}, never as {{ x }}', () => {
    expect(
      icuCases.filter(({ value }) => value.includes('{{')).map(({ key }) => key)
    ).toEqual([]);
  });

  it('uses only the plural cases of the language of each file', () => {
    const failures = icuCases.flatMap(({ lang, key, value }) => {
      const valid = new Set<string>(
        new Intl.PluralRules(lang).resolvedOptions().pluralCategories
      );

      return pluralCases(new IntlMessageFormat(value, lang).getAst())
        .filter((category) => !category.startsWith('=') && !valid.has(category))
        .map((category) => `${key}: ${category}`);
    });

    expect(failures).toEqual([]);
  });

  // The production Content-Security-Policy has no 'unsafe-eval': a formatter
  // that builds code from a string throws there, so this run forbids it too.
  it('formats each ICU text for each sample count with no code built from a string', () => {
    TestBed.configureTestingModule({ providers: [provideIcuTranspiler()] });
    const transpiler = TestBed.inject(TRANSLOCO_TRANSPILER);

    if (!(transpiler instanceof IcuTranspiler))
      throw new Error('no IcuTranspiler');

    const failures: string[] = [];
    const refuse = (): never => {
      throw new EvalError('code built from a string');
    };

    vi.stubGlobal(
      'Function',
      new Proxy(Function, { apply: refuse, construct: refuse })
    );
    vi.stubGlobal('eval', refuse);

    try {
      for (const { lang, key, value } of icuCases) {
        transpiler.onLangChanged(lang);

        for (const n of SAMPLES) {
          const params = Object.fromEntries([
            ...COUNT_PARAMS.map((name) => [name, n]),
            ['names', 'a, b']
          ]);

          try {
            const text = String(
              transpiler.transpile({ value, params, translation: {}, key })
            );

            if (/[{}#]/.test(text)) failures.push(`${key} (${n}): ${text}`);
          } catch (error) {
            failures.push(`${key} (${n}): ${String(error)}`);
          }
        }
      }
    } finally {
      vi.unstubAllGlobals();
    }

    expect(failures).toEqual([]);
  });
});
