/**
 * Refuses a line of a code block of a public doc that is wider than
 * `MAX_WIDTH` characters. The docs site shows a wider line with a horizontal
 * scroll, so the end of the line is out of view. A `mermaid` block is skipped:
 * the site draws it as a diagram, not as text.
 *
 * The public docs are those of `docsOfTree` of `check-doc-preservation.mjs`,
 * and the code blocks are those of its `fenceStates`, so all doc checks read
 * the same blocks. The width of a line is its count of code points.
 *
 * `--self-test` runs the check on planted docs and fails if it stays silent.
 * Exit code 1 if a line is too wide.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { docsOfTree, fenceStates } from './check-doc-preservation.mjs';

export const MAX_WIDTH = 80;

const SKIPPED = new Set(['mermaid']);

/** The error of each code line of `files` (a map of path to text) that is too wide. */
export function checkDocs(files) {
  const errors = [];

  for (const [path, text] of files) {
    const lines = text.split(/\r?\n/);
    let skip = false;

    for (const [i, { state, info }] of fenceStates(lines).entries()) {
      if (state === 'open')
        skip = SKIPPED.has(info.split(/\s/)[0].toLowerCase());
      else if (state === 'inside' && !skip) {
        const width = [...lines[i]].length;

        if (width > MAX_WIDTH)
          errors.push(
            `${path}:${i + 1}: a code line is ${width} characters wide (max ${MAX_WIDTH})`
          );
      }
    }
  }

  return errors;
}

function run() {
  const files = docsOfTree();
  const errors = checkDocs(files);

  for (const error of errors) console.error(error);

  console.log(
    `check-code-width: ${files.size} docs, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const wide = 'x'.repeat(MAX_WIDTH + 1);
  const full = 'x'.repeat(MAX_WIDTH);
  const doc = (body) => new Map([['docs/a.md', `# A\n\n${body}\n`]]);
  const cases = [
    ['a wide code line fails', doc(`\`\`\`text\n${wide}\n\`\`\``), 1],
    ['a line of the full width passes', doc(`\`\`\`text\n${full}\n\`\`\``), 0],
    ['a wide line in a tilde fence fails', doc(`~~~\n${wide}\n~~~`), 1],
    [
      'a wide mermaid line is skipped',
      doc(`\`\`\`mermaid\n${wide}\n\`\`\``),
      0
    ],
    [
      'a wide line after a mermaid block fails',
      doc(`\`\`\`mermaid\na\n\`\`\`\n\n\`\`\`sh\n${wide}\n\`\`\``),
      1
    ],
    ['a wide prose line passes', doc(wide), 0],
    [
      'the width counts code points',
      doc(`\`\`\`text\n${'─'.repeat(MAX_WIDTH)}\n\`\`\``),
      0
    ],
    [
      'a block with no closing fence is read',
      new Map([['docs/a.md', `# A\n\n\`\`\`text\n${wide}\n`]]),
      1
    ]
  ];
  const failed = [];

  for (const [name, files, want] of cases) {
    const { length } = checkDocs(files);

    if (length !== want)
      failed.push(`${name} (${length} errors, want ${want})`);
  }

  const [error] = checkDocs(doc(`\`\`\`text\n${wide}\n\`\`\``));

  if (!error?.startsWith('docs/a.md:4:'))
    failed.push('the error names the line of the wide code line');

  for (const name of failed)
    console.error(`check-code-width self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`check-code-width: self-test OK - ${cases.length + 1} cases.`);
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
