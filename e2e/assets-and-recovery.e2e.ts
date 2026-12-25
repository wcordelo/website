import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Request } from '@playwright/test';

/**
 * E2E failure modes:
 * - Missing `/assets/*` still returning HTML or `immutable` for cors or navigate
 * - Real `/assets/index-*.js` losing `immutable`
 * - One stale Work chunk never recovering after a single reload
 * - Persistent Work chunk 404 looping reloads, dropping Nav, or trapping Home
 * - Cooldown / already-reloaded sessionStorage causing a second reload
 * - ErrorBoundary swallowing a concurrent failure + route change (Home recovery)
 */

type HeaderSnapshot = {
  status: number;
  contentType: string | null;
  cacheControl: string | null;
  nosniff: string | null;
  referrer: string | null;
  permissions: string | null;
  bodyPrefix: string;
};

const artifact: {
  missingCors?: HeaderSnapshot;
  missingNavigate?: HeaderSnapshot;
  realAsset?: HeaderSnapshot & { path: string };
  singleReload?: { workDocumentRequests: number; heading: string; errorVisible: boolean };
  persistentFailure?: {
    workDocumentRequests: number;
    errorHeading: string;
    navVisible: boolean;
    reloadVisible: boolean;
    recoveredHome: boolean;
  };
  cooldown?: { workDocumentRequests: number; errorHeading: string; navVisible: boolean };
} = {};

function snapshot(status: number, headers: Record<string, string>, body: string): HeaderSnapshot {
  const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    status,
    contentType: lower['content-type'] ?? null,
    cacheControl: lower['cache-control'] ?? null,
    nosniff: lower['x-content-type-options'] ?? null,
    referrer: lower['referrer-policy'] ?? null,
    permissions: lower['permissions-policy'] ?? null,
    bodyPrefix: body.slice(0, 80),
  };
}

function expectPlainMissing(snap: HeaderSnapshot) {
  expect(snap.status).toBe(404);
  expect(snap.contentType ?? '').not.toContain('text/html');
  expect(snap.contentType).toContain('text/plain');
  expect(snap.cacheControl).toBe('no-store');
  expect(snap.nosniff).toBe('nosniff');
  expect(snap.referrer).toBe('strict-origin-when-cross-origin');
  expect(snap.permissions).toBe('geolocation=(), microphone=(), camera=()');
}

function workDocumentRequests(page: Page): { count: () => number } {
  let count = 0;
  page.on('request', (request: Request) => {
    if (request.resourceType() === 'document' && new URL(request.url()).pathname === '/work') {
      count += 1;
    }
  });
  return { count: () => count };
}

async function failWorkChunk(page: Page, allowAfterWorkDocuments: number | null) {
  let workDocuments = 0;
  page.on('request', (request: Request) => {
    if (request.resourceType() === 'document' && new URL(request.url()).pathname === '/work') {
      workDocuments += 1;
    }
  });
  await page.route('**/assets/Work-*.js', async (route) => {
    if (allowAfterWorkDocuments !== null && workDocuments >= allowAfterWorkDocuments) {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: 'text/plain; charset=utf-8',
      body: 'Not Found',
      headers: { 'Cache-Control': 'no-store' },
    });
  });
}

