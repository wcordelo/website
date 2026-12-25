import { afterEach, expect, mock, test } from 'bun:test';
import {
  CONTACT_BODY_MAX_BYTES,
  handleContactRequest,
  resetContactProtectionForTests,
  setContactRateLimitNowForTests,
} from '../server/contact-handler';
import { CONTACT_HONEYPOT_FIELD } from '../src/lib/contactFormValidation';
import worker from '../worker';

/**
 * Isolated contact-handler failure modes these tests lock:
 * - Reflecting arbitrary Origin / `*` or requiring Origin on GET /status
 * - Checking Origin before GET /api/contact 405
 * - Accepting missing, null, malformed, foreign, or production-localhost Origin
 * - Buffering the full body before the 32 KiB cap, or accepting invalid UTF-8
 * - Honeypot / Idempotency-Key bypass, rate-limit lockout after Resend outage
 * - Turnstile fail-open, and refunding a slot on Turnstile failure
 * - Sending a real email (fetch is always mocked)
 */

const originalFetch = globalThis.fetch;
const outbound = mock(async () => Response.json({ id: 'unit-test-id' }));
const env = { ASSETS: { fetch: mock(async () => new Response('site')) } };
const ALLOWED_ORIGIN = 'https://wcordelo.com';
const validFields = {
  name: 'Test User',
  email: 'sender@example.test',
  topic: 'Full-time role',
  message: 'A unit test message.',
};
const validContact = JSON.stringify(validFields);
const configuredEnv = { ...env, RESEND_API_KEY: 'unit-test-only', CONTACT_INBOX_EMAIL: 'inbox@example.test' };

afterEach(() => {
  globalThis.fetch = originalFetch;
  outbound.mockClear();
  resetContactProtectionForTests();
});

function jsonHeaders(origin: string | null = ALLOWED_ORIGIN, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    ...(origin === null ? {} : { Origin: origin }),
    ...extra,
  };
}

async function contactFetch(
  url: string,
  init: RequestInit & { duplex?: 'half' },
  requestEnv: Record<string, unknown> = env,
) {
  globalThis.fetch = outbound as unknown as typeof fetch;
  return worker.fetch(new Request(url, init), { ...env, ...requestEnv });
}

test('GET rejects the method, not the form POST route', async () => {
  const response = await contactFetch('https://example.test/api/contact', { method: 'GET' });
  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('POST, OPTIONS');
  expect(outbound).not.toHaveBeenCalled();
});

test('GET /api/contact returns 405 even when Origin is missing', async () => {
  const response = await contactFetch('https://wcordelo.com/api/contact', { method: 'GET' });
  expect(response.status).toBe(405);
  expect(response.headers.get('Allow')).toBe('POST, OPTIONS');
});

test('unknown paths stay 404', async () => {
  const response = await handleContactRequest(
    new Request('https://wcordelo.com/api/unknown', { method: 'POST', headers: jsonHeaders(), body: validContact }),
    configuredEnv,
  );
  expect(response.status).toBe(404);
  expect(outbound).not.toHaveBeenCalled();
});

