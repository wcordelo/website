import { CONTACT_HONEYPOT_FIELD, validateContactFields } from '../src/lib/contactFormValidation';

export type ContactEnv = {
  RESEND_API_KEY?: string;
  CONTACT_INBOX_EMAIL?: string;
  RESEND_FROM_EMAIL?: string;
  ALLOWED_ORIGINS?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Cloudflare Workers rate limiting binding (wrangler.jsonc `ratelimits`). Optional: unit tests and Bun dev run without it. */
  CONTACT_RATE_LIMITER?: RateLimitBinding;
};

export type RateLimitBinding = { limit(options: { key: string }): Promise<{ success: boolean }> };

/** Must match the `simple.period` of CONTACT_RATE_LIMITER in wrangler.jsonc. */
const RATE_LIMIT_BINDING_PERIOD_SECONDS = 60;

export const CONTACT_BODY_MAX_BYTES = 32 * 1024;

const PRODUCTION_ORIGIN = 'https://wcordelo.com';
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAP_MAX = 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

type RateEntry = { stamp: number };
type RateBucket = { entries: RateEntry[] };
type RateReservation = { key: string; bucket: RateBucket; entry: RateEntry };

// Best-effort in-isolate limiter only. Cloudflare WAF rate limiting on /api/contact
// is the authoritative edge control; isolate memory is not shared across colos.
const rateLimitBuckets = new Map<string, RateBucket>();
let rateLimitNow = () => Date.now();

/** Test-only: isolate unit tests from leftover limiter state. */
export function resetContactProtectionForTests(): void {
  rateLimitBuckets.clear();
  rateLimitNow = () => Date.now();
}

/** Test-only: freeze or advance the limiter clock. */
export function setContactRateLimitNowForTests(now: number | (() => number)): void {
  rateLimitNow = typeof now === 'function' ? now : () => now;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseExactOrigin(value: string): URL | null {
  if (!value || value === 'null') return null;
  try {
    const url = new URL(value);
    if (url.origin !== value) return null;
    if (url.username || url.password) return null;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

function configuredOrigins(env: ContactEnv): Set<string> {
  const origins = new Set<string>();
  for (const part of (env.ALLOWED_ORIGINS ?? '').split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const parsed = parseExactOrigin(trimmed);
    if (parsed) origins.add(parsed.origin);
  }
  return origins;
}

function requestHostname(req: Request): string {
  try {
    return new URL(req.url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function isAllowedOrigin(originHeader: string | null, req: Request, env: ContactEnv): originHeader is string {
  if (!originHeader) return false;
  const parsed = parseExactOrigin(originHeader);
  if (!parsed) return false;
  if (parsed.origin === PRODUCTION_ORIGIN) return true;
  if (configuredOrigins(env).has(parsed.origin)) return true;
  return isLoopbackHostname(parsed.hostname) && isLoopbackHostname(requestHostname(req));
}

function corsHeaders(origin: string, methods: string): HeadersInit {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key',
    Vary: 'Origin',
  };
}

function jsonResponse(body: unknown, status: number, origin: string | null, extra: HeadersInit = {}): Response {
  const headers = new Headers(extra);
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
  }
  return Response.json(body, { status, headers });
}

function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  const mime = header.split(';')[0]?.trim().toLowerCase();
  return mime === 'application/json';
}

async function readCappedBody(req: Request): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413 }> {
  const contentLength = req.headers.get('content-length');
  if (contentLength !== null && /^\d+$/.test(contentLength.trim())) {
    if (Number(contentLength.trim()) > CONTACT_BODY_MAX_BYTES) return { ok: false, status: 413 };
  }

  if (req.body === null) return { ok: false, status: 400 };

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > CONTACT_BODY_MAX_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, status: 400 };
  }
}

function parseIpv4(ip: string): string | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    nums.push(value);
  }
  return nums.join('.');
}

