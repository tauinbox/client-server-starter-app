/**
 * Keeps each reference to a numbered section or to a multi-region rule in the
 * docs a link that works on GitHub and on the docs site. The two sites build
 * heading slugs in different ways, so the links use explicit anchors:
 * - a numbered heading has the line `<a id="section-12-8"></a>` above it;
 * - a rule row of the architecture tables has `<a id="mr-20"></a>` in its ID cell;
 * - a reference in prose ("section 12.8", "§2.5", "MR-20") is a link to one of them.
 *
 * A reference names the doc of a code span or a doc name right before it
 * (`docs/design/project-spec.md` §8, architecture §2.5) or right after it
 * (section 12 of `architecture.md`); else it names its own doc. A reference
 * after "RFC <number>" is outside the docs and stays text. A code block or a
 * diagram cannot hold a link, so a block that names rule IDs has a legend line
 * after it ("Rules in the block above: MR-05, MR-16."), whose IDs are links.
 *
 * `--fix` writes the anchors, the legends and the links. `--self-test` runs
 * planted cases. Exit code 1 if a reference is not a link, a link names no
 * anchor, a block with rule IDs has no legend, or a doc repeats a section number.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RULE_DOC = 'docs/design/architecture.md';
// A section number: 12.8, 12.6a or 16.B.
const NUMBER = String.raw`\d+(?:\.\d+)*(?:[a-z]|\.[A-Z](?!\w))?`;
const HEADING = new RegExp(String.raw`^#{2,6} (${NUMBER})\.?\s`);
const ANCHOR_LINE = /^<a id="((?:section|mr)-[^"]+)"><\/a>$/;
const RULE_ROW = /^\| (?:<a id="[^"]*"><\/a>)?(MR-D?\d+) \| /;
const FENCE = /^\s*(`{3,}|~{3,})/;
const RULE_REF = /(?<![\w.-])MR-D?\d+(?![\w-])/g;
const SECTION_REF = new RegExp(
  String.raw`(?:§ ?|(?<![\w-])[Ss]ection\s+)(${NUMBER})(?![\w-])`,
  'g'
);
// The plural form names a second number with no link: write each number with "section".
const PLURAL_REF = /(?<![\w-])[Ss]ections\s+\d/g;
// A number that goes on after its link ("[section 16](#section-16).B").
const NUMBER_AFTER_LINK = /^\.[A-Z](?!\w)/;
const RFC_BEFORE = /\bRFC\s+\d+,?\s*$/;
const CODE_DOC_BEFORE = /`[^`\n]*?([\w-]+)\.md`[\s,]*$/;
const NAME_BEFORE = /(?<![\w/-])([\w-]+?)(?:\.md)?[\s,]*$/;
const DOC_AFTER =
  /^\s+of\s+(?:`?[\w./-]*?([\w-]+)\.md`?|the\s+(\w+)\s+design\b)/;
const LINK = /\[([^\]]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g;
const LEGEND = 'Rules in the block above:';

const sectionId = (number) =>
  `section-${number.toLowerCase().replaceAll('.', '-')}`;

const ruleId = (rule) => rule.toLowerCase();

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Each line with a flag that is true inside a fenced block. */
function fencedLines(lines) {
  let fence = null;

  return lines.map((line) => {
    const open = FENCE.exec(line);

    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length)
        fence = null;

      return true;
    }

    if (open) {
      [, fence] = open;

      return true;
    }

    return false;
  });
}

/**
 * The text with a legend line after each fenced block that names rule IDs.
 * `errors` lists each legend that was missing or named other IDs.
 */
