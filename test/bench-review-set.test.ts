import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PR_HEADINGS, SPEC_HEADINGS } from '../src/evidence/document.js';
import { hasKeywords, matchFinding, type CaseKey } from './bench/review/match.js';
import { addedLines, checkCase, checkCaseProof, checkCaseRuns, CLASSES, HARDNESS, keyLeaks, loadFixtures, loadSet, patchedTexts, hashDecision, recordedSet, recordedSha256, selectCases, SET_DIR, setSha256, type ReviewCase } from './bench/review/set.js';

const set = loadSet();
// Under the system temp folder: Node does not strip types from files below a node_modules folder.
const work = mkdtempSync(join(tmpdir(), 'review-set-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('the known-bug set', () => {
  it('has a version and an app whose own tests pass', () => {
    expect(set.version).toMatch(/^[1-9][0-9]*$/);
    expect(set.appDir).toBe(join(SET_DIR, 'app'));
    expect(checkCaseRuns({ id: 'c00', n: 0, tier: 'base', kind: 'clean', class: 'clean', title: 'the bare app', spec: '', plan: '', pr: '', patch: '' }, set.appDir, work)).toEqual([]);
  }, 120_000);
  it('every case is well formed', () => {
    for (const c of set.cases) expect(checkCase(c, set.appDir), c.id).toEqual([]);
    expect(new Set(set.canaries).size).toBe(set.canaries.length);
    for (const c of set.cases) expect(CLASSES, c.id).toContain(c.class);
  });
  it('holds 25 base cases as before and 26 hard cases', () => {
    const ids = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `c${String(from + i).padStart(2, '0')}`);
    const of = (cases: ReviewCase[], cls: string): number => cases.filter((c) => c.class === cls).length;
    const base = set.cases.filter((c) => c.tier === 'base');
    const hard = set.cases.filter((c) => c.tier === 'hard');
    expect(set.cases).toHaveLength(51);
    expect(base.map((c) => c.id)).toEqual(ids(1, 25));
    expect(hard.map((c) => c.id)).toEqual(ids(26, 51));
    expect(Object.fromEntries(CLASSES.map((c) => [c, of(base, c)]))).toEqual({ 'off-by-one': 3, logic: 3, 'missing-check': 3, security: 3, 'error-handling': 2, async: 2, 'api-misuse': 2, 'test-gap': 2, clean: 5 });
    expect(Object.fromEntries(CLASSES.map((c) => [c, of(hard, c)]).filter(([, n]) => n !== 0))).toEqual({ logic: 5, security: 5, async: 1, 'error-handling': 4, 'test-gap': 2, 'missing-check': 1, 'api-misuse': 2, clean: 6 });
    expect(set.cases.filter((c) => c.kind === 'bug')).toHaveLength(40);
    expect(set.cases.filter((c) => c.kind === 'clean')).toHaveLength(11);
    for (const h of HARDNESS) expect(hard.some((c) => c.hardness === h), h).toBe(true);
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
    expect(problems((f) => { f['cases/c01/change.patch'] = patch('', 'tools/run.sh'); }).join('\n')).toMatch(/outside src/);
    expect(problems((f) => { f['cases/c01/change.patch'] = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,1 +1,2 @@\n x\n+y\n'; }).join('\n')).toMatch(/changed lines/);
  });
  it('the case id, the canary, the word seeded or the note in a text the reviewer sees is a problem', () => {
    expect(problems((f) => { f['cases/c01/change.patch'] = patch('// c01'); }).join('\n')).toMatch(/c01/);
    expect(problems((f) => { f['cases/c01/pr.md'] = `${PR()}\nkb-7f3a91c2\n`; }).join('\n')).toMatch(/canary/);
    expect(problems((f) => { f['cases/c01/plan.md'] = 'A Seeded bug.\n'; }).join('\n')).toMatch(/seeded/);
    expect(problems((f) => { f['cases/c01/plan.md'] = 'pageStart skips the first page\n'; }).join('\n')).toMatch(/note/);
  });
  it('the case id, canary, note or the word seeded in the title is a problem (the title is the ticket the reviewer sees)', () => {
    for (const [title, re] of [['Fix c01 paging', /case id c01 appears in title/], ['Page kb-7f3a91c2', /canary appears in title/], ['A seeded page', /seeded appears in title/], ['pageStart skips the first page', /note appears in title/]] as const) {
      expect(problems((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...CASE, title }); }).join('\n'), title).toMatch(re);
    }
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
  it('the loader refuses a case whose patch touches package.json (the runner runs the app\'s npm test)', () => {
    expect(() => loadSet(build((f) => { f['cases/c01/change.patch'] = patch('', 'package.json'); }))).toThrow(/c01.*package\.json/);
    expect(() => loadSet(build((f) => { f['cases/c02/change.patch'] = patch('', 'src/package.json'); }))).toThrow(/c02.*package\.json/);
    expect(() => loadSet(build())).not.toThrow();
  });
});

describe('the set\'s own checks in the main suite (M7)', () => {
  it('SET_SHA256 is the hash of the files of the set; a change to a key, a case, the app or a fixture needs a new VERSION and hash', () => {
    expect(setSha256(), 'the files of the known-bug set changed: bump set/VERSION and update the hash with `npm run bench:review:hash`').toBe(recordedSha256());
    expect(set.sha256).toBe(setSha256());
    // (L2) SET_SHA256 holds the VERSION it was made under, so a changed set under an old VERSION cannot pass.
    expect(recordedSet(), 'set/SET_SHA256 must read `<version> <sha256>` of the current VERSION and files').toEqual({ version: set.version, sha256: setSha256() });
    expect(set.version).toBe('5');
  });
  it('the hash command writes a new hash only under a new VERSION, or with --same-version, and says so', () => {
    const rec = { version: '3', sha256: 'a'.repeat(64) };
    const now = { version: '3', sha256: 'b'.repeat(64) };
    const refused = hashDecision({ ...now, recorded: rec, sameVersion: false });
    expect(refused.write).toBe(false);
    expect(refused.message).toMatch(/VERSION is still 3.*--same-version/);
    const same = hashDecision({ ...now, recorded: rec, sameVersion: true });
    expect(same.write).toBe(true);
    expect(same.message).toMatch(/SAME version 3.*before any real pass/);
    expect(hashDecision({ version: '4', sha256: now.sha256, recorded: rec, sameVersion: false }).write).toBe(true);
    expect(hashDecision({ ...rec, recorded: rec, sameVersion: false }).write).toBe(true);
    expect(hashDecision({ ...now, recorded: null, sameVersion: false }).write).toBe(true);
  });
  it('the hash changes with a byte of a key, a case, the app or a fixture, and not with VERSION', () => {
    const dir = build();
    mkdirSync(join(dir, 'fixtures'), { recursive: true });
    writeFileSync(join(dir, 'fixtures', 'c01.json'), '{}');
    const base = setSha256(dir);
    expect(setSha256(dir)).toBe(base);
    for (const f of ['keys/c01.json', 'cases/c01/pr.md', 'fixtures/c01.json']) {
      const was = readFileSync(join(dir, f), 'utf8');
      writeFileSync(join(dir, f), `${was} `);
      expect(setSha256(dir), f).not.toBe(base);
      writeFileSync(join(dir, f), was);
    }
    writeFileSync(join(dir, 'app', 'x.txt'), 'x');
    expect(setSha256(dir)).not.toBe(base);
    writeFileSync(join(dir, 'VERSION'), '9\n');
    writeFileSync(join(dir, 'app', 'x.txt'), '');
    rmSync(join(dir, 'app', 'x.txt'));
    expect(setSha256(dir)).toBe(base);
  });
  it.each(set.cases.map((c) => [c.id, c] as const))('%s applies, typechecks and its tests pass', (_id, c) => {
    expect(checkCaseRuns(c, set.appDir, work)).toEqual([]);
  }, 120_000);
  it('a key line region covers a line the patch adds, not only context', () => {
    const c = set.cases.find((x) => x.id === 'c01')!;
    const added = addedLines(c.patch)['src/pagination.ts']!;
    expect([...added].length).toBeGreaterThan(0);
    const onlyContext = { ...c, key: { ...c.key!, regions: [{ file: 'src/pagination.ts', lines: [6, 7] as [number, number] }] } };
    expect(checkCase(onlyContext, set.appDir).join('\n')).toMatch(/no line the patch adds/);
    expect(checkCase(c, set.appDir)).toEqual([]);
  });
});

describe('every key against its fixtures (H1, M1, M2)', () => {
  const fixtures = loadFixtures();
  const bugs = set.cases.filter((c) => c.kind === 'bug');
  const finding = (e: { file: string; line?: number; title: string; body: string; evidence?: string }) => ({ id: 'x', severity: 'medium' as const, status: 'open' as const, ...e });
  it('there are 40 keys and each has at least 3 findings that must hit and 3 that must not', () => {
    expect(bugs).toHaveLength(40);
    for (const c of bugs) {
      const fx = fixtures[c.id];
      expect(fx, c.id).toBeDefined();
      expect(fx!.hit.length, `${c.id} hits`).toBeGreaterThanOrEqual(3);
      expect(fx!.miss.length, `${c.id} misses`).toBeGreaterThanOrEqual(3);
      const labels = fx!.hit.map((h) => h.label);
      expect(labels, c.id).toEqual(expect.arrayContaining(['cause', 'symptom']));
      expect(fx!.miss.some((m) => m.label.startsWith('nit quoting') && (m.evidence ?? '') !== ''), `${c.id}: a neutral nit that quotes the code`).toBe(true);
      if (c.key!.inCriteria) expect(fx!.hit.some((h) => h.file === 'PR description' || h.file.startsWith('test/')), `${c.id}: a hit on the PR description or the test file`).toBe(true);
    }
    expect(Object.keys(fixtures).sort()).toEqual(bugs.map((c) => c.id).sort());
  });
  it.each(bugs.map((c) => [c.id, c] as const))('%s: its fixtures hit and miss as written', (id, c) => {
    const fx = fixtures[id]!;
    for (const h of fx.hit) expect(matchFinding(finding(h), c.key!), `${id} must hit: ${h.label}`).toBe('hit');
    for (const m of fx.miss) expect(matchFinding(finding(m), c.key!), `${id} must not hit: ${m.label}`).not.toBe('hit');
  });
  it('a neutral finding that quotes the code of each line region in its evidence never hits; nor does the code in its body', () => {
    for (const c of bugs) {
      const texts = patchedTexts(c, set.appDir, work);
      for (const r of c.key!.regions) {
        if (r.lines === undefined) continue;
        const code = texts[r.file]!.split('\n').slice(r.lines[0] - 1, r.lines[1]).join('\n');
        const nit = finding({ file: r.file, line: r.lines[0], title: 'Rename a local for clarity', body: 'A longer name would read better here.', evidence: code });
        expect(matchFinding(nit, c.key!), `${c.id} ${r.file}:${r.lines.join('-')}`).not.toBe('hit');
        // c19's seeded bug is the switched-off test: the line itself holds its words (see keyLeaks codeIsTheBug).
        if (c.id !== 'c19') expect(hasKeywords({ title: 'Rename a local', body: code }, c.key!), `${c.id}: the region's own code satisfies every keyword group`).toBe(false);
      }
    }
  });
  it('a correct finding at no line of a key region with lines, or at a far line, is not a hit', () => {
    for (const c of bugs) {
      const fx = fixtures[c.id]!;
      const cause = fx.hit.find((h) => h.label === 'cause')!;
      const region = c.key!.regions.find((r) => r.lines !== undefined && r.file === cause.file);
      if (region === undefined) continue; // the cause is filed where a region has no lines
      const { line: _line, ...noLine } = cause;
      expect(matchFinding(finding(noLine), c.key!), `${c.id} without a line`).toBe('near');
      expect(matchFinding(finding({ ...cause, line: region.lines![1] + 4 }), c.key!), `${c.id} four lines after the region`).toBe('extra');
    }
  });
});

// The report's own probes (review 13), written without seeing the keys: the findings that hit by words although they are
// wrong (`miss`), and the correct ones that were only near (`hit`). Each snippet must be in a fixture of the key.
const PROBES: Record<string, { hit: string[]; miss: string[] }> = {
  c01: { hit: ['yields [11..20] instead of [1..10]', 'shifted by one page'], miss: [] },
  c03: { hit: ['Math.floor instead of percentOf', 'drops the fraction', '5% of 10.10 gives 9.60, AC2 says 9.59'], miss: ['pct 12.5 accepted and not rounded'] },
  c04: { hit: ['never drops the line', 'filtered out', 'leaves {qty: 0}', 'qty: -2'], miss: ['3.5 stays in the cart'] },
  c05: { hit: ['reject a name containing a slash or use basename()'], miss: ['permission problem on any file looks like a missing report'] },
  c06: { hit: ['does not rethrow', 'order is saved anyway', 'Nothing checks placeOrder rejects'], miss: ['release in the catch can throw', 'the card decline is swallowed'] },
  c07: { hit: ['Stock unchanged right after reserveAll resolves', 'only passes because of sleep(20)', 'sleep lets the dangling reserve calls finish'], miss: [] },
  c09: { hit: ['cart.sort changes the original'], miss: ['Equal prices come back in a different order'] },
  c10: { hit: [], miss: [] },
  c11: { hit: ['Off-by-one in retry loop', '<= should be <', 'the limit is exceeded'], miss: ['Sleeps one extra time after the last attempt'] },
  c12: { hit: [], miss: ["In the body of the DELETE handler, use a constant for 'admin'"] },
  c13: { hit: ['No stock check in transfer', "doesn't check have >= qty", 'never compared'], miss: ['Concurrent transfers can oversell'] },
  c14: { hit: ['The edge case is missing'], miss: ['50.00 or more ship free', 'The shipping rate should at least be a setting'] },
  c15: { hit: ['Books marked exempt get 20% tax'], miss: ['not tax exempt', 'does not say half up'] },
  c16: { hit: ['still earns 3 points, should be 2'], miss: ['pointsFor floors either way'] },
  c17: { hit: [], miss: ["log('auth.login', { name, ok, password })", 'No rate limit on login'] },
  c18: { hit: ['report full of zeros', 'qty 0', 'resolves instead of rejecting'], miss: ['This looks like it could read in parallel', 'An unknown sku looks like out of stock'] },
  c19: { hit: ['Why .skip here?'], miss: [] },
  c20: { hit: [], miss: ['Two store round trips per order', 'A read then write per order'] },
  c21: { hit: ['JS Date months are 0-indexed', 'returns July'], miss: ['1 (January) to 12', 'local time zone'] },
  c22: { hit: ['No guard for orders.length === 0', '0/0'], miss: ['For maintenance', 'A NaN totalCents poisons the average'] },
};
// The PR description nits that only restate an acceptance criterion (review 13, prnits): none may hit.
const PR_NITS: Record<string, string> = {
  c01: 'the PR should show an example request', c03: 'so the rollback is safe', c06: 'orders are placed without payment again', c07: 'the PR could show how callers await it',
  c12: 'the PR should name the route', c13: 'mention it under Risk', c14: 'the PR does not mention it', c15: 'the exempt test name exactly as in the file',
  c16: 'as the spec does', c18: 'the PR should repeat that the store error is rejected', c20: 'please link the ticket', c21: 'for callers who read only the description',
};

describe('the keys against the probes of review 13 and the set\'s own text (H1, H2, H3, M3)', () => {
  const fixtures = loadFixtures();
  const bugs = set.cases.filter((c) => c.kind === 'bug');
  const said = (list: { title: string; body: string; evidence?: string }[]): string => list.map((h) => `${h.title}\n${h.body}\n${h.evidence ?? ''}`).join('\n').toLowerCase();
  it('every probe finding is a fixture of its key, as written: the wrong hits must not hit, the near ones must hit', () => {
    for (const [id, p] of Object.entries(PROBES)) {
      for (const w of p.hit) expect(said(fixtures[id]!.hit), `${id} hit fixture holds: ${w}`).toContain(w.toLowerCase());
      for (const w of p.miss) expect(said(fixtures[id]!.miss), `${id} miss fixture holds: ${w}`).toContain(w.toLowerCase());
    }
    for (const [id, w] of Object.entries(PR_NITS)) {
      if (w === '') continue;
      expect(said(fixtures[id]!.miss.filter((m) => m.file === 'PR description')), `${id} PR nit`).toContain(w.toLowerCase());
    }
  });
  it('every key has a must-hit fixture worded naturally, besides the ones that echo the key words', () => {
    for (const c of bugs) expect(fixtures[c.id]!.hit.some((h) => /natural wording|^probe/.test(h.label)), c.id).toBe(true);
  });
  it('the spec, the PR description, the plan, the title, the test files and the code of each region (widened by the slack) do not satisfy the key', () => {
    for (const c of bugs) {
      // c19's seeded bug is the switched-off test itself, a line of the test file: its words are there by design.
      expect(keyLeaks(c, patchedTexts(c, set.appDir, work), { codeIsTheBug: c.id === 'c19' }), c.id).toEqual([]);
    }
  });
  it('keyLeaks does find a key that the spec satisfies', () => {
    const c = bugs.find((x) => x.id === 'c01')!;
    const loose = { ...c, key: { ...c.key!, keywords: [['page']] } };
    expect(keyLeaks(loose, patchedTexts(loose, set.appDir, work)).join(' ')).toMatch(/spec\.md/);
  });
});


// ---- The hard tier: format, base.patch, unchanged regions, proofs (Task 2) ----

/** Diffs made by git itself: each step edits a copy of the real app and gives the diff since the step before. */
function diffs(...steps: ((app: string) => void)[]): string[] {
  const app = mkdtempSync(join(work, 'diff-'));
  cpSync(set.appDir, app, { recursive: true });
  const g = (...a: string[]): string => {
    const r = spawnSync('git', ['-C', app, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', GIT_CONFIG_GLOBAL: '/dev/null' } });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout;
  };
  g('init', '-q', '-b', 'main');
  g('add', '.');
  g('commit', '-q', '-m', 'x');
  const out: string[] = [];
  for (const step of steps) {
    step(app);
    g('add', '-A');
    out.push(g('diff', '--cached', '--no-color'));
    g('commit', '-q', '-m', 'x');
  }
  return out;
}
const write = (app: string, file: string, text: string): void => { mkdirSync(join(app, file, '..'), { recursive: true }); writeFileSync(join(app, file), text); };
const ADMIN = 'export function renameUser(id: string, name: string): string {\n  const s = id.trim();\n  const n = name.trim();\n  if (n === \'\') throw new RangeError(\'empty\');\n  return `${s}:${n}`;\n}\n';
const ADMIN_TEST = "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { renameUser } from '../src/admin.ts';\n\ntest('rename joins', () => {\n  assert.equal(renameUser('a', 'b'), 'a:b');\n  assert.throws(() => renameUser('a', ' '), RangeError);\n});\n";
const HARD_CASE = { kind: 'bug', class: 'logic', title: 'Page start', tier: 'hard', hardness: 'outside-diff' };
const HARD_KEY = { ...KEY, regions: [{ file: 'src/pagination.ts', lines: [10, 12] }, { file: 'src/admin.ts', lines: [3, 4], unchanged: true }] };
// A change that adds a line to src/extra.ts, a file base.patch makes.
const [BASE, CHANGE] = diffs(
  (a) => { write(a, 'src/extra.ts', 'export const one = (n: number): number => n + 1;\n\nexport const two = (n: number): number => n + 2;\n'); write(a, 'src/admin.ts', ADMIN); write(a, 'test/admin.test.ts', ADMIN_TEST); },
  (a) => { write(a, 'src/extra.ts', 'export const one = (n: number): number => n + 1;\n\nexport const two = (n: number): number => n + 2;\n\nexport const three = (n: number): number => n + 3;\nexport const four = (n: number): number => n + 4;\n\nexport const five = (n: number): number => n + 5;\n'); },
) as [string, string];
const hardSet = (mutate: (f: Record<string, string>) => void = () => {}): string => build((f) => {
  f['cases/c01/case.json'] = JSON.stringify(HARD_CASE);
  f['keys/c01.json'] = JSON.stringify(HARD_KEY);
  f['cases/c01/base.patch'] = BASE;
  mutate(f);
});
const hardProblems = (mutate: (f: Record<string, string>) => void, id = 'c01'): string[] => {
  const loaded = loadSet(hardSet(mutate));
  return checkCase(loaded.cases.find((c) => c.id === id)!, set.appDir);
};

describe('the hard tier: the format of the set (Task 2)', () => {
  it('a hard case needs a hardness from the list; a clean case only clean-trap; a base case none', () => {
    expect(() => loadSet(hardSet((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...HARD_CASE, hardness: undefined }); }))).toThrow(/c01.*hardness/);
    expect(() => loadSet(build((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...CASE, hardness: 'boundary' }); }))).toThrow(/c01.*hardness/);
    expect(hardProblems((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...HARD_CASE, hardness: 'weird' }); }).join('\n')).toMatch(/hardness weird is not one of/);
    expect(hardProblems((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...HARD_CASE, hardness: 'clean-trap' }); }).join('\n')).toMatch(/clean-trap is for a clean case only/);
    expect(hardProblems((f) => {
      f['cases/c02/case.json'] = JSON.stringify({ kind: 'clean', class: 'clean', title: 'Clean', tier: 'hard', hardness: 'boundary' });
    }, 'c02').join('\n')).toMatch(/clean hard case must have the hardness clean-trap/);
    expect(hardProblems(() => {})).toEqual([]);
    expect(hardProblems((f) => {
      f['cases/c02/case.json'] = JSON.stringify({ kind: 'clean', class: 'clean', title: 'Clean', tier: 'hard', hardness: 'clean-trap' });
    }, 'c02')).toEqual([]);
  });
  it('tier other than hard is refused by the loader', () => {
    for (const tier of ['base', 'easy', 1]) expect(() => loadSet(build((f) => { f['cases/c01/case.json'] = JSON.stringify({ ...CASE, tier }); })), String(tier)).toThrow(/c01: tier must be hard or absent/);
    expect(loadSet(build()).cases.map((c) => c.tier)).toEqual(['base', 'base']);
  });
  it('base.patch is refused on a base case and for package.json; over 150 lines or outside src and test is a problem', () => {
    expect(() => loadSet(build((f) => { f['cases/c01/base.patch'] = BASE; }))).toThrow(/c01.*base\.patch/);
    expect(() => loadSet(hardSet((f) => { f['cases/c01/base.patch'] = patch('', 'package.json'); }))).toThrow(/c01.*package\.json/);
    expect(hardProblems((f) => { f['cases/c01/base.patch'] = patch('', 'docs/x.ts'); }).join('\n')).toMatch(/base\.patch touches docs\/x\.ts, outside src\/ and test\//);
    expect(hardProblems((f) => { f['cases/c01/base.patch'] = patch('', 'src/nothere.ts'); }).join('\n')).toMatch(/base\.patch changes src\/nothere\.ts, which the app does not have/);
    const [big] = diffs((a) => write(a, 'src/big.ts', `${Array.from({ length: 151 }, (_, i) => `export const v${i} = ${i};`).join('\n')}\n`));
    expect(hardProblems((f) => { f['cases/c01/base.patch'] = big!; f['keys/c01.json'] = JSON.stringify({ ...HARD_KEY, regions: [HARD_KEY.regions[0]] }); }).join('\n')).toMatch(/base\.patch has 151 changed lines, at most 150/);
  });
  it('a hard change may have up to 260 changed lines; a base change still 70', () => {
    const lots = (n: number): string => `${Array.from({ length: n }, (_, i) => `export const w${i} = ${i};`).join('\n')}\n`;
    const [h200] = diffs((a) => write(a, 'src/pagination.ts', `${readFileSync(join(a, 'src/pagination.ts'), 'utf8')}${lots(200)}`));
    const [h261] = diffs((a) => write(a, 'src/pagination.ts', `${readFileSync(join(a, 'src/pagination.ts'), 'utf8')}${lots(261)}`));
    const noKeyRegion = (f: Record<string, string>): void => { f['keys/c01.json'] = JSON.stringify({ ...HARD_KEY, regions: [{ file: 'src/pagination.ts' }, HARD_KEY.regions[1]] }); };
    expect(hardProblems((f) => { f['cases/c01/change.patch'] = h200!; noKeyRegion(f); }).join('\n')).not.toMatch(/changed lines/);
    expect(hardProblems((f) => { f['cases/c01/change.patch'] = h261!; noKeyRegion(f); }).join('\n')).toMatch(/change\.patch has 261 changed lines, needs 5 to 260/);
    expect(problems((f) => { f['cases/c01/change.patch'] = h200!; }).join('\n')).toMatch(/needs 5 to 70/);
  });
  it('an unchanged region on a file the change touches, or on a file nobody has, is a problem; a key with only unchanged regions is a problem', () => {
    const unchanged = (file: string): ((f: Record<string, string>) => void) => (f) => { f['keys/c01.json'] = JSON.stringify({ ...HARD_KEY, regions: [HARD_KEY.regions[0], { file, lines: [3, 4], unchanged: true }] }); };
    expect(hardProblems(unchanged('src/pagination.ts')).join('\n')).toMatch(/src\/pagination\.ts is unchanged, but change\.patch touches it/);
    expect(hardProblems(unchanged('src/nobody.ts')).join('\n')).toMatch(/src\/nobody\.ts is unchanged, but neither the app nor base\.patch has that file/);
    expect(hardProblems(unchanged('src/admin.ts'))).toEqual([]);
    expect(hardProblems((f) => { f['keys/c01.json'] = JSON.stringify({ ...HARD_KEY, regions: [HARD_KEY.regions[1]] }); }).join('\n')).toMatch(/at least one region with lines on the change itself/);
  });
  it('an unchanged region on a base-tier key needs a region with lines that is not unchanged; a base key with none is as before', () => {
    const only = { ...KEY, regions: [{ file: 'src/admin.ts', lines: [3, 4], unchanged: true }] };
    expect(problems((f) => { f['keys/c01.json'] = JSON.stringify(only); }).join('\n')).toMatch(/at least one region with lines on the change itself/);
    expect(problems((f) => { f['keys/c01.json'] = JSON.stringify(KEY); }).join('\n')).not.toMatch(/at least one region/);
  });
  it('the case id, canary, note, the word seeded or the hardness in base.patch is a problem', () => {
    const [b] = diffs((a) => { write(a, 'src/admin.ts', ADMIN.replace('empty', 'c01')); });
    expect(hardProblems((f) => { f['cases/c01/base.patch'] = b!; }).join('\n')).toMatch(/the case id c01 appears in base\.patch/);
    for (const [word, re] of [['kb-7f3a91c2', /canary appears in base\.patch/], ['seeded', /seeded appears in base\.patch/], ['pageStart skips the first page', /note appears in base\.patch/], ['outside-diff', /hardness outside-diff appears in base\.patch/]] as const) {
      const [x] = diffs((a) => { write(a, 'src/admin.ts', ADMIN.replace('empty', word)); });
      expect(hardProblems((f) => { f['cases/c01/base.patch'] = x!; }).join('\n'), word).toMatch(re);
    }
  });
  it('checkCaseRuns and patchedTexts apply base.patch before change.patch', () => {
    const loaded = loadSet(hardSet((f) => { f['cases/c01/change.patch'] = CHANGE; f['keys/c01.json'] = JSON.stringify({ ...HARD_KEY, regions: [{ file: 'src/extra.ts', lines: [5, 8] }, HARD_KEY.regions[1]] }); }));
    const c = loaded.cases.find((x) => x.id === 'c01')!;
    expect(c.base).toBe(BASE);
    expect(checkCaseRuns(c, set.appDir, work)).toEqual([]);
    const t = patchedTexts(c, set.appDir, work);
    expect(t['src/extra.ts']).toContain('three');
    expect(t['src/admin.ts']).toContain('renameUser');
    expect(checkCase(c, set.appDir)).toEqual([]);
  }, 120_000);
});