test.describe('assets and lazy-chunk recovery', () => {
  test('S3: missing /assets/* is text/plain no-store for cors and navigate; real index JS stays immutable', async ({
    request,
  }) => {
    const cors = await request.get('/assets/missing-00000000.js', {
      headers: { 'Sec-Fetch-Mode': 'cors' },
    });
    artifact.missingCors = snapshot(cors.status(), cors.headers(), await cors.text());
    expectPlainMissing(artifact.missingCors);

    const navigate = await request.get('/assets/missing-00000000.js', {
      headers: { 'Sec-Fetch-Mode': 'navigate' },
    });
    artifact.missingNavigate = snapshot(navigate.status(), navigate.headers(), await navigate.text());
    expectPlainMissing(artifact.missingNavigate);

    const home = await request.get('/');
    expect(home.status()).toBe(200);
    const html = await home.text();
    const match = html.match(/\/assets\/index-[A-Za-z0-9_-]+\.js/);
    expect(match).toBeTruthy();
    const assetPath = match![0];
    const real = await request.get(assetPath);
    artifact.realAsset = { path: assetPath, ...snapshot(real.status(), real.headers(), await real.text()) };
    expect(real.status()).toBe(200);
    expect(real.headers()['cache-control'] ?? '').toContain('immutable');
    expect(real.headers()['content-type'] ?? '').toContain('javascript');
  });

  test('S4: one Work chunk 404 reloads /work once and recovers without the error screen', async ({ page }) => {
    const docs = workDocumentRequests(page);
    await failWorkChunk(page, 1);
    await page.goto('/');
    await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    await page.locator('#primary-nav-links').getByRole('link', { name: 'Work', exact: true }).click();

    await expect(page.locator('h1.page-title')).toBeVisible();
    await expect(page.getByRole('heading', { name: "This page didn't load." })).toHaveCount(0);
    expect(docs.count()).toBe(1);

    artifact.singleReload = {
      workDocumentRequests: docs.count(),
      heading: await page.locator('h1.page-title').innerText(),
      errorVisible: false,
    };
    await page.screenshot({
      path: resolve('e2e/artifacts/screenshots/assets-recovery-s4.png'),
      fullPage: true,
    });
  });

  test('S5: persistent Work chunk 404 shows ErrorBoundary once, keeps Nav, and Home recovers', async ({ page }) => {
    const docs = workDocumentRequests(page);
    await failWorkChunk(page, null);
    await page.goto('/');
    await page.locator('#primary-nav-links').getByRole('link', { name: 'Work', exact: true }).click();

    const alert = page.locator('[role="alert"]');
    await expect(alert.getByRole('heading', { name: "This page didn't load." })).toBeVisible();
    await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();
    expect(docs.count()).toBe(1);

    await page.screenshot({
      path: resolve('e2e/artifacts/screenshots/assets-recovery-s5-error.png'),
      fullPage: true,
    });

    await page.locator('#primary-nav-links').getByRole('link', { name: 'Home', exact: true }).click();
    await expect(page.locator('section.revolut-hero')).toBeVisible();
    await expect(page.getByRole('heading', { name: /William Lopez-Cordero/i })).toBeVisible();

    artifact.persistentFailure = {
      workDocumentRequests: docs.count(),
      errorHeading: "This page didn't load.",
      navVisible: true,
      reloadVisible: true,
      recoveredHome: true,
    };
    await page.screenshot({
      path: resolve('e2e/artifacts/screenshots/assets-recovery-s5-home.png'),
      fullPage: true,
    });
  });

  test('cooldown: seeded page-chunk-reload-at skips reload and shows ErrorBoundary with Nav', async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('page-chunk-reload-at', String(Date.now()));
    });
    const docs = workDocumentRequests(page);
    await failWorkChunk(page, null);
    await page.goto('/');
    await page.locator('#primary-nav-links').getByRole('link', { name: 'Work', exact: true }).click();

    const alert = page.locator('[role="alert"]');
    await expect(alert.getByRole('heading', { name: "This page didn't load." })).toBeVisible();
    await expect(page.locator('nav[aria-label="Primary"]')).toBeVisible();
    expect(docs.count()).toBe(0);

    artifact.cooldown = {
      workDocumentRequests: docs.count(),
      errorHeading: "This page didn't load.",
      navVisible: true,
    };
  });

  test.afterAll(() => {
    writeFileSync(
      resolve('e2e/artifacts/assets-and-recovery.json'),
      `${JSON.stringify(artifact, null, 2)}\n`,
    );
  });
});