test('OPTIONS succeeds for an allowed Origin without email credentials or sending', async () => {
  const response = await contactFetch('https://wcordelo.com/api/contact', {
    method: 'OPTIONS',
    headers: { Origin: ALLOWED_ORIGIN },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  expect(response.headers.get('Vary')).toBe('Origin');
  expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
  expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Idempotency-Key');
  expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Content-Type');
  expect(outbound).not.toHaveBeenCalled();
});

test('OPTIONS on /api/contact/status allows GET, OPTIONS for an allowed Origin', async () => {
  const response = await contactFetch('https://wcordelo.com/api/contact/status', {
    method: 'OPTIONS',
    headers: { Origin: ALLOWED_ORIGIN },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  expect(response.headers.get('Vary')).toBe('Origin');
  expect(response.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS');
});

test.each([
  ['missing', undefined],
  ['null', 'null'],
  ['malformed', 'not-a-url'],
  ['path', 'https://wcordelo.com/contact'],
  ['foreign', 'https://evil.example'],
  ['www', 'https://www.wcordelo.com'],
] as const)('OPTIONS rejects %s Origin with 403 and no ACAO', async (_label, origin) => {
  const headers: Record<string, string> = {};
  if (origin !== undefined) headers.Origin = origin;
  const response = await contactFetch('https://wcordelo.com/api/contact', { method: 'OPTIONS', headers });
  expect(response.status).toBe(403);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  expect(outbound).not.toHaveBeenCalled();
});

test.each(['{}', '[]', 'null', '{broken'])('invalid POST reaches validation without sending: %s', async (body) => {
  const response = await contactFetch('https://wcordelo.com/api/contact', {
    method: 'POST',
    headers: jsonHeaders(),
    body,
  });
  expect(response.status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});

test('valid input without delivery settings reports configuration failure', async () => {
  const response = await contactFetch('https://wcordelo.com/api/contact', {
    method: 'POST',
    headers: jsonHeaders(),
    body: validContact,
  });
  expect(response.status).toBe(500);
  expect(outbound).not.toHaveBeenCalled();
});

test('configured valid input invokes a mocked delivery only', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders(), body: validContact },
    configuredEnv,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  expect(response.headers.get('Vary')).toBe('Origin');
  expect(outbound).toHaveBeenCalledTimes(1);
  expect((await response.json()).ok).toBe(true);
});

test('unset RESEND_FROM_EMAIL uses the base sender fallback', async () => {
  const handlerSource = await Bun.file(new URL('../server/contact-handler.ts', import.meta.url)).text();
  const fallback = handlerSource.match(/RESEND_FROM_EMAIL \?\? '([^']+)'/)?.[1];
  expect(fallback).toContain('@');
  const fetchMock = mock(async (_input: unknown, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body ?? '{}')) as { from?: string };
    expect(payload.from).toContain('@');
    expect(payload.from).toBe(fallback);
    return Response.json({ id: 'unit-test-id' });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(),
      body: validContact,
    }),
    configuredEnv,
  );
  expect(response.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('availability reports missing settings without sending or exposing values', async () => {
  const response = await contactFetch('https://wcordelo.com/api/contact/status', { method: 'GET' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ available: false });
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  expect(outbound).not.toHaveBeenCalled();
});

test('availability reports configured delivery without contacting the provider', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact/status',
    { method: 'GET' },
    configuredEnv,
  );
  expect(await response.json()).toEqual({ available: true });
  expect(outbound).not.toHaveBeenCalled();
});

test('availability echoes an allowed Origin and omits ACAO for a disallowed Origin', async () => {
  const allowed = await contactFetch('https://wcordelo.com/api/contact/status', {
    method: 'GET',
    headers: { Origin: ALLOWED_ORIGIN },
  });
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(ALLOWED_ORIGIN);
  expect(allowed.headers.get('Vary')).toBe('Origin');

  const denied = await contactFetch('https://wcordelo.com/api/contact/status', {
    method: 'GET',
    headers: { Origin: 'https://evil.example' },
  });
  expect(denied.status).toBe(200);
  expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
});

test.each([new TypeError('network failed'), new DOMException('request timed out', 'TimeoutError')])(
  'delivery network failure returns a controlled response: %s',
  async (error) => {
    globalThis.fetch = mock(async () => {
      throw error;
    }) as unknown as typeof fetch;
    const response = await worker.fetch(
      new Request('https://wcordelo.com/api/contact', { method: 'POST', headers: jsonHeaders(), body: validContact }),
      configuredEnv,
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'Failed to send email' });
  },
);

test('delivery provider rejection does not expose provider details', async () => {
  globalThis.fetch = mock(async () => Response.json({ message: 'private provider detail' }, { status: 403 })) as unknown as typeof fetch;
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', { method: 'POST', headers: jsonHeaders(), body: validContact }),
    configuredEnv,
  );
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'Failed to send email' });
});

