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
 * Each <mat-form-field> opening tag also sets appearance="outline". The app
 * provides no MAT_FORM_FIELD_DEFAULT_OPTIONS: an import of that token from
 * app.config.ts pulls the form-field component and all of @angular/forms
 * into the initial bundle (about 140 kB raw, see docs/client/build-size.md).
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

/** Returns the 1-based line of each <mat-form-field> tag without appearance="outline". */
function tagsWithoutOutline(content) {
  const lines = [];
  for (const match of content.matchAll(/<mat-form-field\b[^>]*>/g)) {
    if (!/\sappearance="outline"/.test(match[0])) {
      lines.push(content.slice(0, match.index).split('\n').length);
    }
  }
  return lines;
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['<mat-form-field appearance="outline">', 0],
    ['<mat-form-field\n  class="x"\n  appearance="outline"\n>', 0],
    ['<mat-form-field>', 1],
    ['<mat-form-field class="x" subscriptSizing="dynamic">', 1],
    ['<mat-form-field appearance="fill">', 1],
    ['<mat-form-field [appearance]="a">', 1],
    ['<mat-card appearance="outlined">', 0]
  ];
  let failed = 0;
  for (const [input, expected] of cases) {
    const got = tagsWithoutOutline(input).length;
    if (got !== expected) {
      failed++;
      console.error(`FAIL ${JSON.stringify(input)}: ${got} != ${expected}`);
    }
  }
  if (failed > 0) process.exit(1);
  console.log(`check-form-fields --self-test: OK (${cases.length} cases)`);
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
const withoutOutline = [];

for (const filePath of files) {
  const content = readFileSync(filePath, 'utf-8');
  if (!content.includes('<mat-form-field')) continue;

  const rel = relative(srcDir, filePath);
  for (const line of tagsWithoutOutline(content)) {
    withoutOutline.push(`  ${rel}:${line}`);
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

if (withoutOutline.length > 0) {
  console.error(
    'ERROR: <mat-form-field> without appearance="outline".\n' +
      'The app has no global form-field default; set the attribute on the tag.\n'
  );
  console.error('Violations:');
  for (const v of withoutOutline) {
    console.error(v);
  }
}

if (violations.length > 0 || withoutOutline.length > 0) {
  process.exit(1);
} else {
  console.log('check-form-fields: OK — no violations found.');
}
