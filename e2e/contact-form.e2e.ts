import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { CONTACT_HONEYPOT_FIELD } from '../src/lib/contactFormValidation';

test.describe('contact form', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/contact');
    await expect(page.getByRole('heading', { name: /Get in touch/i })).toBeVisible();
  });

  test('shows client-side validation errors for empty submit', async ({ page }) => {
    await page.locator('form.contact-form').getByRole('button', { name: /Send/i }).click();

    await expect(page.getByRole('alert').filter({ hasText: /letters, spaces/i })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: /valid email/i })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: /10–8000 characters/i })).toBeVisible();

    await page.screenshot({ path: resolve('e2e/artifacts/screenshots/contact-validation.png'), fullPage: true });
  });

  test('rejects invalid email before network call', async ({ page }) => {
    await page.getByLabel('Name').fill('Ada Lovelace');
    await page.getByLabel('Email').fill('not-an-email');
    await page.getByLabel('Message').fill('Valid length message here.');
    await page.locator('form.contact-form').getByRole('button', { name: /Send/i }).click();

    await expect(page.getByRole('alert').filter({ hasText: /valid email/i })).toBeVisible();
    await expect(page.locator('.form-success')).toHaveCount(0);
  });

  test('reuses idempotencyKey on identical retry, rotates after edit, and clears honeypot on rejection', async ({ page }) => {
    const submissions: { idempotencyKey?: string; honeypot?: string; message?: string }[] = [];
    await page.route('**/api/contact', async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:5173' } });
        return;
      }
      const payload = route.request().postDataJSON() as Record<string, unknown>;
      submissions.push({
        idempotencyKey: typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey : undefined,
        honeypot: typeof payload[CONTACT_HONEYPOT_FIELD] === 'string' ? payload[CONTACT_HONEYPOT_FIELD] : undefined,
        message: typeof payload.message === 'string' ? payload.message : undefined,
      });
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Failed to send email' }),
      });
    });

    await expect(page.locator('form.contact-form').getByRole('button', { name: /Send/i })).toBeEnabled();
    await expect(page.locator(`input[name="${CONTACT_HONEYPOT_FIELD}"]`)).toHaveAttribute('aria-hidden', 'true');
    await expect(page.getByRole('textbox', { name: /leave this field empty/i })).toHaveCount(0);

    await page.getByLabel('Name').fill('Ada Lovelace');
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByLabel('Message').fill('Valid length message here.');
    await page.locator(`input[name="${CONTACT_HONEYPOT_FIELD}"]`).fill('bot-filled', { force: true });

    await page.locator('form.contact-form').getByRole('button', { name: /Send/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Failed to send email/i })).toBeVisible();
    await expect(page.locator(`input[name="${CONTACT_HONEYPOT_FIELD}"]`)).toHaveValue('');

    await page.locator('form.contact-form').getByRole('button', { name: /Send/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Failed to send email/i })).toBeVisible();

    await page.getByLabel('Message').fill('A different valid length message.');
    await page.locator('form.contact-form').getByRole('button', { name: /Send/i }).click();
    await expect(page.getByRole('alert').filter({ hasText: /Failed to send email/i })).toBeVisible();

    expect(submissions).toHaveLength(3);
    expect(submissions[0]?.honeypot).toBe('bot-filled');
    expect(submissions[0]?.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(submissions[1]?.idempotencyKey).toBe(submissions[0]?.idempotencyKey);
    expect(submissions[1]?.honeypot ?? '').toBe('');
    expect(submissions[2]?.idempotencyKey).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(submissions[2]?.idempotencyKey).not.toBe(submissions[0]?.idempotencyKey);

    writeFileSync(
      resolve('e2e/artifacts/contact-form-idempotency.json'),
      `${JSON.stringify({ submissions, reusedOnRetry: submissions[1]?.idempotencyKey === submissions[0]?.idempotencyKey, rotatedOnEdit: submissions[2]?.idempotencyKey !== submissions[0]?.idempotencyKey }, null, 2)}\n`,
    );
  });

  test.afterAll(() => {
    const artifactPath = resolve('e2e/artifacts/contact-form-validation.json');
    writeFileSync(
      artifactPath,
      `${JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          cases: [
            { case: 'empty-submit', expects: ['name', 'email', 'message'] },
            { case: 'invalid-email', expects: ['email'] },
          ],
        },
        null,
        2,
      )}\n`,
    );
  });
});
