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

/** The fixture's explicit "AI reviewer off" (absent, it would be on for claude-code since 2026-12-19). */
export const AI_OFF = 'aiReview:\n  enabled: false\n';
/** Fixture text without its AI_OFF block, so a test can append its own aiReview. Fails loudly when the block is not there. */
export function withoutAiOff(yaml: string): string {
  if (!yaml.includes(AI_OFF)) throw new Error('withoutAiOff: the fixture has no aiReview: enabled: false block');
  return yaml.replace(AI_OFF, '');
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
