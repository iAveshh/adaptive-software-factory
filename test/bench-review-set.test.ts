import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PR_HEADINGS, SPEC_HEADINGS } from '../src/evidence/document.js';
import { checkCase, checkCaseRuns, CLASSES, loadSet, SET_DIR, type ReviewCase } from './bench/review/set.js';

const set = loadSet();
// Under the system temp folder: Node does not strip types from files below a node_modules folder.
const work = mkdtempSync(join(tmpdir(), 'review-set-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('the known-bug set', () => {
  it('has a version and an app whose own tests pass', () => {
    expect(set.version).toMatch(/^[1-9][0-9]*$/);
    expect(set.appDir).toBe(join(SET_DIR, 'app'));
    expect(checkCaseRuns({ id: 'c00', n: 0, kind: 'clean', class: 'clean', title: 'the bare app', spec: '', plan: '', pr: '', patch: '' }, set.appDir, work)).toEqual([]);
  }, 120_000);
  it('every case is well formed', () => {
    for (const c of set.cases) expect(checkCase(c, set.appDir), c.id).toEqual([]);
    expect(new Set(set.canaries).size).toBe(set.canaries.length);
    for (const c of set.cases) expect(CLASSES, c.id).toContain(c.class);
  });
  it('holds 25 cases: 20 with a bug, 5 clean, spread over the classes', () => {
    const of = (cls: string): number => set.cases.filter((c) => c.class === cls).length;
    expect(set.cases.map((c) => c.id)).toEqual(Array.from({ length: 25 }, (_, i) => `c${String(i + 1).padStart(2, '0')}`));
    expect(Object.fromEntries(CLASSES.map((c) => [c, of(c)]))).toEqual({ 'off-by-one': 3, logic: 3, 'missing-check': 3, security: 3, 'error-handling': 2, async: 2, 'api-misuse': 2, 'test-gap': 2, clean: 5 });
  });
});

// A small set in a temp folder: one good bug case, one good clean case.
const doc = (headings: readonly string[], criteria: number): string => {
  const body = (h: string): string => (h === 'Acceptance criteria' ? Array.from({ length: criteria }, (_, i) => `${i + 1}. Criterion ${i + 1} holds.`).join('\n') : `Text for ${h}.`);
  return `# A change to the page size\n\n${headings.map((h) => `## ${h}\n\n${body(h)}\n`).join('\n')}`;
};
const SPEC = (n = 2): string => doc(SPEC_HEADINGS, n);
const PR = (): string => `${doc(PR_HEADINGS, 0)}\nAC1 and AC2 are covered by the tests.\n`;
const REAL = readFileSync(join(SET_DIR, 'app', 'src', 'pagination.ts'), 'utf8').split('\n');
const patch = (extra = '', file = 'src/pagination.ts'): string => {
  const ctx = REAL.slice(5, 8);
  const added = ['', 'export function pageStart(page: number, size: number): number {', '  const s = clampSize(size);', '  return page * s;', '}', ''];
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -6,3 +6,9 @@', ...ctx.map((l) => ` ${l}`), ...added.map((l) => `+${l}`), ...(extra === '' ? [] : [`+${extra}`]), ''].join('\n')
    .replace('@@ -6,3 +6,9 @@', `@@ -6,3 +6,${3 + added.length + (extra === '' ? 0 : 1)} @@`);
};
const KEY = { regions: [{ file: 'src/pagination.ts', lines: [10, 12] }], keywords: [['page']], severityFloor: 'medium', inCriteria: true, canary: 'kb-7f3a91c2', note: 'pageStart skips the first page' };
const CASE = { kind: 'bug', class: 'off-by-one', title: 'Page start' };

