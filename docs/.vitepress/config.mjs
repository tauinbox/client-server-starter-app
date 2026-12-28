import { fileURLToPath } from 'node:url';
import { baseDefects } from '../../scripts/check-site-base.mjs';
import { dividerDefects } from '../../scripts/check-page-dividers.mjs';
import { TREE_BRANCH } from '../../scripts/check-doc-diagrams.mjs';

// VitePress is installed in server/, and nothing resolves a package from docs/:
// the config imports each package by its path in server/node_modules.
const serverModules = new URL('../../server/node_modules/', import.meta.url);
const vue = fileURLToPath(new URL('vue', serverModules));
const { withMermaid } = await import(
  new URL('vitepress-plugin-mermaid/dist/vitepress-plugin-mermaid.es.mjs', serverModules).href
);
// A diagram with no renderer stays a code block. Mermaid also runs on each element
// of the class mermaid at page load and shows a syntax error there until the plugin draws.
const mermaidDefect = /\blanguage-mermaid\b|class="(?:[^"]*\s)?mermaid(?:\s[^"]*)?"/;
const repository = 'https://github.com/tauinbox/client-server-starter-app';

// The LikeC4 site is a separate build that the Pages workflow copies into
// architecture/, so its links leave the VitePress router (target _self).
const architecture = { text: 'Architecture views', link: '/architecture/', target: '_self' };

export default withMermaid({
  title: 'Fullstack Starter App',
  description: 'Documentation of the Fullstack Starter App: an Angular and NestJS SaaS platform.',
  lang: 'en-US',
  // CI builds under a base, as GitHub Pages does, so that transformHtml sees each link
  // that leaves the base. A value in the environment is not a path: Git Bash keeps it.
  base: process.env.DOCS_BASE_CHECK ? '/docs-base-check/' : '/',
  lastUpdated: true,
  ignoreDeadLinks: [/^https?:\/\/localhost[:/]/],
  // SVG text labels: the page style of p makes an HTML label taller than its box.
  // A word wider than wrappingWidth (default 200 px) breaks inside the word.
  mermaid: { htmlLabels: false, flowchart: { wrappingWidth: 260 } },
  mermaidPlugin: { class: 'vp-mermaid' },
  transformHtml(html, id, { siteConfig }) {
    if (mermaidDefect.test(html))
      throw new Error(`${id}: a Mermaid diagram is a code block or has the class "mermaid".`);
    const outside = baseDefects(html, siteConfig.site.base);
    if (outside.length)
      throw new Error(`${id}: a link leaves the site base: ${outside.join(', ')}. Use a relative link.`);
    const dividers = dividerDefects(html);
    if (dividers.length)
      throw new Error(`${id}: a divider line that separates no text: ${dividers.join('; ')}. Write an introduction or remove the rule.`);
  },
  vite: { resolve: { alias: [{ find: /^vue(?=$|\/)/, replacement: vue }] } },
  // Inline code such as `${{ secrets.* }}` must not compile as a Vue interpolation.
  markdown: {
    config: (md) => {
      const codeInline = md.renderer.rules.code_inline;
      md.renderer.rules.code_inline = (...args) => codeInline(...args).replace('<code', '<code v-pre');
      // The page line height leaves a gap between the vertical bars of a text tree.
      const fence = md.renderer.rules.fence;
      md.renderer.rules.fence = (tokens, idx, ...rest) => {
        const html = fence(tokens, idx, ...rest);
        return TREE_BRANCH.test(tokens[idx].content) ? html.replace('<div class="language-', '<div class="tree-block language-') : html;
      };
    }
  },
  head: [['style', {}, '.vp-doc div.tree-block code { line-height: normal; }']],
  themeConfig: {
    nav: [
      { text: 'Docs', link: '/', activeMatch: '^/(?!architecture/)' },
      architecture,
      { text: 'Changelog', link: `${repository}/blob/master/CHANGELOG.md` }
    ],
    sidebar: [
      { text: 'Overview', items: [{ text: 'Introduction', link: '/' }, architecture] },
      {
        text: 'Features',
        items: [
          { text: 'Feature map', link: '/features/' },
          { text: 'Authentication', link: '/features/authentication' },
          { text: 'Access control', link: '/features/access-control' },
          { text: 'User management', link: '/features/users' },
          { text: 'Audit log', link: '/features/audit-log' },
          { text: 'Error tracking', link: '/features/error-tracking' },
          { text: 'Feature flags', link: '/features/feature-flags' },
          { text: 'Notifications', link: '/features/notifications' },
          { text: 'Billing', link: '/features/billing' },
          { text: 'Interface', link: '/features/interface' },
          { text: 'Legal documents', link: '/features/legal' }
        ]
      },
      { text: 'API', items: [{ text: 'API documentation', link: '/api' }] },
      {
        text: 'Server',
        items: [
          { text: 'Modules', link: '/server/modules' },
          { text: 'Authentication', link: '/server/authentication' },
          { text: 'Email', link: '/server/email' },
          { text: 'Database', link: '/server/database' },
          { text: 'Reverse proxy and rate limiting', link: '/server/rate-limiting' },
          { text: 'Internals', link: '/server/internals' },
          { text: 'Tests', link: '/server/testing' }
        ]
      },
      {
        text: 'Client',
        items: [
          { text: 'Structure and routes', link: '/client/structure' },
          { text: 'State and services', link: '/client/state' },
          { text: 'Feature flags', link: '/client/feature-flags' },
          { text: 'UI standard', link: '/client/ui-standard' },
          { text: 'Styling', link: '/client/styling' },
          { text: 'Tests', link: '/client/testing' },
          { text: 'Build size and budgets', link: '/client/build-size' }
        ]
      },
      {
        text: 'Operations',
        items: [
          { text: 'Docker deployment', link: '/operations/deployment' },
          { text: 'Server container and boot steps', link: '/operations/server-boot' },
          { text: 'Client container', link: '/operations/client-container' },
          { text: 'Data-region cells', link: '/operations/data-regions' },
          { text: 'Enabling CAPTCHA in production', link: '/operations/captcha' },
          { text: 'Observability', link: '/operations/observability' },
          { text: 'Alerting', link: '/operations/alerting' }
        ]
      },
      {
        text: 'Design',
        items: [
          { text: 'System design', link: '/design/architecture' },
          { text: 'Project specification', link: '/design/project-spec' },
          { text: 'Billing design', link: '/design/billing-design' },
          { text: 'ASVS auth coverage', link: '/design/asvs-auth-coverage' }
        ]
      }
    ],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repository }],
    editLink: { pattern: `${repository}/edit/master/docs/:path`, text: 'Edit this page on GitHub' }
  }
});
