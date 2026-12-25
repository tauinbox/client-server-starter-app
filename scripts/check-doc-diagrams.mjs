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
 * - A `# comment` of a tree out of its column. The branches of one column are
 *   one level, and the column of its comments is the most frequent one. A name
 *   that is too long for it puts its comment after one space. A comment that
 *   goes on in the next line stays in its column.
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

const commentColumn = (cells) =>
  cells.findIndex(
    (cell, i) => cell === '#' && cells[i - 1] === ' ' && cells[i + 1] === ' '
  );

/** The most frequent of `columns`; the leftmost one when two are equal. */
function usualColumn(columns) {
  const counts = new Map();

  for (const column of columns)
    counts.set(column, (counts.get(column) ?? 0) + 1);

  return [...counts].toSorted(([a, m], [b, n]) => n - m || a - b)[0][0];
}

function commentErrors(rows) {
  const errors = [];
  const levels = new Map();
  let above = -1;

  for (const { cells, line } of rows) {
    const column = commentColumn(cells);
    const branch = cells.findLastIndex((cell) => cell === '├' || cell === '└');
    const goesOn =
      column !== -1 &&
      cells.slice(0, column).every((cell) => cell === ' ' || cell === '│');

    if (goesOn && above !== -1 && column !== above)
      errors.push({
        line,
        text: `the comment goes on in column ${column + 1}, not in column ${above + 1} of the line above`
      });

    if (branch !== -1 && column > branch) {
      const level = levels.get(branch) ?? [];

      level.push({ line, column, oneSpace: cells[column - 2] !== ' ' });
      levels.set(branch, level);
    }

    if (!goesOn || above === -1) above = column;
  }

  for (const level of levels.values()) {
    const usual = usualColumn(level.map(({ column }) => column));
    const inUsual = level.filter(({ column }) => column === usual);
    // One comment right after its name sets no column for the longer names.
    const isSet = inUsual.length > 1 || !inUsual[0].oneSpace;

    for (const { line, column, oneSpace } of level)
      if (column !== usual && !(isSet && column > usual && oneSpace))
        errors.push({
          line,
          text: `the comment is in column ${column + 1}, not in column ${usual + 1} of its level; only a name that is too long puts it further right, after one space`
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
        found.push(...treeErrors(rows), ...commentErrors(rows));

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
    [
      'comments in one column pass',
      block('src/', '├── a/   # x', '├── bcd/ # y', '└── e/   # z'),
      0
    ],
    [
      'a shifted comment fails',
      block('src/', '├── a/   # x', '├── b/     # y', '└── c/   # z'),
      1
    ],
    [
      'a comment to the left of the column fails',
      block('src/', '├── a/   # x', '├── b/ # y', '└── c/   # z'),
      1
    ],
    [
      'a long name with one space passes',
      block('src/', '├── a/   # x', '├── b/   # y', '└── long-name/ # z'),
      0
    ],
    [
      'a long name with two spaces fails',
      block('src/', '├── a/   # x', '├── b/   # y', '└── long-name/  # z'),
      1
    ],
    [
      'a level with no common column fails',
      block('src/', '├── a/ # x', '├── bbb/ # y', '└── ccccc/ # z'),
      2
    ],
    [
      'a long name beside one short name passes',
      block('src/', '├── a/   # x', '└── long-name/ # y'),
      0
    ],
    [
      'each level has its own column',
      block('src/', '├── a/   # x', '│   └── b     # y', '└── c/   # z'),
      0
    ],
    [
      'a comment that goes on in its column passes',
      block('src/', '├── a/   # x', '│        # y', '└── c/   # z'),
      0
    ],
    [
      'a comment that goes on in another column fails',
      block('src/', '├── a/   # x', '│         # y', '└── c/   # z'),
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
