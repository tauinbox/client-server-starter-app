/**
 * Refuses a private note in a public design doc of `docs/design/`: a backlog
 * ID, a path into the private folder of the tooling, or the name of a lookup
 * tool or a work session. An incident story is a review check, because no
 * pattern tells it from the reason of a design decision.
 *
 * `--self-test` runs the check on planted lines and fails if it stays silent.
 * Exit code 1 if a design doc holds a private note.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DESIGN_DIR = 'docs/design/';
const PRIVATE_NOTE = /\bBKL-\d+|\.claude\/|\bcontext7\b|\bthis session\b/i;

function privateNoteLines(text) {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: i + 1, text: line }))
    .filter(({ text: line }) => PRIVATE_NOTE.test(line));
}

function run() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', DESIGN_DIR], {
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const notes = files.flatMap((file) =>
    privateNoteLines(readFileSync(join(ROOT, file), 'utf8')).map(
      ({ line, text }) => `${file}:${line}: ${text.trim().slice(0, 120)}`
    )
  );

  for (const note of notes) console.error(note);

  if (notes.length > 0)
    console.error(
      'check-design-docs: a public design doc names a backlog ID, the private tooling folder or a lookup tool. Remove the note.'
    );

  console.log(
    `check-design-docs: ${files.length} design docs, ${notes.length} private note(s).`
  );

  if (notes.length > 0) process.exit(1);
}

function selfTest() {
  // Joined, so that the planted path is not a path of this tracked file.
  const C = ['.cl', 'aude/'].join('');
  const cases = [
    ['a backlog ID fails', 'Fixed in BKL-123.', 1],
    ['a path into the tooling folder fails', `See ${C}designs/x.md.`, 1],
    ['a lookup tool fails', 'Verified with context7.', 1],
    ['a work session fails', 'Verified in this session.', 1],
    ['a design statement passes', 'The ledger keeps one row per id.', 0],
    ['a word that contains an ID prefix passes', 'The BKLX-1 key.', 0]
  ];
  const failed = cases.filter(
    ([, text, want]) => privateNoteLines(text).length !== want
  );

  for (const [name] of failed)
    console.error(`check-design-docs self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`check-design-docs: self-test OK - ${cases.length} cases.`);
}

if (process.argv.includes('--self-test')) selfTest();
else run();