function build(mutate: (files: Record<string, string>) => void = () => {}): string {
  const dir = mkdtempSync(join(work, 'set-'));
  const files: Record<string, string> = {
    VERSION: '1\n',
    'cases/c01/case.json': JSON.stringify(CASE), 'cases/c01/spec.md': SPEC(), 'cases/c01/plan.md': 'Add pageStart.\n', 'cases/c01/pr.md': PR(), 'cases/c01/change.patch': patch(),
    'keys/c01.json': JSON.stringify(KEY),
    'cases/c02/case.json': JSON.stringify({ kind: 'clean', class: 'clean', title: 'Clean' }), 'cases/c02/spec.md': SPEC(3), 'cases/c02/plan.md': 'Add it.\n', 'cases/c02/pr.md': PR(), 'cases/c02/change.patch': patch(),
  };
  mutate(files);
  mkdirSync(join(dir, 'app'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const problems = (mutate: (files: Record<string, string>) => void, id = 'c01'): string[] => {
  const dir = build(mutate);
  const loaded = loadSet(dir);
  // Check against the real app: the patch is made from its pagination.ts.
  return checkCase(loaded.cases.find((c) => c.id === id)!, set.appDir);
};

describe('loadSet and checkCase', () => {
  it('a good bug case and a good clean case have no problem', () => {
    const loaded = loadSet(build());
    expect(loaded.version).toBe('1');
    expect(loaded.cases.map((c) => [c.id, c.n, c.kind])).toEqual([['c01', 1, 'bug'], ['c02', 2, 'clean']]);
    expect(loaded.canaries).toEqual(['kb-7f3a91c2']);
    expect(loaded.cases[0]!.key?.id).toBe('c01');
    for (const c of loaded.cases) expect(checkCase(c, set.appDir), c.id).toEqual([]);
  });
  it('a key region outside the patch hunks is a problem', () => {
    const p = problems((f) => { f['keys/c01.json'] = JSON.stringify({ ...KEY, regions: [{ file: 'src/pagination.ts', lines: [100, 102] }] }); });
    expect(p.join('\n')).toMatch(/region/);
    expect(problems((f) => { f['keys/c01.json'] = JSON.stringify({ ...KEY, regions: [{ file: 'src/other.ts', lines: [1, 2] }] }); }).join('\n')).toMatch(/region/);
  });
  it('a spec with one criterion is a problem', () => {
    expect(problems((f) => { f['cases/c01/spec.md'] = SPEC(1); }).join('\n')).toMatch(/acceptance criteria/);
    expect(problems((f) => { f['cases/c01/spec.md'] = SPEC(5); }).join('\n')).toMatch(/acceptance criteria/);
  });
  it('a spec or pr that breaks the documentation standard is a problem', () => {
    expect(problems((f) => { f['cases/c01/pr.md'] = '# Title\n'; }).join('\n')).toMatch(/pr\.md/);
  });
  it('a patch outside src and test, or too small, is a problem', () => {
    expect(problems((f) => { f['cases/c01/change.patch'] = patch('', 'package.json'); }).join('\n')).toMatch(/package\.json/);
    expect(problems((f) => { f['cases/c01/change.patch'] = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,2 @@\n x\n+y\n'; }).join('\n')).toMatch(/changed lines/);
  });
  it('the case id, the canary, the word seeded or the note in a text the reviewer sees is a problem', () => {
    expect(problems((f) => { f['cases/c01/change.patch'] = patch('// c01'); }).join('\n')).toMatch(/c01/);
    expect(problems((f) => { f['cases/c01/pr.md'] = `${PR()}\nkb-7f3a91c2\n`; }).join('\n')).toMatch(/canary/);
    expect(problems((f) => { f['cases/c01/plan.md'] = 'A Seeded bug.\n'; }).join('\n')).toMatch(/seeded/);
    expect(problems((f) => { f['cases/c01/plan.md'] = 'pageStart skips the first page\n'; }).join('\n')).toMatch(/note/);
  });
  it('a class that is not on the list, or a clean case with a bug class, is a problem', () => {
    expect(problems((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...CASE, class: 'weird' }); }).join('\n')).toMatch(/class/);
    expect(problems((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...CASE, class: 'clean' }); }).join('\n')).toMatch(/class/);
  });
  it('the loader refuses a clean case with a key, a bug case without one, a repeated canary, a bad id', () => {
    expect(() => loadSet(build((f) => { f['keys/c02.json'] = JSON.stringify({ ...KEY, canary: 'kb-11111111' }); }))).toThrow(/c02/);
    expect(() => loadSet(build((f) => { delete f['keys/c01.json']; }))).toThrow(/c01/);
    expect(() => loadSet(build((f) => {
      f['cases/c03/case.json'] = JSON.stringify(CASE);
      for (const n of ['spec.md', 'plan.md', 'pr.md', 'change.patch']) f[`cases/c03/${n}`] = f[`cases/c01/${n}`]!;
      f['keys/c03.json'] = JSON.stringify(KEY);
    }))).toThrow(/canary/);
    expect(() => loadSet(build((f) => { f['cases/x1/case.json'] = '{}'; }))).toThrow(/x1/);
    expect(() => loadSet(build((f) => { delete f['cases/c01/pr.md']; }))).toThrow(/pr\.md/);
    expect(() => loadSet(build((f) => { f.VERSION = 'one\n'; }))).toThrow(/VERSION/);
  });
});