function expandIpv6(ip: string): number[] | null {
  let input = ip.toLowerCase();
  if (input.includes('.')) {
    const lastColon = input.lastIndexOf(':');
    if (lastColon < 0) return null;
    const mapped = parseIpv4(input.slice(lastColon + 1));
    if (!mapped) return null;
    const [a, b, c, d] = mapped.split('.').map(Number);
    input = `${input.slice(0, lastColon)}:${(((a ?? 0) << 8) | (b ?? 0)).toString(16)}:${(((c ?? 0) << 8) | (d ?? 0)).toString(16)}`;
  }

  const halves = input.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const parts = side.split(':');
    const values: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      values.push(Number.parseInt(part, 16));
    }
    return values;
  };

  if (halves.length === 1) {
    const parts = parseSide(halves[0] ?? '');
    return parts && parts.length === 8 ? parts : null;
  }

  const left = parseSide(halves[0] ?? '');
  const right = parseSide(halves[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function canonicalizeClientKey(header: string | null): string {
  const raw = header?.trim() ?? '';
  if (!raw) return 'unknown';
  const ipv4 = parseIpv4(raw);
  if (ipv4) return ipv4;
  const hextets = expandIpv6(raw);
  if (!hextets) return raw.toLowerCase();
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff
  ) {
    const hi = hextets[6] ?? 0;
    const lo = hextets[7] ?? 0;
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  return hextets
    .slice(0, 4)
    .map((part) => part.toString(16))
    .join(':');
}

function pruneBucket(bucket: RateBucket, now: number): void {
  bucket.entries = bucket.entries.filter((entry) => now - entry.stamp < RATE_LIMIT_WINDOW_MS);
}

function pruneExpiredEntries(now: number): void {
  for (const [key, bucket] of rateLimitBuckets) {
    pruneBucket(bucket, now);
    if (bucket.entries.length === 0) rateLimitBuckets.delete(key);
  }
}

function evictOldestEntries(): void {
  while (rateLimitBuckets.size >= RATE_LIMIT_MAP_MAX) {
    const oldest = rateLimitBuckets.keys().next().value;
    if (oldest === undefined) break;
    rateLimitBuckets.delete(oldest);
  }
}

function reserveRateLimitSlot(key: string): { ok: true; reservation: RateReservation } | { ok: false; retryAfter: number } {
  const now = rateLimitNow();
  const entry: RateEntry = { stamp: now };
  const existing = rateLimitBuckets.get(key);
  if (existing) {
    pruneBucket(existing, now);
    if (existing.entries.length >= RATE_LIMIT_MAX) {
      const oldest = existing.entries[0]?.stamp ?? now;
      return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000)) };
    }
    existing.entries.push(entry);
    return { ok: true, reservation: { key, bucket: existing, entry } };
  }

  if (rateLimitBuckets.size >= RATE_LIMIT_MAP_MAX) {
    pruneExpiredEntries(now);
    if (rateLimitBuckets.size >= RATE_LIMIT_MAP_MAX) evictOldestEntries();
  }

  const bucket: RateBucket = { entries: [entry] };
  rateLimitBuckets.set(key, bucket);
  return { ok: true, reservation: { key, bucket, entry } };
}

function refundRateLimitSlot(reservation: RateReservation): void {
  const current = rateLimitBuckets.get(reservation.key);
  if (current !== reservation.bucket) return;
  const index = reservation.bucket.entries.indexOf(reservation.entry);
  if (index < 0) return;
  reservation.bucket.entries.splice(index, 1);
  if (reservation.bucket.entries.length === 0) rateLimitBuckets.delete(reservation.key);
}

function allowedTurnstileHostnames(req: Request, env: ContactEnv): Set<string> {
  const hostnames = new Set<string>(['wcordelo.com']);
  for (const origin of configuredOrigins(env)) {
    hostnames.add(new URL(origin).hostname.toLowerCase());
  }
  if (isLoopbackHostname(requestHostname(req))) {
    hostnames.add('localhost');
    hostnames.add('127.0.0.1');
  }
  return hostnames;
}

async function verifyTurnstile(
  secret: string,
  token: string,
  remoteIp: string | undefined,
  req: Request,
  env: ContactEnv,
): Promise<boolean> {
  const body = new URLSearchParams();
  body.set('secret', secret);
  body.set('response', token);
  if (remoteIp) body.set('remoteip', remoteIp);

  let res: Response;
  try {
    res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return false;
  }

  if (!res.ok) return false;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return false;
  }

  if (typeof data !== 'object' || data === null) return false;
  const rec = data as { success?: unknown; action?: unknown; hostname?: unknown };
  if (rec.success !== true) return false;
  if (rec.action !== 'contact') return false;
  if (typeof rec.hostname !== 'string') return false;
  return allowedTurnstileHostnames(req, env).has(rec.hostname.toLowerCase()) && rec.hostname === rec.hostname.toLowerCase();
}

