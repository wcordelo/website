import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

// Read the copy as data: Playwright loads specs as Node ESM, which needs an import
// attribute for JSON, so importing src/data/resume here fails before any test runs.
const RESUME_DATA = JSON.parse(readFileSync(resolve('src/data/resume.json'), 'utf8')) as {
  metrics: { l: string }[];
};

type RouteCheck =
  | { path: string; kind: 'heading'; heading: RegExp | string; screenshot: string }
  | { path: string; kind: 'text'; text: RegExp | string; screenshot: string };

const ROUTES: RouteCheck[] = [
  { path: '/', kind: 'heading', heading: /William Lopez-Cordero/i, screenshot: 'home.png' },
  { path: '/work', kind: 'heading', heading: /Work and experience/i, screenshot: 'work.png' },
  { path: '/about', kind: 'heading', heading: /About me/i, screenshot: 'about.png' },
  { path: '/contact', kind: 'heading', heading: /Get in touch/i, screenshot: 'contact.png' },
];

test.describe('site routes', () => {
  const routeLog: { path: string; title: string; marker: string; status: string }[] = [];

  for (const route of ROUTES) {
    test(`loads ${route.path}`, async ({ page }) => {
      await page.goto(route.path);
      await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();

      const marker =
        route.kind === 'heading'
          ? page.getByRole('heading', { name: route.heading })
          : page.getByText(route.text);
      await expect(marker).toBeVisible();

      const title = await page.title();
      const markerText = await marker.innerText();
      routeLog.push({ path: route.path, title, marker: markerText, status: 'ok' });

      await page.screenshot({
        path: resolve('e2e/artifacts/screenshots', route.screenshot),
        fullPage: true,
      });
    });
  }

  test('drops trailing slashes on public HTML routes', async ({ page, request }) => {
    const redirected = await request.get('/contact/', { maxRedirects: 0 });
    expect(redirected.status()).toBe(307);
    expect(redirected.headers().location).toMatch(/\/contact$/);

    await page.goto('/contact/');
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.getByRole('heading', { name: /Get in touch/i })).toBeVisible();

    writeFileSync(
      resolve('e2e/artifacts/html-handling.json'),
      `${JSON.stringify({ from: '/contact/', status: redirected.status(), location: redirected.headers().location, landed: new URL(page.url()).pathname }, null, 2)}\n`,
    );
  });

  test('navigates across primary links', async ({ page }) => {
    await page.goto('/');
    for (const label of ['Work', 'About', 'Contact', 'Home']) {
      await page.locator('nav[aria-label="Primary"]').getByRole('link', { name: label, exact: true }).click();
      await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    }
  });

  test('every page has the same footer links and the home page lists each stat once', async ({ page, request }) => {
    const footers: Record<string, string[]> = {};
    for (const { path } of ROUTES) {
      await page.goto(path);
      const footer = page.getByRole('contentinfo');
      await expect(footer).toHaveCount(1);
      footers[path] = await footer.getByRole('link').evaluateAll((links) =>
        links.map((link) => `${link.getAttribute('href')} ${link.textContent?.trim()}`),
      );
    }
    for (const links of Object.values(footers)) expect(links).toEqual(footers['/']);
    expect(footers['/']).toEqual(expect.arrayContaining(['/ Home', '/work Work', '/about About', '/contact Contact']));

    const html = await (await request.get('/')).text();
    const labels = RESUME_DATA.metrics.map((metric) => metric.l);
    const statCounts = Object.fromEntries(labels.map((label) => [label, html.split(label).length - 1]));
    expect(statCounts).toEqual(Object.fromEntries(labels.map((label) => [label, 1])));

    writeFileSync(
      resolve('e2e/artifacts/footer-and-stats.json'),
      `${JSON.stringify({ footers, homeStatLabelCounts: statCounts }, null, 2)}\n`,
    );
  });

  test.afterAll(() => {
    const artifactPath = resolve('e2e/artifacts/route-smoke.json');
    writeFileSync(artifactPath, `${JSON.stringify({ checkedAt: new Date().toISOString(), routes: routeLog }, null, 2)}\n`);
  });
});
