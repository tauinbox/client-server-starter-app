/**
 * Refuses a private note in a public doc of `docs/`: a backlog ID, a path into
 * the private folder of the tooling, the name of a lookup tool or a work
 * session, or an ID that only a private record defines (a resource, threat,
 * assumption or inventory ID such as `R11`, a task or review check ID such as
 * `GEN-19`). A code span is not prose and is not read. An incident story is a
 * review check, because no pattern tells it from the reason of a design decision.
 *
 * It also refuses the name of the private tooling folder, or of its instruction
 * file, in any tracked file: no tracked file depends on that folder or names it.
 * The name is joined from parts, so that this file does not hold it.
 *
 * `--self-test` runs the check on planted lines and fails if it stays silent.
 * Exit code 1 if a doc of `docs/` holds a private note, or a tracked file names
 * the private tooling folder.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = 'docs/*.md';
const TOOLING = ['cl', 'aude'].join('');
const LOOKUP_TOOL = ['con', 'text7'].join('');
const TOOLING_NAME = new RegExp(
  String.raw`\.${TOOLING}(?![\w-])|\b${TOOLING}(?:\.local)?\.md\b`,
  'i'
);
const PRIVATE_NOTE = new RegExp(
  String.raw`\bBKL-\d+|\b${LOOKUP_TOOL}\b|\bthis session\b`,
  'i'
);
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
        TOOLING_NAME.test(line) ||
        PRIVATE_NOTE.test(line) ||
        PRIVATE_ID.test(withoutCode(line))
    );
}

function trackedFiles(pattern) {
  return execFileSync('git', ['-C', ROOT, 'ls-files', ...pattern], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split(/\r?\n/)
    .filter(Boolean);
}

/**
 * The lines of `git grep -z -n` output that name the tooling. The grep only
 * selects candidates and skips binary files; `TOOLING_NAME` decides.
 */
function grepHits(output) {
  return output
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [file, line, ...rest] = row.split('\0');

      return { file, line: Number(line), text: rest.join('\0') };
    })
    .filter(({ text }) => TOOLING_NAME.test(text));
}

// The staged blobs, not the files: a fresh worktree on Windows pays about 15 s
// for the first read of every file, and the index holds the same content.
function trackedToolingNames() {
  try {
    return grepHits(
      execFileSync(
        'git',
        [
          '-C',
          ROOT,
          'grep',
          '--cached',
          '-I',
          '-z',
          '-n',
          '-i',
          '-F',
          '-e',
          TOOLING
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      )
    );
  } catch (error) {
    if (error.status === 1) return [];

    throw error;
  }
}

function located(file, found) {
  return found.map(
    ({ line, text }) => `${file}:${line}: ${text.trim().slice(0, 120)}`
  );
}

function run() {
  const docs = trackedFiles([DOCS]);
  const notes = docs.flatMap((file) =>
    located(file, privateNoteLines(readFileSync(join(ROOT, file), 'utf8')))
  );
  const tracked = trackedFiles([]);
  const names = trackedToolingNames().flatMap(({ file, ...hit }) =>
    located(file, [hit])
  );

  for (const note of [...notes, ...names]) console.error(note);

  if (notes.length > 0)
    console.error(
      'check-design-docs: a public doc names a backlog ID, the private tooling folder, a lookup tool or an ID of a private record. Remove the note, or state its meaning.'
    );

  if (names.length > 0)
    console.error(
      'check-design-docs: a tracked file names the private tooling folder or its instruction file. Remove the name; pass a local path through an environment variable.'
    );

  console.log(
    `check-design-docs: ${docs.length} docs, ${notes.length} private note(s); ${tracked.length} tracked files, ${names.length} tooling name(s).`
  );

  if (notes.length > 0 || names.length > 0) process.exit(1);
}

function selfTest() {
  // Joined, so that the planted names are not names in this tracked file.
  const C = `.${TOOLING}/`;
  const M = `${TOOLING.toUpperCase()}.md`;
  const cases = [
    ['a backlog ID fails', 'Fixed in BKL-123.', 1],
    ['a path into the tooling folder fails', `See ${C}designs/x.md.`, 1],
    ['a lookup tool fails', `Verified with ${LOOKUP_TOOL}.`, 1],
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
  const trackedCases = [
    ['a tooling path in a script fails', `const DOCS = ['${C}x.md'];`, 1],
    ['the bare tooling folder fails', `ls .${TOOLING}`, 1],
    ['the instruction file fails', `Read ${M} first.`, 1],
    [
      'the local instruction file fails',
      `Read ${TOOLING.toUpperCase()}.local.md first.`,
      1
    ],
    ['a longer folder name passes', `.${TOOLING}-cache/x`, 0],
    ['a word that contains the name passes', `the ${TOOLING}ia key`, 0],
    ['a plain line passes', 'const ROOT = resolve(here);', 0]
  ];
  const [hit] = grepHits(`docs/a:b.md\x007\x00See .${TOOLING}/x\n`);
  const failed = [
    ...cases.filter(([, text, want]) => privateNoteLines(text).length !== want),
    ...trackedCases.filter(
      ([, text, want]) => grepHits(`x.mjs\x001\x00${text}\n`).length !== want
    ),
    ...(hit?.file === 'docs/a:b.md' && hit.line === 7
      ? []
      : [['a grep row with a colon in the file name is parsed']])
  ];

  for (const [name] of failed)
    console.error(`check-design-docs self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-design-docs: self-test OK - ${cases.length + trackedCases.length} cases.`
  );
}

if (process.argv.includes('--self-test')) selfTest();
else run();
