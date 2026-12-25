/**
 * Refuses a file path in a public doc that does not start at the repository
 * root. A path from inside a workspace (`src/main.ts`) does not tell the
 * reader which file it names: the client and the server can each hold it.
 *
 * The check reads each inline code span outside a code block (`fenceStates`
 * of `check-doc-preservation.mjs`) of the docs of `docsOfTree`. A span is a
 * path when it has an inner `/`, no white space and no `...` or `://`, and
 * does not start with `/`, `./` or `../`. For a glob or a `<placeholder>`,
 * the path is the folder before the first pattern character. The span
 * passes when it is a tracked file or folder. It fails when one or more
 * tracked files or folders end in `/<span>`; the error lists them. Only
 * tracked paths count, so an untracked file on disk changes no verdict. A
 * bare folder name with one segment (`controllers/`) names a folder, not a
 * path, and passes.
 *
 * `ALLOWED` holds each span that a doc keeps on purpose (an example name),
 * with its file and reason. An entry that matches no failed span fails, so a
 * fixed span leaves the list.
 *
 * `--fix [doc ...]` writes the full path when a span has one candidate, in the
 * named docs or in all public docs, and reports what is left. The pre-commit
 * hook runs it on the staged docs.
 *
 * `--self-test` runs the check on planted docs and tracked paths.
 * Exit code 1 if a span is not a root path or an allow entry is unused.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { docsNamed, fenceStates } from './check-doc-preservation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED = [];

const CODE_SPAN = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g;

const PATTERN = /[*{}<>]/;

/**
 * The path that `span` names, or null when the span is not a path. For a
 * pattern (a glob or a `<placeholder>`) it is the folder before the first
 * pattern character, even of one segment: `routes/*.json` names a folder.
 */
