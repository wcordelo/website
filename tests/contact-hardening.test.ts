import { afterEach, expect, mock, test } from 'bun:test';
import { resetContactProtectionForTests } from '../server/contact-handler';
import worker from '../worker';

/**
 * Failure modes for the PR 1 follow-up hardening, written before the code:
 * - The Cloudflare rate-limit binding is ignored, so the per-isolate limiter is the only control
 * - The binding is consulted after Turnstile, so a flood still costs a siteverify call per request
 * - A binding outage (throw) takes the form down instead of falling back to the isolate limiter
 * - Two different senders share one binding key
 * - Any /api/* response (405, 403, 400, 429, 502, unknown path) can be cached by a browser or proxy
 * - Resend 409 concurrent_idempotent_requests surfaces as a failure the visitor retries with a new key
 * - Resend 409 invalid_idempotent_request leaks the provider error or looks like success
 * - A name containing CR/LF reaches the email subject line unchanged
 */

const originalFetch = globalThis.fetch;
const ORIGIN = 'https://wcordelo.com';
const fields = {
  name: 'Test User',
  email: 'sender@example.test',
  topic: 'Full-time role',
  message: 'A unit test message.',
};
const assets = { ASSETS: { fetch: mock(async () => new Response('site', { status: 404 })) } };
const baseEnv = { ...assets, RESEND_API_KEY: 'unit-test-only', CONTACT_INBOX_EMAIL: 'inbox@example.test' };

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetContactProtectionForTests();
});

type Limiter = { limit: ReturnType<typeof mock> };

function limiter(results: boolean[] | (() => never)): Limiter {
  let i = 0;
  return {
    limit: mock(async () => {
      if (typeof results === 'function') return results();
      return { success: results[i++] ?? false };
    }),
  };
}

function post(body: Record<string, unknown> = fields, ip = '203.0.113.90', env: Record<string, unknown> = baseEnv) {
  return worker.fetch(
    new Request(`${ORIGIN}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': ip },
      body: JSON.stringify(body),
    }),
    env as never,
  );
}

function mockProviders(resend: () => Response, siteverify?: () => Response) {
  const calls: string[] = [];
  const bodies: string[] = [];
  globalThis.fetch = mock(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('challenges.cloudflare.com')) {
      return siteverify ? siteverify() : Response.json({ success: true, hostname: 'wcordelo.com', action: 'contact' });
    }
    if (url.includes('api.resend.com')) {
      bodies.push(String(init?.body ?? ''));
      return resend();
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
  return { calls, bodies };
}

test('rate-limit binding blocks with 429 before Turnstile verification or email', async () => {
  const rl = limiter([false]);
  const { calls } = mockProviders(() => Response.json({ id: 'x' }));
  const res = await post({ ...fields, turnstileToken: 'tok' }, '203.0.113.91', {
    ...baseEnv,
    TURNSTILE_SECRET_KEY: 'secret',
    CONTACT_RATE_LIMITER: rl,
  });
  expect(res.status).toBe(429);
  expect(res.headers.get('Retry-After')).toBe('60');
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(calls).toEqual([]);
});

test('the sixth POST in a window returns 429 when the binding says so', async () => {
  const rl = limiter([true, true, true, true, true, false]);
  mockProviders(() => Response.json({ id: 'x' }));
  const env = { ...baseEnv, CONTACT_RATE_LIMITER: rl };
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) statuses.push((await post(fields, '203.0.113.92', env)).status);
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
});

test('binding keys differ per client and name the route', async () => {
  const rl = limiter([true, true]);
  mockProviders(() => Response.json({ id: 'x' }));
  const env = { ...baseEnv, CONTACT_RATE_LIMITER: rl };
  await post(fields, '203.0.113.93', env);
  await post(fields, '198.51.100.7', env);
  const keys = rl.limit.mock.calls.map((c) => (c[0] as { key: string }).key);
  expect(keys[0]).not.toBe(keys[1]);
  for (const key of keys) expect(key.startsWith('/api/contact:')).toBe(true);
});

test('a throwing binding falls back to the isolate limiter instead of failing the form', async () => {
  const rl = limiter(() => {
    throw new Error('binding down');
  });
  mockProviders(() => Response.json({ id: 'x' }));
  const env = { ...baseEnv, CONTACT_RATE_LIMITER: rl };
  const statuses: number[] = [];
  for (let i = 0; i < 6; i++) statuses.push((await post(fields, '203.0.113.94', env)).status);
  expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
});

test.each([
  ['405 GET', () => worker.fetch(new Request(`${ORIGIN}/api/contact`), baseEnv as never)],
  [
    '403 bad Origin',
    () =>
      worker.fetch(
        new Request(`${ORIGIN}/api/contact`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' }),
        baseEnv as never,
      ),
  ],
  ['400 invalid', () => post({ ...fields, email: 'nope' })],
  ['204 OPTIONS', () => worker.fetch(new Request(`${ORIGIN}/api/contact`, { method: 'OPTIONS', headers: { Origin: ORIGIN } }), baseEnv as never)],
  ['unknown /api path', () => worker.fetch(new Request(`${ORIGIN}/api/nope`), baseEnv as never)],
] as const)('every /api response is no-store: %s', async (_label, run) => {
  mockProviders(() => Response.json({ id: 'x' }));
  const res = await run();
  expect(res.headers.get('Cache-Control')).toBe('no-store');
});

test('Resend 409 concurrent_idempotent_requests is reported as already sending, not a failure', async () => {
  mockProviders(() => Response.json({ name: 'concurrent_idempotent_requests', message: 'busy' }, { status: 409 }));
  const res = await post({ ...fields, idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae7' });
  expect(res.status).toBe(202);
  const data = (await res.json()) as { ok?: unknown; pending?: unknown };
  expect(data.ok).toBe(true);
  expect(data.pending).toBe(true);
});

test('Resend 409 invalid_idempotent_request returns a friendly 409 without provider details', async () => {
  mockProviders(() => Response.json({ name: 'invalid_idempotent_request', message: 'provider internals' }, { status: 409 }));
  const res = await post({ ...fields, idempotencyKey: '7c9e6679-7425-40de-944b-e07fc1f90ae8' });
  expect(res.status).toBe(409);
  const text = await res.text();
  expect(text).not.toContain('provider internals');
  expect(text).not.toContain('invalid_idempotent_request');
});

test('a name with line breaks never reaches the email subject with CR or LF', async () => {
  const { bodies } = mockProviders(() => Response.json({ id: 'x' }));
  const res = await post({ ...fields, name: 'Test\r\nBcc User' });
  expect(res.status).toBe(200);
  const subject = (JSON.parse(bodies[0] ?? '{}') as { subject?: string }).subject ?? '';
  expect(subject).not.toMatch(/[\r\n]/);
  expect(subject).toContain('Test Bcc User');
});
