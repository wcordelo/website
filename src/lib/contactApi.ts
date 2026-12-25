import { CONTACT_HONEYPOT_FIELD } from './contactFormValidation';

export type ContactPayload = {
  name: string;
  email: string;
  topic: string;
  message: string;
  [CONTACT_HONEYPOT_FIELD]?: string;
  idempotencyKey?: string;
  turnstileToken?: string;
};

export async function submitContactForm(payload: ContactPayload): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = (import.meta.env?.VITE_CONTACT_API_BASE ?? '').replace(/\/$/, '');
  const url = `${base}/api/contact`;
  const body: ContactPayload = {
    name: payload.name,
    email: payload.email,
    topic: payload.topic,
    message: payload.message,
    [CONTACT_HONEYPOT_FIELD]: payload[CONTACT_HONEYPOT_FIELD] ?? '',
    ...(payload.idempotencyKey ? { idempotencyKey: payload.idempotencyKey } : {}),
    ...(payload.turnstileToken?.trim() ? { turnstileToken: payload.turnstileToken } : {}),
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    const devHint =
      import.meta.env?.DEV && !(import.meta.env?.VITE_CONTACT_API_BASE ?? '').trim()
        ? ' Start the contact API with `bun run dev` (recommended) or `bun run dev:api` in another terminal.'
        : '';
    return { ok: false, error: `Could not reach the server.${devHint}` };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: res.ok ? 'Unexpected response' : 'Request failed' };
  }

  if (!res.ok) {
    const msg =
      typeof data === 'object' && data !== null && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'Could not send message';
    return { ok: false, error: msg };
  }

  if (typeof data !== 'object' || data === null || !('ok' in data) || data.ok !== true) {
    return { ok: false, error: 'Unexpected response' };
  }
  return { ok: true };
}

export async function getContactAvailability(): Promise<boolean | null> {
  const base = (import.meta.env?.VITE_CONTACT_API_BASE ?? '').replace(/\/$/, '');
  try {
    const response = await fetch(`${base}/api/contact/status`, { signal: AbortSignal.timeout(8000), cache: 'no-store' });
    const data = await response.json();
    return response.ok && data !== null && typeof data === 'object' && typeof data.available === 'boolean' ? data.available : null;
  } catch {
    return null;
  }
}