function legendDoc({ path, text }) {
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  const out = [];
  const errors = [];
  let ids = [];

  for (let i = 0; i < lines.length; i += 1) {
    out.push(lines[i]);

    if (!fenced[i]) continue;

    for (const [id] of lines[i].matchAll(RULE_REF))
      if (!ids.includes(id)) ids.push(id);

    if (fenced[i + 1]) continue;

    const block = ids;

    ids = [];

    if (block.length === 0) continue;

    const legend = lines[i + 1] === '' && lines[i + 2]?.startsWith(LEGEND);
    const named = legend
      ? [...lines[i + 2].matchAll(RULE_REF)].map(([id]) => id)
      : [];

    if (named.join() === block.join()) continue;

    const want = `${LEGEND} ${block.join(', ')}.`;

    errors.push(`${path}:${i + 1}: the block above has no legend "${want}"`);
    out.push('', want);

    if (legend) i += 2;
    else if (lines[i + 1] !== '') out.push('');
  }

  return { text: out.join('\n'), errors };
}

/**
 * The anchors of one doc, and its text with each heading and rule anchor in
 * place. `errors` lists each anchor that was missing or wrong.
 */
function anchorDoc({ path, text }) {
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  const out = [];
  const errors = [];
  const sections = new Set();
  const rules = new Set();

  lines.forEach((line, i) => {
    if (fenced[i]) {
      out.push(line);

      return;
    }

    if (ANCHOR_LINE.test(line)) {
      const next = lines[i + 2] ?? '';
      const heading = HEADING.exec(next);

      if (
        lines[i + 1] !== '' ||
        !heading ||
        `<a id="${sectionId(heading[1])}"></a>` !== line
      )
        errors.push(
          `${path}:${i + 1}: the anchor ${line} is not right above its heading`
        );
      else out.push(line);

      return;
    }

    const heading = HEADING.exec(line);

    if (heading) {
      const id = sectionId(heading[1]);

      if (sections.has(id))
        errors.push(`${path}:${i + 1}: a second section ${heading[1]}`);

      sections.add(id);
      const anchor = `<a id="${id}"></a>`;

      if (lines[i - 2] !== anchor || lines[i - 1] !== '') {
        errors.push(
          `${path}:${i + 1}: section ${heading[1]} has no anchor line above it`
        );

        if (out.length > 0 && out.at(-1) !== '') out.push('');

        out.push(anchor, '');
      }
    }

    const row = path === RULE_DOC ? RULE_ROW.exec(line) : null;

    if (row) {
      const id = ruleId(row[1]);
      const want = `| <a id="${id}"></a>${row[1]} | `;

      if (rules.has(id))
        errors.push(`${path}:${i + 1}: a second row ${row[1]}`);

      rules.add(id);

      if (!line.startsWith(want)) {
        errors.push(`${path}:${i + 1}: the row ${row[1]} has no anchor`);
        out.push(want + line.slice(row[0].length));

        return;
      }
    }

    out.push(line);
  });

  return { text: out.join('\n'), sections, rules, errors };
}

/** The text with every char of a fenced block, a code span and an HTML tag blanked. */
function blankCode(text) {
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  const blank = (s) => s.replaceAll(/[^\n]/g, ' ');

  return lines
    .map((line, i) => (fenced[i] ? blank(line) : line))
    .join('\n')
    .replaceAll(/(`+)[^`]*?\1/g, blank)
    .replaceAll(/<\/?[a-z][^>\n]*>/gi, blank);
}

function relativeLink({ from, to, id }) {
  if (from === to) return `#${id}`;

  const rel = posix.relative(posix.dirname(from), to);

  return `${rel.startsWith('.') ? rel : `./${rel}`}#${id}`;
}

/** The doc that a section reference names, or null when it is outside the docs. */
function sectionTarget({ path, text, at, end, docs }) {
  const before = text.slice(Math.max(0, at - 160), at);

  if (RFC_BEFORE.test(before)) return null;

  const byName = (name) => {
    const found = [...docs]
      .filter(
        ([doc, { sections }]) =>
          sections.size > 0 &&
          posix.basename(doc, '.md').toLowerCase() === name.toLowerCase()
      )
      .map(([doc]) => doc);

    return found.length > 1 ? `the docs ${found.join(', ')}` : found[0];
  };
  const code = CODE_DOC_BEFORE.exec(before);
  const after = DOC_AFTER.exec(text.slice(end, end + 120));
  const name = NAME_BEFORE.exec(before);

  const named =
    after?.[2] &&
    (byName(`${after[2]}-design`) ? `${after[2]}-design` : after[2]);

  for (const candidate of [code?.[1], after?.[1], named])
    if (candidate) return byName(candidate) ?? `unknown doc ${candidate}.md`;

  return (name && byName(name[1])) || path;
}

