/**
 * Finds root-relative links that do not start with the base of the documentation site.
 * VitePress adds the base to a link of the theme and of a page, but not to a link
 * with a target attribute: on GitHub Pages such a link points outside the site.
 * The transformHtml hook of the VitePress config runs it on each page. CI builds
 * the site under a base (DOCS_BASE_CHECK), so a defect fails the build.
 * Usage: node scripts/check-site-base.mjs --self-test
 */
import path from 'node:path';

const ATTRIBUTE = /\b(?:href|src)="(\/(?!\/)[^"]*)"/g;

export function baseDefects(html, base) {
  if (base === '/') return [];

  return [...html.matchAll(ATTRIBUTE)]
    .map(([, url]) => url)
    .filter((url) => !url.startsWith(base));
}

function selfTest() {
  const base = '/site/';
  const cases = [
    [
      'a link without the base fails',
      baseDefects('<a href="/architecture/" target="_self">', base),
      ['/architecture/']
    ],
    [
      'a script without the base fails',
      baseDefects('<script src="/assets/app.js">', base),
      ['/assets/app.js']
    ],
    [
      'a link with the base passes',
      baseDefects('<a href="/site/architecture/">', base),
      []
    ],
    [
      'a relative link passes',
      baseDefects('<a href="architecture/">', base),
      []
    ],
    [
      'an external link passes',
      baseDefects('<a href="https://example.com/x"><a href="//cdn/x">', base),
      []
    ],
    [
      'the root base passes each link',
      baseDefects('<a href="/architecture/">', '/'),
      []
    ]
  ];
  const bad = cases.filter(
    ([, actual, expected]) =>
      JSON.stringify(actual) !== JSON.stringify(expected)
  );

  for (const [name] of bad)
    process.stderr.write(`check-site-base self-test FAILED: ${name}\n`);

  if (bad.length) process.exit(1);

  process.stdout.write(
    `check-site-base: self-test OK, ${cases.length} cases.\n`
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
) {
  if (process.argv[2] !== '--self-test') {
    process.stderr.write(
      'Usage: node scripts/check-site-base.mjs --self-test\n'
    );
    process.exit(1);
  }

  selfTest();
}
