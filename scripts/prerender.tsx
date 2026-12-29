import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Suspense } from 'react';
import { renderToString } from 'react-dom/server';
import { HelmetProvider } from 'react-helmet-async';
import { loadEnv } from 'vite';
import { StaticRouter } from 'react-router-dom';
import { HomePage } from '../src/pages/Home';
import { WorkPage } from '../src/pages/Work';
import { AboutPage } from '../src/pages/About';
import { ContactPage } from '../src/pages/Contact';
import { NotFoundPage } from '../src/pages/NotFound';
import { GlobalJsonLd } from '../src/seo/GlobalJsonLd';
import { SITE_URL } from '../src/lib/siteUrl';

const base = (loadEnv('production', process.cwd(), 'VITE_').VITE_SITE_URL || SITE_URL).replace(/\/$/, '');
const template = await readFile('dist/client/index.html', 'utf8');
const pages = [
  ['/', HomePage, 'dist/client/index.html'],
  ['/work', WorkPage, 'dist/client/work/index.html'],
  ['/about', AboutPage, 'dist/client/about/index.html'],
  ['/contact', ContactPage, 'dist/client/contact/index.html'],
  // No route matches /404, so the client's `*` route hydrates this markup on any unknown path.
  ['/404', NotFoundPage, 'dist/client/404.html'],
] as const;
for (const [path, Page, file] of pages) {
  const body = renderToString(
    <HelmetProvider>
      <StaticRouter location={path}>
        <GlobalJsonLd />
        <Suspense><Page /></Suspense>
      </StaticRouter>
    </HelmetProvider>,
  );
  const metadata = /<title>[\s\S]*?<\/title>|<meta\s[^>]*\/>|<link\s[^>]*\/>/g;
  const head = (body.match(metadata) || []).join('\n').replaceAll(SITE_URL, base);
  const content = body.replace(metadata, '');
  const html = template.replace(/<title>[^<]*<\/title>/, head).replace('<div id="root"></div>', `<div id="root">${content}</div>\n<noscript><style>[data-reveal]{opacity:1;transform:none}</style><p class="container">Enable JavaScript to use filters and the contact form.</p></noscript>`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, html);
}
console.log('Prerendered four public routes and the 404 page with shared page content and metadata.');

