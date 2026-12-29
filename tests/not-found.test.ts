import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { HelmetProvider } from 'react-helmet-async';
import { StaticRouter } from 'react-router-dom';
import { NotFoundPage } from '../src/pages/NotFound';

/**
 * Failure list (written before the code):
 * - The 404 page has no primary nav links to /work, /about, /contact.
 * - The 404 page marks Home (or any page) as the current nav item.
 * - The 404 page is indexable or claims a canonical URL.
 */

describe('404 page', () => {
  test('renders the primary nav and is not indexable', () => {
    const html = renderToString(createElement(HelmetProvider, null, createElement(StaticRouter, { location: '/missing-page' }, createElement(NotFoundPage))));
    expect(html).toContain('aria-label="Primary"');
    for (const path of ['/work', '/about', '/contact']) expect(html).toContain(`href="${path}"`);
    expect(html).toContain('Page not found');
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).not.toContain('rel="canonical"');
    expect(html).not.toMatch(/class="nav-link"[^>]*data-active/);
  });
});
