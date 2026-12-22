/**
 * Wraps the long lines of a commit body before commitlint reads the message,
 * so a long line does not refuse the commit after the whole pre-commit run.
 *
 * The header keeps its length, because a cut there changes its meaning and
 * commitlint must report it. A word longer than the limit (a URL) stays whole.
 *
 * Usage: node scripts/wrap-commit-body.mjs <message file> | --self-test
 */

import { readFileSync, writeFileSync } from 'node:fs';

/** `body-max-line-length` and `footer-max-line-length` of config-conventional. */
const MAX_LINE_LENGTH = 100;
const LEAD = /^(\s*)([-*]\s+|\d+\.\s+)?/;

function wrapLine(line) {
  // Git drops a comment line, but not a continuation that has lost its `#`.
  if (line.length <= MAX_LINE_LENGTH || line.startsWith('#')) return [line];

  const [lead] = LEAD.exec(line);
  const indent = ' '.repeat(lead.length);
  const lines = [];
  let current = lead;
  let hasWord = false;

  // No break before `#1234`: Git would drop that new line as a comment.
  const words = line
    .slice(lead.length)
    .split(/\s+(?!#|\s)/)
    .filter(Boolean);

  for (const word of words) {
    if (hasWord && current.length + 1 + word.length > MAX_LINE_LENGTH) {
      lines.push(current);
      current = indent + word;
    } else {
      current += hasWord ? ` ${word}` : word;
    }

    hasWord = true;
  }

  return [...lines, current];
}

export function wrapCommitBody(message) {
  const [header, ...body] = message.split('\n');

  return [header, ...body.flatMap(wrapLine)].join('\n');
}

function selfTest() {
  const words = (count) => Array(count).fill('word').join(' ');
  const url = `https://example.com/${'x'.repeat(120)}`;
  const cases = [
    [
      'a short body stays',
      'fix: a\n\nshort  body\n',
      'fix: a\n\nshort  body\n'
    ],
    ['a long header stays', `fix: ${words(30)}\n`, `fix: ${words(30)}\n`],
    [
      'a line of 100 characters stays',
      `fix: a\n\n${'x'.repeat(49)} ${'y'.repeat(50)}`,
      `fix: a\n\n${'x'.repeat(49)} ${'y'.repeat(50)}`
    ],
    [
      'a long line wraps at a word',
      `fix: a\n\n${words(25)}\n`,
      `fix: a\n\n${words(20)}\n${words(5)}\n`
    ],
    [
      'a list item keeps its indent',
      `fix: a\n\n- ${words(25)}`,
      `fix: a\n\n- ${words(19)}\n  ${words(6)}`
    ],
    [
      'a long word stays whole',
      `fix: a\n\nsee ${url} here`,
      `fix: a\n\nsee\n${url}\nhere`
    ],
    [
      'no line starts with an issue reference',
      `fix: a\n\n${words(20)} #1259 ${words(2)}`,
      `fix: a\n\n${words(19)}\nword #1259 ${words(2)}`
    ],
    [
      'a comment line stays',
      `fix: a\n\n# ${words(25)}`,
      `fix: a\n\n# ${words(25)}`
    ]
  ];
  const failed = cases.filter(
    ([, message, expected]) => wrapCommitBody(message) !== expected
  );

  for (const [name, message] of failed) {
    console.error(
      `self-test FAILED: ${name}\n${JSON.stringify(wrapCommitBody(message))}`
    );
  }

  if (failed.length > 0) process.exit(1);

  console.log(`wrap-commit-body: self-test OK, ${cases.length} cases`);
}

const [, , target] = process.argv;

if (target === '--self-test') {
  selfTest();
} else {
  const message = readFileSync(target, 'utf8');
  const wrapped = wrapCommitBody(message);

  if (wrapped !== message) writeFileSync(target, wrapped);
}
