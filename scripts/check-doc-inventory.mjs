/**
 * Refuses a doc inventory that differs from the repository. An inventory is a
 * part of a doc that lists a set: the directories of a tree, the variables of
 * an environment table, the modules of a list. A change that adds or removes
 * an item renames nothing, so a search for changed names does not find the
 * stale doc. This check compares each marked set with its source.
 *
 * A marker is an HTML comment on the line before the block:
 *
 *   <!-- doc-inventory: tree root=<dir> complete=<dir>,<dir> classes=<dir> -->
 *     The next fenced block is a tree. Its first line stands for `root`. Each
 *     entry must exist. Each `complete` directory must list every child that
 *     git tracks; an entry with `*` matches children as a glob. The block must
 *     name every class that a file below a `classes` directory exports, spec
 *     files excluded; the name can be in the comment of any line.
 *   <!-- doc-inventory: table source=<name> -->
 *     The next table lists, in the keys of its first column, the set of
 *     `SOURCES[name]`, no more and no less: the backticked variables of
 *     `server-env`, the bold job names of `ci-jobs`. A source with `row`
 *     also checks the cells of each row: an area of `feature-areas` that is
 *     named unlike each page of its row states the reason in its third cell,
 *     and a glob of `lint-staged` names the tools that its entry runs, and no
 *     other tool.
 *   <!-- doc-inventory: block source=<name> -->
 *     The next fenced block lists the same set, one key on each line that
 *     matches `SOURCES[name].line`: the `├── <job>` branches of `ci-jobs`.
 *     A source with `words` takes every match on every line instead: the
 *     values of `audit-actions`.
 *   <!-- doc-inventory: list dir=<dir> -->
 *     The next paragraph names, as `**name/**` or `name/` in backticks, every
 *     child directory of `dir`.
 *
 * The check reads every tracked Markdown file. `REQUIRED` names the
 * markers that must stay, so a deleted marker or a deleted doc fails too.
 *
 * `--fix` adds the missing rows of a table whose source has `newRow`, and drops
 * the rows that the source no longer holds. It writes a wrong row again only
 * when the row holds no words of a person. The pre-commit hook runs it when
 * `.lintstagedrc.mjs` is staged.
 *
 * `--self-test` runs the check on planted docs and fails if it stays silent.
 * Exit code 1 if an inventory differs.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fenceStates } from './check-doc-preservation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { parse: parseYaml } = createRequire(
  join(ROOT, 'server', 'package.json')
)('yaml');
const MARKER = /^<!-- doc-inventory: (tree|table|block|list)\b(.*?)-->\s*$/;
const ENV_SCHEMA = 'server/src/modules/core/config-validation.schema.ts';
const LINT_STAGED = '.lintstagedrc.mjs';
const CI_WORKFLOW = '.github/workflows/ci.yml';
const AUDIT_ACTION_ENUM = 'shared/src/enums/audit-action.enum.ts';
const FEATURE_ROOTS = ['server/src/modules', 'client/src/app/features'];
const ADMIN_SECTIONS_FILE =
  'client/src/app/features/auth/casl/admin-panel-checks.ts';
const CLIENT_LABELS = 'client/src/assets/i18n/en.json';
const FEATURE_DOCS = 'docs/features/';

const REQUIRED = [
  { file: 'docs/features/index.md', kind: 'table', source: 'feature-areas' },
  { file: 'docs/features/index.md', kind: 'table', source: 'admin-sections' },
  { file: 'CONTRIBUTING.md', kind: 'table', source: 'ci-jobs' },
  { file: 'CONTRIBUTING.md', kind: 'table', source: 'lint-staged' },
  { file: 'docs/design/architecture.md', kind: 'block', source: 'ci-jobs' },
  {
    file: 'docs/design/architecture.md',
    kind: 'block',
    source: 'server-modules'
  },
  {
    file: 'docs/design/project-spec.md',
    kind: 'block',
    source: 'audit-actions'
  },
  { file: 'README.md', kind: 'tree' },
  { file: 'server/README.md', kind: 'tree' },
  { file: 'server/README.md', kind: 'table' },
  { file: 'docs/client/structure.md', kind: 'tree' },
  { file: 'client/README.md', kind: 'list' }
];

/** The variables of `server/.env.example`, commented ones included. */
function serverEnvKeys(repo) {
  const example = new Set(
    [
      ...repo.read('server/.env.example').matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)
    ].map((m) => m[1])
  );
  const schema = [
    ...repo.read(ENV_SCHEMA).matchAll(/^\s+([A-Z][A-Z0-9_]+): Joi\b/gm)
  ].map((m) => m[1]);
  const errors = schema
    .filter((key) => !example.has(key))
    .map(
      (key) =>
        `server/.env.example misses ${key}, which ${ENV_SCHEMA} validates`
    );

  return { keys: new Set([...example, ...schema]), errors };
}

const dash = (name) => name.replaceAll('–', '-').trim();

