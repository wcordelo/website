import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkWorkerBundle, checkWorkerConfig } from '../scripts/check-worker-bundle';

/**
 * Failure modes the CI guard must catch (written before scripts/check-worker-bundle.ts):
 * - wrangler.jsonc loses `main`, so a deploy ships static assets with no Worker
 *   (an assets-only `wrangler deploy --dry-run` still exits 0)
 * - `main` points at a file that does not exist
 * - /api/* stops running the Worker first, so the contact route falls to Static Assets
 * - The dry-run output has no bundled Worker, or a bundle without the contact route
 * - Comments in wrangler.jsonc (including URLs with //) break the parser and hide the problem
 */

const goodConfig = `{
  // comment with a URL: https://example.com/a//b
  "name": "website",
  "main": "worker.ts",
  "assets": { "run_worker_first": ["/api/*", "/assets/*"] }
}`;

test('accepts the expected config', () => {
  expect(checkWorkerConfig(goodConfig, () => true)).toEqual([]);
});

test('flags a config without main', () => {
  const errors = checkWorkerConfig(goodConfig.replace('"main": "worker.ts",', ''), () => true);
  expect(errors.join('\n')).toContain('main');
});

test('flags main pointing at a missing file', () => {
  expect(checkWorkerConfig(goodConfig, () => false).join('\n')).toContain('worker.ts');
});

test('flags /api/* no longer running the Worker first', () => {
  const errors = checkWorkerConfig(goodConfig.replace('"/api/*", ', ''), () => true);
  expect(errors.join('\n')).toContain('/api/*');
});

test('flags an empty bundle directory and accepts one with the contact route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  expect(checkWorkerBundle(dir).length).toBeGreaterThan(0);
  mkdirSync(join(dir, 'nested'));
  writeFileSync(join(dir, 'nested', 'worker.js'), 'export default { fetch() { return "/api/contact" } }');
  expect(checkWorkerBundle(dir)).toEqual([]);
});

test('flags a bundle that lacks the contact route', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  writeFileSync(join(dir, 'index.js'), 'export default {}');
  expect(checkWorkerBundle(dir).join('\n')).toContain('/api/contact');
});
