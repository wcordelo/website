/**
 * CI guard: fail when the deploy config or the dry-run bundle could ship the site without
 * its Worker (the Round 1 "missing main" incident). An assets-only dry run exits 0, so this
 * checks the config and the bundle explicitly.
 *
 * Usage: bun run scripts/check-worker-bundle.ts [wrangler.jsonc] [dist-worker]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Strip // and /* *\/ comments outside strings, then trailing commas, so JSON.parse can read JSONC. */
function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') {
        out += next ?? '';
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function checkWorkerConfig(text: string, fileExists: (path: string) => boolean): string[] {
  const errors: string[] = [];
  let config: { main?: unknown; assets?: { run_worker_first?: unknown } };
  try {
    config = parseJsonc(text) as typeof config;
  } catch (error) {
    return [`wrangler.jsonc does not parse: ${String(error)}`];
  }
  if (typeof config.main !== 'string' || config.main.trim() === '') {
    errors.push('wrangler.jsonc has no "main": a deploy would ship static assets without the contact Worker.');
  } else if (!fileExists(config.main)) {
    errors.push(`wrangler.jsonc "main" points at ${config.main}, which does not exist.`);
  }
  const first = config.assets?.run_worker_first;
  if (!(first === true || (Array.isArray(first) && first.includes('/api/*')))) {
    errors.push('wrangler.jsonc assets.run_worker_first must include "/api/*" so /api/contact reaches the Worker.');
  }
  return errors;
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

export function checkWorkerBundle(dir: string): string[] {
  const scripts = listFiles(dir).filter((file) => /\.(m?js)$/.test(file));
  if (scripts.length === 0) return [`No bundled Worker script found in ${dir}.`];
  const hasContactRoute = scripts.some((file) => readFileSync(file, 'utf8').includes('/api/contact'));
  return hasContactRoute ? [] : [`The bundled Worker in ${dir} does not handle /api/contact.`];
}

if (import.meta.main) {
  const configPath = resolve(process.argv[2] ?? 'wrangler.jsonc');
  const bundleDir = resolve(process.argv[3] ?? 'dist-worker');
  const root = resolve(configPath, '..');
  const errors = [
    ...checkWorkerConfig(readFileSync(configPath, 'utf8'), (p) => existsSync(resolve(root, p))),
    ...checkWorkerBundle(bundleDir),
  ];
  if (errors.length > 0) {
    for (const error of errors) console.error(`✗ ${error}`);
    process.exit(1);
  }
  console.log('✓ wrangler.jsonc has main and /api/* runs the Worker first; the dry-run bundle includes /api/contact.');
}
