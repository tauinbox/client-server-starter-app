/**
 * Refuses a new sentence of the public documentation that breaks a
 * mechanical rule of ASD-STE100 (Simplified Technical English). The public
 * docs, their sentences and the base are those of
 * `check-doc-preservation.mjs`, so the two checks read one text.
 *
 * Only a sentence that no public doc of the base holds is checked. A section
 * that moves verbatim passes, and so does prose that a lost fence of the base
 * (`fenceProblems`) had put in a code block: the text that the base holds is
 * not a debt of the change.
 *
 * The rules:
 *   - A sentence that starts with a verb of `PROCEDURAL_VERBS` has at most
 *     `MAX_PROCEDURAL_WORDS` words; any other sentence has at most
 *     `MAX_WORDS`. A code span is one word, and a link target is none.
 *   - No contraction (`don't`, `it's`, `we'll`).
 *   - No word of `UNAPPROVED`; each has an approved form.
 * The passive voice and the approved meaning of a word stay judgement
 * checks of the review.
 *
 * `--self-test` runs planted sentences and fails if a rule stays silent.
 * Exit code 1 if a new sentence breaks a rule.
 */

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  docsAt,
  docsOfTree,
  fenceProblems,
  normalize,
  proseUnits,
  resolveBase,
  wholeText
} from './check-doc-preservation.mjs';

const MAX_WORDS = 25;
const MAX_PROCEDURAL_WORDS = 20;

export const PROCEDURAL_VERBS = new Set([
  'add',
  'check',
  'configure',
  'copy',
  'delete',
  'deploy',
  'do',
  'export',
  'give',
  'keep',
  'make',
  'move',
  'open',
  'put',
  'read',
  'remove',
  'run',
  'set',
  'start',
  'stop',
  'use',
  'write'
]);

/** A word or phrase that STE does not approve, and the approved form. */
export const UNAPPROVED = new Map([
  ['utilize', 'use'],
  ['utilise', 'use'],
  ['leverage', 'use'],
  ['via', 'through'],
  ['e.g.', 'for example'],
  ['i.e.', 'that is'],
  ['etc.', 'the full list'],
  ['in order to', 'to'],
  ['prior to', 'before'],
  ['subsequent to', 'after']
]);

const CONTRACTION =
  /\b[a-z]+(?:n't|'re|'ve|'ll|'m|'d)\b|\b(?:it|that|there|what|here|let|who)'s\b/i;

/**
 * The sentence with each link target removed, each code span one token and
 * each typographic apostrophe a plain one.
 */
function plain(raw) {
  return raw
    .replaceAll(/\]\([^)]*\)/g, ']')
    .replaceAll(/`[^`]*`/g, ' CODE ')
    .replaceAll(/\*\*|__/g, '')
    .replaceAll('\u2019', "'");
}

export function words(raw) {
  return plain(raw)
    .split(/\s+/)
    .map((w) => w.replaceAll(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w !== '');
}

const phrase = (word) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${word.replaceAll('.', '\\.')}(?![\\p{L}\\p{N}])`,
    'iu'
  );

const UNAPPROVED_PATTERNS = [...UNAPPROVED].map(([word, approved]) => ({
  word,
  approved,
  pattern: phrase(word)
}));

/** The problems of one sentence, empty when it follows the rules. */
export function problems(raw) {
  const text = plain(raw);
  const list = words(raw);
  const out = [];
  const procedural = PROCEDURAL_VERBS.has(list[0]?.toLowerCase() ?? '');
  const max = procedural ? MAX_PROCEDURAL_WORDS : MAX_WORDS;

  if (list.length > max)
    out.push(
      `${list.length} words, more than ${max} for a ${procedural ? 'procedural' : 'descriptive'} sentence`
    );

  const contraction = text.match(CONTRACTION);

  if (contraction) out.push(`the contraction "${contraction[0]}"`);

  for (const { word, approved, pattern } of UNAPPROVED_PATTERNS)
    if (pattern.test(text)) out.push(`"${word}": write "${approved}"`);

  return out;
}

// A sentence ends at a stop and a space, also after a bold lead-in
// (`**Title.** Text`), but not after an abbreviation that the rules refuse.
const SENTENCE_END = /(?<=[.!?](?:\*\*|__)?)(?<!\b(?:e\.g|i\.e|etc)\.)\s+/i;

/** Every sentence of a doc, short ones included, with its normal form. */
export function styleSentences(text) {
  return proseUnits(text)
    .flatMap((unit) => unit.split(SENTENCE_END))
    .map((raw) => ({ raw: raw.trim(), norm: normalize(raw) }))
    .filter(({ norm }) => norm !== '');
}

// The rules read only this form, so two sentences with one form have the same problems.
const ruleForm = (raw) => plain(raw).replaceAll(/\s+/g, ' ').trim();

/**
 * The new sentences of `head` that break a rule. A sentence that changes only
 * the text of a code span has the rule form of a base sentence: it is not new.
 */
export function findProblems({ base, head }) {
  const known = new Set();
  const knownForms = new Set();
  // Only a base doc with a lost fence read prose as code.
  const whole = [...base.values()]
    .filter((text) => fenceProblems(text).length > 0)
    .map(wholeText);

  for (const text of base.values())
    for (const { raw, norm } of styleSentences(text)) {
      known.add(norm);
      knownForms.add(ruleForm(raw));
    }

  const found = [];

  for (const [file, text] of head)
    for (const { raw, norm } of styleSentences(text)) {
      if (
        known.has(norm) ||
        knownForms.has(ruleForm(raw)) ||
        whole.some((t) => t.includes(` ${norm} `))
      )
        continue;

      known.add(norm);

      for (const problem of problems(raw)) found.push({ file, raw, problem });
    }

  return found;
}

