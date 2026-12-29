import { describe, expect, test } from 'bun:test';
import { buildSitemap, resolveLastmod } from '../scripts/seo-artifacts';

/**
 * Failure list (written before the code):
 * - A <url> has no <lastmod>, or one that is not a real YYYY-MM-DD date.
 * - lastmod comes from a failing or odd `git log` (no git, error text, impossible date) instead of the build date.
 * - Locs gain a trailing slash (other than the root).
 */

describe('sitemap lastmod', () => {
  test('every url carries a valid lastmod and locs stay slashless', () => {
    const xml = buildSitemap('https://wcordelo.com', ['/', '/work', '/about', '/contact'], '2026-12-25');
    const urls = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);
    expect(urls).toHaveLength(4);
    for (const url of urls) {
      const lastmod = url.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1];
      expect(lastmod).toBe('2026-12-25');
      const loc = url.match(/<loc>([^<]+)<\/loc>/)![1];
      expect(loc === 'https://wcordelo.com/' || !loc.endsWith('/')).toBe(true);
    }
  });

  test('lastmod uses the git commit date when valid and the build date otherwise', () => {
    const now = new Date('2026-12-29T23:30:00Z');
    expect(resolveLastmod(() => '2026-12-25\n', now)).toBe('2026-12-25');
    expect(resolveLastmod(() => '', now)).toBe('2026-12-29');
    expect(resolveLastmod(() => 'fatal: not a git repository', now)).toBe('2026-12-29');
    expect(resolveLastmod(() => '2026-02-31', now)).toBe('2026-12-29');
    expect(resolveLastmod(() => { throw new Error('git missing'); }, now)).toBe('2026-12-29');
  });
});
