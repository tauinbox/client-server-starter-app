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

export function addLinks(html) {
  if (html.includes(MARK)) return html;

  if (!/<title>[^<]*<\/title>/.test(html) || !html.includes('</body>'))
    throw new Error(
      'index.html has no <title> or no </body>: the LikeC4 output changed.'
    );

  return html
    .replace(/<title>[^<]*<\/title>/, `<title>${TITLE}</title>`)
    .replace('</body>', `  ${LINK}\n  </body>`);
}

const [file] = process.argv.slice(2);

if (!file) {
  process.stderr.write(
    'Usage: node scripts/likec4-site-links.mjs <path of index.html>\n'
  );
  process.exit(1);
}

fs.writeFileSync(file, addLinks(fs.readFileSync(file, 'utf8')));
