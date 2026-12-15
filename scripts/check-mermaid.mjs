/**
 * Parses each Mermaid block of the public docs with the Mermaid version that
 * the docs site uses. GitHub and the docs site show a syntax error in place of
 * a diagram that does not parse, and `docs:build` does not fail on it: the
 * diagrams render in the browser.
 *
 * Mermaid needs a DOM to parse a flowchart (DOMPurify), so the check sets a
 * jsdom window on `globalThis` before it loads Mermaid. Both packages come
 * from `server/node_modules`, which `Repo – Checks` installs.
 *
 * `--self-test` parses one good and one broken block of each kind.
 * Exit code 1 if a block does not parse.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { fenceStates, isPublicDoc } from './check-doc-preservation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Each Mermaid block of a Markdown text: its first line number and its text. */
export function mermaidBlocks(text) {
  const blocks = [];
  let block = null;
  const lines = text.split(/\r?\n/);
  const end = () => {
    if (block) blocks.push({ line: block.line, text: block.lines.join('\n') });

    block = null;
  };

  for (const [i, { state, info }] of fenceStates(lines).entries()) {
    if (state === 'open' && info.split(/\s/)[0].toLowerCase() === 'mermaid')
      block = { line: i + 2, lines: [] };
    else if (state === 'inside') block?.lines.push(lines[i]);
    else if (state === 'close') end();
  }

  // A fence that is open at the end of the doc closes there, and the site draws it.
  end();

  return blocks;
}

async function loadMermaid() {
  const require = createRequire(join(ROOT, 'server', 'package.json'));
  const { JSDOM } = require('jsdom');
  const { window } = new JSDOM('');

  for (const key of [
    'window',
    'document',
    'DOMParser',
    'Element',
    'HTMLElement',
    'Node'
  ])
    globalThis[key] ??= key === 'window' ? window : window[key];

  const { default: mermaid } = await import(
    pathToFileURL(require.resolve('mermaid')).href
  );

  mermaid.initialize({ startOnLoad: false });

  return mermaid;
}

// Measured on the docs site (Chromium, 2026-12-15): a stadium of 52 characters
// fits, one of 70 or more lets the text out at the curved ends.
export const MAX_ROUND_LABEL = 60;

// A diamond of 107 characters fits: it grows with its text.
const ROUND_SHAPES = new Set(['stadium']);

