import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import raw from '../src/data/resume.json';
import { RESUME_DATA } from '../src/data/resume';
import { SITE_FAQ } from '../src/seo/siteFaq';
import { buildLlmsTxt } from '../src/seo/llmsTxt';

// Ways the copy can go wrong, which these tests exercise:
// 1. A bullet keeps a lowercase word after a full stop (". reduced", ". drove").
// 2. An abbreviation like "e.g." or a domain like "wcordelo.com" is wrongly flagged.
// 3. The availability sentence is hardcoded somewhere and drifts from resume.json
//    when William edits it (FAQ answer, llms.txt, any other source file).
// 4. A derived sentence mangles the availability text (for example "aI" from "AI").

const ALLOWED_ABBREVIATIONS = /\b(?:e\.g|i\.e|vs|etc|approx)\. [a-z]/gi;

function strings(value: unknown, path = '$'): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (Array.isArray(value)) return value.flatMap((item, index) => strings(item, `${path}[${index}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => strings(item, `${path}.${key}`));
  return [];
}

function lowercaseAfterFullStop(text: string) {
  return text.replace(ALLOWED_ABBREVIATIONS, '').match(/\. [a-z]/g) ?? [];
}

test('the scanner flags a lowercase word after a full stop and allows abbreviations', () => {
  expect(lowercaseAfterFullStop('Built it. reduced ops')).toEqual(['. r']);
  expect(lowercaseAfterFullStop('Tools, e.g. vite, and i.e. bun. Done.')).toEqual([]);
  expect(lowercaseAfterFullStop('See wcordelo.com for more. Thanks')).toEqual([]);
});

test('resume copy and FAQ answers start every sentence with a capital letter', () => {
  const copy = [
    ...strings(raw),
    ...SITE_FAQ.flatMap((item, index) => strings(item, `SITE_FAQ[${index}]`)),
  ];
  const offenders = copy
    .filter(({ text }) => lowercaseAfterFullStop(text).length > 0)
    .map(({ path, text }) => `${path}: ${text}`);
  expect(offenders).toEqual([]);
});

test('the FAQ availability answer is derived from resume.json', () => {
  const { availability } = RESUME_DATA.identity;
  const answer = SITE_FAQ[0].answer;
  const lowered = availability.charAt(0).toLowerCase() + availability.slice(1);
  expect(answer).toContain(lowered);
  expect(answer).not.toMatch(/\baI\b/);
});

test('llms.txt carries the availability line from resume.json and the site base URL', () => {
  const text = buildLlmsTxt('https://example.test');
  expect(text).toContain(`- Availability: ${RESUME_DATA.identity.availability}.`);
  expect(text).toContain('](https://example.test/work)');
  expect(text).not.toContain('wcordelo.com/');
});

test('no source file other than resume.json hardcodes the availability sentence', () => {
  const { availability } = RESUME_DATA.identity;
  // Drop the first word so "I’m planning …" style rewrites are still caught.
  const needle = availability.split(' ').slice(1).join(' ').toLowerCase();
  const roots = ['src', 'public', 'scripts', 'server', 'index.html', 'worker.ts'];
  const hits: string[] = [];
  const visit = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const entry of readdirSync(path)) visit(join(path, entry));
      return;
    }
    if (path.endsWith('resume.json') || !/\.(?:tsx?|json|txt|html|md)$/.test(path)) return;
    if (readFileSync(path, 'utf8').toLowerCase().includes(needle)) hits.push(relative('.', path));
  };
  roots.forEach(visit);
  expect(hits).toEqual([]);
});