/** The target of a reference: its doc and anchor, or an error. */
function resolveRef({ path, text, match, docs }) {
  const [ref, number] = match;

  if (!number) {
    const id = ruleId(ref);

    return docs.get(RULE_DOC)?.rules.has(id)
      ? { doc: RULE_DOC, id }
      : { error: `${ref} is not a row of ${RULE_DOC}` };
  }

  const doc = sectionTarget({
    path,
    text,
    at: match.index,
    end: match.index + ref.length,
    docs
  });

  if (doc === null) return { skip: true };

  if (!docs.has(doc)) return { error: `"${ref}" names ${doc}` };

  const id = sectionId(number);

  return docs.get(doc).sections.has(id)
    ? { doc, id }
    : { error: `"${ref}" names no section of ${doc}` };
}

/** The text with each reference a link; `errors` lists each one that was not. */
function linkDoc({ path, text, docs }) {
  const errors = [];
  const edits = [];
  let scan = blankCode(text);

  if (path === RULE_DOC)
    scan = scan.replaceAll(/^\| +MR-D?\d+ \|/gm, (cell) =>
      cell.replaceAll(/\S/g, ' ')
    );

  for (const link of scan.matchAll(LINK)) {
    const [whole, , href, title] = link;
    const label = text.slice(link.index + 1, link.index + 1 + link[1].length);
    const at = lineOf(text, link.index);
    const blanked = whole.replaceAll(/[^\n]/g, ' ');

    scan =
      scan.slice(0, link.index) +
      blanked +
      scan.slice(link.index + whole.length);

    if (/^[a-z]+:/i.test(href)) continue;

    const [file, fragment] = href.split('#');
    const doc =
      file === ''
        ? path
        : posix.normalize(posix.join(posix.dirname(path), file));
    const refs = [...label.matchAll(SECTION_REF), ...label.matchAll(RULE_REF)];
    const ours = fragment && /^(?:section|mr)-/.test(fragment);

    if (refs.length === 0 && !ours) continue;

    if (ours && NUMBER_AFTER_LINK.test(text.slice(link.index + whole.length)))
      errors.push(
        `${path}:${at}: the section number goes on after the link "${label}"; put all of it in the link`
      );

    if (!docs.has(doc)) {
      if (ours)
        errors.push(`${path}:${at}: ${href} names a file outside the docs`);

      continue;
    }

    const [ref] = refs.toSorted((a, b) => b.index - a.index);
    const want = ref ? (ref[1] ? sectionId(ref[1]) : ruleId(ref[0])) : fragment;
    const target = ref && !ref[1] ? RULE_DOC : doc;
    const known =
      docs.get(target).sections.has(want) || docs.get(target).rules.has(want);

    if (!known)
      errors.push(
        `${path}:${at}: ${href} names no anchor ${want} of ${target}`
      );
    else if (fragment !== want || target !== doc) {
      errors.push(
        `${path}:${at}: the link "${label}" goes to ${href}, not to its anchor`
      );
      const fixed = relativeLink({ from: path, to: target, id: want });

      edits.push({
        at: link.index,
        end: link.index + whole.length,
        with: `[${label}](${fixed}${title})`
      });
    }
  }

  for (const plural of scan.matchAll(PLURAL_REF))
    errors.push(
      `${path}:${lineOf(text, plural.index)}: "${plural[0]}" names numbers with no link; write "section N and section M"`
    );

  const matches = [...scan.matchAll(SECTION_REF), ...scan.matchAll(RULE_REF)];

  for (const match of matches) {
    const target = resolveRef({ path, text, match, docs });
    const at = lineOf(text, match.index);

    if (target.skip) continue;

    if (target.error) {
      errors.push(`${path}:${at}: ${target.error}`);

      continue;
    }

    errors.push(
      `${path}:${at}: "${match[0].replaceAll('\n', ' ')}" is not a link`
    );
    const href = relativeLink({ from: path, to: target.doc, id: target.id });

    edits.push({
      at: match.index,
      end: match.index + match[0].length,
      with: `[${match[0]}](${href})`
    });
  }

  edits.sort((a, b) => b.at - a.at);
  let out = text;

  for (const edit of edits)
    out = out.slice(0, edit.at) + edit.with + out.slice(edit.end);

  return { text: out, errors };
}

