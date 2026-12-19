/**
 * Refuses a hand-written count that drifts: a count of jobs (the jobs of
 * `ci.yml`, the scheduled jobs of the server), a count of the Grafana alert
 * rules, or a count of tests, specs or suites of a test run. The next change that adds a job or a test makes such
 * a count wrong, and no search for a changed name finds it. Link to the
 * source, or name the items, in place of the count. The test output gives
 * the count of each suite.
 *
 * The public docs and their prose are those of `check-doc-preservation.mjs`.
 * A code span is not read.
 *
 * `--self-test` runs the check on planted text and fails if it stays silent.
 * Exit code 1 if a public doc holds a count.
 */

import { docsOfTree, proseUnits } from './check-doc-preservation.mjs';

const NUMBER_WORD = String.raw`\d[\d,]*|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty`;

const COUNT = new RegExp(
  [
    String.raw`\b(?:${NUMBER_WORD})\s+(?:[\w-]+\s+)?jobs\b`,
    String.raw`\b(?:there\s+are|holds?|has|have)\s+(?:${NUMBER_WORD})\s+(?:alert\s+)?rules\b`,
    String.raw`\b(?:${NUMBER_WORD})\s+alert\s+rules\b`,
    String.raw`\b\d[\d,]*\s+(?:[\w-]+\s+)?(?:tests|specs|suites|test files|spec files)(?:\s+pass(?:ed|es)?)?\b`,
    String.raw`\b\d[\d,]*\s+(?:tests?\s+)?pass(?:ed|es)?\b`
  ].join('|'),
  'gi'
);

export function countsOf(text) {
  return proseUnits(text).flatMap((unit) =>
    [...unit.replaceAll(/`[^`]*`/g, '``').matchAll(COUNT)].map(
      ([match]) => match
    )
  );
}

function run() {
  const docs = docsOfTree();
  const found = [...docs].flatMap(([file, text]) =>
    countsOf(text).map((count) => `${file}: "${count}"`)
  );

  for (const line of found) console.error(line);

  if (found.length > 0)
    console.error(
      'check-doc-counts: a public doc holds a hand-written count of jobs, alert rules or tests. Link to the source or name the items.'
    );

  console.log(
    `check-doc-counts: ${docs.size} public docs, ${found.length} count(s).`
  );

  if (found.length > 0) process.exit(1);
}

function selfTest() {
  const cases = [
    ['a job count fails', 'The workflow has 6 jobs.', 1],
    ['a job count in words fails', 'The two check jobs use 10.', 1],
    ['a count of scheduled jobs fails', 'Each method runs (7 jobs).', 1],
    ['a test count fails', '**3165 unit tests in 196 suites** run.', 2],
    ['a spec count fails', 'It is shared with the 20 mock-server specs.', 1],
    ['a pass count fails', 'Thus 562 tests passed.', 1],
    ['a count in a table cell fails', '| CI | 8 jobs |', 1],
    [
      'a rule count in words fails',
      'There are fifteen rules, and each one has cases.',
      1
    ],
    ['an alert rule count fails', 'The file holds 16 alert rules.', 1],
    ['a job count above twelve fails', 'It runs thirteen jobs.', 1],
    ['a named pair of rules passes', 'The first two rules watch the gauge.', 0],
    ['a named pair passes', 'The two suites share one Mailpit.', 0],
    ['a job without a count passes', 'Each job sets a timeout.', 0],
    ['a time passes', 'The test takes 8 s to 11 s.', 0],
    ['a code span is not read', 'Run `--repeat-each=10 tests` once.', 0],
    ['a code block is not read', '```\n6 jobs\n```', 0]
  ];
  const failed = cases.filter(
    ([, text, want]) => countsOf(text).length !== want
  );

  for (const [name, text] of failed)
    console.error(
      `check-doc-counts self-test FAILED: ${name}: ${JSON.stringify(countsOf(text))}`
    );

  if (failed.length > 0) process.exit(1);

  console.log(`check-doc-counts: self-test OK - ${cases.length} cases.`);
}

if (process.argv.includes('--self-test')) selfTest();
else run();
