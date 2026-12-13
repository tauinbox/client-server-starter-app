/**
 * Refuses a class name in a public doc that no source file holds. A doc that
 * names a service, a guard or a DTO that the code does not have describes a
 * system that does not exist.
 *
 * A class name is a word in PascalCase that ends in one of `SUFFIXES`. The
 * public docs are those of `docsOfTree` of `check-doc-preservation.mjs`, code
 * blocks included. The sources are the tracked `.ts`, `.mjs` and `.js` files
 * of `SOURCE_ROOTS`; this file is not a source, because `ALLOWED` names the
 * kept names.
 *
 * `ALLOWED` holds each name that a doc keeps on purpose (a historical
 * sentence, an example, a library class), with its file and reason. An entry
 * that matches no missing name fails, so a fixed name leaves the list.
 *
 * `--self-test` runs the check on planted docs and sources.
 * Exit code 1 if a name is missing or an allow entry is unused.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { docsOfTree } from './check-doc-preservation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/check-doc-identifiers.mjs';

const SOURCE_ROOTS = [
  'server/src/',
  'mock-server/src/',
  'shared/src/',
  'client/src/',
  'server/test/',
  'client/e2e/',
  'scripts/'
];

const SOURCE_EXTENSIONS = /\.(?:ts|mjs|js)$/;

const SUFFIXES = [
  'Service',
  'Module',
  'Controller',
  'Guard',
  'Listener',
  'Middleware',
  'Interceptor',
  'Pipe',
  'Filter',
  'Event',
  'Strategy',
  'Dto',
  'Registrar',
  'Store',
  'Component'
];

const CLASS_NAME = new RegExp(
  String.raw`\b[A-Z][A-Za-z0-9]*(?:${SUFFIXES.join('|')})\b`,
  'g'
);

export const ALLOWED = [
  {
    file: 'docs/server/authentication.md',
    name: 'RolesGuard',
    reason: 'a sentence that says which removed guard the policy guard replaces'
  },
  {
    file: 'docs/design/billing-design.md',
    name: 'UsageService',
    reason: 'a sentence that says the service was removed'
  },
  {
    file: 'docs/design/billing-design.md',
    name: 'UsagePeriodClosedEvent',
    reason: 'a sentence that says the event was removed'
  },
  {
    file: 'docs/design/billing-design.md',
    name: 'UsageInvoicingService',
    reason: 'a sentence that says the service was removed'
  },
  {
    file: 'docs/api.md',
    name: 'TenantModule',
    reason: 'example code of a new module'
  },
  {
    file: 'docs/api.md',
    name: 'TenantLookupService',
    reason: 'example code of a new module'
  },
  {
    file: 'docs/client/feature-flags.md',
    name: 'NewDashboardComponent',
    reason: 'example code of a flagged route'
  },
  { file: '*', name: 'NgModule', reason: 'an Angular class' },
  { file: '*', name: 'AsyncPipe', reason: 'an Angular class' },
  {
    file: '*',
    name: 'ThrottlerStorageService',
    reason: 'a class of @nestjs/throttler'
  }
];

/** Each word of the source texts. */
export function wordsOf(texts) {
  const words = new Set();

  for (const text of texts)
    for (const [word] of text.matchAll(/[A-Za-z_$][\w$]*/g)) words.add(word);

  return words;
}

/**
 * The missing names of `docs` (a map of path to text) that `words` does not
 * hold, and the entries of `allowed` that match none of them.
 */
export function checkDocs({ docs, words, allowed }) {
  const errors = [];
  const used = new Set();

  for (const [path, text] of docs) {
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      for (const [name] of line.matchAll(CLASS_NAME)) {
        if (words.has(name)) continue;

        const entry = allowed.find(
          (a) => a.name === name && (a.file === '*' || a.file === path)
        );

        if (entry) used.add(entry);
        else
          errors.push(
            `${path}:${i + 1}: \`${name}\` is in no source file. Fix the name, or add an entry to ALLOWED with its reason.`
          );
      }
    }
  }

  for (const entry of allowed)
    if (!used.has(entry))
      errors.push(
        `ALLOWED: \`${entry.name}\` (${entry.file}) matches no missing name. Remove the entry.`
      );

  return errors;
}

function sourceTexts() {
  const files = execFileSync('git', ['ls-files', '--', ...SOURCE_ROOTS], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter((f) => SOURCE_EXTENSIONS.test(f) && f !== SELF);

  return files.map((f) => readFileSync(join(ROOT, f), 'utf8'));
}

function run() {
  const docs = docsOfTree();
  const errors = checkDocs({
    docs,
    words: wordsOf(sourceTexts()),
    allowed: ALLOWED
  });

  for (const error of errors) console.error(error);

  console.log(
    `check-doc-identifiers: ${docs.size} docs, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const words = wordsOf(['export class UsersService {}', 'AuthGuard']);
  const doc = (body) => new Map([['docs/a.md', `# A\n\n${body}\n`]]);
  const allowOld = { file: 'docs/a.md', name: 'OldService', reason: 'test' };
  const cases = [
    ['a missing class name fails', doc('The `GoneService` reads.'), [], 1],
    ['a present class name passes', doc('The `UsersService` reads.'), [], 0],
    [
      'a name in a code block is read',
      doc('```ts\nnew GoneGuard();\n```'),
      [],
      1
    ],
    [
      'a word with no class suffix passes',
      doc('The `GoneHelper` reads.'),
      [],
      0
    ],
    [
      'a longer present word does not hide a name',
      doc('AuthGuards and FooAuthGuard'),
      [],
      1
    ],
    [
      'an allowed name passes',
      doc('The OldService was removed.'),
      [allowOld],
      0
    ],
    [
      'an allowed name of another file fails',
      new Map([['docs/b.md', 'The OldService was removed.']]),
      [allowOld],
      2
    ],
    ['an unused allow entry fails', doc('No name.'), [allowOld], 1],
    [
      'a wildcard entry passes in any file',
      doc('An NgModule.'),
      [{ file: '*', name: 'NgModule', reason: 'test' }],
      0
    ]
  ];
  const failed = [];

  for (const [name, docs, allowed, want] of cases) {
    const { length } = checkDocs({ docs, words, allowed });

    if (length !== want)
      failed.push(`${name} (${length} errors, want ${want})`);
  }

  const [error] = checkDocs({ docs: doc('GoneService'), words, allowed: [] });

  if (!error?.startsWith('docs/a.md:3:'))
    failed.push('the error names the line of the missing name');

  const self = readFileSync(join(ROOT, SELF), 'utf8');

  if (!sourceTexts().every((text) => text !== self))
    failed.push('this file is not read as a source');

  for (const name of failed)
    console.error(`check-doc-identifiers self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-doc-identifiers: self-test OK - ${cases.length + 2} cases.`
  );
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