test.each([
  ['missing', undefined],
  ['null', 'null'],
  ['malformed', 'https://'],
  ['foreign', 'https://attacker.test'],
] as const)('POST rejects %s Origin with 403 and no ACAO', async (_label, origin) => {
  const headers = { 'Content-Type': 'application/json', ...(origin === undefined ? {} : { Origin: origin }) };
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers, body: validContact },
    configuredEnv,
  );
  expect(response.status).toBe(403);
  expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  expect(outbound).not.toHaveBeenCalled();
});

test('loopback Origin is accepted only when the request URL hostname is loopback', async () => {
  const loopback = await contactFetch(
    'http://127.0.0.1:3001/api/contact',
    { method: 'POST', headers: jsonHeaders('http://127.0.0.1:5173'), body: validContact },
    configuredEnv,
  );
  expect(loopback.status).toBe(200);

  const production = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders('http://localhost:5173'), body: validContact },
    configuredEnv,
  );
  expect(production.status).toBe(403);
  expect(production.headers.get('Access-Control-Allow-Origin')).toBeNull();
});

test('ALLOWED_ORIGINS exact entries are honored and invalid entries are ignored', async () => {
  const allowed = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders('https://preview.example'), body: validContact },
    { ...configuredEnv, ALLOWED_ORIGINS: ' https://preview.example , https://preview.example/path, not-an-origin ' },
  );
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://preview.example');

  const rejected = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders('https://other.example'), body: validContact },
    { ...configuredEnv, ALLOWED_ORIGINS: 'https://preview.example' },
  );
  expect(rejected.status).toBe(403);
});

test.each([undefined, 'text/plain', 'application/jsonp'])('POST rejects missing or non-JSON Content-Type %s with 415', async (contentType) => {
  const headers: Record<string, string> = { Origin: ALLOWED_ORIGIN };
  if (contentType) headers['Content-Type'] = contentType;
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers, body: validContact },
    configuredEnv,
  );
  expect(response.status).toBe(415);
  expect(outbound).not.toHaveBeenCalled();
});

test('POST accepts application/json with a charset parameter', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: { Origin: ALLOWED_ORIGIN, 'Content-Type': 'Application/JSON; charset=utf-8' },
      body: validContact,
    },
    configuredEnv,
  );
  expect(response.status).toBe(200);
});

test('POST fast-fails 413 when Content-Length exceeds the 32 KiB cap', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: { ...jsonHeaders(), 'Content-Length': String(CONTACT_BODY_MAX_BYTES + 1) },
      body: validContact,
    },
    configuredEnv,
  );
  expect(response.status).toBe(413);
  expect(outbound).not.toHaveBeenCalled();
});

test('POST streams a >32 KiB body without Content-Length, cancels early, and returns 413', async () => {
  let produced = 0;
  let cancelled = false;
  const chunk = new Uint8Array(10_000).fill(0x61);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      produced += 1;
      if (produced > 8) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });

  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(),
      body: stream,
      duplex: 'half',
    },
    configuredEnv,
  );
  expect(response.status).toBe(413);
  expect(cancelled).toBe(true);
  expect(produced).toBeLessThan(8);
  expect(outbound).not.toHaveBeenCalled();
});

test('POST accepts a multibyte UTF-8 body of exactly 32768 bytes and rejects 32769', async () => {
  const envelope = { ...validFields, pad: '' };
  const base = JSON.stringify(envelope);
  const encoder = new TextEncoder();
  const baseBytes = encoder.encode(base).byteLength;
  const padChar = 'é';
  const padBytes = encoder.encode(padChar).byteLength;
  expect(padBytes).toBe(2);

  const fill = (target: number) => {
    const remaining = target - baseBytes;
    const chars = Math.floor(remaining / padBytes);
    const extraAscii = remaining - chars * padBytes;
    return JSON.stringify({ ...validFields, pad: padChar.repeat(chars) + 'x'.repeat(extraAscii) });
  };

  const exact = fill(CONTACT_BODY_MAX_BYTES);
  expect(encoder.encode(exact).byteLength).toBe(CONTACT_BODY_MAX_BYTES);
  const exactResponse = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders(), body: exact },
    configuredEnv,
  );
  expect(exactResponse.status).toBe(200);

  const over = fill(CONTACT_BODY_MAX_BYTES + 1);
  expect(encoder.encode(over).byteLength).toBe(CONTACT_BODY_MAX_BYTES + 1);
  const overResponse = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders(), body: over },
    configuredEnv,
  );
  expect(overResponse.status).toBe(413);
});

