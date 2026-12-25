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
 * `--fix [doc ...]` moves each comment to its column in the named docs, or in
 * all public docs, and reports what is left. The pre-commit hook runs it on the
 * staged docs. A level with no common column gets the column after its longest
 * name.
 *
 * `--self-test` runs the check on planted docs and fails if it stays silent.
 * Exit code 1 if a doc holds a broken diagram.
 */

import { writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { docsOfTree, fenceStates } from './check-doc-preservation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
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

/** The comments of a tree by the column of their branch, and those that go on. */
function commentsOf(rows) {
  const levels = new Map();
  const goingOn = [];
  let head = null;

  for (const { cells, line } of rows) {
    const column = commentColumn(cells);

    if (column === -1) {
      head = null;
      continue;
    }

    const nameEnd = cells.findLastIndex((c, i) => i < column && c !== ' ') + 1;
    const comment = { cells, line, column, nameEnd };
    const branch = cells.findLastIndex((cell) => cell === '├' || cell === '└');
    const isAlone = cells
      .slice(0, column)
      .every((cell) => cell === ' ' || cell === '│');

    if (isAlone && head) {
      goingOn.push({ comment, head });
      continue;
    }

    head = comment;

    if (branch !== -1 && column > branch)
      levels.set(branch, [...(levels.get(branch) ?? []), comment]);
  }

  return { levels: [...levels.values()], goingOn };
}

const hasOneSpace = ({ column, nameEnd }) => column === nameEnd + 1;

/**
 * The most frequent comment column of a level; the leftmost one when two are
 * equal. One comment right after its name sets no column for the longer names.
 */
function usualColumn(level) {
  const groups = Map.groupBy(level, ({ column }) => column);
  const [[column, inColumn]] = [...groups].toSorted(
    ([a, m], [b, n]) => n.length - m.length || a - b
  );

  return { column, isSet: inColumn.length > 1 || !hasOneSpace(inColumn[0]) };
}

function commentErrors(rows) {
  const { levels, goingOn } = commentsOf(rows);
  const errors = goingOn
    .filter(({ comment, head }) => comment.column !== head.column)
    .map(({ comment, head }) => ({
      line: comment.line,
      text: `the comment goes on in column ${comment.column + 1}, not in column ${head.column + 1} of the line above`
    }));

  for (const level of levels) {
    const { column: usual, isSet } = usualColumn(level);

    for (const comment of level) {
      const { line, column } = comment;
      const isLongName = isSet && column > usual && hasOneSpace(comment);

      if (column !== usual && !isLongName)
        errors.push({
          line,
          text: `the comment is in column ${column + 1}, not in column ${usual + 1} of its level; only a name that is too long puts it further right, after one space`
        });
    }
  }

  return errors;
}

/** Moves a comment to `column`, or to one space after a longer name. */
function moveComment(comment, column) {
  const { cells, nameEnd } = comment;
  const target = Math.max(column, nameEnd + 1);
  const isMoved = target !== comment.column;

  cells.splice(
    nameEnd,
    comment.column - nameEnd,
    ...Array(target - nameEnd).fill(' ')
  );
  comment.column = target;

  return isMoved;
}

/** Moves the cells of `rows` in place until each comment is in its column. */
function alignComments(rows) {
  const { levels, goingOn } = commentsOf(rows);

  for (const level of levels) {
    let isMoved = true;

    // Long names that share a column can make it the usual one, further right.
    while (isMoved) {
      const { column, isSet } = usualColumn(level);
      const target = isSet
        ? column
        : Math.max(...level.map(({ nameEnd }) => nameEnd + 1));

      isMoved = level
        .map((comment) => moveComment(comment, target))
        .includes(true);
    }
  }

  for (const { comment, head } of goingOn) moveComment(comment, head.column);
}

/** The code blocks of a doc that are not `mermaid`, as rows of cells. */
function blocksOf(lines) {
  const blocks = [];
  let block = null;

  for (const [i, { state, info }] of fenceStates(lines).entries())
    if (state === 'open') {
      block = SKIPPED.has(info.split(/\s/)[0].toLowerCase()) ? null : [];

      if (block) blocks.push(block);
    } else if (state === 'inside' && block)
      block.push({ line: i + 1, cells: [...lines[i]] });
    else if (state === 'close') block = null;

  return blocks;
}

const isTree = (rows) =>
  rows.some(({ cells }) => TREE_BRANCH.test(cells.join('')));

/** The text of a doc with each tree comment in its column. */
export function fixDoc(text) {
  // The odd parts are the line ends, which stay as they are.
  const parts = text.split(/(\r?\n)/);

  for (const rows of blocksOf(parts.filter((_, i) => i % 2 === 0))) {
    if (!isTree(rows)) continue;

    alignComments(rows);

    for (const { line, cells } of rows) parts[(line - 1) * 2] = cells.join('');
  }

  return parts.join('');
}

/** The error of each broken diagram of `files` (a map of path to text). */
export function checkDocs(files) {
  const errors = [];

  for (const [path, text] of files) {
    for (const rows of blocksOf(text.split(/\r?\n/))) {
      const found = [];

      for (const { line, cells } of rows)
        if (isFrame(cells.join('')))
          found.push({
            line,
            text: 'a framed text diagram; draw it as a Mermaid block or write a list'
          });

      if (isTree(rows)) found.push(...treeErrors(rows), ...commentErrors(rows));

      for (const { line, text: message } of found)
        errors.push(`${path}:${line}: ${message}`);
    }
  }

  return errors;
}

/** The public docs, or those of them that `paths` name. */
function docsToRead(paths) {
  const docs = docsOfTree();

  if (paths.length === 0) return docs;

  const named = new Set(
    paths.map((path) => relative(ROOT, resolve(path)).split(sep).join('/'))
  );

  return new Map([...docs].filter(([path]) => named.has(path)));
}

function fix(files) {
  for (const [path, text] of files) {
    const fixed = fixDoc(text);

    if (fixed === text) continue;

    writeFileSync(join(ROOT, path), fixed);
    files.set(path, fixed);
    console.log(`check-doc-diagrams: aligned the comments of ${path}.`);
  }
}

function run() {
  const isFix = process.argv.includes('--fix');
  const files = docsToRead(
    process.argv.slice(2).filter((arg) => arg !== '--fix')
  );

  if (isFix) fix(files);

  const errors = checkDocs(files);

  for (const error of errors) console.error(error);

  if (!isFix && errors.some((error) => error.includes(': the comment ')))
    console.error(
      'check-doc-diagrams: `npm run check:doc-diagrams -- --fix` from server/ aligns the comments.'
    );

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

  const tree = (...rows) => ['```', 'src/', ...rows, '```', ''].join('\n');
  const fixes = [
    [
      '--fix moves a shifted comment and the line that goes on',
      tree('├── a/   # x', '├── b/     # y', '│          # z', '└── c/   # w'),
      tree('├── a/   # x', '├── b/   # y', '│        # z', '└── c/   # w')
    ],
    [
      '--fix puts the comment of a long name after one space',
      tree('├── a/   # x', '├── b/   # y', '└── long-name/   # z'),
      tree('├── a/   # x', '├── b/   # y', '└── long-name/ # z')
    ],
    [
      '--fix aligns a level with no common column after its longest name',
      tree('├── a/ # x', '├── bbb/ # y', '└── ccccc/ # z'),
      tree('├── a/     # x', '├── bbb/   # y', '└── ccccc/ # z')
    ],
    [
      '--fix takes the column that long names come to share',
      tree('├── a/   # x', '├── long-a/  # y', '└── long-b/   # z'),
      tree('├── a/      # x', '├── long-a/ # y', '└── long-b/ # z')
    ],
    [
      '--fix keeps the line ends and the text outside a tree',
      `a   # b\r\n${tree('├── a/ # x', '└── bb/ # y').replaceAll('\n', '\r\n')}`,
      `a   # b\r\n${tree('├── a/  # x', '└── bb/ # y').replaceAll('\n', '\r\n')}`
    ]
  ];

  for (const [name, text, want] of fixes) {
    const fixed = fixDoc(text);

    if (fixed !== want) failed.push(`${name} (got ${JSON.stringify(fixed)})`);

    if (checkDocs(new Map([['docs/a.md', fixed]])).length > 0)
      failed.push(`${name}: the check refuses the fixed doc`);
  }

  const [error] = checkDocs(block('src/', '├── a'));

  if (!error?.startsWith('docs/a.md:5:'))
    failed.push('the error names the line of the open branch');

  for (const name of failed)
    console.error(`check-doc-diagrams self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-doc-diagrams: self-test OK - ${cases.length + fixes.length + 1} cases.`
  );
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
