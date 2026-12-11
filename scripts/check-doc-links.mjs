/**
 * Refuses a path into the folder `doc/` in a tracked file. Git does not track
 * `doc/`, so a clone has no such file: the design docs are in `docs/design/`.
 * A bare `doc/` with no file name after it (an ignore entry, the generated
 * Docker graph that lists the ignore file) names no document and passes. The
 * ledger of the preservation check quotes old sentences, so it is not read.
 *
 * `--self-test` runs the check on planted lines and fails if it stays silent.
 * Exit code 1 if a tracked file names a path into `doc/`.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC_PATH = /(?<![\w.@/-])doc\/[\w-]/;
const BINARY = /\.(?:png|jpe?g|gif|ico|svg|woff2?|ttf|eot|pdf|zip|gz)$/i;
const HISTORY = new Set(['scripts/doc-preservation-ledger.json']);

export function docPathLines(text) {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: i + 1, text: line }))
    .filter(({ text: line }) => DOC_PATH.test(line));
}

function run() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter((file) => file && !BINARY.test(file) && !HISTORY.has(file));
  const errors = files.flatMap((file) =>
    docPathLines(readFileSync(join(ROOT, file), 'utf8')).map(
      ({ line, text }) => `${file}:${line}: ${text.trim().slice(0, 120)}`
    )
  );

  for (const error of errors) console.error(error);

  if (errors.length > 0)
    console.error(
      'check-doc-links: the folder doc/ is not in the repository. Cite the doc in docs/design/ instead.'
    );

  console.log(
    `check-doc-links: ${files.length} tracked files, ${errors.length} path(s) into doc/.`
  );

  if (errors.length > 0) process.exit(1);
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
    ['a path at the line start fails', `${D}project_spec.md section 8`, 1],
    ['the design folder passes', 'See `docs/design/architecture.md`.', 0],
    ['a bare ignore entry passes', 'doc/', 0],
    ['a bare folder in backticks passes', '`.github` `doc/` `mock-server/`', 0],
    ['a longer folder name passes', 'See server/src/swagger-doc/x.ts.', 0],
    ['a word ending in doc passes', 'The apidoc/x.md file', 0]
  ];
  const failed = cases.filter(
    ([, text, want]) => docPathLines(text).length !== want
  );

  for (const [name] of failed)
    console.error(`check-doc-links self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`check-doc-links: self-test OK - ${cases.length} cases.`);
}

// Another script imports `docPathLines`; only a direct run checks the tree.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes('--self-test')) selfTest();
  else run();
}