type SendResult = { ok: true; id: string | null } | { ok: false; reason: 'error' | 'in_progress' | 'key_conflict' };

/** Edge limiter first; a binding outage falls back to the isolate limiter rather than closing the form. */
async function edgeRateLimitAllows(binding: RateLimitBinding | undefined, key: string): Promise<boolean> {
  if (!binding) return true;
  try {
    const { success } = await binding.limit({ key });
    return success;
  } catch {
    console.error('Rate limit binding failed; using the isolate limiter only');
    return true;
  }
}

/** Email header values must be single-line; collapse CR, LF and other whitespace runs. */
function headerSafe(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

async function sendViaResend(
  apiKey: string,
  params: { from: string; to: string; replyTo: string; subject: string; html: string; idempotencyKey?: string },
): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(params.idempotencyKey ? { 'Idempotency-Key': params.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        from: params.from,
        to: [params.to],
        reply_to: params.replyTo,
        subject: params.subject,
        html: params.html,
      }),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    console.error('Email delivery request failed');
    return { ok: false, reason: 'error' };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    console.error('Email delivery provider returned status:', res.status);
    if (res.status === 409 && typeof data === 'object' && data !== null) {
      const name = (data as { name?: unknown }).name;
      if (name === 'concurrent_idempotent_requests') return { ok: false, reason: 'in_progress' };
      if (name === 'invalid_idempotent_request') return { ok: false, reason: 'key_conflict' };
    }
    return { ok: false, reason: 'error' };
  }

  const id =
    typeof data === 'object' && data !== null && 'id' in data && typeof (data as { id: unknown }).id === 'string'
      ? (data as { id: string }).id
      : null;
  return { ok: true, id };
}

function resolveIdempotencyKey(bodyValue: unknown, headerValue: string | null): { ok: true; key?: string } | { ok: false } {
  const bodyPresent = bodyValue !== undefined;
  const headerPresent = headerValue !== null && headerValue !== '';
  if (bodyPresent && typeof bodyValue !== 'string') return { ok: false };
  const bodyKey = typeof bodyValue === 'string' ? bodyValue : undefined;
  if (bodyKey !== undefined && headerPresent && bodyKey.toLowerCase() !== headerValue.toLowerCase()) return { ok: false };
  const raw = bodyKey ?? (headerPresent ? headerValue : undefined);
  if (raw === undefined) return { ok: true };
  if (!UUID_RE.test(raw)) return { ok: false };
  return { ok: true, key: raw.toLowerCase() };
}

