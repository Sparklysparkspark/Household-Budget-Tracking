// Copies the built docs into the website (../cloud/site/docs), replacing what was there, and keeps the
// /docs/* Content-Security-Policy in ../cloud/site/_headers in step with the build: Docusaurus puts one small
// inline script on each page (it picks light or dark before the page draws), and the policy allows exactly
// that script by its sha256 hash instead of allowing inline scripts in general.
import { cpSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const from = join(here, 'build');
const site = join(here, '..', 'cloud', 'site');
const to = join(site, 'docs');
if (!existsSync(join(from, 'index.html'))) throw new Error('No build found. Run "docusaurus build" first.');

// every inline script in every page, hashed
const hashes = new Set();
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith('.html')) {
      const html = readFileSync(p, 'utf8');
      for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
        const attrs = m[1] || '';
        if (/\ssrc=/.test(attrs) || /application\/ld\+json/.test(attrs)) continue;
        hashes.add(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`);
      }
    }
  }
};
walk(from);

rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log(`Copied the docs to ${to}`);

const policy = [
  "default-src 'none'",
  `script-src 'self' ${[...hashes].sort().join(' ')}`.trim(),
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');
const block = [
  '# The docs (built from docs-site/ by "npm run build", which writes this block). Same as above, except the',
  "# script-src also allows Docusaurus's small inline colour-mode script, by its hash.",
  '/docs/*',
  '  ! Content-Security-Policy',
  `  Content-Security-Policy: ${policy}`,
].join('\n');
const headersFile = join(site, '_headers');
let headers = readFileSync(headersFile, 'utf8');
const start = headers.indexOf('# The docs (built from docs-site/');
if (start >= 0) {
  // replace our block (it runs to the next blank line or the end of the file)
  const end = headers.indexOf('\n\n', start);
  headers = headers.slice(0, start) + block + (end >= 0 ? headers.slice(end) : '\n');
} else {
  headers = headers.replace(/\s*$/, '\n\n') + block + '\n';
}
writeFileSync(headersFile, headers);
console.log(`Updated the /docs/* policy in ${headersFile} (${hashes.size} inline script hash${hashes.size === 1 ? '' : 'es'})`);