/** The errors of a set of docs, and the docs as `--fix` writes them. */
export function checkDocs(files) {
  const docs = new Map();
  const errors = [];

  for (const [path, text] of files) {
    const legend = legendDoc({ path, text });
    const anchored = anchorDoc({ path, text: legend.text });

    docs.set(path, anchored);
    errors.push(...legend.errors, ...anchored.errors);
  }

  const fixed = new Map();

  for (const [path, { text }] of docs) {
    const linked = linkDoc({ path, text, docs });

    fixed.set(path, linked.text);
    errors.push(...linked.errors);
  }

  return { errors, fixed };
}

function run() {
  const paths = execFileSync('git', ['-C', ROOT, 'ls-files', 'docs/*.md'], {
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const files = new Map(
    paths.map((path) => [
      path,
      readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n')
    ])
  );
  const { errors, fixed } = checkDocs(files);

  if (process.argv.includes('--fix')) {
    for (const [path, text] of fixed)
      if (text !== files.get(path)) writeFileSync(join(ROOT, path), text);

    const left = checkDocs(fixed).errors;

    for (const error of left) console.error(error);

    console.log(
      `check-doc-links: fixed ${errors.length - left.length}, ${left.length} left.`
    );

    if (left.length > 0) process.exit(1);

    return;
  }

  for (const error of errors) console.error(error);

  if (errors.length > 0)
    console.error(
      'check-doc-links: run `node ../scripts/check-doc-links.mjs --fix` from server/, then read the diff.'
    );

  console.log(
    `check-doc-links: ${files.size} docs, ${errors.length} problem(s).`
  );

  if (errors.length > 0) process.exit(1);
}

function selfTest() {
  const rules = `## 1. Rules\n\n| ID | Rule |\n|----|------|\n| MR-01 | One rule. |\n`;
  const anchored = `<a id="section-1"></a>\n\n## 1. Rules\n\n| ID | Rule |\n|----|------|\n| <a id="mr-01"></a>MR-01 | One rule. |\n`;
  const doc = (body) =>
    new Map([
      [RULE_DOC, anchored],
      ['docs/b.md', `<a id="section-2"></a>\n\n## 2. B\n\n${body}\n`]
    ]);
  const cases = [
    [
      'a heading with no anchor fails',
      new Map([[RULE_DOC, anchored.replace('<a id="section-1"></a>\n\n', '')]]),
      1
    ],
    [
      'a rule row with no anchor fails',
      new Map([
        [RULE_DOC, rules.replace('## 1', '<a id="section-1"></a>\n\n## 1')]
      ]),
      1
    ],
    ['a repeated section number fails', doc('## 2. Again'), 2],
    ['a plain rule reference fails', doc('See MR-01.'), 1],
    ['a plain section reference fails', doc('See section 2.'), 1],
    ['a reference to a missing section fails', doc('See §7.'), 1],
    ['a reference to a missing rule fails', doc('See MR-09.'), 1],
    [
      'a link with a dead anchor fails',
      doc('See [MR-01](./design/architecture.md#mr-02).'),
      1
    ],
    [
      'a link with no anchor fails',
      doc('See [section 1](./design/architecture.md).'),
      1
    ],
    [
      'a linked rule passes',
      doc('See [MR-01](./design/architecture.md#mr-01).'),
      0
    ],
    [
      'a linked section of another doc passes',
      doc(
        'See `docs/design/architecture.md` [§1](./design/architecture.md#section-1).'
      ),
      0
    ],
    [
      'a reference in code with a legend passes',
      doc(
        'Run `MR-01` and:\n\n```\nsection 9 MR-01\n```\n\nRules in the block above: [MR-01](./design/architecture.md#mr-01).'
      ),
      0
    ],
    [
      'a block with a rule ID and no legend fails',
      doc('Run:\n\n```\nMR-01\n```\n\nNext.'),
      2
    ],
    [
      'a legend that names other IDs fails',
      doc(
        '```\nMR-01\n```\n\nRules in the block above: [MR-01](./design/architecture.md#mr-01), MR-02.'
      ),
      2
    ],
    ['an RFC section passes', doc('RFC 6238 section 5.2 holds.'), 0],
    ['a lettered heading with no anchor fails', doc('### 2.A Sub'), 1],
    [
      'a repeated lettered number fails',
      doc(
        '<a id="section-2-a"></a>\n\n### 2.A Sub\n\n<a id="section-2-a"></a>\n\n### 2.A Again'
      ),
      1
    ],
    ['a plural reference fails', doc('See sections 2 and 3.'), 1],
    [
      'a number that goes on after its link fails',
      doc('See [section 2](#section-2).B now.'),
      1
    ]
  ];
  const failed = cases.filter(
    ([, files, want]) => checkDocs(files).errors.length !== want
  );
  const fixCases = [
    [
      '--fix links a code-named doc',
      doc('The `docs/design/architecture.md` §1 rule.'),
      'The `docs/design/architecture.md` [§1](./design/architecture.md#section-1) rule.'
    ],
    [
      '--fix links a doc named after',
      doc('See section 1 of `architecture.md`.'),
      'See [section 1](./design/architecture.md#section-1) of `architecture.md`.'
    ],
    [
      '--fix links its own doc',
      doc('See section 2.'),
      'See [section 2](#section-2).'
    ],
    [
      '--fix links a doc that a phrase names',
      doc('As in section 1\nof the architecture design.'),
      'As in [section 1](./design/architecture.md#section-1)\nof the architecture design.'
    ],
    [
      '--fix links a rule',
      doc('See MR-01.'),
      'See [MR-01](./design/architecture.md#mr-01).'
    ],
    [
      '--fix links a lettered section',
      doc('<a id="section-2-a"></a>\n\n### 2.A Sub\n\nSee section 2.A.'),
      'See [section 2.A](#section-2-a).'
    ],
    [
      '--fix writes the legend of a block',
      doc('```mermaid\na -->|"MR-01"| b\n```\nNext.'),
      '```\n\nRules in the block above: [MR-01](./design/architecture.md#mr-01).\n\nNext.'
    ]
  ];

  for (const [name, files, want] of fixCases) {
    const { fixed } = checkDocs(files);

    if (
      !fixed.get('docs/b.md').includes(want) ||
      checkDocs(fixed).errors.length > 0
    )
      failed.push([name]);
  }

  const repaired = checkDocs(new Map([[RULE_DOC, rules]])).fixed;

  if (
    repaired.get(RULE_DOC) !== anchored ||
    checkDocs(repaired).errors.length > 0
  )
    failed.push(['--fix writes the heading and the row anchors']);

  for (const [name] of failed)
    console.error(`check-doc-links self-test FAILED: ${name}`);

  if (failed.length > 0) process.exit(1);

  console.log(
    `check-doc-links: self-test OK - ${cases.length + fixCases.length + 1} cases.`
  );
}

const isMain =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isMain && process.argv.includes('--self-test')) selfTest();
else if (isMain) run();
