import { execFileSync } from 'node:child_process';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string) {
  if (!ISO_DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function gitCommitDate() {
  return execFileSync('git', ['log', '-1', '--format=%cs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Latest commit date (YYYY-MM-DD) when git answers with a real date, else the build date in UTC. */
export function resolveLastmod(readCommitDate: () => string = gitCommitDate, now = new Date()) {
  try {
    const value = readCommitDate().trim();
    if (isRealDate(value)) return value;
  } catch {
    /* no git or no history: use the build date */
  }
  return now.toISOString().slice(0, 10);
}

export function buildSitemap(base: string, paths: string[], lastmod: string) {
  const urls = paths.map(
    (p) => `  <url>\n    <loc>${base}${p === '/' ? '/' : p}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}