export function pathOf(span) {
  const text = span.trim();

  if (/\s|\.\.\.|:\/\//.test(text)) return null;

  if (/^(?:\/|\.\.?\/)/.test(text)) return null;

  const at = text.search(PATTERN);

  if (at !== -1) return text.slice(0, text.lastIndexOf('/', at)) || null;

  const path = text.endsWith('/') ? text.slice(0, -1) : text;

  return path.includes('/') ? path : null;
}

/** Each tracked file and folder, and a map of each path suffix to them. */
export function pathIndex(files) {
  const tracked = new Set();

  for (const file of files) {
    const parts = file.split('/');

    for (let i = 1; i <= parts.length; i++)
      tracked.add(parts.slice(0, i).join('/'));
  }

  const bySuffix = new Map();

  for (const path of tracked) {
    const parts = path.split('/');

    for (let i = 1; i < parts.length; i++) {
      const suffix = parts.slice(i).join('/');
      const list = bySuffix.get(suffix) ?? [];

      list.push(path);
      bySuffix.set(suffix, list);
    }
  }

  return { tracked, bySuffix };
}

/**
 * The spans of `docs` (a map of path to text) that are not root paths, and
 * the entries of `allowed` that match none of them.
 */
export function checkDocs({ docs, index, allowed }) {
  const errors = [];
  const used = new Set();

  for (const [file, text] of docs) {
    const lines = text.split(/\r?\n/);
    const states = fenceStates(lines);

    for (const [i, line] of lines.entries()) {
      if (states[i].state !== 'text') continue;

      for (const [, , span] of line.matchAll(CODE_SPAN)) {
        const path = pathOf(span);

        if (!path || index.tracked.has(path)) continue;

        const candidates = index.bySuffix.get(path);

        if (!candidates) continue;

        const entry = allowed.find(
          (a) => a.span === span.trim() && a.file === file
        );

        if (entry) used.add(entry);
        else
          errors.push(
            `${file}:${i + 1}: \`${span.trim()}\` is not a path from the repository root. Write the full path: ${candidates.toSorted().join(' or ')}.`
          );
      }
    }
  }

  for (const entry of allowed)
    if (!used.has(entry))
      errors.push(
        `ALLOWED: \`${entry.span}\` (${entry.file}) matches no failed span. Remove the entry.`
      );

  return errors;
}

/** The text of a doc with the full path in each span that has one candidate. */
export function fixDoc({ file, text, index, allowed }) {
  // The odd parts are the line ends, which stay as they are.
  const parts = text.split(/(\r?\n)/);
  const states = fenceStates(parts.filter((_, i) => i % 2 === 0));

  for (const [i, { state }] of states.entries()) {
    if (state !== 'text') continue;

    parts[i * 2] = parts[i * 2].replaceAll(CODE_SPAN, (whole, _, span) => {
      const path = pathOf(span);
      const candidates = index.bySuffix.get(path) ?? [];
      const isKept = allowed.some(
        (a) => a.span === span.trim() && a.file === file
      );

      if (isKept || index.tracked.has(path) || candidates.length !== 1)
        return whole;

      return whole.replace(path, () => candidates[0]);
    });
  }

  return parts.join('');
}

function trackedFiles() {
  return execFileSync('git', ['ls-files'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter(Boolean);
}

function run() {
  const isFix = process.argv.includes('--fix');
  const docs = docsNamed(
    process.argv.slice(2).filter((arg) => arg !== '--fix')
  );
  const index = pathIndex(trackedFiles());
  const allowed = ALLOWED.filter(({ file }) => docs.has(file) || !isFix);

  if (isFix)
    for (const [file, text] of docs) {
      const fixed = fixDoc({ file, text, index, allowed });

      if (fixed === text) continue;

      writeFileSync(join(ROOT, file), fixed);
      docs.set(file, fixed);
      console.log(`check-doc-paths: wrote the full paths of ${file}.`);
    }

  const errors = checkDocs({ docs, index, allowed });

  for (const error of errors) console.error(error);

  console.log(
    `check-doc-paths: ${docs.size} docs, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const index = pathIndex([
    'server/src/main.ts',
    'client/src/main.ts',
    'server/src/modules/users/users.service.ts',
    'client/scripts/at-mentions.mjs'
  ]);
  const doc = (body) => new Map([['docs/a.md', `# A\n\n${body}\n`]]);
  const allowEx = { file: 'docs/a.md', span: 'users/x.ts', reason: 'test' };
  const cases = [
    ['a short path fails', doc('See `modules/users/users.service.ts`.'), [], 1],
    ['a root path passes', doc('See `server/src/main.ts`.'), [], 0],
    ['a tracked folder passes', doc('See `server/src/modules/`.'), [], 0],
    ['a short folder fails', doc('See `src/modules/`.'), [], 1],
    ['a path with two candidates fails', doc('See `src/main.ts`.'), [], 1],
    ['a short path of a script fails', doc('`scripts/at-mentions.mjs`'), [], 1],
    ['a bare folder name passes', doc('The `users/` folder.'), [], 0],
    [
      'an untracked root path passes',
      doc('The `client/.husky/_` folder.'),
      [],
      0
    ],
    ['a path that no file ends in passes', doc('`users/x.ts`'), [], 0],
    ['a glob in a short folder fails', doc('`modules/*/x.ts`'), [], 1],
    [
      'a glob in a short folder of one segment fails',
      doc('`scripts/*.mjs`'),
      [],
      1
    ],
    ['a placeholder in a short folder fails', doc('`users/<name>.ts`'), [], 1],
    ['a glob in a root folder passes', doc('`server/src/**/*.ts`'), [], 0],
    ['a glob with no folder passes', doc('`**/*.spec.ts`'), [], 0],
    [
      'a placeholder as the first segment passes',
      doc('`<module>/x.ts`'),
      [],
      0
    ],
    ['a generic type passes', doc('`Promise<User>`'), [], 0],
    ['an ellipsis passes', doc('`server/.../main.ts`'), [], 0],
    ['a URL passes', doc('`https://x.org/src/main.ts`'), [], 0],
    ['a route passes', doc('`/src/main.ts`'), [], 0],
    ['a relative path passes', doc('`../src/main.ts`'), [], 0],
    ['a command passes', doc('`node src/main.ts`'), [], 0],
    ['a span in a code block passes', doc('```\n`src/main.ts`\n```'), [], 0],
    ['a double backtick span is read', doc('``src/main.ts``'), [], 1],
    [
      'an allowed span passes',
      new Map([['docs/a.md', '`src/main.ts`']]),
      [{ file: 'docs/a.md', span: 'src/main.ts', reason: 'test' }],
      0
    ],
    [
      'an allowed span of another file fails',
      new Map([['docs/b.md', '`src/main.ts`']]),
      [{ file: 'docs/a.md', span: 'src/main.ts', reason: 'test' }],
      2
    ],
    ['an unused allow entry fails', doc('No path.'), [allowEx], 1]
  ];
  const failed = [];

  for (const [name, docs, allowed, want] of cases) {
    const { length } = checkDocs({ docs, index, allowed });

    if (length !== want)
      failed.push(`${name} (${length} errors, want ${want})`);
  }

  const fixes = [
    [
      '--fix writes the only candidate',
      'See `modules/users/users.service.ts`.\r\n',
      'See `server/src/modules/users/users.service.ts`.\r\n'
    ],
    [
      '--fix writes the folder of a glob',
      '`scripts/*.mjs` and ``modules/users/``',
      '`client/scripts/*.mjs` and ``server/src/modules/users/``'
    ],
    ['--fix leaves two candidates', '`src/main.ts`', '`src/main.ts`'],
    [
      '--fix leaves a root path',
      '`client/src/main.ts`',
      '`client/src/main.ts`'
    ],
    [
      '--fix leaves a code block',
      '```\n`scripts/at-mentions.mjs`\n```',
      '```\n`scripts/at-mentions.mjs`\n```'
    ]
  ];

  for (const [name, text, want] of fixes) {
    const got = fixDoc({ file: 'docs/a.md', text, index, allowed: [] });

    if (got !== want) failed.push(`${name} (got ${JSON.stringify(got)})`);
  }

  const span = 'scripts/at-mentions.mjs';
  const kept = fixDoc({
    file: 'docs/a.md',
    text: `\`${span}\``,
    index,
    allowed: [{ file: 'docs/a.md', span }]
  });

  if (kept !== `\`${span}\``) failed.push('--fix leaves an allowed span');

  const [error] = checkDocs({
    docs: doc('`src/main.ts`'),
    index,
    allowed: []
  });

  if (
    !error?.startsWith('docs/a.md:3:') ||
    !error.includes('client/src/main.ts or server/src/main.ts')
  )
    failed.push('the error names the line and the candidates');

  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const diskReads = ['exists', 'stat', 'lstat', 'access'].map(
    (name) => `${name}Sync(`
  );

  if (diskReads.some((call) => source.includes(call)))
    failed.push('the check reads no file state from disk, only tracked paths');

  for (const name of failed)
    console.error(`check-doc-paths self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-doc-paths: self-test OK - ${cases.length + fixes.length + 3} cases.`
  );
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
