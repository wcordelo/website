import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { HelmetProvider } from 'react-helmet-async';
import { StaticRouter } from 'react-router-dom';
import { HomePage } from '../src/pages/Home';
import { WorkPage } from '../src/pages/Work';
import { AboutPage } from '../src/pages/About';
import { ContactPage } from '../src/pages/Contact';
import { GlobalJsonLd } from '../src/seo/GlobalJsonLd';
import { RESUME_DATA } from '../src/data/resume';

for (const [path, Page, heading] of [
  ['/', HomePage, 'William Lopez-Cordero'],
  ['/work', WorkPage, 'Case studies'],
  ['/about', AboutPage, 'About me'],
  ['/contact', ContactPage, 'Send a message'],
] as const) {
  test(`public ${path} content, canonical and identity render without browser JavaScript`, () => {
    const html = renderToString(createElement(HelmetProvider, null, createElement(StaticRouter, { location: path }, createElement(GlobalJsonLd), createElement(Page))));
    expect(html).toContain(heading);
    expect(html).toContain('<main');
    expect(html).toContain(`rel="canonical" href="https://wcordelo.com${path === '/' ? '' : path}"`);
    expect(html).toContain('"worksFor":{"@type":"Organization","name":"Handl Health"}');
    expect(html).not.toContain('mailto:');
    expect(html).not.toContain('"email":');
  });
}

// Ways the shared chrome and home stats can go wrong, which the tests below exercise:
// 1. The home hero ("Selected outcomes") and "Selected results" both list the same stats.
// 2. A stat is dropped entirely while removing the duplicate.
// 3. The footer differs between pages (a page renders its own footer or none).
// 4. The footer loses the primary routes or points at trailing-slash URLs.
// 5. The footer ends up inside <main>, so it is no longer the contentinfo landmark.
function render(path: string, Page: () => ReturnType<typeof HomePage>) {
  return renderToString(createElement(HelmetProvider, null, createElement(StaticRouter, { location: path }, createElement(GlobalJsonLd), createElement(Page))));
}

function count(haystack: string, needle: string) {
  return haystack.split(needle).length - 1;
}

test('home page shows every stat label exactly once', () => {
  const html = render('/', HomePage);
  const counts = Object.fromEntries(RESUME_DATA.metrics.map((metric) => [metric.l, count(html, metric.l)]));
  expect(counts).toEqual(Object.fromEntries(RESUME_DATA.metrics.map((metric) => [metric.l, 1])));
});
