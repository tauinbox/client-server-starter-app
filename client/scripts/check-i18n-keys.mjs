/**
 * Lint check for the translation keys under src.
 *
 * 1. Every single-quoted key in a .ts or .html file (spec files excluded: they
 *    use made-up keys on purpose) resolves to a text in both the en.json and
 *    the ru.json of its scope. A key starts with the name of a feature scope
 *    (src/app/features/<scope>/i18n) or with a top-level key of the root files
 *    (src/assets/i18n). A dynamic key is a template literal whose head ends
 *    with "." or "_" (`admin.x.${value}`): the head must resolve to a group,
 *    or to the start of a key name. A quoted prefix that is concatenated
 *    ('admin.x.' + value) is refused, so the code has one form.
 * 2. The en.json and the ru.json of each scope hold the same keys.
 * 3. Message keys follow one naming form: a failure is error<X>Failed, a
 *    success is success<Result>, and a feature file has no "errors" group at
 *    any depth. The root "errors" group holds the server error keys and is
 *    exempt from the names; the root "forms.errors" group is shared.
 * 4. Every key of en.json is read by the code: a literal names it, or the
 *    head of a dynamic key covers it. The root "errors" group is exempt (the
 *    server sends those keys), and so is each group in DYNAMIC_GROUPS.
 * 5. No object of a language file holds a key twice. JSON.parse keeps the
 *    last value with no error, so the first text is lost.
 * 6. A short message (a failure, a success, an empty state) of one sentence
 *    has no period at the end; one of several sentences ends with a mark. The
 *    same holds for a hint under a field: a key that a <mat-hint> shows.
 * 7. The text of an error<X>Failed key names no cause (a wrong code, an
 *    expired token). It is the fallback for an answer with no error key, so
 *    the cause is not known when it shows.
 *
 * Usage: node check-i18n-keys.mjs [--self-test]
 * Exit code 1 if violations found.
 */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(__dirname, '..', 'src');