function selfTest() {
  let failed = false;
  const fail = (name) => {
    failed = true;
    console.error(`ERROR: check-doc-style self-test "${name}" failed`);
  };
  const filler = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
  const cases = [
    ['a descriptive sentence of 26 words fails', `The ${filler(25)}.`, true],
    ['a descriptive sentence of 25 words passes', `The ${filler(24)}.`, false],
    ['a procedural sentence of 21 words fails', `Run ${filler(20)}.`, true],
    ['a procedural sentence of 20 words passes', `Run ${filler(19)}.`, false],
    [
      'a link target counts as no word',
      `The [page](https://example.com/${filler(30).replaceAll(' ', '/')}) has the steps.`,
      false
    ],
    [
      'a code span counts as one word',
      `The server reads \`${filler(30)}\` at the start.`,
      false
    ],
    ['a contraction fails', "The check doesn't run on a fork.", true],
    ['a possessive passes', "The caller's record stays in the table.", false],
    ['an unapproved word fails', 'The server sends it via the queue.', true],
    [
      'the approved form passes',
      'The server sends it through the queue.',
      false
    ],
    [
      'a Latin abbreviation fails',
      'Set a value, e.g. the port of the server.',
      true
    ],
    [
      'a word that holds an unapproved word passes',
      'The viaduct holds the old cable.',
      false
    ],
    [
      'a contraction with a typographic apostrophe fails',
      'The check don\u2019t run.',
      true
    ],
    ['a contraction with would fails', "We'd run the check on a fork.", true]
  ];

  for (const [name, raw, bad] of cases)
    if (problems(raw).length > 0 !== bad) fail(name);

  const docCases = [
    ['a short sentence with a contraction fails', "Don't edit it.", 1],
    ['a short sentence with an unapproved word fails', 'Connect via SSH.', 1],
    [
      'an abbreviation after a short clause does not end the sentence',
      'Tools, e.g. ESLint and Prettier run on each commit.',
      1
    ],
    [
      'a long sentence with an abbreviation counts all its words',
      `The tools, e.g. the ${filler(26)}.`,
      2
    ]
  ];

  for (const [name, text, count] of docCases)
    if (
      findProblems({ base: new Map(), head: new Map([['c.md', text]]) })
        .length !== count
    )
      fail(name);

  const base = new Map([['a.md', 'The server sends it via the queue.\n']]);
  const head = new Map([
    [
      'a.md',
      'The server sends it via the queue.\n\nThe new text goes via the bus.\n'
    ]
  ]);
  const found = findProblems({ base, head });

  if (found.length !== 1 || !found[0].raw.includes('bus'))
    fail('only a sentence that the base does not hold is checked');

  const longSpan = (path, tail) =>
    new Map([['a.md', `The \`${path}\` ${filler(30)}${tail}.\n`]]);
  const spanOnly = findProblems({
    base: longSpan('src/a.ts', ''),
    head: longSpan('server/src/a.ts', '')
  });
  const spanAndProse = findProblems({
    base: longSpan('src/a.ts', ''),
    head: longSpan('server/src/a.ts', ' more')
  });

  if (spanOnly.length !== 0)
    fail('a long sentence that changes only a code span is not new');

  if (spanAndProse.length !== 1)
    fail('a long sentence that changes a code span and a word is new');

  const longProse = `The ${filler(30)}.`;
  const inFence = `\`\`\`\n${longProse}\n\`\`\`\n`;
  const fenced = new Map([['d.md', `# T\n\n    │\n\n${inFence}`]]);
  const cleanBase = new Map([['d.md', `# T\n\n${inFence}`]]);
  const unfenced = (extra) =>
    new Map([['d.md', `# T\n\n${longProse}\n\n${extra}\n`]]);
  const outOfFence = findProblems({ base: fenced, head: unfenced('') });
  const besideIt = findProblems({
    base: fenced,
    head: unfenced(`The new ${filler(30)} text.`)
  });
  const outOfCleanFence = findProblems({ base: cleanBase, head: unfenced('') });

  if (outOfFence.length !== 0)
    fail(
      'a sentence that leaves a code block of a base with a lost fence is not new'
    );

  if (besideIt.length !== 1 || !besideIt[0].raw.includes('new'))
    fail('a new long sentence beside a sentence that left a code block fails');

  if (outOfCleanFence.length !== 1)
    fail(
      'a sentence that leaves a code block of a base with whole fences is new'
    );

  const leadIn = `**Skips and CI runs.** The ${filler(22)}.`;

  if (
    findProblems({ base: new Map(), head: new Map([['b.md', leadIn]]) })
      .length > 0
  )
    fail('a bold lead-in is a sentence of its own');

  if (failed) process.exit(1);

  console.log('check-doc-style: self-test OK.');
}

function run(ref) {
  const commit = resolveBase(ref);
  const head = docsOfTree();
  const found = findProblems({ base: docsAt(commit), head });

  for (const { file, raw, problem } of found)
    console.error(`ERROR: ${file}: ${problem}: "${raw}"`);

  console.log(
    `check-doc-style: base ${commit.slice(0, 9)}, ${head.size} docs, ${found.length} problem(s).`
  );

  if (found.length > 0) process.exit(1);
}

const args = process.argv.slice(2);
const baseAt = args.indexOf('--base');
const isEntry =
  resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url);

if (isEntry && args.includes('--self-test')) selfTest();
else if (isEntry) run(baseAt === -1 ? 'origin/master' : args[baseAt + 1]);
