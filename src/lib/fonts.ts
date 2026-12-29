import type { PortfolioTweaks } from '../hooks/useTweaks';

export type FontFamily = { family: string; axes: string };

const FONTS = {
  dmSans: { family: 'DM Sans', axes: 'wght@400;500;600' },
  inter: { family: 'Inter', axes: 'wght@400;500' },
  fraunces: { family: 'Fraunces', axes: 'opsz,wght@9..144,400;9..144,500' },
  geistMono: { family: 'Geist Mono', axes: 'wght@400;500' },
  jetbrainsMono: { family: 'JetBrains Mono', axes: 'wght@400;500' },
  spaceGrotesk: { family: 'Space Grotesk', axes: 'wght@400;500' },
  ibmPlexMono: { family: 'IBM Plex Mono', axes: 'wght@400;500' },
} satisfies Record<string, FontFamily>;

/** Families the default look (revolut theme, editorial type) renders. index.html requests only these. */
export const DEFAULT_FONT_FAMILIES: FontFamily[] = [FONTS.dmSans, FONTS.inter];

export function googleFontsHref(families: FontFamily[]) {
  const params = families.map((f) => `family=${f.family.replaceAll(' ', '+')}:${f.axes}`).join('&');
  return `https://fonts.googleapis.com/css2?${params}&display=swap`;
}

/** Families a tweak combination needs beyond the defaults (mirrors tokens.css, revolut.css, home.css). */
export function fontFamiliesFor(t: PortfolioTweaks): FontFamily[] {
  const needed: FontFamily[] = [];
  if (t.type === 'mono') needed.push(FONTS.jetbrainsMono);
  else if (t.type === 'swiss') needed.push(FONTS.spaceGrotesk, FONTS.ibmPlexMono);
  else if (t.theme !== 'revolut') needed.push(FONTS.fraunces, FONTS.geistMono);
  if (t.heroVariant === 'terminal' && !needed.includes(FONTS.jetbrainsMono)) needed.push(FONTS.jetbrainsMono);
  return needed;
}

/** Inject one stylesheet per non-default family the tweaks need; safe to call repeatedly. */
export function ensureTweakFonts(t: PortfolioTweaks, doc: Document = document) {
  for (const font of fontFamiliesFor(t)) {
    if (doc.head.querySelector(`link[data-font-family="${font.family}"]`)) continue;
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = googleFontsHref([font]);
    link.dataset.fontFamily = font.family;
    doc.head.appendChild(link);
  }
}
