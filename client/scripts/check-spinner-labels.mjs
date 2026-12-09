/**
 * Lint check of the loading indicators in the .html templates under src/app.
 *
 * 1. Every <mat-spinner> / <mat-progress-spinner> has an accessible name or is
 *    hidden from assistive technology. The spinner renders role="progressbar"
 *    and sets no name by itself, so an unlabelled one fails axe rule
 *    `aria-progressbar-name`. Accepted on the opening tag: `aria-label`,
 *    `[attr.aria-label]` or `aria-hidden`.
 * 2. A spinner inside a <button> is the Material progress indicator of the
 *    button: it carries `progressIndicator`, and the button binds
 *    `[showProgress]`. A spinner placed by hand next to the label is the old
 *    workaround that this rule replaces.
 * 3. A button that binds `[showProgress]` holds a `progressIndicator` child and
 *    binds `[attr.aria-busy]`, because Material sets no ARIA state for it.
 * 4. A button that binds `[showProgress]="X"` does not let X disable it: X may
 *    appear in `[disabled]` only as `!X`. A disabled button loses the focus of
 *    the keyboard user, and the form or the handler already refuses a second
 *    submission (signal forms `submit()`).
 *
 * Usage: node check-spinner-labels.mjs [--self-test] [file.html ...]
 * With no file, it checks the tracked and new templates under src/app.
 * Exit code 1 if violations found.
 */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(__dirname, '..', 'src');

// An attribute value can hold `>` (`[disabled]="count() > 0"`), so a tag ends
// only at a `>` outside quotes.
const ATTRIBUTES = String.raw`((?:[^>"']|"[^"]*"|'[^']*')*)`;
const SPINNER_TAG = new RegExp(
  String.raw`<mat-(?:progress-)?spinner\b${ATTRIBUTES}>`,
  'g'
);
const NAMED = /\baria-(?:label|hidden)\b/;
const BUTTON = new RegExp(
  String.raw`<button\b${ATTRIBUTES}>([\s\S]*?)<\/button>`,
  'g'
);
const PROGRESS_INDICATOR = /\bprogressIndicator\b/;
const SHOW_PROGRESS = /\[showProgress\]="([^"]*)"/;
const DISABLED = /\[disabled\]="([^"]*)"/;
const ARIA_BUSY = /\[attr\.aria-busy\]=/;

const lineOf = (content, index) => content.slice(0, index).split('\n').length;

const escapeRegExp = (text) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Each violation is `{ line, rule }`. */
export function checkTemplate(content) {
  const violations = [];

  for (const match of content.matchAll(SPINNER_TAG)) {
    if (!NAMED.test(match[0])) {
      violations.push({ line: lineOf(content, match.index), rule: 'name' });
    }
  }

  for (const match of content.matchAll(BUTTON)) {
    const [, attributes, body] = match;
    const line = lineOf(content, match.index);
    const spinners = [...body.matchAll(SPINNER_TAG)];

    if (spinners.some(([tag]) => !PROGRESS_INDICATOR.test(tag))) {
      violations.push({ line, rule: 'hand-placed' });
    }

    const showProgress = SHOW_PROGRESS.exec(attributes);

    if (!showProgress) {
      if (spinners.length > 0) {
        violations.push({ line, rule: 'no-show-progress' });
      }

      continue;
    }

    if (!spinners.some(([tag]) => PROGRESS_INDICATOR.test(tag))) {
      violations.push({ line, rule: 'no-indicator' });
    }

    if (!ARIA_BUSY.test(attributes)) {
      violations.push({ line, rule: 'no-aria-busy' });
    }

    const busy = showProgress[1].trim();
    const disabled = DISABLED.exec(attributes)?.[1];

    if (busy && disabled) {
      const negated = new RegExp(`!\\s*${escapeRegExp(busy)}`, 'g');
      const rest = disabled.replaceAll(negated, '');
      const reads = new RegExp(`(^|[^\\w.$])${escapeRegExp(busy)}(?![\\w$])`);

      if (reads.test(rest)) {
        violations.push({ line, rule: 'disabled-by-progress' });
      }
    }
  }

  return violations;
}

const MESSAGES = {
  name:
    'loading spinner without an accessible name: add [attr.aria-label] to the ' +
    'opening tag, or aria-hidden="true" when a visible label names the state',
  'hand-placed':
    'spinner inside a button without progressIndicator: bind [showProgress] ' +
    'on the button and mark the spinner progressIndicator',
  'no-show-progress':
    'button holds a spinner but binds no [showProgress]: use the Material ' +
    'progress indicator of the button',
  'no-indicator':
    'button binds [showProgress] but holds no progressIndicator child',
  'no-aria-busy':
    'button binds [showProgress] but not [attr.aria-busy]: Material sets no ' +
    'ARIA state for the progress indicator',
  'disabled-by-progress':
    'the [showProgress] value disables the button: use it in [disabled] only ' +
    'as !value, so the busy button keeps its focus; the form submit() or the ' +
    'handler refuses a second submission'
};

