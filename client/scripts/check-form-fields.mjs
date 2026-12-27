/**
 * Lint check: ensures <mat-form-field> is only used inside the
 * nxs-form-field wrapper (shared/forms/) or in documented exceptions.
 *
 * Allowed locations:
 *  - shared/forms/          - the wrapper itself, the list filter selects + tests
 *  - user-edit             — mat-select for roles
 *  - role-permissions-dialog — mat-select fields in admin
 *  - condition-builder      — mat-select/input in admin condition builder
 *  - feature-flag-rule-row  — admin rule editor; all fields set subscriptSizing="dynamic", no nxs-form-field siblings
 *  - feature-flag-preview   — admin dry-run preview; standalone JSON/attribute inputs, no nxs-form-field siblings
 *  - auth/components/residence-country-field — mat-select for the country of residence; subscriptSizing="dynamic"
 *
 * Each <mat-form-field> opening tag also sets appearance="fill". The app
 * provides no MAT_FORM_FIELD_DEFAULT_OPTIONS: an import of that token from
 * app.config.ts pulls the form-field component and all of @angular/forms
 * into the initial bundle (about 140 kB raw, see docs/client/build-size.md).
 *
 * A field with a <mat-error> binds the error state of its matInput: a form
 * control or [nxsFieldError]. Material never shows the <mat-error> without it.
 *
 * Exit code 1 if violations found. `--self-test` runs the tag cases.
 */

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(__dirname, '..', 'src');

const ALLOWED_PATTERNS = [
  /shared[\\/]forms[\\/]/,
  /user-edit[\\/]/,
  /role-permissions-dialog[\\/]/,
  /condition-builder[\\/]/,
  /feature-flag-rule-row[\\/]/,
  /feature-flag-preview[\\/]/,
  /auth[\\/]components[\\/]residence-country-field[\\/]/
];

/** Returns the 1-based line of each <mat-form-field> tag without appearance="fill". */
function tagsWithoutFill(content) {
  const lines = [];
  for (const match of content.matchAll(/<mat-form-field\b[^>]*>/g)) {
    if (!/\sappearance="fill"/.test(match[0])) {
      lines.push(content.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

/** Returns the 1-based line of each field whose <mat-error> can never show. */
function fieldsWithSilentError(content) {
  const lines = [];
  for (const match of content.matchAll(
    /<mat-form-field\b[\s\S]*?<\/mat-form-field>/g
  )) {
    const [field] = match;
    const input = field.match(/<(?:input|textarea)\b[^>]*\smatInput\b[^>]*>/);
    if (
      field.includes('<mat-error') &&
      input &&
      !/\[(?:formField|formControl|nxsFieldError)\]/.test(input[0])
    ) {
      lines.push(content.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['<mat-form-field appearance="fill">', 0],
    ['<mat-form-field\n  class="x"\n  appearance="fill"\n>', 0],
    ['<mat-form-field>', 1],
    ['<mat-form-field class="x" subscriptSizing="dynamic">', 1],
    ['<mat-form-field appearance="outline">', 1],
    ['<mat-form-field [appearance]="a">', 1],
    ['<mat-card appearance="outlined">', 0]
  ];
  let failed = 0;
  for (const [input, expected] of cases) {
    const got = tagsWithoutFill(input).length;
    if (got !== expected) {
      failed++;
      console.error(`FAIL ${JSON.stringify(input)}: ${got} != ${expected}`);
    }
  }
  const field = (input, rest = '<mat-error>x</mat-error>') =>
    `<mat-form-field appearance="fill">${input}${rest}</mat-form-field>`;
  const errorCases = [
    [field('<input matInput [value]="a" />'), 1],
    [field('<textarea\n  matInput\n  rows="4"\n></textarea>'), 1],
    [field('<input matInput [nxsFieldError]="e" />'), 0],
    [field('<input matInput [formField]="f" />'), 0],
    [field('<input matInput />', ''), 0],
    [field('<mat-select [formField]="f"></mat-select>'), 0]
  ];
  for (const [input, expected] of errorCases) {
    const got = fieldsWithSilentError(input).length;
    if (got !== expected) {
      failed++;
      console.error(`FAIL ${JSON.stringify(input)}: ${got} != ${expected}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(
    `check-form-fields --self-test: OK (${cases.length + errorCases.length} cases)`
  );
  process.exit(0);
}

// Find all .html files under src/app
let files;
try {
  const output = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '*.html'],
    { cwd: srcDir, encoding: 'utf-8' }
  );
  files = output
    .split('\n')
    .filter(Boolean)
    .filter((f) => f.startsWith('app/'))
    .map((f) => resolve(srcDir, f));
} catch {
  console.error('Failed to list files via git. Is this a git repository?');
  process.exit(2);
}

const violations = [];
const withoutFill = [];
const silentErrors = [];

for (const filePath of files) {
  const content = readFileSync(filePath, 'utf-8');
  if (!content.includes('<mat-form-field')) continue;

  const rel = relative(srcDir, filePath);
  for (const line of tagsWithoutFill(content)) {
    withoutFill.push(`  ${rel}:${line}`);
  }
  for (const line of fieldsWithSilentError(content)) {
    silentErrors.push(`  ${rel}:${line}`);
  }
  const isAllowed = ALLOWED_PATTERNS.some((p) => p.test(rel));
  if (!isAllowed) {
    // Find line numbers
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes('<mat-form-field')) {
        violations.push(`  ${rel}:${i + 1}`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error(
    'ERROR: <mat-form-field> used outside <nxs-form-field> wrapper.\n' +
      'Use <nxs-form-field> instead, or add an exception to\n' +
      'scripts/check-form-fields.mjs if this is a documented case.\n'
  );
  console.error('Violations:');
  for (const v of violations) {
    console.error(v);
  }
}

if (withoutFill.length > 0) {
  console.error(
    'ERROR: <mat-form-field> without appearance="fill".\n' +
      'The app has no global form-field default; set the attribute on the tag.\n'
  );
  console.error('Violations:');
  for (const v of withoutFill) {
    console.error(v);
  }
}

if (silentErrors.length > 0) {
  console.error(
    'ERROR: a <mat-error> that never shows: its matInput has no error state.\n' +
      'Bind a form control or [nxsFieldError] on the matInput.\n'
  );
  console.error('Violations:');
  for (const v of silentErrors) {
    console.error(v);
  }
}

if (
  violations.length > 0 ||
  withoutFill.length > 0 ||
  silentErrors.length > 0
) {
  process.exit(1);
} else {
  console.log('check-form-fields: OK — no violations found.');
}
