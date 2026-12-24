/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
const sidebars = {
  docs: [
    {
      type: 'category', label: 'Getting started', collapsed: false,
      items: ['getting-started/where-to-keep-it', 'getting-started/first-run', 'getting-started/add-hosted-sync'],
    },
    {
      type: 'category', label: 'Install on a NAS', collapsed: false,
      link: { type: 'generated-index', slug: '/install', title: 'Install on a NAS or server', description: 'Click-by-click guides for running your budget on a box at home. Everyone then opens it in a browser or the computer app.' },
      items: ['install/truenas', 'install/unraid', 'install/synology', 'install/qnap', 'install/docker'],
    },
    {
      type: 'category', label: 'Using the app', collapsed: false,
      items: ['using/import', 'using/budget-groups', 'using/receipts', 'using/sharing', 'using/currencies', 'using/tax', 'using/us-tax'],
    },
    {
      type: 'category', label: 'Your data', collapsed: false,
      items: ['your-data/download-everything', 'your-data/import-everything', 'your-data/files', 'your-data/delete-account'],
    },
  ],
};
export default sidebars;
