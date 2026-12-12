/**
 * Refuses a private note in a public doc of `docs/`: a backlog ID, a path into
 * the private folder of the tooling, the name of a lookup tool or a work
 * session, or an ID that only a private record defines (a resource, threat,
 * assumption or inventory ID such as `R11`, a task or review check ID such as
 * `GEN-19`). A code span is not prose and is not read. An incident story is a
 * review check, because no pattern tells it from the reason of a design decision.
 *
 * `--self-test` runs the check on planted lines and fails if it stays silent.
 * Exit code 1 if a doc of `docs/` holds a private note.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = 'docs/*.md';
const PRIVATE_NOTE = /\bBKL-\d+|\.claude\/|\bcontext7\b|\bthis session\b/i;
// Public IDs of the same shape: the multi-region rules and the standards.
const PRIVATE_ID =
  /(?<![\w-])(?:[RTAIX]\d{1,2}|(?!(?:MR|SHA|AES|ISO|CVE|UTF|RFC|TLS|HMAC)-)[A-Z]{2,5}-\d{1,3})(?![\w-])/;

const withoutCode = (line) => line.replaceAll(/(`+)[^`]*?\1/g, ' ');

function privateNoteLines(text) {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({ line: i + 1, text: line }))
    .filter(
      ({ text: line }) =>
        PRIVATE_NOTE.test(line) || PRIVATE_ID.test(withoutCode(line))
    );
}

function run() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', DOCS], {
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
      'check-design-docs: a public doc names a backlog ID, the private tooling folder, a lookup tool or an ID of a private record. Remove the note, or state its meaning.'
    );

  console.log(
    `check-design-docs: ${files.length} docs, ${notes.length} private note(s).`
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
    ['a resource ID of a private record fails', 'One lock (MR-25, R11).', 1],
    ['an assumption ID of a private record fails', 'The same server (A19).', 1],
    ['a review check ID fails', 'It emits nothing (GEN-19).', 1],
    ['a task ID fails', 'Added by FF-001.', 1],
    ['a multi-region rule passes', 'See [MR-25](#mr-25) and MR-D2.', 0],
    ['a standard ID passes', 'SHA-256, AES-256, CVE-2026 and ISO-8601.', 0],
    ['an ID in a code span passes', 'Run `grep -A1 x` once.', 0],
    ['a word that contains an ID prefix passes', 'The xBKL-1 key.', 0],
    ['a task-like ID with a longer prefix fails', 'The BKLX-1 key.', 1]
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
