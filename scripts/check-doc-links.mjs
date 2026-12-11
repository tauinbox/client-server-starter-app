/**
 * Refuses a path into the folder `doc/` in a tracked file. Git does not track
 * `doc/`, so a clone has no such file: the design docs are in `docs/design/`.
 * A bare `doc/` with no file name after it (an ignore entry, the generated
 * Docker graph that lists the ignore file) names no document and passes. The
 * ledger of the preservation check quotes old sentences, so it is not read.
 * The public design docs in `docs/design/` also hold no backlog ID, no path
 * into the private folder of the tooling and no name of a lookup tool.
 *
 * `--self-test` runs the check on planted lines and fails if it stays silent.
 * Exit code 1 if a tracked file names a path into `doc/`.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// A relative path (`./doc/`, `../doc/`) counts too: it is the usual form of a Markdown link.
const DOC_PATH = /(?:^|[^\w.@/-]|(?<![\w.@-])\.{1,2}\/)doc\/[\w-]/;
const BINARY = /\.(?:png|jpe?g|gif|ico|svg|woff2?|ttf|eot|pdf|zip|gz)$/i;
const HISTORY = new Set(['scripts/doc-preservation-ledger.json']);
const DESIGN_DIR = 'docs/design/';
const PRIVATE_NOTE = /\bBKL-\d+|\.claude\/|\bcontext7\b|\bthis session\b/i;

function matchingLines(text, pattern) {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: i + 1, text: line }))
    .filter(({ text: line }) => pattern.test(line));
}

export function docPathLines(text) {
  return matchingLines(text, DOC_PATH);
}

function privateNoteLines(text) {
  return matchingLines(text, PRIVATE_NOTE);
}

function run() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter((file) => file && !BINARY.test(file) && !HISTORY.has(file));
  const where =
    (file) =>
    ({ line, text }) =>
      `${file}:${line}: ${text.trim().slice(0, 120)}`;
  const texts = files.map((file) => [
    file,
    readFileSync(join(ROOT, file), 'utf8')
  ]);
  const errors = texts.flatMap(([file, text]) =>
    docPathLines(text).map(where(file))
  );
  const notes = texts
    .filter(([file]) => file.startsWith(DESIGN_DIR))
    .flatMap(([file, text]) => privateNoteLines(text).map(where(file)));

  for (const error of [...errors, ...notes]) console.error(error);

  if (errors.length > 0)
    console.error(
      'check-doc-links: the folder doc/ is not in the repository. Cite the doc in docs/design/ instead.'
    );

  if (notes.length > 0)
    console.error(
      'check-doc-links: a public design doc names a backlog ID, the private tooling folder or a lookup tool. Remove the note.'
    );

  console.log(
    `check-doc-links: ${files.length} tracked files, ${errors.length} path(s) into doc/, ${notes.length} private note(s) in ${DESIGN_DIR}.`
  );

  if (errors.length + notes.length > 0) process.exit(1);
}

function selfTest() {
  // Joined, so that the planted paths are not paths of this tracked file.
  const D = ['doc', ''].join('/');
  const cases = [
    ['a path in a comment fails', `// See ${D}architecture.md 12.8.`, 1],
    [
      'a path in backticks fails',
      `The design is in \`${D}billing-design.md\`.`,
      1
    ],
    ['a folder path fails', `Old entries are in ${D}changelog/2026-Q3.md.`, 1],
    ['a path at the line start fails', `${D}project-spec.md section 8`, 1],
    ['a relative link fails', `See [spec](../${D}project-spec.md).`, 1],
    ['a path from the current folder fails', `See ./${D}architecture.md`, 1],
    ['a path two folders up fails', `See ../../${D}x.md`, 1],
    ['a doc folder of another folder passes', 'See server/doc/x.md.', 0],
    ['the design folder passes', 'See `docs/design/architecture.md`.', 0],
    ['a bare ignore entry passes', 'doc/', 0],
    ['a bare folder in backticks passes', '`.github` `doc/` `mock-server/`', 0],
    ['a longer folder name passes', 'See server/src/swagger-doc/x.ts.', 0],
    ['a word ending in doc passes', 'The apidoc/x.md file', 0]
  ];
  // Joined, so that the planted notes are not notes of this tracked file.
  const C = ['.cl', 'aude/'].join('');
  const notes = [
    ['a backlog ID fails', 'Fixed in BKL-123.', 1],
    ['a path into the tooling folder fails', `See ${C}designs/x.md.`, 1],
    ['a lookup tool fails', 'Verified with context7.', 1],
    ['a work session fails', 'Verified in this session.', 1],
    ['a design statement passes', 'The ledger keeps one row per id.', 0]
  ];
  const failed = [
    ...cases.filter(([, text, want]) => docPathLines(text).length !== want),
    ...notes.filter(([, text, want]) => privateNoteLines(text).length !== want)
  ];

  for (const [name] of failed)
    console.error(`check-doc-links self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-doc-links: self-test OK - ${cases.length + notes.length} cases.`
  );
}

// Another script imports `docPathLines`; only a direct run checks the tree.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes('--self-test')) selfTest();
  else run();
}
