/**
 * Finds a divider line of a documentation page that separates no text.
 * VitePress draws a line above each second-level heading. When such a heading
 * comes right after another heading, the line has no text above it, and after
 * a horizontal rule the page shows two lines. A rule at the end of a page has no
 * text below it. The check reads the rendered page, so an anchor or a comment
 * between the two elements does not hide the defect.
 * The transformHtml hook of the VitePress config runs it on each page.
 * Usage: node scripts/check-page-dividers.mjs --self-test
 */
import path from 'node:path';

const COMMENT = /<!--[\s\S]*?-->/g;
const EMPTY_PARAGRAPH = /<p>(?:\s|<a id="[^"]*">\s*<\/a>)*<\/p>/g;
const STRAY =
  /(<\/h[1-6]>|<hr\b[^>]*>)\s*(?:<h2\b[^>]*>([\s\S]*?)<\/h2>|<hr\b)/g;
const LAST_RULE = /<hr\b[^>]*>\s*(?:<\/div>|$)/;
const HEADER_ANCHOR = /<a class="header-anchor"[\s\S]*?<\/a>/g;

/** One text for each line that separates no text. */
export function dividerDefects(html) {
  const page = html.replaceAll(COMMENT, '').replaceAll(EMPTY_PARAGRAPH, '');

  const defects = [...page.matchAll(STRAY)].map(([, before, heading]) => {
    const line =
      heading === undefined
        ? 'a horizontal rule'
        : `the heading "${heading
            .replaceAll(HEADER_ANCHOR, '')
            .replaceAll(/<[^>]*>/g, '')
            .trim()}"`;
    const above = before.startsWith('<hr') ? 'horizontal rule' : 'heading';

    return `${line} comes right after a ${above}`;
  });

  if (LAST_RULE.test(page)) defects.push('a horizontal rule ends the page');

  return defects;
}

function selfTest() {
  const h1 = '<h1 id="t">T <a class="header-anchor" href="#t">\u200b</a></h1>';
  const h2 = '<h2 id="s">S <a class="header-anchor" href="#s">\u200b</a></h2>';
  const h3 = '<h3 id="u">U</h3>';
  const afterHeading = 'the heading "S" comes right after a heading';
  const cases = [
    ['a section right after the title fails', `${h1}${h2}`, [afterHeading]],
    [
      'an anchor between the title and the section does not hide it',
      `${h1}\n<p><a id="section-1"></a></p>\n${h2}`,
      [afterHeading]
    ],
    [
      'a comment between the title and the section does not hide it',
      `${h1}<!-- note -->${h2}`,
      [afterHeading]
    ],
    ['a section with no text fails', `${h2}${h2}`, [afterHeading]],
    [
      'a rule above a section fails',
      `<p>x</p><hr><p><a id="section-2"></a></p>${h2}`,
      ['the heading "S" comes right after a horizontal rule']
    ],
    [
      'a rule right after a heading fails',
      `${h1}<hr><p>x</p>`,
      ['a horizontal rule comes right after a heading']
    ],
    [
      'a rule at the end of a page fails',
      `${h1}<p>x</p><hr></div></div></main>`,
      ['a horizontal rule ends the page']
    ],
    ['a title with text before the section passes', `${h1}<p>x</p>${h2}`, []],
    ['a list before the section passes', `${h1}<ul><li>x</li></ul>${h2}`, []],
    ['a subsection has no line and passes', `${h1}<p>x</p>${h2}${h3}`, []],
    ['a rule between two paragraphs passes', '<p>x</p><hr><p>y</p>', []]
  ];
  const bad = cases.filter(
    ([, html, expected]) =>
      JSON.stringify(dividerDefects(html)) !== JSON.stringify(expected)
  );

  for (const [name] of bad)
    process.stderr.write(`check-page-dividers self-test FAILED: ${name}\n`);

  if (bad.length) process.exit(1);

  process.stdout.write(
    `check-page-dividers: self-test OK, ${cases.length} cases.\n`
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  if (process.argv[2] !== '--self-test') {
    process.stderr.write(
      'Usage: node scripts/check-page-dividers.mjs --self-test\n'
    );
    process.exit(1);
  }

  selfTest();
}
