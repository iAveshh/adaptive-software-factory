import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const today = (): string => new Date().toISOString().slice(0, 10);

/** Copies test/fixtures/factory.valid.yaml into `dir` with every reviewedAt set to today (UTC), so wall-clock freshness never rots a test. Returns the path. */
export function freshFixture(dir: string, name = 'factory.yaml'): string {
  const src = readFileSync(resolve('test/fixtures/factory.valid.yaml'), 'utf8');
  const re = /reviewedAt: "\d{4}-\d{2}-\d{2}"/g;
  // Fail loudly if the fixture's date format changes: a silent no-op would bring the wall-clock time bomb back.
  if ((src.match(re) ?? []).length === 0) throw new Error('freshFixture: no reviewedAt replaced in test/fixtures/factory.valid.yaml');
  const y = src.replace(re, `reviewedAt: "${today()}"`);
  const p = join(dir, name);
  writeFileSync(p, y);
  return p;
}

/** Copies third-party.json into `dir` with every reviewedAt set to today (UTC). Returns the path. */
export function freshRegistry(dir: string, name = 'third-party.json'): string {
  const list = JSON.parse(readFileSync(resolve('third-party.json'), 'utf8')) as { reviewedAt: string }[];
  if (list.length === 0 || list.some((e) => typeof e.reviewedAt !== 'string')) throw new Error('freshRegistry: no reviewedAt to replace in third-party.json');
  for (const e of list) e.reviewedAt = today();
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(list));
  return p;
}
