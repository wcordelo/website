import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

/**
 * Failure modes for the contact form's Turnstile widget:
 * - The widget renders (and loads a third-party script) when no site key was built in
 * - A site key at build time does not produce a widget container on the contact form
 * - The widget's action drifts from the `contact` action the server requires
 * The key is read at module load, so each case renders in a fresh Bun process.
 */

const root = resolve(import.meta.dir, '..');
const script = `
  import { renderToString } from 'react-dom/server';
  import { createElement } from 'react';
  import { TurnstileWidget } from './src/components/TurnstileWidget';
  process.stdout.write(renderToString(createElement(TurnstileWidget, { onToken() {}, onError() {}, handleRef: { current: null } })));
`;

async function render(siteKey: string | undefined): Promise<string> {
  const env: Record<string, string | undefined> = { ...process.env, VITE_TURNSTILE_SITE_KEY: siteKey };
  if (siteKey === undefined) delete env.VITE_TURNSTILE_SITE_KEY;
  const proc = Bun.spawn(['bun', '-e', script], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(proc.stdout).text();
  expect(await proc.exited).toBe(0);
  return out;
}

test('no site key: no widget markup', async () => {
  expect(await render(undefined)).toBe('');
});

test('site key set: one widget container bound to the server action', async () => {
  const html = await render('1x00000000000000000000AA');
  expect(html.match(/class="turnstile-widget"/g)?.length).toBe(1);
  expect(html).toContain('data-turnstile-action="contact"');
  const handler = await Bun.file(resolve(root, 'server/contact-handler.ts')).text();
  expect(handler).toContain("rec.action !== 'contact'");
});