test('POST returns 400 for invalid UTF-8 and for a missing body stream', async () => {
  const invalid = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders(), body: new Uint8Array([0xff, 0xfe, 0xfd]) },
    configuredEnv,
  );
  expect(invalid.status).toBe(400);

  const empty = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders() },
    configuredEnv,
  );
  expect(empty.status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});

test.each([
  ['populated string', 'http://spam.test'],
  ['non-string', 12],
] as const)('honeypot %s returns 400 without sending', async (_label, value) => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, [CONTACT_HONEYPOT_FIELD]: value }),
    },
    configuredEnv,
  );
  expect(response.status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});

test('blank honeypot string is ignored', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, [CONTACT_HONEYPOT_FIELD]: '   ' }),
    },
    configuredEnv,
  );
  expect(response.status).toBe(200);
});

function headerValue(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return found ? found[1] : null;
  }
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((item) => item.toLowerCase() === name.toLowerCase());
  return key ? record[key] : null;
}

test('JSON body UUID is forwarded as Resend Idempotency-Key', async () => {
  const key = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
  const fetchMock = mock(async (_input: unknown, init?: RequestInit) => {
    expect(headerValue(init?.headers, 'Idempotency-Key')).toBe(key.toLowerCase());
    return Response.json({ id: 'unit-test-id' });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, idempotencyKey: key }),
    }),
    configuredEnv,
  );
  expect(response.status).toBe(200);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('Idempotency-Key request header UUID is forwarded to Resend', async () => {
  const key = '123e4567-e89b-12d3-a456-426614174000';
  const fetchMock = mock(async (_input: unknown, init?: RequestInit) => {
    expect(headerValue(init?.headers, 'Idempotency-Key')).toBe(key);
    return Response.json({ id: 'unit-test-id' });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'Idempotency-Key': key }),
      body: validContact,
    }),
    configuredEnv,
  );
  expect(response.status).toBe(200);
});

test('invalid Idempotency-Key format returns 400', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, idempotencyKey: 'not-a-uuid' }),
    },
    configuredEnv,
  );
  expect(response.status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});

test('mismatched body and header Idempotency-Key returns 400', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'Idempotency-Key': '123e4567-e89b-12d3-a456-426614174000' }),
      body: JSON.stringify({ ...validFields, idempotencyKey: '123e4567-e89b-12d3-a456-426614174001' }),
    },
    configuredEnv,
  );
  expect(response.status).toBe(400);
  expect(outbound).not.toHaveBeenCalled();
});

test('matching body and header Idempotency-Key is accepted case-insensitively', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'Idempotency-Key': '123E4567-E89B-12D3-A456-426614174000' }),
      body: JSON.stringify({ ...validFields, idempotencyKey: '123e4567-e89b-12d3-a456-426614174000' }),
    },
    configuredEnv,
  );
  expect(response.status).toBe(200);
});

async function postFromIp(ip: string | undefined, requestEnv: Record<string, unknown> = configuredEnv) {
  return contactFetch(
    'https://wcordelo.com/api/contact',
    {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, ip ? { 'CF-Connecting-IP': ip } : {}),
      body: validContact,
    },
    requestEnv,
  );
}

test('rate limiter allows 5 sends then returns 429 with Retry-After', async () => {
  for (let i = 0; i < 5; i++) {
    expect((await postFromIp('203.0.113.10')).status).toBe(200);
  }
  const blocked = await postFromIp('203.0.113.10');
  expect(blocked.status).toBe(429);
  expect(Number(blocked.headers.get('Retry-After'))).toBeGreaterThan(0);
  expect(outbound).toHaveBeenCalledTimes(5);
});

