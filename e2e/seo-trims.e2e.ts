import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { DEFAULT_FONT_FAMILIES } from '../src/lib/fonts';

/**
 * E2E failure modes (built Worker via `wrangler dev`):
 * - Served index.html still requests Google Fonts families the default look never renders.
 * - The default look injects extra font stylesheets at runtime; a saved tweak never loads its family.
 * - Served sitemap.xml has a <url> without a real YYYY-MM-DD <lastmod>, a future date, or a trailing-slash loc.
 * - Unknown paths lose the 404 status, or the 404 page has no primary nav / its links do not navigate.
 * - Nested unknown paths break the 404 page's asset URLs (relative paths).
 */

const artifact: {
  fonts?: { families: string[][]; injectedDefault: string[]; injectedSwiss: string[] };
  sitemap?: { urls: { loc: string; lastmod: string | null }[] };
  notFound?: { path: string; status: number; navLinks: string[]; landedAfterWork: string }[];
} = {};

const familiesIn = (href: string) =>
  new URL(href.replaceAll('&amp;', '&')).searchParams.getAll('family').map((f) => f.split(':')[0].replaceAll('+', ' ')).sort();

test.describe('SEO and performance trims', () => {
  // One worker so the shared artifact is written once with every result.
  test.describe.configure({ mode: 'serial' });

  test('index.html requests only the default families; tweaks load theirs on demand', async ({ page, request }) => {
    const html = await (await request.get('/')).text();
    const hrefs = [...html.matchAll(/href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/g)].map((m) => m[1]);
    const expected = DEFAULT_FONT_FAMILIES.map((f) => f.family).sort();
    expect(hrefs).toHaveLength(2);
    for (const href of hrefs) expect(familiesIn(href)).toEqual(expected);

    await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await page.goto('/');
    await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    const injected = () => page.locator('link[data-font-family]').evaluateAll((links) => links.map((l) => (l as HTMLLinkElement).dataset.fontFamily!).sort());
    const injectedDefault = await injected();
    expect(injectedDefault).toEqual([]);

    await page.evaluate(() => localStorage.setItem('portfolio-tweaks', JSON.stringify({ type: 'swiss', version: 2 })));
    await page.reload();
    await expect(page.locator('link[data-font-family="Space Grotesk"]')).toHaveCount(1);
    const injectedSwiss = await injected();
    expect(injectedSwiss).toEqual(['IBM Plex Mono', 'Space Grotesk']);
    artifact.fonts = { families: hrefs.map(familiesIn), injectedDefault, injectedSwiss };
  });

  test('every sitemap url has a valid lastmod and a slashless loc', async ({ request }) => {
    const response = await request.get('/sitemap.xml');
    expect(response.status()).toBe(200);
    const xml = await response.text();
    const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
      loc: m[1].match(/<loc>([^<]+)<\/loc>/)![1],
      lastmod: m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] ?? null,
    }));
    expect(urls.map((u) => new URL(u.loc).pathname)).toEqual(['/', '/work', '/about', '/contact']);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    for (const { loc, lastmod } of urls) {
      expect(lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${lastmod}T00:00:00Z`).toISOString().slice(0, 10)).toBe(lastmod!);
      expect(lastmod! <= tomorrow).toBe(true);
      expect(new URL(loc).pathname === '/' || !loc.endsWith('/')).toBe(true);
    }
    artifact.sitemap = { urls };
  });

  for (const path of ['/definitely-missing', '/nested/missing/page']) {
    test(`404 page at ${path} keeps its status and the primary nav`, async ({ page, request }) => {
      const response = await request.get(path);
      expect(response.status()).toBe(404);
      expect(response.headers()['content-type']).toContain('text/html');
      const html = await response.text();
      expect(html).toContain('<meta name="robots" content="noindex"');
      for (const href of ['/work', '/about', '/contact']) expect(html).toContain(`href="${href}"`);

      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error' && /hydrat/i.test(message.text())) errors.push(message.text()); });
      const visit = await page.goto(path);
      expect(visit?.status()).toBe(404);
      const nav = page.locator('nav[aria-label="Primary"]');
      await expect(nav).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
      const navLinks = await nav.locator('a.nav-link').evaluateAll((links) => links.map((l) => l.getAttribute('href')!));
      expect(navLinks).toEqual(['/', '/work', '/about', '/contact']);
      await nav.getByRole('link', { name: 'Work', exact: true }).click();
      await expect(page).toHaveURL(/\/work$/);
      await expect(page.getByRole('heading', { name: /Work and experience/i })).toBeVisible();
      expect(errors).toEqual([]);
      (artifact.notFound ??= []).push({ path, status: response.status(), navLinks, landedAfterWork: new URL(page.url()).pathname });
    });
  }

  test.afterAll(() => {
    artifact.notFound?.sort((a, b) => a.path.localeCompare(b.path));
    writeFileSync(resolve('e2e/artifacts/seo-trims.json'), `${JSON.stringify(artifact, null, 2)}\n`);
  });
});
