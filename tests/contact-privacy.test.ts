import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { HelmetProvider } from 'react-helmet-async';
import { StaticRouter } from 'react-router-dom';
import { ContactPage } from '../src/pages/Contact';

/**
 * Failure modes for the contact form's privacy note:
 * - The note is missing, or sits outside the form so it reads as page boilerplate
 * - The note drifts below the success/error messages instead of sitting by Send
 * - The note promises something the handler does not do (storage claims are checked
 *   against server/contact-handler.ts, which only forwards the message by email)
 */

function contactHtml(): string {
  return renderToString(
    createElement(HelmetProvider, null, createElement(StaticRouter, { location: '/contact' }, createElement(ContactPage))),
  );
}

test('privacy note renders inside the contact form, next to Send', () => {
  const html = contactHtml();
  const form = html.slice(html.indexOf('<form class="contact-form"'), html.indexOf('</form>'));
  expect(form).toContain('class="form-privacy"');
  const submitAt = form.indexOf('class="form-submit"');
  const privacyAt = form.indexOf('class="form-privacy"');
  expect(submitAt).toBeGreaterThan(-1);
  expect(privacyAt).toBeGreaterThan(submitAt);
});

test('privacy note only claims what the handler does', async () => {
  const html = contactHtml();
  const note = html.match(/<p class="form-privacy"[^>]*>(.*?)<\/p>/)?.[1] ?? '';
  expect(note).toMatch(/only to reply/i);
  const handler = await Bun.file(new URL('../server/contact-handler.ts', import.meta.url)).text();
  // The handler must not persist submissions if the note says the site keeps no copy.
  expect(handler).not.toMatch(/\b(KV|D1|R2|put\(|insert into)\b/i);
});