const LITERAL = /'([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*\.?)'/g;
// A dynamic key is a template literal whose head is the prefix:
// `admin.errorTracking.status.${status}`.
const TEMPLATE_PREFIX = /`([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)*[._])\$\{/g;
// The other form of a dynamic key, which the check refuses: 'a.b.' + x.
const CONCAT_PREFIX = /'([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]*)*[._])'\s*\+/g;
// A text outside a key is refused by the lint rule; a proper noun comes from
// data, so a disable of the rule is never needed.
const TEXT_RULE_DISABLE =
  /eslint-disable[\w-]*\s+[^\n]*@angular-eslint\/template\/i18n/;
// A component input that translates its value takes the key as a static
// attribute: `label="auth.login.email"`.
// A bound input (`[value]="language.code"`) holds an expression, not a key.
const ATTRIBUTE =
  /(?:^|\s)[a-zA-Z][\w-]*="([a-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]+)+)"/g;

/**
 * Groups whose keys the code builds from data, so no literal names them. Each
 * entry names the place that builds the key.
 */
const DYNAMIC_GROUPS = [
  // billing/utils/catalog-text.ts: the plan or product key from the database
  'billing.catalog.'
];

/** Keys that start with "error" and name a section, not a failure. */
const NOT_A_MESSAGE = new Set(['errorTracking']);

/**
 * The dot paths of the keys that an object of the JSON text holds a second
 * time, in the order of the text.
 */
export function duplicateKeys(text) {
  const found = [];
  const stack = [];
  const childPath = (top) => {
    if (!top) return '';
    if (!top.keys) return top.path;
    return top.path ? `${top.path}.${top.lastKey}` : top.lastKey;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const top = stack.at(-1);
    if (ch === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1;
      }
      if (end >= text.length) break;
      if (top?.keys && top.expectKey) {
        const key = JSON.parse(text.slice(i, end + 1));
        if (top.keys.has(key)) {
          found.push(top.path ? `${top.path}.${key}` : key);
        }
        top.keys.add(key);
        top.lastKey = key;
        top.expectKey = false;
      }
      i = end;
    } else if (ch === '{') {
      stack.push({ path: childPath(top), keys: new Set(), expectKey: true });
    } else if (ch === '[') {
      stack.push({ path: childPath(top) });
    } else if (ch === '}' || ch === ']') {
      stack.pop();
    } else if (ch === ',' && top?.keys) {
      top.expectKey = true;
    }
  }
  return found;
}

const SELF_TEST_CASES = [
  {
    name: 'a key twice in one object',
    text: '{"issue": {"eventId": "event {{id}}", "x": "y", "eventId": "Event ID"}}',
    want: ['issue.eventId']
  },
  {
    name: 'the same key in two objects',
    text: '{"a": {"eventId": "1"}, "b": {"eventId": "2", "c": {"eventId": "3"}}}',
    want: []
  },
  {
    name: 'a string with no closing quote ends the scan',
    text: '{"a": "1, "b": "2", "b": "3}',
    want: []
  },
  {
    name: 'a key twice at the top level',
    text: '{"a": "1", "a": {"b": "2"}}',
    want: ['a']
  },
  {
    name: 'a value that holds an escaped quote, a brace and a comma',
    text: '{"a": "say \\"{x}, y\\"", "b": "2", "g": {"a": "3"}}',
    want: []
  },
  {
    name: 'a duplicate after a nested object',
    text: '{"g": {"h": {"k": "1"}, "k": "2", "h": "3"}}',
    want: ['g.h']
  }
];

const SHORT_MESSAGE =
  /^(?:error|success)[A-Z]|^empty$|Empty$|^no[A-Z]|^notFound|(?:Required|Invalid|MinLength|MaxLength)$/;

/**
 * The defect of the end mark of a short message, or null. A key of the root
 * "errors" group is a short message whatever its name; a title is none.
 */
export function endMarkDefect(path, text) {
  const leaf = path.split('.').at(-1);
  const isMessage = path.startsWith('errors.') || SHORT_MESSAGE.test(leaf);
  if (!isMessage || /Title$/.test(leaf) || NOT_A_MESSAGE.has(leaf)) return null;
  return endMarkOf(text);
}

/** The keys that the <mat-hint> elements of a template show. */
export function hintKeys(html) {
  return [...html.matchAll(/<mat-hint\b[^>]*>([\s\S]*?)<\/mat-hint>/g)].flatMap(
    ([, body]) => [...body.matchAll(LITERAL)].map(([, key]) => key)
  );
}

export function endMarkOf(text) {
  if (/[.!?]\s+\S/.test(text.replace(/(?:e\.g|i\.e|напр)\./g, ''))) {
    return /(?:[.!?]|\}\})$/.test(text) ? null : 'end the last sentence';
  }
  return /(?<!\.)\.$/.test(text) ? 'one sentence has no period' : null;
}

const FAILED_KEY = /^error\w*Failed$/;
const CAUSE =
  /\b(?:invalid|incorrect|(?<!went )wrong|expired)\b|check your|недействит|неверн|неправильн|некорректн|просроч|ист[её]к|проверьте/i;

/** True when the text of an error<X>Failed key blames a cause. */
export function namesCause(path, text) {
  return FAILED_KEY.test(path.split('.').at(-1)) && CAUSE.test(text);
}

const CAUSE_CASES = [
  ['a.errorFailed', 'Reset failed. The token may be expired.', true],
  ['a.errorLoginFailed', 'Login failed. Please check your password.', true],
  ['a.errorLoginFailed', 'Ошибка входа. Проверьте пароль.', true],
  ['a.errorLoginFailed', 'Не удалось войти. Неправильный код.', true],
  ['a.errorLoginFailed', 'Не удалось войти. Данные некорректны.', true],
  ['a.errorFailed', 'Не удалось сбросить пароль. Токен истёк.', true],
  ['a.errorFailed', 'Не удалось сбросить пароль. Токен истек.', true],
  ['a.errorLoginFailed', 'Не удалось войти. Попробуйте снова.', false],
  ['a.errorLoginFailed', 'Could not sign in. Please try again.', false],
  ['a.errorCodeFailed', 'The code is wrong', true],
  ['a.errorFailed', 'Something went wrong. Please try again.', false],
  ['a.errorInvalidLink', 'The link is invalid', false],
  ['errors.general.validationFailed', 'Some values are invalid', false]
];

const END_MARK_CASES = [
  ['a.errorLoadFailed', 'Failed to load the errors', false],
  ['a.errorLoadFailed', 'Failed to load the errors.', true],
  ['a.errorLoadFailed', 'Failed to load. Try again.', false],
  ['a.errorLoadFailed', 'Failed to load. Try again', true],
  ['a.errorPreviewFailed', 'Preview failed. Cause: {{ detail }}', false],
  ['a.successCreated', 'Role created.', true],
  ['a.empty', 'No roles yet.', true],
  ['a.emailRequired', 'Email is required.', true],
  ['errors.auth.tokenRevoked', 'Token has been revoked.', true],
  ['a.tokenRevoked', 'Token has been revoked.', false],
  ['a.errorForbiddenTitle', 'No access to this user', false],
  ['a.errorTracking', 'Error tracking', false],
  ['a.disableHint', 'Confirm your password to turn it off.', false]
];

const HINT_CASES = [
  ["<mat-hint>{{ t('a.xHint') }}</mat-hint>", 'Only the system does it.', true],
  ["<mat-hint>{{ t('a.xHint') }}</mat-hint>", 'Only the system does it', false],
  ["<mat-hint>{{\n  t('a.xExample')\n}}</mat-hint>", 'e.g. { "a": 1 }', false],
  ["<p>{{ t('a.xHint') }}</p>", 'A paragraph keeps its period.', false]
];

function selfTest() {
  let failed = 0;
  for (const [html, text, want] of HINT_CASES) {
    if (hintKeys(html).some(() => endMarkOf(text) !== null) !== want) {
      failed++;
      console.error(`self-test FAIL: hint ${html} "${text}"`);
    }
  }
  for (const [path, text, want] of CAUSE_CASES) {
    if (namesCause(path, text) !== want) {
      failed++;
      console.error(`self-test FAIL: cause in ${path} "${text}"`);
    }
  }
  for (const [path, text, want] of END_MARK_CASES) {
    if ((endMarkDefect(path, text) !== null) !== want) {
      failed++;
      console.error(`self-test FAIL: end mark of ${path} "${text}"`);
    }
  }
  for (const { name, text, want } of SELF_TEST_CASES) {
    const got = duplicateKeys(text);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failed++;
      console.error(
        `self-test FAIL: ${name}\n  want ${JSON.stringify(want)}\n  got  ${JSON.stringify(got)}`
      );
    }
  }
  if (failed > 0) {
    console.error(`check-i18n-keys: self-test FAILED, ${failed} case(s)`);
    process.exit(1);
  }
  console.log(
    `check-i18n-keys self-test: ${SELF_TEST_CASES.length + END_MARK_CASES.length + HINT_CASES.length + CAUSE_CASES.length} cases OK`
  );
}

if (process.argv.includes('--self-test')) {
  selfTest();
  process.exit(0);
}

const isComment = (line) => /^\s*(\/\/|\/?\*)/.test(line);
const FEATURE_I18N = /^app\/features\/([^/]+)\/i18n\/(en|ru)\.json$/;
const ROOT_I18N = /^assets\/i18n\/(en|ru)\.json$/;

let files;
try {
  files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard'],
    { cwd: srcDir, encoding: 'utf-8' }
  )
    .split('\n')
    .filter(Boolean);
} catch {
  console.error('Failed to list files via git. Is this a git repository?');
  process.exit(2);
}

const violations = [];

// scope name ('' for root) -> { en, ru }
const scopes = new Map();
for (const file of files) {
  const feature = FEATURE_I18N.exec(file);
  const root = ROOT_I18N.exec(file);
  if (!feature && !root) continue;
  const scope = feature ? feature[1] : '';
  const lang = feature ? feature[2] : root[1];
  const text = readFileSync(resolve(srcDir, file), 'utf-8');
  const json = JSON.parse(text);
  // 5. no key twice in one object
  for (const path of duplicateKeys(text)) {
    violations.push(`  ${file}  ${path}: the object holds this key twice`);
  }
  const entry = scopes.get(scope) ?? {};
  entry[lang] = { file, json };
  scopes.set(scope, entry);
}

const leafPaths = (node, path = '') =>
  Object.entries(node).flatMap(([key, value]) => {
    const keyPath = path ? `${path}.${key}` : key;
    return typeof value === 'string' ? [keyPath] : leafPaths(value, keyPath);
  });

const lookup = (node, path) =>
  path.split('.').reduce((current, part) => current?.[part], node);

// 2. en/ru parity
for (const [scope, { en, ru }] of scopes) {
  const name = scope || 'root';
  if (!en || !ru) {
    violations.push(`  ${name}: en.json and ru.json must both exist`);
    continue;
  }
  const enKeys = new Set(leafPaths(en.json));
  const ruKeys = new Set(leafPaths(ru.json));
  for (const key of enKeys) {
    if (!ruKeys.has(key)) violations.push(`  ${ru.file}  missing ${key}`);
  }
  for (const key of ruKeys) {
    if (!enKeys.has(key)) violations.push(`  ${en.file}  missing ${key}`);
  }
}

// 3. message key names
for (const [scope, { en }] of scopes) {
  if (!en) continue;
  const errorGroups = new Set();
  for (const path of leafPaths(en.json)) {
    if (!scope && path.startsWith('errors.')) continue;
    const parts = path.split('.');
    const leaf = parts.pop();
    const index = parts.indexOf('errors');
    if (scope && index !== -1) {
      errorGroups.add(parts.slice(0, index + 1).join('.'));
    }
    if (/Failed$/.test(leaf) && !leaf.startsWith('error')) {
      violations.push(`  ${en.file}  ${path}: name it error<X>Failed`);
    }
    if (/Success$|^success$/.test(leaf)) {
      violations.push(`  ${en.file}  ${path}: name it success<Result>`);
    }
  }
  for (const group of errorGroups) {
    violations.push(
      `  ${en.file}  ${group}: no "errors" group in a feature; put error<X> keys in the section that shows them`
    );
  }
}

// 6. the end mark of a short message; 7. a failure text names no cause
for (const { en, ru } of scopes.values()) {
  for (const { file, json } of [en, ru].filter(Boolean)) {
    for (const path of leafPaths(json)) {
      const text = lookup(json, path);
      const defect = endMarkDefect(path, text);
      if (defect) violations.push(`  ${file}  ${path}: ${defect}`);
      if (namesCause(path, text)) {
        violations.push(
          `  ${file}  ${path}: say what failed and to try again, not a cause`
        );
      }
    }
  }
}

// 1. literal keys resolve
const rootGroups = new Set(Object.keys(scopes.get('')?.en?.json ?? {}));
const resolvesIn = (json, path, literal) => {
  if (literal.endsWith('.')) {
    const value = lookup(json, path.slice(0, -1));
    return typeof value === 'object' && value !== null;
  }
  if (literal.endsWith('_')) {
    const parts = path.split('.');
    const stem = parts.pop();
    const group = parts.length > 0 ? lookup(json, parts.join('.')) : json;
    return (
      typeof group === 'object' &&
      group !== null &&
      Object.keys(group).some((name) => name.startsWith(stem))
    );
  }
  return typeof lookup(json, path) === 'string';
};

const resolveKey = (literal) => {
  const key = literal.endsWith('.') ? literal.slice(0, -1) : literal;
  const [first, ...rest] = key.split('.');
  let scope;
  let path;
  if (scopes.has(first) && first !== '') {
    if (rest.length === 0) return null;
    scope = first;
    path = literal.slice(first.length + 1);
  } else if (rootGroups.has(first) && rest.length > 0) {
    scope = '';
    path = literal;
  } else {
    return null;
  }
  const { en, ru } = scopes.get(scope);
  return [en, ru]
    .filter(Boolean)
    .filter(({ json }) => !resolvesIn(json, path, literal))
    .map(({ file }) => file);
};

// Full keys and dynamic prefixes the code reads, as "<scope>|<path>".
const usedKeys = new Set();
const usedPrefixes = [];

/** The scope and the path of a literal, or null when it names no scope. */
const scopeOf = (literal) => {
  const first = literal.split('.')[0];
  if (scopes.has(first) && first !== '') {
    return { scope: first, path: literal.slice(first.length + 1) };
  }
  return rootGroups.has(first) ? { scope: '', path: literal } : null;
};

const recordUse = (literal) => {
  const owner = scopeOf(literal);
  if (!owner) return;
  const id = `${owner.scope}|${owner.path}`;
  if (literal.endsWith('.') || literal.endsWith('_')) usedPrefixes.push(id);
  else usedKeys.add(id);
};

for (const file of files) {
  if (!/\.(ts|html)$/.test(file) || file.endsWith('.spec.ts')) continue;
  const source = readFileSync(resolve(srcDir, file), 'utf-8');
  const lines = source.split('\n');
  for (const key of file.endsWith('.html') ? hintKeys(source) : []) {
    const owner = scopeOf(key);
    if (!owner) continue;
    for (const lang of Object.values(scopes.get(owner.scope))) {
      const text = lookup(lang.json, owner.path);
      const defect = typeof text === 'string' ? endMarkOf(text) : null;
      if (defect) violations.push(`  ${lang.file}  ${owner.path}: ${defect}`);
    }
  }
  lines.forEach((line, index) => {
    const literals = [
      ...line.matchAll(LITERAL),
      ...line.matchAll(TEMPLATE_PREFIX)
    ].map((m) => m[1]);
    if (file.endsWith('.html')) {
      literals.push(...[...line.matchAll(ATTRIBUTE)].map((m) => m[1]));
    }
    if (TEXT_RULE_DISABLE.test(line)) {
      violations.push(
        `  ${file}:${index + 1}  a disable of @angular-eslint/template/i18n: take a proper noun from a constant ({{ provider.name }})`
      );
    }
    for (const [, prefix] of line.matchAll(CONCAT_PREFIX)) {
      if (scopeOf(prefix) && !isComment(line)) {
        violations.push(
          `  ${file}:${index + 1}  '${prefix}' + ...: write the key as \`${prefix}\${...}\``
        );
      }
    }
    for (const literal of literals) {
      if (!literal.includes('.')) continue;
      const missingIn = resolveKey(literal);
      if (missingIn && missingIn.length > 0) {
        violations.push(
          `  ${file}:${index + 1}  '${literal}' not in ${missingIn.join(', ')}`
        );
      }
      if (!isComment(line)) recordUse(literal);
    }
  });
}

// 4. every key is read
for (const [scope, { en }] of scopes) {
  if (!en) continue;
  for (const path of leafPaths(en.json)) {
    const full = scope ? `${scope}.${path}` : path;
    if (!scope && path.startsWith('errors.')) continue;
    if (DYNAMIC_GROUPS.some((group) => full.startsWith(group))) continue;
    const id = `${scope}|${path}`;
    if (usedKeys.has(id)) continue;
    if (usedPrefixes.some((prefix) => id.startsWith(prefix))) continue;
    violations.push(`  ${en.file}  ${path}: no code reads this key`);
  }
}

if (violations.length > 0) {
  console.error(
    'ERROR: translation keys are out of sync.\n' +
      'A key used in the code must exist in en.json and ru.json of its scope,\n' +
      'both files must hold the same keys, and message keys are named\n' +
      'error<X>Failed / success<Result>.\n'
  );
  console.error('Violations:');
  for (const v of violations) {
    console.error(v);
  }
  process.exit(1);
} else {
  console.log('check-i18n-keys: OK - no violations found.');
}
