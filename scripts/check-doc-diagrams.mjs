/**
 * Refuses a text diagram of a public doc that the docs site shows broken.
 *
 * - A frame or an arrow in a code block that is not `mermaid`: a box corner,
 *   a tee of a frame or an arrow head such as `┌`, `┬` or `▼`, or the ASCII
 *   form of one (`ASCII_FRAME`). The right edge of a frame moves with each
 *   edit of a line. Draw the diagram as a Mermaid block, or write the content
 *   as a list.
 * - A tree line that is not connected. In a code block that holds `├──` or
 *   `└──`, the character above each `├`, `└` and `│` must be `│`, `├` or the
 *   first character of a parent label, and the character below each `├` and
 *   `│` must be `│`, `├` or `└`. Thus a branch has no gap, no open end and no
 *   line below its last `└`.
 *
 * The public docs are those of `docsOfTree` of `check-doc-preservation.mjs`,
 * and the code blocks are those of its `fenceStates`. A column is a code
 * point, as in `check-code-width.mjs`.
 *
 * `--self-test` runs the check on planted docs and fails if it stays silent.
 * Exit code 1 if a doc holds a broken diagram.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { docsOfTree, fenceStates } from './check-doc-preservation.mjs';

const SKIPPED = new Set(['mermaid']);
const FRAME = /[┌┐┘┬┴┼╭╮╯╰╔╗╚╝═║▼▲►◄]/u;

/**
 * The ASCII forms of a frame or an arrow. A corner `+` has a rule on one side
 * only, so the cross of a psql header (`--+--`) and an SQL `--+ hint` pass.
 */
const ASCII_FRAME = [
  /(?:^|[^-=])\+[-=]{2,}/u, // left corner: `+--`, `+==`
  /[-=]{2,}\+(?=\s*(?:\||$))/u, // right corner before an edge or the end
  /(?:^|\s)[.'][-]{2,}[.'](?=\s|$)/u, // round corners: `.--.`, `'--'`
  /\|_{2,}\|/u, // underscore bottom: `|__|`
  /^\s*[v^]\s*$/u, // arrow head alone on its line
  /\w\s*-{2,}>|<-{2,}\s*\w/u // horizontal arrow: `a ---> b`
];

const isFrame = (line) =>
  FRAME.test(line) || ASCII_FRAME.some((pattern) => pattern.test(line));

/** A code block that holds a branch is a text tree; the docs site config reads it too. */
export const TREE_BRANCH = /[├└]──/u;
const VERTICAL = new Set(['│', '├', '└']);
const OPEN_DOWN = new Set(['│', '├']);
const BELOW_OPEN = new Set(['│', '├', '└']);
const NOT_LABEL = new Set([' ', '─', '└', '│', '├']);

function treeErrors(rows) {
  const errors = [];
  const at = (row, column) => rows[row]?.cells[column] ?? ' ';
  // The root label may span lines; the trunk below it may start in any column.
  const rootEnd = rows.findIndex(({ cells }) =>
    cells.some((cell) => VERTICAL.has(cell))
  );

  for (const [row, { cells, line }] of rows.entries())
    for (const [column, cell] of cells.entries()) {
      if (!VERTICAL.has(cell)) continue;

      const above = at(row - 1, column);
      const underRoot = row === rootEnd && row > 0;

      if (!underRoot && above !== '│' && above !== '├' && NOT_LABEL.has(above))
        errors.push({
          line,
          text: `"${cell}" in column ${column + 1} has no branch or parent above`
        });

      if (OPEN_DOWN.has(cell) && !BELOW_OPEN.has(at(row + 1, column)))
        errors.push({
          line,
          text: `"${cell}" in column ${column + 1} has no branch below`
        });
    }

  return errors;
}