const labelLength = (text) =>
  text
    .replaceAll(/<br\s*\/?>/gi, '')
    // The parser keeps an entity such as #lt; as the marks of Mermaid.
    .replaceAll(/ﬂ°+\w+¶ß|[#&]\w+;/gu, 'x')
    .replaceAll(/<[^>]+>/g, '').length;

// The docs site wraps a label at 260 px (`flowchart.wrappingWidth` of the site
// config), and a longer word breaks inside the word. Measured: 34 characters fit.
export const MAX_LABEL_WORD = 34;

/** The text problem of each flowchart node: a long label in a stadium, a long word. */
async function nodeProblems(mermaid, text) {
  const diagram = await mermaid.mermaidAPI.getDiagramFromText(text);
  const vertices = diagram.db.getVertices?.();

  if (!vertices) return [];

  return [...vertices.values()].flatMap(({ id, type, text: raw }) => {
    const label = String(raw ?? '');
    const problems = [];
    const length = labelLength(label);
    const words = label
      .replaceAll(/<br\s*\/?>/gi, ' ')
      .split(/\s+/)
      .map(labelLength);
    const word = Math.max(0, ...words);

    if (ROUND_SHAPES.has(type) && length > MAX_ROUND_LABEL)
      problems.push(
        `the ${type} node "${id}" holds ${length} characters (max ${MAX_ROUND_LABEL}); the curved edge cuts a longer text. Use a rectangle node ["..."] or a shorter label.`
      );

    if (word > MAX_LABEL_WORD)
      problems.push(
        `the node "${id}" holds a word of ${word} characters (max ${MAX_LABEL_WORD}); the site breaks it inside the word. Split it or shorten it.`
      );

    return problems;
  });
}

/** The error of each block of `files` (a map of path to text) that does not parse or has a node that the text overflows. */
export async function checkDocs(files, mermaid) {
  const errors = [];
  let count = 0;

  for (const [path, text] of files)
    for (const block of mermaidBlocks(text)) {
      count += 1;

      try {
        await mermaid.parse(block.text);

        for (const problem of await nodeProblems(mermaid, block.text))
          errors.push(`${path}:${block.line}: ${problem}`);
      } catch (error) {
        const reason = String(error?.message ?? error)
          .split('\n')
          .find(Boolean);

        errors.push(
          `${path}:${block.line}: the Mermaid block does not parse: ${reason}`
        );
      }
    }

  return { count, errors };
}

async function run() {
  const files = new Map();

  for (const path of execFileSync('git', ['-C', ROOT, 'ls-files', '*.md'], {
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean)) {
    const text = readFileSync(join(ROOT, path), 'utf8');

    if (isPublicDoc(path, text)) files.set(path, text);
  }

  const { count, errors } = await checkDocs(files, await loadMermaid());

  for (const error of errors) console.error(error);

  console.log(
    `check-mermaid: ${files.size} docs, ${count} blocks, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

async function selfTest() {
  const mermaid = await loadMermaid();
  const doc = (body) => new Map([['docs/a.md', `# A\n\n${body}\n`]]);
  const cases = [
    [
      'a good flowchart passes',
      doc('```mermaid\nflowchart TB\n  a["x"] -->|"y"| b\n```'),
      0
    ],
    [
      'a broken flowchart fails',
      doc('```mermaid\nflowchart TB\n  a["x"] -->|"y"|\n  b[[[ broken\n```'),
      1
    ],
    [
      'a good sequence diagram passes',
      doc('```mermaid\nsequenceDiagram\n  A->>B: hi\n```'),
      0
    ],
    [
      'a broken sequence diagram fails',
      doc('```mermaid\nsequenceDiagram\n  A->>: hi\n```'),
      1
    ],
    [
      'an unknown diagram type fails',
      doc('```mermaid\nnotADiagram\n  a\n```'),
      1
    ],
    [
      'a block in a tilde fence is read',
      doc('~~~mermaid\nflowchart TB\n  b[[[ broken\n~~~'),
      1
    ],
    [
      'a block of another language is skipped',
      doc('```text\nflowchart TB\n  b[[[ broken\n```'),
      0
    ],
    [
      'a mermaid fence inside a longer fence is skipped',
      doc('````md\n```mermaid\nb[[[\n```\n````'),
      0
    ],
    [
      'a long label in a stadium fails',
      doc(
        `\`\`\`mermaid\nflowchart TB\n  a(["${'xxxxxxxxx '.repeat(7)}"])\n\`\`\``
      ),
      1
    ],
    [
      'a long label in a diamond passes',
      doc(
        `\`\`\`mermaid\nflowchart TB\n  a{"${'xxxxxxxxx '.repeat(12)}"}\n\`\`\``
      ),
      0
    ],
    [
      'an entity counts as one character',
      doc(
        `\`\`\`mermaid\nflowchart TB\n  a(["${'xxxxxxxxx '.repeat(5)}xxxxxxx#lt;#gt;"])\n\`\`\``
      ),
      0
    ],
    [
      'a stadium label at the limit passes, line breaks not counted',
      doc(
        `\`\`\`mermaid\nflowchart TB\n  a(["${'x'.repeat(30)}<br>${'x'.repeat(30)}"])\n\`\`\``
      ),
      0
    ],
    [
      'a numeric entity counts as one character',
      doc(
        `\`\`\`mermaid\nflowchart TB\n  a(["${'xxxxxxxxx '.repeat(5)}xxxxxxx#60;#62;"])\n\`\`\``
      ),
      0
    ],
    [
      'a long label of short words in a rectangle passes',
      doc(`\`\`\`mermaid\nflowchart TB\n  a["${'xxxx '.repeat(40)}"]\n\`\`\``),
      0
    ],
    [
      'a long word fails',
      doc(`\`\`\`mermaid\nflowchart TB\n  a["a ${'x'.repeat(35)}"]\n\`\`\``),
      1
    ],
    [
      'a word at the limit after a line break passes',
      doc(`\`\`\`mermaid\nflowchart TB\n  a["a<br>${'x'.repeat(34)}"]\n\`\`\``),
      0
    ],
    [
      'a block with no closing fence at the end of a doc is read',
      new Map([
        ['docs/a.md', '# A\n\n```mermaid\nflowchart TB\n  b[[[ broken\n']
      ]),
      1
    ]
  ];
  const failed = [];

  for (const [name, files, want] of cases) {
    const { errors } = await checkDocs(files, mermaid);

    if (errors.length !== want)
      failed.push(`${name} (${errors.length} errors, want ${want})`);
  }

  const [block] = mermaidBlocks(
    '# A\n\ntext\n\n```mermaid\nflowchart TB\n```\n'
  );

  if (block?.line !== 6)
    failed.push('the line of a block is its first diagram line');

  for (const name of failed)
    console.error(`check-mermaid self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`check-mermaid: self-test OK - ${cases.length + 1} cases.`);
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) await selfTest();
else if (isMain) await run();
