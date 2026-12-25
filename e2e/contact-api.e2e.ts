import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { CONTACT_HONEYPOT_FIELD } from '../src/lib/contactFormValidation';

const API_BASE = 'http://127.0.0.1:3001';
const LOCAL_ORIGIN = 'http://127.0.0.1:5173';
const validPayload = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  topic: 'Just saying hi',
  message: 'This message is long enough for validation.',
};

test.describe('contact API', () => {
  test('returns 400 for invalid payload', async ({ request }) => {
    const res = await request.post(`${API_BASE}/api/contact`, {
      headers: { Origin: LOCAL_ORIGIN },
      data: { name: 'x', email: 'bad', topic: 'Just saying hi', message: 'short' },
    });

    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty('error');

    writeFileSync(
      resolve('e2e/artifacts/contact-api-invalid.json'),
      `${JSON.stringify({ status: res.status(), body }, null, 2)}\n`,
    );
  });

  test('returns 400 for unknown topic', async ({ request }) => {
    const res = await request.post(`${API_BASE}/api/contact`, {
      headers: { Origin: LOCAL_ORIGIN },
      data: {
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        topic: 'Not a real topic',
        message: 'This message is long enough for validation.',
      },
    });

    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/topic/i);
  });

  test('handles CORS preflight', async ({ request }) => {
    const res = await request.fetch(`${API_BASE}/api/contact`, {
      method: 'OPTIONS',
      headers: { Origin: LOCAL_ORIGIN },
    });
    expect(res.status()).toBe(204);
    expect(res.headers()['access-control-allow-origin']).toBe(LOCAL_ORIGIN);
    expect(res.headers()['vary']).toMatch(/Origin/i);
    expect(res.headers()['access-control-allow-headers']).toMatch(/Idempotency-Key/i);
  });

  test('rejects missing and foreign Origin with 403', async ({ request }) => {
    const missing = await request.post(`${API_BASE}/api/contact`, { data: validPayload });
    expect(missing.status()).toBe(403);
    expect(missing.headers()['access-control-allow-origin']).toBeUndefined();

    const foreign = await request.post(`${API_BASE}/api/contact`, {
      headers: { Origin: 'https://evil.example' },
      data: validPayload,
    });
    expect(foreign.status()).toBe(403);
    expect(foreign.headers()['access-control-allow-origin']).toBeUndefined();

    writeFileSync(
      resolve('e2e/artifacts/contact-api-origin.json'),
      `${JSON.stringify({ missing: missing.status(), foreign: foreign.status() }, null, 2)}\n`,
    );
  });

  test('returns 415 for non-JSON Content-Type', async ({ request }) => {
    const res = await request.fetch(`${API_BASE}/api/contact`, {
      method: 'POST',
      headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'text/plain' },
      data: JSON.stringify(validPayload),
    });
    expect(res.status()).toBe(415);
    writeFileSync(
      resolve('e2e/artifacts/contact-api-unsupported-media.json'),
      `${JSON.stringify({ status: res.status() }, null, 2)}\n`,
    );
  });

  test('returns 400 when the honeypot is populated', async ({ request }) => {
    const res = await request.post(`${API_BASE}/api/contact`, {
      headers: { Origin: LOCAL_ORIGIN },
      data: { ...validPayload, [CONTACT_HONEYPOT_FIELD]: 'bot-filled' },
    });
    expect(res.status()).toBe(400);
    writeFileSync(
      resolve('e2e/artifacts/contact-api-honeypot.json'),
      `${JSON.stringify({ status: res.status(), field: CONTACT_HONEYPOT_FIELD }, null, 2)}\n`,
    );
  });

  test('returns 413 for a streamed body over 32 KiB without Content-Length', async () => {
    let produced = 0;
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
    });

    const res = await fetch(`${API_BASE}/api/contact`, {
      method: 'POST',
      headers: { Origin: LOCAL_ORIGIN, 'Content-Type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    expect(res.status).toBe(413);
    writeFileSync(
      resolve('e2e/artifacts/contact-api-oversize.json'),
      `${JSON.stringify({ status: res.status, producedChunks: produced }, null, 2)}\n`,
    );
  });
});
