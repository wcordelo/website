import { expect, mock, test } from 'bun:test';
import worker from '../worker';

/**
 * Isolated `/assets/*` Worker failure modes these tests lock:
 * - Missing hashed files returning `404 text/html` with `Cache-Control: immutable`
 *   (the live `public/_headers` + `404.html` combination)
 * - SPA fallback serving `200 text/html` for a missing `/assets/*.js` URL
 * - HEAD on a missing asset leaking an HTML body or keeping `immutable`
 * - Real `200` JS/CSS losing the one-year immutable Cache-Control from `_headers`
 * - Real assets dropping the existing security headers
 * - Unknown `/api/*` being rewritten instead of falling through to `ASSETS`
 *
 * Contact-handler tests stay in `tests/contact-worker.test.ts`. Fetch is never
 * used here; `ASSETS.fetch` is mocked so no network or email leaves the process.
 */

const IMMUTABLE = `public, max-age=${60 * 60 * 24 * 365}, immutable`;
const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
} as const;

function htmlNotFound(extra: Record<string, string> = {}): Response {
  return new Response('<!doctype html><title>Page not found</title>', {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': IMMUTABLE,
      ...extra,
    },
  });
}

function spaFallback(): Response {
  return new Response('<!doctype html><div id="root"></div>', {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': IMMUTABLE,
    },
  });
}

function jsAsset(cacheControl: string | null = IMMUTABLE): Response {
  const headers = new Headers({ 'Content-Type': 'application/javascript; charset=utf-8' });
  if (cacheControl) headers.set('Cache-Control', cacheControl);
  return new Response('export default 1;\n', { status: 200, headers });
}

function envWithAssets(fetchImpl: (request: Request) => Response | Promise<Response>) {
  return {
    ASSETS: {
      fetch: mock(async (input: Request | URL | string) => {
        const request = input instanceof Request ? input : new Request(String(input));
        return fetchImpl(request);
      }),
    },
  };
}

function expectSecurity(headers: Headers) {
  for (const [name, value] of Object.entries(SECURITY)) {
    expect(headers.get(name)).toBe(value);
  }
}

test('GET missing hashed asset rewrites HTML 404 + immutable into text/plain no-store', async () => {
  const env = envWithAssets(() => htmlNotFound());
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/missing-00000000.js', {
      headers: { 'Sec-Fetch-Mode': 'cors' },
    }),
    env,
  );

  expect(response.status).toBe(404);
  expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.text()).toBe('Not Found');
  expectSecurity(response.headers);
  expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
});

test('GET missing asset that SPA-falls-back to 200 text/html is still a text/plain 404', async () => {
  const env = envWithAssets(() => spaFallback());
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/missing-00000000.js', {
      headers: { 'Sec-Fetch-Mode': 'navigate' },
    }),
    env,
  );

  expect(response.status).toBe(404);
  expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Content-Type')?.includes('text/html')).toBe(false);
  expectSecurity(response.headers);
});

test('HEAD missing asset returns 404 no-store with an empty body', async () => {
  const env = envWithAssets(() => htmlNotFound());
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/missing-00000000.js', { method: 'HEAD' }),
    env,
  );

  expect(response.status).toBe(404);
  expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.text()).toBe('');
  expectSecurity(response.headers);
});

test('GET real hashed JS keeps immutable caching and security headers', async () => {
  const env = envWithAssets(() => jsAsset());
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/index-abc12345.js'),
    env,
  );

  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toContain('application/javascript');
  expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE);
  expect(await response.text()).toBe('export default 1;\n');
  expectSecurity(response.headers);
});

test('GET real hashed JS without Cache-Control still receives immutable caching', async () => {
  const env = envWithAssets(() => jsAsset(null));
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/index-abc12345.js'),
    env,
  );

  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE);
  expectSecurity(response.headers);
});

test('304 real hashed asset keeps immutable caching', async () => {
  const env = envWithAssets(
    () =>
      new Response(null, {
        status: 304,
        headers: { 'Content-Type': 'application/javascript', 'Cache-Control': IMMUTABLE },
      }),
  );
  const response = await worker.fetch(
    new Request('https://wcordelo.com/assets/index-abc12345.js'),
    env,
  );

  expect(response.status).toBe(304);
  expect(response.headers.get('Cache-Control')).toBe(IMMUTABLE);
  expectSecurity(response.headers);
});

test('unknown /api/* falls through to ASSETS without rewriting the body', async () => {
  const env = envWithAssets(
    () =>
      new Response('missing-api', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      }),
  );
  const response = await worker.fetch(new Request('https://wcordelo.com/api/does-not-exist'), env);

  expect(response.status).toBe(404);
  expect(await response.text()).toBe('missing-api');
  expect(env.ASSETS.fetch).toHaveBeenCalledTimes(1);
});
