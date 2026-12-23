// The Household Budget docs. Built into ../cloud/site/docs/ and served at /docs/ next to the website.
// Nothing is loaded from other sites: no analytics, no search service, no web fonts.
import { themes as prismThemes } from 'prism-react-renderer';

/** @type {import('@docusaurus/types').Config} */
const config = {
  title: 'Household Budget docs',
  tagline: 'A household budget you keep yourself',
  favicon: 'img/logo.svg',
  // Feeds the sitemap (/docs/sitemap.xml) and canonical tags.
  url: 'https://householdbudget.app',
  baseUrl: '/docs/',
  trailingSlash: true,
  baseUrlIssueBanner: false,
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: { hooks: { onBrokenMarkdownLinks: 'throw' } },
  i18n: { defaultLocale: 'en', locales: ['en'] },

  presets: [
    [
      'classic',
      /** @type {import('@docusaurus/preset-classic').Options} */
      ({
        docs: {
          routeBasePath: '/',
          sidebarPath: './sidebars.js',
          breadcrumbs: true,
        },
        blog: false,
        pages: false,
        theme: { customCss: './src/css/custom.css' },
        sitemap: { changefreq: null, priority: null, lastmod: null },
        gtag: undefined,
        googleTagManager: undefined,
      }),
    ],
  ],

  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      colorMode: { defaultMode: 'light', respectPrefersColorScheme: true, disableSwitch: false },
      docs: { sidebar: { hideable: false, autoCollapseCategories: false } },
      navbar: {
        title: 'Household Budget',
        logo: { alt: '', src: 'img/logo.svg', href: 'pathname:///', target: '_self', width: 32, height: 32 },
        items: [
          { type: 'docSidebar', sidebarId: 'docs', position: 'left', label: 'Docs' },
          { href: 'pathname:///#features', label: 'Features', position: 'right', target: '_self' },
          { href: 'pathname:///#ways', label: 'Ways to keep it', position: 'right', target: '_self' },
          { href: 'pathname:///#pricing', label: 'Pricing', position: 'right', target: '_self' },
          { href: 'pathname:///privacy.html', label: 'Privacy', position: 'right', target: '_self' },
          { href: 'pathname:///signin.html', label: 'Sign in', position: 'right', target: '_self' },
          { href: 'pathname:///download.html', label: 'Download', position: 'right', target: '_self', className: 'nav-download' },
        ],
      },
      footer: {
        style: 'light',
        links: [
          { label: 'Home', href: 'pathname:///', target: '_self' },
          { label: 'Download', href: 'pathname:///download.html', target: '_self' },
          { label: 'Sign in', href: 'pathname:///signin.html', target: '_self' },
          { label: 'Privacy', href: 'pathname:///privacy.html', target: '_self' },
          { label: 'Terms', href: 'pathname:///terms.html', target: '_self' },
          { label: 'Refunds', href: 'pathname:///refunds.html', target: '_self' },
          { label: 'Source code', href: 'https://github.com/Sparklysparkspark/Household-Budget-Tracking' },
        ],
        copyright: 'A budget you keep yourself.',
      },
      prism: {
        theme: prismThemes.oneLight,
        darkTheme: prismThemes.oneDark,
        additionalLanguages: ['bash', 'yaml'],
        magicComments: [
          { className: 'theme-code-block-highlighted-line', line: 'highlight-next-line', block: { start: 'highlight-start', end: 'highlight-end' } },
          { className: 'code-change-line', line: 'change-next-line' },
        ],
      },
    }),
};

export default config;