/** The `name` of each job of `ci.yml` (its id when it has no `name`), with an ASCII dash. */
function ciJobNames(repo) {
  const jobs = Object.entries(parseYaml(repo.read(CI_WORKFLOW))?.jobs ?? {});

  return {
    keys: new Set(jobs.map(([id, job]) => dash(String(job?.name ?? id)))),
    errors: []
  };
}

/** The class of each tracked `*.module.ts` file of `server/src`. */
function serverModuleNames(repo) {
  const keys = new Set();

  for (const file of repo.tracked)
    if (/^server\/src\/.+\.module\.ts$/.test(file))
      for (const [, name] of repo
        .read(file)
        .matchAll(/^export class (\w+Module)\b/gm))
        keys.add(name);

  return { keys, errors: [] };
}

function auditActionNames(repo) {
  return {
    keys: new Set(
      [...repo.read(AUDIT_ACTION_ENUM).matchAll(/^\s+([A-Z_]+) = '/gm)].map(
        ([, name]) => name
      )
    ),
    errors: []
  };
}

/** Each child directory of a feature root: a server module or a client feature. */
function featureAreas(repo) {
  return {
    keys: new Set(
      FEATURE_ROOTS.flatMap((root) =>
        [...repo.children(root)]
          .filter(([, isDir]) => isDir)
          .map(([name]) => `${root}/${name}`)
      )
    ),
    errors: []
  };
}

/**
 * A feature has one name in its directory and its feature page. An area whose
 * directory is named unlike each page of its row gives the reason in the third
 * cell, so a rename of one side alone fails.
 */
function featureAreaRow([area = '', pages = '', reason = '']) {
  const [, path] = area.match(/`([^`]+)`/) ?? [];

  if (!path) return [];

  const name = path.split('/').at(-1);
  const linked = [...pages.matchAll(/\]\(([^)]+)\.md\)/g)].map(([, link]) =>
    link.split('/').at(-1)
  );

  if (linked.includes(name) || reason !== '') return [];

  return [
    `${path} is named unlike its feature page (${linked.join(', ') || 'no page'}) and gives no reason in the third cell`
  ];
}

/**
 * The English menu label of each admin section. A feature page names the
 * section as `"<label>" section`, and each such name in a feature page is a
 * label of the menu, so a rename of the menu or of the docs fails until the
 * other follows.
 */
function adminSectionLabels(repo) {
  const labels = JSON.parse(repo.read(CLIENT_LABELS));
  const keys = new Set();
  const errors = [];

  for (const [, labelKey] of repo
    .read(ADMIN_SECTIONS_FILE)
    .matchAll(/labelKey: '([\w.]+)'/g)) {
    const label = labelKey
      .split('.')
      .reduce((node, part) => node?.[part], labels);

    if (typeof label === 'string') keys.add(label);
    else errors.push(`${CLIENT_LABELS} has no text for ${labelKey}`);
  }

  const named = new Map();

  for (const file of repo.tracked)
    if (file.startsWith(FEATURE_DOCS) && file.endsWith('.md'))
      for (const [, name] of repo.read(file).matchAll(/"([^"\n]+)" section/g))
        named.set(name, file);

  for (const label of keys)
    if (!named.has(label))
      errors.push(
        `no page of ${FEATURE_DOCS} names the admin section "${label}" as \`"${label}" section\``
      );

  for (const [name, file] of named)
    if (!keys.has(name))
      errors.push(
        `${file} names the section "${name}", which no admin menu label holds`
      );

  return { keys, errors };
}

/** Each glob of the lint-staged config with the tools of its entry, in order. */
function lintStagedEntries(repo) {
  const text = repo.read(LINT_STAGED);
  const scripts = new Map(
    [...text.matchAll(/^const (\w+) = path\.join\(([^)]*\.mjs')\);/gm)].map(
      ([, name, parts]) => [
        name,
        [...parts.matchAll(/'([^']+)'/g)].map(([, part]) => part).join('/')
      ]
    )
  );
  const [, ...entries] = text.split(/^ {2}(?=')/m);

  return new Map(
    entries.map((entry) => [
      entry.slice(1, entry.indexOf("'", 1)),
      [...entry.matchAll(/\w+Bin\('(\w+)'\)|\bnode \$\{(\w+)\}( --fix)?/g)].map(
        ([, tool, script, flag = '']) =>
          tool ? TOOL_NAMES[tool] : `\`${scripts.get(script)}${flag}\``
      )
    ])
  );
}

const TOOL_NAMES = {
  eslint: 'ESLint',
  prettier: 'Prettier',
  stylelint: 'Stylelint'
};

function lintStagedRow([globs = '', tools = ''], repo) {
  const [, glob] = globs.match(/`([^`]+)`/) ?? [];
  const entry = lintStagedEntries(repo).get(glob);

  if (!entry) return [];

  const named = namedTools(tools);

  return [
    ...entry
      .filter((tool) => !named.includes(tool))
      .map((tool) => `the row of ${glob} does not name ${tool}`),
    ...named
      .filter((tool) => !entry.includes(tool))
      .map((tool) => `the row of ${glob} names ${tool}, which does not run`)
  ];
}

/** The tools that a cell names; the text in parentheses is a note. */
function namedTools(cell) {
  const names = Object.values(TOOL_NAMES).join('|');

  return (
    cell
      .replaceAll(/\([^)]*\)/g, '')
      .match(new RegExp(`\\b(?:${names})\\b|\`scripts/[^\`]+\``, 'g')) ?? []
  );
}