export async function handleContactRequest(req: Request, env: ContactEnv): Promise<Response> {
  const url = new URL(req.url);
  const isContact = url.pathname === '/api/contact';
  const isStatus = url.pathname === '/api/contact/status';

  if (!isContact && !isStatus) {
    return new Response('Not Found', { status: 404 });
  }

  if (req.method === 'OPTIONS') {
    const origin = req.headers.get('origin');
    if (!isAllowedOrigin(origin, req, env)) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin, isStatus ? 'GET, OPTIONS' : 'POST, OPTIONS'),
    });
  }

  if (isStatus && req.method === 'GET') {
    const originHeader = req.headers.get('origin');
    const allowedOrigin = isAllowedOrigin(originHeader, req, env) ? originHeader : null;
    return jsonResponse(
      { available: Boolean(env.RESEND_API_KEY && env.CONTACT_INBOX_EMAIL) },
      200,
      allowedOrigin,
      { 'Cache-Control': 'no-store' },
    );
  }

  if (isContact && req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST, OPTIONS' } });
  }

  if (!isContact) {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, OPTIONS' } });
  }

  const originHeader = req.headers.get('origin');
  if (!isAllowedOrigin(originHeader, req, env)) {
    return new Response('Forbidden', { status: 403 });
  }
  const origin = originHeader;

  if (!isJsonContentType(req.headers.get('content-type'))) {
    return jsonResponse({ error: 'Unsupported Media Type' }, 415, origin);
  }

  const rawBody = await readCappedBody(req);
  if (!rawBody.ok) {
    return jsonResponse({ error: rawBody.status === 413 ? 'Payload too large' : 'Invalid body' }, rawBody.status, origin);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody.text);
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, origin);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'Invalid body' }, 400, origin);
  }

  const rec = body as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(rec, CONTACT_HONEYPOT_FIELD)) {
    const honeypot = rec[CONTACT_HONEYPOT_FIELD];
    if (typeof honeypot !== 'string' || honeypot.trim() !== '') {
      return jsonResponse({ error: 'Invalid body' }, 400, origin);
    }
  }

  const name = typeof rec.name === 'string' ? rec.name.trim() : '';
  const email = typeof rec.email === 'string' ? rec.email.trim() : '';
  const topic = typeof rec.topic === 'string' ? rec.topic.trim() : '';
  const message = typeof rec.message === 'string' ? rec.message.trim() : '';

  const invalidField = Object.keys(validateContactFields({ name, email, topic, message }))[0];
  if (invalidField) {
    return jsonResponse({ error: `Invalid ${invalidField}` }, 400, origin);
  }

  const idempotency = resolveIdempotencyKey(rec.idempotencyKey, req.headers.get('idempotency-key'));
  if (!idempotency.ok) {
    return jsonResponse({ error: 'Invalid idempotency key' }, 400, origin);
  }

  if (!env.RESEND_API_KEY) {
    console.error('RESEND_API_KEY is not set');
    return jsonResponse({ error: 'Message delivery is temporarily unavailable. Please try again later.' }, 500, origin);
  }

  const to = env.CONTACT_INBOX_EMAIL;
  if (!to) {
    console.error('CONTACT_INBOX_EMAIL is not set');
    return jsonResponse({ error: 'Message delivery is temporarily unavailable. Please try again later.' }, 500, origin);
  }

  const clientIpHeader = req.headers.get('cf-connecting-ip');
  const clientKey = canonicalizeClientKey(clientIpHeader);
  if (!(await edgeRateLimitAllows(env.CONTACT_RATE_LIMITER, `${url.pathname}:${clientKey}`))) {
    return jsonResponse({ error: 'Too many requests' }, 429, origin, {
      'Retry-After': String(RATE_LIMIT_BINDING_PERIOD_SECONDS),
    });
  }
  const reserved = reserveRateLimitSlot(clientKey);
  if (!reserved.ok) {
    return jsonResponse({ error: 'Too many requests' }, 429, origin, { 'Retry-After': String(reserved.retryAfter) });
  }

  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim() ?? '';
  if (turnstileSecret) {
    const token = rec.turnstileToken;
    if (typeof token !== 'string' || token.trim() === '') {
      return jsonResponse({ error: 'Forbidden' }, 403, origin);
    }
    const verified = await verifyTurnstile(turnstileSecret, token.trim(), clientIpHeader?.trim() || undefined, req, env);
    if (!verified) {
      return jsonResponse({ error: 'Forbidden' }, 403, origin);
    }
  }

  const from = env.RESEND_FROM_EMAIL ?? 'onboarding@resend.dev'; // pragma: allowlist secret

  const html = `
      <p><strong>Name:</strong> ${escapeHtml(name)}</p>
      <p><strong>Reply to:</strong> <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>
      <p><strong>Topic:</strong> ${escapeHtml(topic)}</p>
      <hr />
      <pre style="white-space:pre-wrap;font-family:system-ui,sans-serif;">${escapeHtml(message)}</pre>
    `;

  const sent = await sendViaResend(env.RESEND_API_KEY, {
    from,
    to,
    replyTo: email,
    subject: headerSafe(`[Portfolio contact] ${topic} — ${name}`),
    html,
    idempotencyKey: idempotency.key,
  });

  if (!sent.ok) {
    if (sent.reason === 'in_progress') {
      // The same submission is already being sent; the first request delivers it.
      return jsonResponse({ ok: true, pending: true }, 202, origin);
    }
    refundRateLimitSlot(reserved.reservation);
    if (sent.reason === 'key_conflict') {
      return jsonResponse({ error: 'This message changed after it was sent. Please reload the page and try again.' }, 409, origin);
    }
    return jsonResponse({ error: 'Failed to send email' }, 502, origin);
  }

  return jsonResponse({ ok: true, id: sent.id }, 200, origin);
}