/** The error of each broken diagram of `files` (a map of path to text). */
export function checkDocs(files) {
  const errors = [];

  for (const [path, text] of files) {
    const lines = text.split(/\r?\n/);
    const blocks = [];
    let block = null;

    for (const [i, { state, info }] of fenceStates(lines).entries())
      if (state === 'open') {
        block = SKIPPED.has(info.split(/\s/)[0].toLowerCase()) ? null : [];

        if (block) blocks.push(block);
      } else if (state === 'inside' && block)
        block.push({ line: i + 1, cells: [...lines[i]] });
      else if (state === 'close') block = null;

    for (const rows of blocks) {
      const found = [];

      for (const { line, cells } of rows)
        if (isFrame(cells.join('')))
          found.push({
            line,
            text: 'a framed text diagram; draw it as a Mermaid block or write a list'
          });

      if (rows.some(({ cells }) => TREE_BRANCH.test(cells.join(''))))
        found.push(...treeErrors(rows));

      for (const { line, text: message } of found)
        errors.push(`${path}:${line}: ${message}`);
    }
  }

  return errors;
}

function run() {
  const files = docsOfTree();
  const errors = checkDocs(files);

  for (const error of errors) console.error(error);

  console.log(
    `check-doc-diagrams: ${files.size} docs, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const doc = (body) => new Map([['docs/a.md', `# A\n\n${body}\n`]]);
  const block = (...rows) => doc(['```', ...rows, '```'].join('\n'));
  const cases = [
    ['a correct tree passes', block('src/', '├── a/', '│   └── b', '└── c'), 0],
    [
      'a wrapped label under a branch passes',
      block('src/', '├── a  (one', '│        two)', '└── c', '    (three)'),
      0
    ],
    ['a frame corner fails', block('┌──┐', '│ a│', '└──┘'), 3],
    ['a rounded frame corner fails', block('╭──╮', '│ a│', '╰──╯'), 2],
    ['an arrow head fails', block('a', '│', '▼', 'b'), 1],
    ['an ASCII frame fails', block('+----+', '| a  |', '+----+'), 2],
    [
      'an ASCII frame with a title fails',
      block('+- Plan --+', '| a       |'),
      1
    ],
    ['an ASCII double rule fails', block('+====+', '| a  |'), 1],
    ['a plus in code passes', block('a + b', 'i++', 'x += 1', 'a -> b'), 0],
    ['a round ASCII box fails', block('.------.', '| a    |', "'------'"), 2],
    ['an underscore box fails', block(' ______', '| a    |', '|______|'), 1],
    ['an ASCII arrow head fails', block('a', '|', 'v', 'b'), 1],
    ['a horizontal ASCII arrow fails', block('client ----> server'), 1],
    [
      'a psql result header passes',
      block(' id | status', '----+--------', '  1 | active'),
      0
    ],
    ['an SQL comment with a plus passes', block('SELECT 1; --+ hint'), 0],
    [
      'an ASCII frame in a mermaid block passes',
      doc('```mermaid\n+--+\n```'),
      0
    ],
    ['a frame in a mermaid block passes', doc('```mermaid\n┌─┐\n```'), 0],
    ['a frame outside a code block passes', doc('A ┌ in prose.'), 0],
    ['a gap in a branch fails', block('src/', '├── a', '', '└── c'), 2],
    ['an open branch at the end fails', block('src/', '├── a'), 1],
    [
      'a line below the last branch fails',
      block('src/', '└── a', '    b', '│'),
      2
    ],
    ['a shifted branch fails', block('src/', '├── a', ' └── b'), 2],
    ['a branch with no parent fails', block('├── a', '└── b'), 1],
    [
      'a trunk below a root label of two lines passes',
      block('run (a,', '     b)', '   │', '   ├── c', '   └── d'),
      0
    ],
    [
      'a trunk that starts below a comment fails',
      block('src/', '└── a', '    # x', '       │', '       └── b'),
      1
    ],
    ['a vertical bar in a table passes', block('a │ b', 'c │ d'), 0],
    [
      'a block with no closing fence is read',
      new Map([['docs/a.md', '# A\n\n```\nsrc/\n├── a\n']]),
      1
    ]
  ];
  const failed = [];

  for (const [name, files, want] of cases) {
    const { length } = checkDocs(files);

    if (length !== want)
      failed.push(`${name} (${length} errors, want ${want})`);
  }

  const [error] = checkDocs(block('src/', '├── a'));

  if (!error?.startsWith('docs/a.md:5:'))
    failed.push('the error names the line of the open branch');

  for (const name of failed)
    console.error(`check-doc-diagrams self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(`check-doc-diagrams: self-test OK - ${cases.length + 1} cases.`);
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