test('missing delivery config returns 500 before consuming a rate-limit slot', async () => {
  for (let i = 0; i < 6; i++) {
    expect((await postFromIp('203.0.113.11', env)).status).toBe(500);
  }
  expect(outbound).not.toHaveBeenCalled();
});

test('IPv6 addresses in the same /64 share a bucket and different prefixes do not', async () => {
  for (let i = 0; i < 5; i++) {
    expect((await postFromIp('2001:db8::1')).status).toBe(200);
  }
  expect((await postFromIp('2001:0db8:0000:0000::abcd')).status).toBe(429);
  expect((await postFromIp('2001:db8:0:1::1')).status).toBe(200);
});

test('IPv4-mapped IPv6 shares the IPv4 bucket', async () => {
  for (let i = 0; i < 5; i++) {
    expect((await postFromIp('198.51.100.20')).status).toBe(200);
  }
  expect((await postFromIp('::ffff:198.51.100.20')).status).toBe(429);
});

test('hex IPv4-mapped IPv6 shares the IPv4 bucket', async () => {
  for (let i = 0; i < 5; i++) {
    expect((await postFromIp('198.51.100.7')).status).toBe(200);
  }
  expect((await postFromIp('::ffff:c633:6407')).status).toBe(429);
});

test('bounded eviction at >1000 keys drops oldest entries without wiping an active bucket', async () => {
  for (let i = 0; i < 999; i++) {
    const ip = `198.51.${Math.floor(i / 256)}.${i % 256}`;
    expect((await postFromIp(ip)).status).toBe(200);
  }

  const hotIp = '192.0.2.1';
  for (let i = 0; i < 5; i++) {
    expect((await postFromIp(hotIp)).status).toBe(200);
  }
  expect((await postFromIp(hotIp)).status).toBe(429);

  expect((await postFromIp('203.0.113.200')).status).toBe(200);
  expect((await postFromIp(hotIp)).status).toBe(429);
}, 30_000);

test('overlapping Resend failure refunds only its own slot across the window boundary', async () => {
  let now = 0;
  setContactRateLimitNowForTests(() => now);

  let releaseSlow: (() => void) | undefined;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  let resendCalls = 0;
  globalThis.fetch = mock(async () => {
    resendCalls += 1;
    if (resendCalls === 1) {
      await slowGate;
      return Response.json({ message: 'unavailable' }, { status: 503 });
    }
    return Response.json({ id: 'unit-test-id' });
  }) as unknown as typeof fetch;

  const slow = worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.50' }),
      body: validContact,
    }),
    configuredEnv,
  );

  for (let i = 0; i < 50 && resendCalls < 1; i++) {
    await Promise.resolve();
  }
  expect(resendCalls).toBe(1);

  now = 5 * 60 * 1000;
  for (let i = 0; i < 4; i++) {
    const later = await worker.fetch(
      new Request('https://wcordelo.com/api/contact', {
        method: 'POST',
        headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.50' }),
        body: validContact,
      }),
      configuredEnv,
    );
    expect(later.status).toBe(200);
  }

  releaseSlow?.();
  expect((await slow).status).toBe(502);

  now = 10 * 60 * 1000 + 1;
  const fifthLive = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.50' }),
      body: validContact,
    }),
    configuredEnv,
  );
  expect(fifthLive.status).toBe(200);

  const blocked = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.50' }),
      body: validContact,
    }),
    configuredEnv,
  );
  expect(blocked.status).toBe(429);
});

test('Resend 5xx refunds the reserved slot so a retry can succeed', async () => {
  let calls = 0;
  globalThis.fetch = mock(async () => {
    calls += 1;
    if (calls === 1) return Response.json({ message: 'unavailable' }, { status: 503 });
    return Response.json({ id: 'unit-test-id' });
  }) as unknown as typeof fetch;

  const first = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.30' }),
      body: validContact,
    }),
    configuredEnv,
  );
  expect(first.status).toBe(502);

  for (let i = 0; i < 5; i++) {
    const retry = await worker.fetch(
      new Request('https://wcordelo.com/api/contact', {
        method: 'POST',
        headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.30' }),
        body: validContact,
      }),
      configuredEnv,
    );
    expect(retry.status).toBe(200);
  }
});

