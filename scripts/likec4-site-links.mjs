/**
 * Adds a link back to the documentation site and a page title to the index.html of the
 * LikeC4 site. LikeC4 has no option for a header link. The Pages workflow serves the
 * LikeC4 site at architecture/ of the documentation site, so the link is "../".
 * Usage: node scripts/likec4-site-links.mjs <path of index.html>
 */
import fs from 'node:fs';

const TITLE = 'Architecture | Fullstack Starter App';
const MARK = 'data-docs-link';
const LINK = `<a ${MARK} href="../" style="position:fixed;right:16px;bottom:32px;z-index:1000;padding:6px 12px;border-radius:6px;background:#3e63dd;color:#fff;font:500 13px/1.4 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 8px rgb(0 0 0 / 30%)">&larr; Documentation</a>`;

function addLinks(html) {
  if (html.includes(MARK)) return html;

  if (!/<title>[^<]*<\/title>/.test(html) || !html.includes('</body>'))
    throw new Error(
      'index.html has no <title> or no </body>: the LikeC4 output changed.'
    );

  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${TITLE}</title>`)
    .replace('</body>', `  ${LINK}\n  </body>`);
}

function selfTest() {
  const page =
    '<html><head><title>LikeC4</title></head><body><div id="r"></div></body></html>';
  const once = addLinks(page);
  const throws = (html) => {
    try {
      addLinks(html);

      return false;
    } catch {
      return true;
    }
  };

  const cases = [
    ['the title is replaced', once.includes(`<title>${TITLE}</title>`)],
    [
      'the link is in the body',
      /<a data-docs-link href="\.\.\/"[^>]*>[^<]*<\/a>\s*<\/body>/.test(once)
    ],
    ['a second run changes nothing', addLinks(once) === once],
    ['a page with no title fails', throws('<html><body></body></html>')],
    ['a page with no body end fails', throws('<html><title>x</title>')]
  ];
  const bad = cases.filter(([, ok]) => !ok);

  for (const [name] of bad)
    process.stderr.write(`likec4-site-links self-test FAILED: ${name}\n`);

  if (bad.length) process.exit(1);

  process.stdout.write(
    `likec4-site-links: self-test OK, ${cases.length} cases.\n`
  );
}

const [file] = process.argv.slice(2);

if (file === '--self-test') {
  selfTest();
  process.exit(0);
}

if (!file) {
  process.stderr.write(
    'Usage: node scripts/likec4-site-links.mjs <path of index.html>\n'
  );
  process.exit(1);
}

fs.writeFileSync(file, addLinks(fs.readFileSync(file, 'utf8')));