const SELF_TEST_CASES = [
  {
    name: 'a labelled spinner outside a button passes',
    template: '<mat-spinner [attr.aria-label]="t(\'common.loading\')" />',
    rules: []
  },
  {
    name: 'an unlabelled spinner fails',
    template: '<mat-spinner diameter="24" />',
    rules: ['name']
  },
  {
    name: 'the old hand-placed spinner in a button fails',
    template: [
      '<button matButton="filled" class="app-btn-loading" [disabled]="loading()">',
      '  @if (loading()) {',
      '    <mat-spinner aria-hidden="true" diameter="20" />',
      '  }',
      '  Save',
      '</button>'
    ].join('\n'),
    rules: ['hand-placed', 'no-show-progress']
  },
  {
    name: 'the Material progress indicator passes',
    template: [
      '<button',
      '  matButton="filled"',
      '  [disabled]="!saving && form().invalid()"',
      '  [showProgress]="saving"',
      '  [attr.aria-busy]="saving"',
      '>',
      '  <mat-spinner progressIndicator aria-hidden="true" diameter="24" />',
      '  Save',
      '</button>'
    ].join('\n'),
    rules: []
  },
  {
    name: 'a call signal negated in [disabled] passes',
    template: [
      '<button [disabled]="stepUpBlocked() && !busy()" [showProgress]="busy()" [attr.aria-busy]="busy()">',
      '  <mat-spinner progressIndicator aria-hidden="true" />',
      '</button>'
    ].join('\n'),
    rules: []
  },
  {
    name: 'a busy value that disables the button fails',
    template: [
      '<button [disabled]="busy() || invalid()" [showProgress]="busy()" [attr.aria-busy]="busy()">',
      '  <mat-spinner progressIndicator aria-hidden="true" />',
      '</button>'
    ].join('\n'),
    rules: ['disabled-by-progress']
  },
  {
    name: 'a longer name that holds the busy value does not count as a read',
    template: [
      '<button [disabled]="!saving && savingBlocked" [showProgress]="saving" [attr.aria-busy]="saving">',
      '  <mat-spinner progressIndicator aria-hidden="true" />',
      '</button>'
    ].join('\n'),
    rules: []
  },
  {
    name: 'a comparison in an attribute does not end the tag',
    template: [
      '<button [disabled]="!busy && count() > 0" [showProgress]="busy" [attr.aria-busy]="busy">',
      '  <mat-spinner progressIndicator aria-hidden="true" />',
      '</button>'
    ].join('\n'),
    rules: []
  },
  {
    name: 'a progress button with no indicator and no aria-busy fails twice',
    template: '<button [showProgress]="saving">Save</button>',
    rules: ['no-indicator', 'no-aria-busy']
  },
  {
    name: 'a button with no spinner and no progress passes',
    template: '<button [disabled]="busy()">Cancel</button>',
    rules: []
  }
];

function selfTest() {
  let failed = 0;

  for (const { name, template, rules } of SELF_TEST_CASES) {
    const got = checkTemplate(template)
      .map((v) => v.rule)
      .toSorted();
    const want = rules.toSorted();

    if (JSON.stringify(got) !== JSON.stringify(want)) {
      failed++;
      console.error(
        `self-test FAIL: ${name}\n  want ${JSON.stringify(want)}\n  got  ${JSON.stringify(got)}`
      );
    }
  }

  if (failed > 0) process.exit(1);

  console.log(
    `check-spinner-labels self-test: ${SELF_TEST_CASES.length} cases OK`
  );
}

function templateFiles() {
  try {
    const output = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '*.html'],
      { cwd: srcDir, encoding: 'utf-8' }
    );

    return output
      .split('\n')
      .filter(Boolean)
      .filter((f) => f.startsWith('app/'))
      .map((f) => resolve(srcDir, f));
  } catch {
    console.error('Failed to list files via git. Is this a git repository?');
    process.exit(2);
  }
}

const args = process.argv.slice(2);

if (args.includes('--self-test')) {
  selfTest();
  process.exit(0);
}

const files = args.length > 0 ? args.map((f) => resolve(f)) : templateFiles();
const violations = [];

for (const filePath of files) {
  const content = readFileSync(filePath, 'utf-8');

  for (const { line, rule } of checkTemplate(content)) {
    violations.push(
      `  ${relative(srcDir, filePath)}:${line}  ${MESSAGES[rule]}`
    );
  }
}

if (violations.length > 0) {
  console.error('ERROR: loading indicator rules broken.\nViolations:');

  for (const v of violations) {
    console.error(v);
  }

  process.exit(1);
} else {
  console.log('check-spinner-labels: OK - no violations found.');
}