function turnstileEnv() {
  return { ...configuredEnv, TURNSTILE_SECRET_KEY: 'turnstile-test-secret' };
}

function mockTurnstileAndResend(siteverify: () => Promise<Response> | Response) {
  const fetchMock = mock(async (input: unknown) => {
    const url = String(input);
    if (url.includes('challenges.cloudflare.com/turnstile')) return siteverify();
    if (url.includes('api.resend.com')) return Response.json({ id: 'unit-test-id' });
    throw new Error(`unexpected fetch ${url}`);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

test('unset Turnstile secret skips verification', async () => {
  const response = await contactFetch(
    'https://wcordelo.com/api/contact',
    { method: 'POST', headers: jsonHeaders(), body: validContact },
    configuredEnv,
  );
  expect(response.status).toBe(200);
  expect(outbound).toHaveBeenCalledTimes(1);
});

test.each([
  ['missing token', { ...validFields }],
  ['empty token', { ...validFields, turnstileToken: '   ' }],
  ['non-string token', { ...validFields, turnstileToken: 1 }],
] as const)('configured Turnstile rejects %s with 403', async (_label, body) => {
  mockTurnstileAndResend(() => Response.json({ success: true, hostname: 'wcordelo.com', action: 'contact' }));
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify(body),
    }),
    turnstileEnv(),
  );
  expect(response.status).toBe(403);
});

test.each([
  ['success false', { success: false, hostname: 'wcordelo.com', action: 'contact' }],
  ['wrong hostname', { success: true, hostname: 'evil.example', action: 'contact' }],
  ['wrong action', { success: true, hostname: 'wcordelo.com', action: 'login' }],
] as const)('configured Turnstile rejects %s with 403', async (_label, payload) => {
  const fetchMock = mockTurnstileAndResend(() => Response.json(payload));
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, turnstileToken: 'token-1' }),
    }),
    turnstileEnv(),
  );
  expect(response.status).toBe(403);
  expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('api.resend.com'))).toBe(false);
});

test('Turnstile timeout or network error fails closed with 403', async () => {
  mockTurnstileAndResend(() => {
    throw new DOMException('timed out', 'TimeoutError');
  });
  const response = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(),
      body: JSON.stringify({ ...validFields, turnstileToken: 'token-1' }),
    }),
    turnstileEnv(),
  );
  expect(response.status).toBe(403);
});

test('valid Turnstile response allows send and Turnstile failure does not refund the rate-limit slot', async () => {
  mockTurnstileAndResend(() => Response.json({ success: true, hostname: 'wcordelo.com', action: 'contact' }));
  const ok = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.40' }),
      body: JSON.stringify({ ...validFields, turnstileToken: 'token-ok' }),
    }),
    turnstileEnv(),
  );
  expect(ok.status).toBe(200);

  mockTurnstileAndResend(() => Response.json({ success: false, hostname: 'wcordelo.com', action: 'contact' }));
  for (let i = 0; i < 4; i++) {
    const failed = await worker.fetch(
      new Request('https://wcordelo.com/api/contact', {
        method: 'POST',
        headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.40' }),
        body: JSON.stringify({ ...validFields, turnstileToken: 'token-bad' }),
      }),
      turnstileEnv(),
    );
    expect(failed.status).toBe(403);
  }

  mockTurnstileAndResend(() => Response.json({ success: true, hostname: 'wcordelo.com', action: 'contact' }));
  const blocked = await worker.fetch(
    new Request('https://wcordelo.com/api/contact', {
      method: 'POST',
      headers: jsonHeaders(ALLOWED_ORIGIN, { 'CF-Connecting-IP': '203.0.113.40' }),
      body: JSON.stringify({ ...validFields, turnstileToken: 'token-ok' }),
    }),
    turnstileEnv(),
  );
  expect(blocked.status).toBe(429);
});
