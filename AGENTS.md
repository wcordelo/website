# Agent instructions

## Testing

- Never write unit tests after you write the code.
- Highly prefer E2E tests as the sole testing mechanism. Use them to verify complex features work. At the end of E2E tests, produce a verifiable and repeatable artifact (for example a screenshot, HTML report, saved response fixture, or deterministic log the next run can compare).
- If you must test a system in isolation, first write down all the ways it could fail, then write the code (and the tests that exercise those failures).

### Review checklist (apply to every test)

- Would a wrong refactor still make this test pass? If yes, it is low-signal. Delete or rewrite it.
- Does the E2E leave an artifact someone can re-run and compare?
- Are AGENTS.md (or CLAUDE.md / project instructions) updated so the next agent inherits these rules?

## CI

- CI runs `wrangler deploy --dry-run --outdir dist-worker`, then `scripts/check-worker-bundle.ts`, which fails if `wrangler.jsonc` loses `main`, `main` points at a missing file, `/api/*` stops running the Worker first, or the bundle lacks `/api/contact`. Covered by `tests/worker-bundle-check.test.ts`.

## Layout rules

- Unit tests go in `tests/*.test.ts`; Playwright specs go in `e2e/*.e2e.ts`. `bunfig.toml` limits `bun test` to `tests/`, and `playwright.config.ts` only matches `*.e2e.ts`.
- Playwright serves the built Worker (`wrangler dev`) so prerendered routes and `html_handling: "drop-trailing-slash"` are exercised. The contact API still runs on port 3001 for direct `/api/contact` checks.
- Contact form rules (topics, name, email, message length) live only in `src/lib/contactFormValidation.ts`. The server imports them; do not copy them.
- Contact abuse controls (Origin allowlist, 32 KiB body cap, honeypot `CONTACT_HONEYPOT_FIELD`, Idempotency-Key, best-effort isolate rate limit, the `CONTACT_RATE_LIMITER` Workers rate-limit binding checked before Turnstile, optional Turnstile, single-line email subject, Resend 409 mapping) live in `server/contact-handler.ts`. `worker.ts` sets `Cache-Control: no-store` on every `/api/*` response. The client widget (`src/components/TurnstileWidget.tsx`) renders only when `VITE_TURNSTILE_SITE_KEY` is set at build; its action must stay `contact`. Cover these in `tests/contact-hardening.test.ts` and `tests/turnstile-widget.test.ts`. Keep `GET /api/contact/status` free of an Origin requirement.
- `/assets/*` is `run_worker_first` in `wrangler.jsonc`. Missing assets must return `404 text/plain; charset=utf-8` with `Cache-Control: no-store`; real hashed files keep `immutable`. Cover this in `tests/assets-worker.test.ts` and `e2e/assets-and-recovery.e2e.ts` (`e2e/artifacts/assets-and-recovery.json`).
- Route chunks load through `lazyPage` (`src/lib/lazyPage.ts`). A failed dynamic import reloads once per 60s when online and `sessionStorage` works; otherwise `RouteErrorBoundary` shows Nav plus the reload alert. A rejected `React.lazy()` stays cached until a full reload.
- Google Fonts: `index.html` requests only the default look's families (`DEFAULT_FONT_FAMILIES` in `src/lib/fonts.ts`, currently DM Sans + Inter). Families for other tweaks (theme, type, Terminal hero) load on demand through `ensureTweakFonts`, called from `applyTweaks` in `src/hooks/useTweaks.ts`. When you add a font to the CSS, add it to `fontFamiliesFor`; `tests/fonts.test.ts` fails otherwise.
- `sitemap.xml` is built by `scripts/seo-artifacts.ts` (used from `vite.config.ts`). Every `<url>` has `<lastmod>`: the latest commit date (`git log -1 --format=%cs`), or the UTC build date when git gives no real date. Locs stay slashless.
- `dist/client/404.html` is prerendered from `src/pages/NotFound.tsx` (with Nav and Footer, `noindex`, no canonical) and hydrated by the `*` route in `src/App.tsx`. Static Assets serves it with status 404 (`not_found_handling: "404-page"`). Covered by `tests/not-found.test.ts` and `e2e/seo-trims.e2e.ts` (`e2e/artifacts/seo-trims.json`).
