import { fileURLToPath } from 'node:url';

// VitePress is installed in server/, and nothing resolves a package from docs/:
// the config imports no package, and Vue resolves from server/node_modules.
const vue = fileURLToPath(new URL('../../server/node_modules/vue', import.meta.url));
const repository = 'https://github.com/tauinbox/client-server-starter-app';

// The LikeC4 site is a separate build that the Pages workflow copies into
// architecture/, so its links leave the VitePress router (target _self).
const architecture = { text: 'Architecture', link: '/architecture/', target: '_self' };

export default {
  title: 'Fullstack Starter App',
  description: 'Documentation of the Fullstack Starter App: an Angular and NestJS SaaS platform.',
  lang: 'en-US',
  lastUpdated: true,
  ignoreDeadLinks: [/^\/architecture\//],
  vite: { resolve: { alias: [{ find: /^vue(?=$|\/)/, replacement: vue }] } },
  themeConfig: {
    nav: [architecture, { text: 'Changelog', link: `${repository}/blob/master/CHANGELOG.md` }],
    sidebar: [
      { text: 'Overview', items: [{ text: 'Introduction', link: '/' }, architecture] },
      {
        text: 'Design',
        items: [
          { text: 'Architecture', link: '/design/architecture' },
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
};
