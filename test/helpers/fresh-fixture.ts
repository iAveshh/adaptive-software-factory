import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const today = (): string => new Date().toISOString().slice(0, 10);

/** Copies test/fixtures/factory.valid.yaml into `dir` with every reviewedAt set to today (UTC), so wall-clock freshness never rots a test. Returns the path. */
export function freshFixture(dir: string, name = 'factory.yaml'): string {
  const y = readFileSync(resolve('test/fixtures/factory.valid.yaml'), 'utf8').replace(/reviewedAt: "\d{4}-\d{2}-\d{2}"/g, `reviewedAt: "${today()}"`);
  const p = join(dir, name);
  writeFileSync(p, y);
  return p;
}

/** Copies third-party.json into `dir` with every reviewedAt set to today (UTC). Returns the path. */
export function freshRegistry(dir: string, name = 'third-party.json'): string {
  const list = JSON.parse(readFileSync(resolve('third-party.json'), 'utf8')) as { reviewedAt: string }[];
  for (const e of list) e.reviewedAt = today();
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(list));
  return p;
}