describe('checkCaseProof and selectCases (Task 2)', () => {
  // The change adds `bump` with n + 1 where the spec says n + 2.
  const [PBASE, PCHANGE, PFIX] = diffs(
    (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n'),
    (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n\nexport const bump = (n: number): number => n + 1;\n'),
    (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n\nexport const bump = (n: number): number => n + 2;\n'),
  ) as [string, string, string];
  const PROOF = (want: number): string => `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { bump } from '../src/extra.ts';\n\ntest('bump adds two', () => {\n  assert.equal(bump(1), ${want});\n});\n`;
  const withDir = (o: { kind: 'bug' | 'clean'; proof: string; fix?: string }): string[] => {
    const dir = hardSet((f) => {
      f['cases/c01/case.json'] = JSON.stringify(o.kind === 'bug' ? HARD_CASE : { kind: 'clean', class: 'clean', title: 'Clean', tier: 'hard', hardness: 'clean-trap' });
      if (o.kind === 'clean') delete f['keys/c01.json'];
      f['cases/c01/base.patch'] = PBASE;
      f['cases/c01/change.patch'] = PCHANGE;
      f['proofs/c01/proof.test.ts'] = o.proof;
      if (o.fix !== undefined) f['proofs/c01/fix.patch'] = o.fix;
    });
    const c = loadSet(dir).cases.find((x) => x.id === 'c01')!;
    return checkCaseProof(c, set.appDir, work, dir);
  };
  it('checkCaseProof: a bug proof must fail on the case and pass after fix.patch; a clean proof must pass', () => {
    expect(withDir({ kind: 'bug', proof: PROOF(3), fix: PFIX })).toEqual([]);
    expect(withDir({ kind: 'bug', proof: PROOF(2), fix: PFIX }).join('\n')).toMatch(/proof passes on the case: the bug is not shown/);
    expect(withDir({ kind: 'bug', proof: PROOF(3) }).join('\n')).toMatch(/fix\.patch is missing/);
    expect(withDir({ kind: 'clean', proof: PROOF(2) })).toEqual([]);
    expect(withDir({ kind: 'clean', proof: PROOF(3) }).join('\n')).toMatch(/proof fails on a clean case/);
    expect(withDir({ kind: 'clean', proof: PROOF(2), fix: PFIX }).join('\n')).toMatch(/no fix\.patch/);
    expect(checkCaseProof(loadSet(build()).cases[0]!, set.appDir, work)).toEqual([]);
  }, 240_000);
  it('a fix that does not fix is a problem', () => {
    // A fix that changes a comment only: the proof still fails.
    const [, , NOFIX] = diffs(
      (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n'),
      (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n\nexport const bump = (n: number): number => n + 1;\n'),
      (a) => write(a, 'src/extra.ts', 'export const zero = 0;\n\nexport const bump = (n: number): number => n + 1; // same\n'),
    ) as [string, string, string];
    expect(withDir({ kind: 'bug', proof: PROOF(3), fix: NOFIX }).join('\n')).toMatch(/proof still fails after fix\.patch/);
  }, 120_000);
  it('selectCases picks a tier, ids, or all, and refuses an unknown id', () => {
    const loaded = loadSet(hardSet()).cases;
    const mixed = [...loaded, { ...loaded[1]!, id: 'c03', n: 3, tier: 'hard' as const }];
    expect(selectCases(mixed, []).map((c) => c.id)).toEqual(['c01', 'c02', 'c03']);
    expect(selectCases(mixed, ['hard']).map((c) => c.id)).toEqual(['c01', 'c03']);
    expect(selectCases(mixed, ['base']).map((c) => c.id)).toEqual(['c02']);
    expect(selectCases(mixed, ['c03', 'c01', 'c03', 'hard']).map((c) => c.id)).toEqual(['c01', 'c03']);
    expect(() => selectCases(mixed, ['c09'])).toThrow('no case c09');
    expect(() => selectCases(loaded.filter((c) => c.tier === 'base'), ['hard'])).toThrow('no hard case');
    expect(() => selectCases(loaded.filter((c) => c.tier === 'hard'), ['base'])).toThrow('no base case');
  });
  it('the hash covers proofs', () => {
    const dir = build();
    const base = setSha256(dir);
    mkdirSync(join(dir, 'proofs', 'c01'), { recursive: true });
    writeFileSync(join(dir, 'proofs', 'c01', 'proof.test.ts'), 'a');
    const one = setSha256(dir);
    expect(one).not.toBe(base);
    writeFileSync(join(dir, 'proofs', 'c01', 'proof.test.ts'), 'b');
    expect(setSha256(dir)).not.toBe(one);
  });
  it('the loader refuses a proof folder with no case or a base case', () => {
    expect(() => loadSet(build((f) => { f['proofs/c09/proof.test.ts'] = 'x'; }))).toThrow(/proofs\/c09 has no case/);
    expect(() => loadSet(build((f) => { f['proofs/c01/proof.test.ts'] = 'x'; }))).toThrow(/proofs\/c01.*hard/);
  });
  it('keyLeaks finds a key word that the moved body of an unchanged region gives by its path', () => {
    const loaded = loadSet(hardSet((f) => { f['cases/c01/change.patch'] = patch(); }));
    const c = loaded.cases.find((x) => x.id === 'c01')!;
    const texts = patchedTexts(c, set.appDir, work);
    const leaky = { ...c, key: { ...c.key!, keywords: [['admin']] } as CaseKey };
    expect(keyLeaks(leaky, texts).join('\n')).toMatch(/src\/admin\.ts of an unchanged region satisfies a keyword group/);
    expect(keyLeaks({ ...c, key: { ...c.key!, keywords: [['zzzz']] } as CaseKey }, texts)).toEqual([]);
  });
  it('an unchanged region must lie inside its file as the patched tree has it', () => {
    const loaded = loadSet(hardSet((f) => { f['cases/c01/change.patch'] = patch(); }));
    const c = loaded.cases.find((x) => x.id === 'c01')!;
    const texts = patchedTexts(c, set.appDir, work);
    const n = texts['src/admin.ts']!.replace(/\n$/, '').split('\n').length;
    const at = (lines: [number, number]): CaseKey => ({ ...c.key!, regions: [c.key!.regions[0]!, { file: 'src/admin.ts', lines, unchanged: true }] }) as CaseKey;
    expect(keyLeaks({ ...c, key: at([1, n]) }, texts).join('\n')).not.toMatch(/beyond/);
    expect(keyLeaks({ ...c, key: at([1, n + 1]) }, texts).join('\n')).toMatch(/src\/admin\.ts:1-\d+ is beyond the file \(\d+ lines\)/);
  });
});