const toolList = (tools) => tools.join(', then ');

/**
 * The source of each inventory, the pattern of a key in the first column of
 * a table, and the pattern of a key on a line of a fenced block.
 */
const SOURCES = {
  'server-env': { read: serverEnvKeys, key: /`([A-Z][A-Z0-9_]+)`/g },
  'ci-jobs': {
    read: ciJobNames,
    key: /\*\*([^*]+)\*\*/g,
    line: /^[│ ]*[├└]── (.+?)(?: {2,}|$)/
  },
  'server-modules': { read: serverModuleNames, line: /^([A-Z]\w*Module)\b/ },
  'audit-actions': { read: auditActionNames, words: /\b([A-Z][A-Z0-9_]+)\b/g },
  'feature-areas': {
    read: featureAreas,
    key: /`((?:server\/src\/modules|client\/src\/app\/features)\/[\w-]+)`/g,
    row: featureAreaRow
  },
  'admin-sections': { read: adminSectionLabels, key: /\*\*([^*]+)\*\*/g },
  'lint-staged': {
    read: (repo) => ({
      keys: new Set(lintStagedEntries(repo).keys()),
      errors: []
    }),
    key: /`([^`]+)`/g,
    row: lintStagedRow,
    newRow: (key, repo) =>
      `| \`${key}\` | ${toolList(lintStagedEntries(repo).get(key))} |`,
    isPlain: ([, tools = '']) => tools.trim() === toolList(namedTools(tools))
  }
};

function parseAttrs(text) {
  return Object.fromEntries(
    [...text.matchAll(/(\w+)=(\S+)/g)].map(([, key, value]) => [key, value])
  );
}

function makeRepo(files) {
  const tracked = new Set(files);
  const dirs = new Set(['.']);

  for (const file of files) {
    const parts = file.split('/');

    for (let i = 1; i < parts.length; i++)
      dirs.add(parts.slice(0, i).join('/'));
  }

  return {
    tracked,
    dirs,
    exists: (path) => tracked.has(path) || dirs.has(path),
    children(dir) {
      const prefix = dir === '.' ? '' : `${dir}/`;
      const names = new Map();

      for (const file of files) {
        if (!file.startsWith(prefix)) continue;

        const [name, ...rest] = file.slice(prefix.length).split('/');

        names.set(name, names.get(name) || rest.length > 0);
      }

      return names;
    },
    read: (path) => readFileSync(join(ROOT, path), 'utf8')
  };
}

const globToRegExp = (glob) =>
  new RegExp(
    `^${glob.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll('*', '.*')}$`
  );

/** Entries of a fenced tree: the path, the parent and the line of each. */
function treeEntries({ lines, start, root }) {
  const stack = [];
  const entries = [];

  lines.forEach((line, i) => {
    const m = line.match(/^((?:[│ ] {3})*)[├└]── (\S+)/);

    if (!m) return;

    const depth = m[1].length / 4;
    const name = m[2].replace(/\/$/, '');
    const parent = depth === 0 ? root : stack[depth - 1];
    const path = parent === '.' ? name : `${parent}/${name}`;

    stack[depth] = path;
    stack.length = depth + 1;
    entries.push({ path, parent, name, line: start + i + 1 });
  });

  return entries;
}

function blockAfter(lines, index) {
  let i = index + 1;

  while (i < lines.length && lines[i].trim() === '') i++;

  return i;
}

/** The index of the closing fence of the block that opens at `start`, or null when no block opens there. */
function blockEnd(lines, start) {
  const states = fenceStates(lines.slice(start));

  if (states[0]?.state !== 'open') return null;

  const close = states.findIndex(({ state }) => state === 'close');

  return close === -1 ? lines.length : start + close;
}

const dirList = (attr = '') => attr.split(',').filter(Boolean);

/** Each class that a tracked file below `dir` exports, with its file. */
function exportedClasses(dir, repo) {
  return [...repo.tracked]
    .filter(
      (path) =>
        path.startsWith(`${dir}/`) &&
        path.endsWith('.ts') &&
        !path.endsWith('.spec.ts')
    )
    .flatMap((path) =>
      [...repo.read(path).matchAll(/^export (?:abstract )?class (\w+)/gm)].map(
        ([, name]) => ({ name, path })
      )
    );
}

