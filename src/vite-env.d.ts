/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SITE_URL?: string;
  /** Base URL for POST /api/contact when not same-origin (no trailing slash) */
  readonly VITE_CONTACT_API_BASE?: string;
  /** Public Cloudflare Turnstile site key for the contact form. Unset: no widget. */
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
