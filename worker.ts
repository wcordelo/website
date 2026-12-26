/**
 * Contact requests run in this Worker; Vite and Wrangler serve the site assets.
 * `/assets/*` also runs here first so a missing hashed file cannot inherit
 * `404.html` plus `Cache-Control: immutable` from Static Assets.
 * Deploy with bun run cf:worker:deploy.
 */
import type { ContactEnv } from './server/contact-handler';
import { handleContactRequest } from './server/contact-handler';

export type Env = ContactEnv & {
  ASSETS: { fetch(input: Request | URL | string, init?: RequestInit): Promise<Response> };
};

const IMMUTABLE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const IMMUTABLE_CACHE = `public, max-age=${IMMUTABLE_MAX_AGE_SECONDS}, immutable`;

function applySecurityHeaders(headers: Headers): void {
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
}

function missingAssetResponse(request: Request): Response {
  const headers = new Headers({
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  applySecurityHeaders(headers);
  return new Response(request.method === 'HEAD' ? null : 'Not Found', { status: 404, headers });
}

async function serveAsset(request: Request, env: Env): Promise<Response> {
  const res = await env.ASSETS.fetch(request);
  const contentType = res.headers.get('Content-Type') ?? '';
  if (res.status === 404 || contentType.includes('text/html')) {
    return missingAssetResponse(request);
  }

  const headers = new Headers(res.headers);
  applySecurityHeaders(headers);
  if (res.status === 200 || res.status === 304) {
    const cacheControl = headers.get('Cache-Control') ?? '';
    if (!cacheControl.includes('immutable')) {
      headers.set('Cache-Control', IMMUTABLE_CACHE);
    }
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/contact' || url.pathname === '/api/contact/status') {
      const res = await handleContactRequest(request, env);
      const headers = new Headers(res.headers);
      applySecurityHeaders(headers);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }

    if (url.pathname.startsWith('/assets/')) {
      return serveAsset(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};