function checkTree({ lines, index, attrs, file, repo }) {
  const start = blockAfter(lines, index);
  const end = blockEnd(lines, start);

  if (end === null)
    return [
      `${file}:${index + 1}: tree marker is not followed by a fenced block`
    ];

  const root = attrs.root ?? '.';
  const entries = treeEntries({
    lines: lines.slice(start + 2, end),
    start: start + 1,
    root
  });
  const errors = [];

  for (const { path, parent, name, line } of entries) {
    // A placeholder (`<name>`, `{a,b}`, `...`) or a label in parentheses names no path.
    if (/[<{(]|\.\.\./.test(name)) continue;

    const found = name.includes('*')
      ? repo
          .children(parent)
          .keys()
          .some((child) => globToRegExp(name).test(child))
      : repo.exists(path);

    if (!found)
      errors.push(`${file}:${line}: tree entry ${path} does not exist`);
  }

  for (const dir of dirList(attrs.complete)) {
    const listed = entries
      .filter((entry) => entry.parent === dir)
      .map((entry) => entry.name);

    for (const child of repo.children(dir).keys()) {
      if (
        !listed.some(
          (name) =>
            name === child ||
            (name.includes('*') && globToRegExp(name).test(child))
        )
      ) {
        errors.push(`${file}:${index + 1}: tree misses ${dir}/${child}`);
      }
    }
  }

  const words = new Set(
    lines
      .slice(start + 1, end)
      .join('\n')
      .match(/\w+/g)
  );

  for (const dir of dirList(attrs.classes)) {
    const classes = exportedClasses(dir, repo);

    // A moved directory must not turn the check off.
    if (classes.length === 0)
      errors.push(`${file}:${index + 1}: no file of ${dir} exports a class`);

    for (const { name, path } of classes)
      if (!words.has(name))
        errors.push(
          `${file}:${index + 1}: tree does not name the class ${name} of ${path}`
        );
  }

  return errors;
}

/** The differences between the keys that a doc lists and its source. */
function sourceErrors({ kind, listed, attrs, where, repo }) {
  const { keys, errors } = SOURCES[attrs.source].read(repo);

  return [
    ...errors,
    ...[...keys]
      .filter((key) => !listed.has(key))
      .map((key) => `${where}: ${kind} misses ${key}`),
    ...[...listed]
      .filter((key) => !keys.has(key))
      .map(
        (key) =>
          `${where}: ${kind} lists ${key}, which ${attrs.source} does not hold`
      )
  ];
}

function checkTable({ lines, index, attrs, file, repo }) {
  const source = SOURCES[attrs.source];

  if (!source)
    return [`${file}:${index + 1}: unknown table source ${attrs.source}`];

  let i = blockAfter(lines, index);
  const listed = new Set();
  const rowErrors = [];

  if (!lines[i]?.startsWith('|'))
    return [`${file}:${index + 1}: table marker is not followed by a table`];

  for (; lines[i]?.startsWith('|'); i++) {
    const cells = lines[i]
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    const [first = ''] = cells;

    for (const [, key] of first.matchAll(source.key)) listed.add(dash(key));

    for (const error of source.row?.(cells, repo) ?? [])
      rowErrors.push(`${file}:${i + 1}: ${error}`);
  }

  return [
    ...sourceErrors({
      kind: 'table',
      listed,
      attrs,
      where: `${file}:${index + 1}`,
      repo
    }),
    ...rowErrors
  ];
}

function checkBlock({ lines, index, attrs, file, repo }) {
  const source = SOURCES[attrs.source];

  if (!source?.line && !source?.words)
    return [`${file}:${index + 1}: unknown block source ${attrs.source}`];

  const start = blockAfter(lines, index);
  const end = blockEnd(lines, start);

  if (end === null)
    return [
      `${file}:${index + 1}: block marker is not followed by a fenced block`
    ];

  const body = lines.slice(start + 1, end);
  const listed = new Set(
    source.words
      ? body.flatMap((line) =>
          [...line.matchAll(source.words)].map(([, key]) => key)
        )
      : body
          .map((line) => line.match(source.line)?.[1])
          .filter(Boolean)
          .map(dash)
  );

  return sourceErrors({
    kind: 'block',
    listed,
    attrs,
    where: `${file}:${index + 1}`,
    repo
  });
}

function checkList({ lines, index, attrs, file, repo }) {
  let i = blockAfter(lines, index);
  const listed = new Set();

  for (; i < lines.length && lines[i].trim() !== ''; i++) {
    for (const [, name] of lines[i].matchAll(
      /(?:\*\*|`)([\w.-]+)\/(?:\*\*|`)/g
    ))
      listed.add(name);
  }

  const actual = [...repo.children(attrs.dir)]
    .filter(([, isDir]) => isDir)
    .map(([name]) => name);
  const where = `${file}:${index + 1}`;

  return [
    ...actual
      .filter((name) => !listed.has(name))
      .map((name) => `${where}: list misses ${attrs.dir}/${name}`),
    ...[...listed]
      .filter((name) => !actual.includes(name))
      .map(
        (name) =>
          `${where}: list names ${attrs.dir}/${name}, which does not exist`
      )
  ];
}

const CHECKS = {
  tree: checkTree,
  table: checkTable,
  block: checkBlock,
  list: checkList
};

/** Errors of one doc, and the kinds of the markers it holds. */
function checkDoc({ file, text, repo }) {
  const lines = text.split(/\r?\n/);
  const errors = [];
  const kinds = [];

  lines.forEach((line, index) => {
    const m = line.match(MARKER);

    if (!m) return;

    const attrs = parseAttrs(m[2]);

    kinds.push(attrs.source ? `${m[1]} source=${attrs.source}` : m[1]);
    errors.push(...CHECKS[m[1]]({ lines, index, attrs, file, repo }));
  });

  return { errors, kinds };
}

/** A marker of a kind, with its source when the requirement names one. */
const markerOf = ({ kind, source }) =>
  source ? `${kind} source=${source}` : kind;

function requiredErrors(found) {
  return REQUIRED.filter(
    (req) =>
      !found
        .get(req.file)
        ?.some((k) => k === markerOf(req) || k.startsWith(`${markerOf(req)} `))
  ).map((req) =>
    found.has(req.file)
      ? `${req.file}: the ${markerOf(req)} inventory marker is missing`
      : `${req.file}: the doc of the ${markerOf(req)} inventory is missing`
  );
}

/** The text of a doc with the rows that `newRow` of a table source can write. */
function fixDoc(text, repo) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);

  for (let index = lines.length - 1; index >= 0; index--) {
    const [, kind, rest] = lines[index].match(MARKER) ?? [];
    const source = kind === 'table' && SOURCES[parseAttrs(rest).source];

    if (!source?.newRow) continue;

    // The first two lines of a table are its head.
    const start = blockAfter(lines, index) + 2;
    let end = start;

    while (lines[end]?.startsWith('|')) end++;

    const { keys } = source.read(repo);
    const keysOf = (row) =>
      [...row.split('|')[1].matchAll(source.key)].map(([, key]) => dash(key));
    const kept = lines
      .slice(start, end)
      .filter((row) => keysOf(row).some((key) => keys.has(key)))
      .map((row) => {
        const cells = row.split('|').slice(1, -1);
        const isWrong = source.row(cells, repo).length > 0;

        return isWrong && source.isPlain(cells)
          ? source.newRow(keysOf(row)[0], repo)
          : row;
      });
    const listed = new Set(kept.flatMap(keysOf));
    const added = [...keys]
      .filter((key) => !listed.has(key))
      .map((key) => source.newRow(key, repo));

    lines.splice(start, end - start, ...kept, ...added);
  }

  return lines.join(eol);
}

