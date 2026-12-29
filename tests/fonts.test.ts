import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { PortfolioTweaks } from '../src/hooks/useTweaks';
import { DEFAULT_FONT_FAMILIES, ensureTweakFonts, fontFamiliesFor, googleFontsHref } from '../src/lib/fonts';

/**
 * Failure list (written before the code):
 * - index.html keeps requesting families the default (revolut + editorial) look never renders.
 * - index.html drops a family the default look does render (falls back to system fonts).
 * - The two index.html requests (async link + noscript) drift apart.
 * - A family named in the CSS is neither loaded up front nor loadable by any tweak (silent fallback).
 * - Picking a tweak (mono, swiss, ink, terminal hero) never loads its family.
 * - Re-applying the same tweak injects duplicate <link> tags.
 * - The default look injects extra <link> tags at runtime.
 */

const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
const stylesheets = ['styles/tokens.css', 'styles/revolut.css', 'styles/home.css', 'styles/pages.css', 'critical-shell.css'];

function familiesInUrl(href: string) {
  return new URL(href.replaceAll('&amp;', '&')).searchParams.getAll('family').map((f) => f.split(':')[0].replaceAll('+', ' ')).sort();
}

/** Quoted family names inside `font-family:` and `--font-*:` declarations (generic and local fallbacks are unquoted). */
function quotedFamilies(text: string) {
  return [...text.matchAll(/(?:font-family|--font-[a-z]+)\s*:\s*([^;}]+)/g)].flatMap((decl) => [...decl[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

const defaultTweaks: PortfolioTweaks = { theme: 'revolut', type: 'editorial', density: 'normal', heroVariant: 'revolut', sectionOrder: 'default' };

describe('Google Fonts request', () => {
  const hrefs = [...indexHtml.matchAll(/href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/g)].map((m) => m[1]);

  test('index.html requests exactly the families the default revolut look renders, in both places', () => {
    const revolutBlock = css('styles/revolut.css').match(/\[data-theme="revolut"\]\s*\{([^}]*)\}/)![1];
    const defaultFromCss = [...new Set(quotedFamilies(revolutBlock))].sort();
    expect(hrefs).toHaveLength(2);
    for (const href of hrefs) expect(familiesInUrl(href)).toEqual(defaultFromCss);
    expect(hrefs[0]).toBe(hrefs[1]);
    expect(hrefs[0].replaceAll('&amp;', '&')).toBe(googleFontsHref(DEFAULT_FONT_FAMILIES));
    expect(fontFamiliesFor(defaultTweaks)).toEqual([]);
  });

  test('every family named in the CSS is loaded up front or by some tweak', () => {
    const named = new Set(stylesheets.flatMap((file) => quotedFamilies(css(file).replace(/--font-ui:[^;]*;/g, ''))));
    const reachable = new Set<string>(DEFAULT_FONT_FAMILIES.map((f) => f.family));
    for (const theme of ['revolut', 'ink', 'deep-space', 'plasma'] as const)
      for (const type of ['editorial', 'mono', 'swiss'] as const)
        for (const heroVariant of ['revolut', 'type', 'orbit', 'terminal'] as const)
          for (const f of fontFamiliesFor({ ...defaultTweaks, theme, type, heroVariant })) reachable.add(f.family);
    for (const family of named) expect(reachable.has(family)).toBe(true);
  });

  test.each([
    [{ type: 'mono' }, ['JetBrains Mono']],
    [{ type: 'swiss' }, ['IBM Plex Mono', 'Space Grotesk']],
    [{ theme: 'ink' }, ['Fraunces', 'Geist Mono']],
    [{ theme: 'deep-space', type: 'swiss' }, ['IBM Plex Mono', 'Space Grotesk']],
    [{ heroVariant: 'terminal' }, ['JetBrains Mono']],
  ] as const)('tweak %o loads %o on demand', (patch, expected) => {
    expect(fontFamiliesFor({ ...defaultTweaks, ...patch }).map((f) => f.family).sort()).toEqual([...expected]);
  });
});

describe('on-demand font links', () => {
  const originalDocument = globalThis.document;
  afterEach(() => { globalThis.document = originalDocument; });

  function fakeHead() {
    const links: { rel: string; href: string; dataset: Record<string, string> }[] = [];
    const doc = {
      createElement: () => ({ rel: '', href: '', dataset: {} as Record<string, string> }),
      head: {
        appendChild: (el: (typeof links)[number]) => { links.push(el); return el; },
        querySelector: (selector: string) => {
          const family = selector.match(/data-font-family="([^"]+)"/)?.[1];
          return links.find((l) => l.dataset.fontFamily === family) ?? null;
        },
      },
    };
    return { doc: doc as unknown as Document, links };
  }

  test('the default look injects nothing; a tweak injects each family once', () => {
    const { doc, links } = fakeHead();
    ensureTweakFonts(defaultTweaks, doc);
    expect(links).toHaveLength(0);
    ensureTweakFonts({ ...defaultTweaks, type: 'swiss' }, doc);
    ensureTweakFonts({ ...defaultTweaks, type: 'swiss' }, doc);
    expect(links.map((l) => l.dataset.fontFamily).sort()).toEqual(['IBM Plex Mono', 'Space Grotesk']);
    for (const link of links) {
      expect(link.rel).toBe('stylesheet');
      expect(link.href).toStartWith('https://fonts.googleapis.com/css2?family=');
      expect(link.href).toEndWith('&display=swap');
    }
  });
});
