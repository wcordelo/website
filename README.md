# Portfolio

Personal site for William Lopez-Cordero. Vite, React 19, TypeScript, and plain CSS (design tokens in `src/styles/`). Content for metrics, disciplines, timeline, case studies, and consulting largely lives in **`src/data/resume.json`**.

## Setup

```bash
bun install
```

Dependencies are locked with **`bun.lock`**. **`package-lock.json`** is ignored so npm does not introduce a second lockfile.

## Scripts

| Command | Purpose |
|--------|---------|
| `bun run dev` | Vite + Bun contact API together (site default `http://127.0.0.1:5173`, API **3001**). |
| `bun run dev:site` | Vite only (no `/api` proxy target — contact form will not reach the API). |
| `bun run dev:api` | Bun contact API only (`server/contact-api.ts`). |
| `bun run build` | Typecheck (app, config, server, and tests) + site assets in `dist/client/` and contact Worker in `dist/website/`. |
| `bun run preview` | Build and run the production Worker locally with Wrangler. |
| `bun run test:unit` | Bun unit tests in `tests/` (`bunfig.toml` limits `bun test` to that folder). |
| `bun run test:e2e` | Playwright E2E specs in `e2e/*.e2e.ts`; starts the site and API itself. Same as `bun run test`. |

Uses **`concurrently`** so one command starts the frontend and `POST /api/contact` handler.

## Routes

| Path | Page |
|------|------|
| `/` | Home: hero (type / orbit / terminal), metrics (**Selected numbers. 10+ years.**), five disciplines, selected work, consulting. |
| `/work` | Experience timeline, discipline filters, case studies, projects. |
| `/about` | Full-story bio, facts, skills matrix. |
| `/contact` | Form (validated client + server), FAQ. |

Static files in **`public/`** are copied to `dist/client/` as-is, including **`humans.txt`**. **`llms.txt`** is generated at build from `src/seo/llmsTxt.ts` so its availability line always matches `identity.availability` in `src/data/resume.json`.

## Contact form

- **Local:** Vite proxies **`/api`** to `http://127.0.0.1:3001` (`vite.config.ts`). **`bun run dev`** starts both. Submissions go to **`/api/contact`** (Bun + Resend).
- **Production:** `wrangler.jsonc` runs `worker.ts` for `/api/*` and serves the site assets on the same origin. Leave `VITE_CONTACT_API_BASE` unset for this setup. The Worker needs existing `RESEND_API_KEY` and `CONTACT_INBOX_EMAIL` secrets; `RESEND_FROM_EMAIL` selects a verified sender. GET returns 405; invalid POST requests return 400 without sending email.
- **From / Reply-To:** `from` must be a Resend-verified sender (`RESEND_FROM_EMAIL`). The visitor’s email is set as **`replyTo`** and in the message body — see `server/contact-api.ts`.

Env vars for the API are in **`.env.example`**. Copy to **`.env`** for the Bun process; never commit secrets.

## Build-time SEO

- Set **`VITE_SITE_URL`** to your canonical origin (no trailing slash), e.g. `https://example.com`. Used for:
  - **`PageHelmet`** / **`GlobalJsonLd`** canonical and absolute URLs (`src/lib/siteUrl.ts`).
  - **`sitemap.xml`** and **`robots.txt`** emitted into **`dist/client/`** on **`bun run build`** (plugin in `vite.config.ts`).

If `VITE_SITE_URL` is unset at build time, the build falls back to `SITE_URL` in `src/lib/siteUrl.ts` (`https://wcordelo.com`). A production build fails if the origin is not public HTTPS.

## Layout and theming

- **`Chrome`** wraps pages with nav, footer, cursor blob, noise, and **`TweaksPanel`**: theme, typography, density, hero variant, and home section order. Preferences persist in **`localStorage`** under `portfolio-tweaks`.
- **`Agentation`** (`agentation`) mounts only in **`import.meta.env.DEV`** for in-editor annotation (`App.tsx`).

## Data notes

- **`resume.json`** includes a **`writing`** array; it is **not** rendered on the site today. Safe to keep for later or delete if unused.
- There are **no resume PDFs** in this repo. If you add download links, put files under **`public/`** (e.g. `public/uploads/...`) and reference **site-root paths** in data so production URLs resolve.

## Requirements

- **[Bun](https://bun.sh)**: install, scripts, lockfile, and contact API (`bun run server/contact-api.ts`).