function run() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files'], {
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const repo = makeRepo(files);
  const docs = files.filter((file) => file.endsWith('.md'));
  const found = new Map();
  const errors = [];

  for (const file of docs) {
    let text = repo.read(file);

    if (process.argv.includes('--fix')) {
      const fixed = fixDoc(text, repo);

      if (fixed !== text) {
        writeFileSync(join(ROOT, file), fixed);
        console.log(`check-doc-inventory: wrote the rows of ${file}.`);
        text = fixed;
      }
    }

    const result = checkDoc({ file, text, repo });

    found.set(file, result.kinds);
    errors.push(...result.errors);
  }

  errors.push(...requiredErrors(found));
  const count = found.values().reduce((n, kinds) => n + kinds.length, 0);

  for (const error of errors) console.error(`ERROR: ${error}`);

  console.log(
    `check-doc-inventory: ${count} inventories in ${docs.length} docs, ${errors.length} difference(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const repo = {
    ...makeRepo([
      'server/src/modules/auth/auth.module.ts',
      'server/src/modules/users/users.module.ts',
      '.github/workflows/ci.yml',
      '.github/workflows/deploy.yml',
      '.github/workflows/deploy-pool.yml',
      ADMIN_SECTIONS_FILE,
      CLIENT_LABELS,
      'client/src/app/features/legal/legal.routes.ts',
      'client/src/app/shared/card/card.component.ts',
      'client/src/app/shared/card/card.component.spec.ts',
      'client/src/app/shared/card/card-base.ts',
      'docs/features/users.md',
      'docs/features/error-tracking.md'
    ]),
    read: (path) =>
      ({
        [ADMIN_SECTIONS_FILE]:
          "  { labelKey: 'sidenav.admin.users' },\n  { labelKey: 'sidenav.admin.errorTracking' }\n",
        [CLIENT_LABELS]: JSON.stringify({
          sidenav: {
            admin: { users: 'Users', errorTracking: 'Error tracking' }
          }
        }),
        'client/src/app/shared/card/card.component.ts':
          '@Component({})\nexport class CardComponent {}\n',
        'client/src/app/shared/card/card.component.spec.ts':
          'export class CardHostComponent {}\n',
        'client/src/app/shared/card/card-base.ts':
          'export abstract class CardBase {}\n',
        'docs/features/users.md': 'The "Users" section is at `/admin/users`.',
        'docs/features/error-tracking.md':
          'The "Error tracking" section is at `/admin/error-tracking`.',
        'server/.env.example': 'DB_HOST=localhost\n# REDIS_URL=\n',
        [ENV_SCHEMA]: '  DB_HOST: Joi.string(),\n  JWT_SECRET: Joi.string(),\n',
        'server/src/modules/auth/auth.module.ts':
          '@Module({})\nexport class AuthModule {}\n',
        [AUDIT_ACTION_ENUM]:
          "export enum AuditAction {\n  USER_LOGIN_SUCCESS = 'USER_LOGIN_SUCCESS',\n  USER_LOGOUT = 'USER_LOGOUT',\n  ROLE_CREATE = 'ROLE_CREATE'\n}\n",
        'server/src/modules/users/users.module.ts':
          'export class UsersModule {}\nexport class UsersApiModule {}\n',
        [LINT_STAGED]: [
          "const docTool = path.join(rootDir, 'scripts', 'a.mjs');",
          'export default {',
          "  'a/*.ts': (files) => {",
          "    return [`${aBin('eslint')} --fix`, `${aBin('prettier')} --write`];",
          '  },',
          '  // A comment.',
          "  '**/*.md': (files) => `node ${docTool} --fix ${files}`",
          '};',
          ''
        ].join('\n'),
        [CI_WORKFLOW]: [
          'name: CI',
          'jobs:',
          '  repo-checks:',
          '    name: "Repo – Checks"',
          '    steps:',
          '      - name: Not a job',
          '  client: # a comment and the flow form hide a line-based read',
          '    needs: [repo-checks]',
          '    name: Client',
          '  docker-images: { runs-on: ubuntu-latest }',
          ''
        ].join('\n')
      })[path]
  };
  const jobs = (rows) =>
    [
      '<!-- doc-inventory: table source=ci-jobs -->',
      '| Job | Steps |',
      '|---|---|',
      ...rows
    ].join('\n');
  const tree = (items) =>
    [
      '<!-- doc-inventory: tree root=. complete=server/src/modules,.github/workflows -->',
      '```',
      'app/',
      ...items,
      '```'
    ].join('\n');
  const goodTree = tree([
    '├── .github/workflows/',
    '│   ├── ci.yml',
    '│   └── deploy*.yml',
    '└── server/',
    '    └── src/modules/',
    '        ├── auth/',
    '        └── users/'
  ]);
  const classTree = (comment, dir = 'client/src/app/shared') =>
    [
      `<!-- doc-inventory: tree root=client/src/app classes=${dir} -->`,
      '```',
      'client/src/app/',
      '└── shared/',
      `    └── card/   # ${comment}`,
      '```'
    ].join('\n');
  const table = (rows) =>
    [
      '<!-- doc-inventory: table source=server-env -->',
      '| Variable | Default |',
      '|---|---|',
      ...rows
    ].join('\n');
  const jobDiagram = (rows) =>
    [
      '<!-- doc-inventory: block source=ci-jobs -->',
      '```',
      'push/PR to master',
      '       ├── Repo – Checks     (~1 min)',
      '       │   npm ci → lint',
      ...rows.map((row) => `       ${row}`),
      '```'
    ].join('\n');
  const list = (text) =>
    `<!-- doc-inventory: list dir=server/src/modules -->\n${text}\n`;
  const modules = (heads) =>
    [
      '<!-- doc-inventory: block source=server-modules -->',
      '```',
      ...heads.flatMap((head) => [head, '├── imports: UsersModule', '']),
      '```'
    ].join('\n');
  const actions = (rows) =>
    [
      '<!-- doc-inventory: block source=audit-actions -->',
      '```',
      ...rows,
      '```'
    ].join('\n');
  const areas = (rows) =>
    [
      '<!-- doc-inventory: table source=feature-areas -->',
      '| Area | Feature page | Other name because |',
      '|---|---|---|',
      ...rows
    ].join('\n');
  const areaRows = (legal) =>
    areas([
      '| `server/src/modules/auth` | [Auth](auth.md) | |',
      '| `server/src/modules/users` | [Users](users.md) | |',
      '| `client/src/app/features/auth` | [Auth](auth.md) | |',
      legal
    ]);
  const sections = (rows) =>
    [
      '<!-- doc-inventory: table source=admin-sections -->',
      '| Section | Feature page |',
      '|---|---|',
      ...rows
    ].join('\n');
  const staleDocRepo = {
    ...repo,
    read: (path) =>
      path === 'docs/features/error-tracking.md'
        ? 'The "Error logs" section is at `/admin/error-tracking`.'
        : repo.read(path)
  };
  const cases = [
    {
      name: 'a complete feature map passes',
      text: areas([
        '| `server/src/modules/auth` | [Auth](auth.md) |',
        '| `server/src/modules/users` | [Users](users.md) |',
        '| `client/src/app/features/auth` | [Auth](auth.md) |',
        '| `client/src/app/features/legal` | [Legal](legal.md) |'
      ]),
      expect: []
    },
    {
      name: 'a feature map that misses or adds an area fails',
      text: areas([
        '| `server/src/modules/auth` | [Auth](auth.md) |',
        '| `server/src/modules/roles` | [Roles](roles.md) |',
        '| `client/src/app/features/auth` | [Auth](auth.md) |',
        '| `client/src/app/features/legal` | [Legal](legal.md) |'
      ]),
      expect: [
        'table misses server/src/modules/users',
        'table lists server/src/modules/roles'
      ]
    },
    {
      name: 'an area named as its feature page passes',
      text: areaRows(
        '| `client/src/app/features/legal` | [Legal documents](../legal.md) | |'
      ),
      expect: []
    },
    {
      name: 'an area named unlike its feature page with no reason fails',
      text: areaRows(
        '| `client/src/app/features/legal` | [Legal documents](legal-docs.md) | |'
      ),
      expect: [
        'client/src/app/features/legal is named unlike its feature page (legal-docs)'
      ]
    },
    {
      name: 'an area with no page and no reason fails',
      text: areaRows('| `client/src/app/features/legal` | No page | |'),
      expect: [
        'client/src/app/features/legal is named unlike its feature page (no page)'
      ]
    },
    {
      name: 'an area named unlike its feature page with a reason passes',
      text: areaRows(
        '| `client/src/app/features/legal` | [Legal documents](legal-docs.md) | The page names the documents |'
      ),
      expect: []
    },
    {
      name: 'a complete section table passes',
      text: sections([
        '| **Users** | [Users](users.md) |',
        '| **Error tracking** | [Error tracking](error-tracking.md) |'
      ]),
      expect: []
    },
    {
      name: 'a section table with an old menu label fails',
      text: sections([
        '| **Users** | [Users](users.md) |',
        '| **Error logs** | [Error tracking](error-tracking.md) |'
      ]),
      expect: ['table misses Error tracking', 'table lists Error logs']
    },
    {
      name: 'a feature page with an old section name fails',
      repo: staleDocRepo,
      text: sections([
        '| **Users** | [Users](users.md) |',
        '| **Error tracking** | [Error tracking](error-tracking.md) |'
      ]),
      expect: [
        'names the admin section "Error tracking"',
        'names the section "Error logs", which no admin menu label holds'
      ]
    },
    {
      name: 'a complete module tree passes',
      text: modules([
        'AuthModule.forRoot() (auth/)',
        'UsersModule',
        'UsersApiModule'
      ]),
      expect: []
    },
    {
      name: 'a module tree that misses or adds a module fails',
      text: modules(['AuthModule (auth/)', 'UsersModule', 'RolesModule']),
      expect: ['block misses UsersApiModule', 'block lists RolesModule']
    },
    {
      name: 'a complete audit action list passes',
      text: actions(['USER_LOGIN_SUCCESS, USER_LOGOUT', 'ROLE_CREATE']),
      expect: []
    },
    {
      name: 'an audit action list that misses or adds a value fails',
      text: actions(['USER_LOGIN_SUCCESS, ROLE_DELETE']),
      expect: [
        'block misses USER_LOGOUT',
        'block misses ROLE_CREATE',
        'block lists ROLE_DELETE'
      ]
    },
    { name: 'a complete tree passes', text: goodTree, expect: [] },
    {
      name: 'a stale entry fails',
      text: goodTree.replace('users/', 'roles/'),
      expect: [
        'server/src/modules/roles does not exist',
        'misses server/src/modules/users'
      ]
    },
    {
      name: 'a missing child fails',
      text: goodTree.replace('│   └── deploy*.yml\n', ''),
      expect: [
        'misses .github/workflows/deploy.yml',
        'misses .github/workflows/deploy-pool.yml'
      ]
    },
    {
      name: 'a tree that names each class passes, a class of a spec file excluded',
      text: classTree('CardComponent (<nxs-card>) extends CardBase.'),
      expect: []
    },
    {
      name: 'a class that the tree does not name fails',
      text: classTree('CardComponent shows a card.'),
      expect: [
        'tree does not name the class CardBase of client/src/app/shared/card/card-base.ts'
      ]
    },
    {
      name: 'a class name inside a longer word does not count',
      text: classTree('CardComponentHarness uses CardBase.'),
      expect: ['tree does not name the class CardComponent of']
    },
    {
      name: 'a classes directory that holds no class fails',
      text: classTree('CardComponent, CardBase', 'client/src/app/common'),
      expect: ['no file of client/src/app/common exports a class']
    },
    {
      name: 'a schema key absent from .env.example fails',
      text: table(['| `DB_HOST` | - |', '| `REDIS_URL`, `JWT_SECRET` | - |']),
      expect: ['server/.env.example misses JWT_SECRET']
    },
    {
      name: 'a label in parentheses is not a path',
      text: goodTree.replace(
        '│   ├── ci.yml',
        '│   ├── ci.yml\n│   ├── (generated)'
      ),
      expect: []
    },
    {
      name: 'a table that misses or adds a key fails',
      text: table(['| `DB_HOST` | - |', '| `OLD_KEY` | - |']),
      expect: [
        'table misses REDIS_URL',
        'table misses JWT_SECRET',
        'table lists OLD_KEY'
      ]
    },
    {
      name: 'a complete job table passes',
      text: jobs([
        '| **Repo - Checks** | lint |',
        '| **Client** | test |',
        '| **docker-images** | build |'
      ]),
      expect: []
    },
    {
      name: 'a job table that misses or adds a job fails',
      text: jobs(['| **Repo - Checks** | lint |', '| **Server** | test |']),
      expect: [
        'table misses Client',
        'table misses docker-images',
        'table lists Server'
      ]
    },
    {
      name: 'a complete job diagram passes',
      text: jobDiagram(['├── Client       (~1 min)', '└── docker-images']),
      expect: []
    },
    {
      name: 'a job diagram that misses a job fails',
      text: jobDiagram(['└── Client       (~1 min)']),
      expect: ['block misses docker-images']
    },
    {
      name: 'a complete list passes',
      text: list('Modules: **auth/**, `users/`.'),
      expect: []
    },
    {
      name: 'a list that misses or adds a module fails',
      text: list('Modules: **auth/**, **roles/**.'),
      expect: [
        'list misses server/src/modules/users',
        'names server/src/modules/roles'
      ]
    },
    {
      name: 'a marker with no block fails',
      text: '<!-- doc-inventory: tree root=. -->\ntext',
      expect: ['not followed by a fenced block']
    }
  ];
  let failed = false;

  for (const { name, text, expect, repo: caseRepo = repo } of cases) {
    const { errors } = checkDoc({ file: 'T.md', text, repo: caseRepo });
    const ok =
      expect.length === 0
        ? errors.length === 0
        : expect.every((part) => errors.some((e) => e.includes(part)));

    if (!ok) {
      failed = true;
      console.error(
        `ERROR: check-doc-inventory self-test "${name}": expected ${JSON.stringify(expect)}, got ${JSON.stringify(errors)}`
      );
    }
  }

  const missing = requiredErrors(new Map([['README.md', []]]));

  if (
    !missing.some((e) =>
      e.includes('README.md: the tree inventory marker is missing')
    )
  ) {
    failed = true;
    console.error(
      'ERROR: check-doc-inventory self-test: a deleted required marker was not reported.'
    );
  }

  if (
    !missing.some((e) =>
      e.includes(
        'docs/features/index.md: the doc of the table source=feature-areas inventory is missing'
      )
    )
  ) {
    failed = true;
    console.error(
      'ERROR: check-doc-inventory self-test: a deleted required doc was not reported.'
    );
  }

  const oneSource = requiredErrors(
    new Map([['docs/design/architecture.md', ['block source=ci-jobs']]])
  ).filter((e) => e.startsWith('docs/design/architecture.md:'));

  if (
    oneSource.length !== 1 ||
    !oneSource[0].includes('block source=server-modules inventory marker')
  ) {
    failed = true;
    console.error(
      `ERROR: check-doc-inventory self-test: a deleted marker of one source was not reported alone: ${JSON.stringify(oneSource)}`
    );
  }

  const globs = (...rows) =>
    [
      '<!-- doc-inventory: table source=lint-staged -->',
      '',
      '| Glob | Tool |',
      '|---|---|',
      ...rows,
      '',
      'Text.'
    ].join('\n');
  const full = [
    '| `a/*.ts` | ESLint (own config), then Prettier |',
    '| `**/*.md` | `scripts/a.mjs --fix` |'
  ];
  const globErrors = (text) => checkDoc({ file: 'a.md', text, repo }).errors;
  const globCases = [
    ['a full table of globs passes', globErrors(globs(...full)).length, 0],
    ['a missing glob fails', globErrors(globs(full[0])).length, 1],
    [
      'a glob that is gone fails',
      globErrors(globs(...full, '| `b` | ESLint |')).length,
      1
    ],
    [
      'a tool that a row does not name fails',
      globErrors(globs('| `a/*.ts` | ESLint |', full[1])).length,
      1
    ],
    [
      'a tool that the entry does not run fails',
      globErrors(
        globs('| `a/*.ts` | Stylelint, then ESLint, then Prettier |', full[1])
      ).length,
      1
    ],
    [
      'a script that the entry does not run fails',
      globErrors(
        globs(
          full[0],
          '| `**/*.md` | `scripts/a.mjs --fix`, then `scripts/b.mjs --fix` |'
        )
      ).length,
      1
    ],
    [
      '--fix writes the tools of a row with no note',
      fixDoc(globs(full[0], '| `**/*.md` | `scripts/b.mjs --fix` |'), repo),
      globs(...full)
    ],
    [
      '--fix leaves a wrong row with a note',
      fixDoc(globs('| `a/*.ts` | ESLint (own config) |', full[1]), repo),
      globs('| `a/*.ts` | ESLint (own config) |', full[1])
    ],
    ['--fix adds a missing row', fixDoc(globs(full[0]), repo), globs(...full)],
    [
      '--fix drops a row and keeps the text of the others',
      fixDoc(globs(...full, '| `b` | ESLint |'), repo),
      globs(...full)
    ],
    [
      '--fix leaves a table with no newRow',
      fixDoc(jobs(['| **Gone** | x |']), repo),
      jobs(['| **Gone** | x |'])
    ]
  ];

  for (const [name, got, want] of globCases)
    if (got !== want) {
      failed = true;
      console.error(
        `ERROR: check-doc-inventory self-test: ${name}: got ${JSON.stringify(got)}`
      );
    }

  if (failed) {
    console.error('check-doc-inventory: self-test FAILED.');
    process.exit(1);
  }

  console.log('check-doc-inventory: self-test OK.');
}

if (process.argv.includes('--self-test')) selfTest();
else run();
