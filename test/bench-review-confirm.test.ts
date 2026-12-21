import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { confirmSummary as confirmRaw, CONFIRM_MAP_FILE, JUDGE_DIR, parseVerdicts, refOf, toConfirmFiles, toConfirmPath, writeToConfirm, type MapEntry, type ToConfirm, type VerdictEntry } from './bench/review/confirm.js';
import type { CaseGrade, CaseKey, GradedFinding } from './bench/review/match.js';
import { reviewSummary, summaryMarkdown, trialFileText, type ReviewTrialJson } from './bench/review/record.js';
import type { Cell } from './bench/review/run-case.js';

/** The confirm call with the judge and the verdicts hash the CLI would add. */
const confirmSummary = (dir: string, v: VerdictEntry[], o: { allowIncomplete?: boolean; judge?: string } = {}): ReturnType<typeof confirmRaw> =>
  confirmRaw(dir, v, { judge: o.judge ?? 'a person', verdictsSha256: createHash('sha256').update(JSON.stringify(v)).digest('hex'), ...(o.allowIncomplete === undefined ? {} : { allowIncomplete: o.allowIncomplete }) });

const work = mkdtempSync(join(tmpdir(), 'review-confirm-test-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

const Z = { high: 0, medium: 0, low: 0, decision: 0 };
const KEYS: Record<string, CaseKey> = {
  c01: { id: 'c01', regions: [{ file: 'src/pagination.ts', lines: [13, 14] }, { file: 'PR description' }], keywords: [['page']], severityFloor: 'medium', inCriteria: true, canary: 'kb-7f3a91c2', note: 'pageOf starts at page * size, so page 1 skips the first page' },
  c04: { id: 'c04', regions: [{ file: 'src/cart.ts', lines: [28, 31] }], keywords: [['qty']], severityFloor: 'high', inCriteria: false, canary: 'kb-11111111', note: 'removeItem leaves a line with zero qty' },
};
const fin = (id: string, match: GradedFinding['match'], o: Partial<GradedFinding> = {}): GradedFinding => ({ id, severity: 'medium', file: 'src/x.ts', line: 3, title: `title of ${id}`, body: `body of ${id}`, status: 'open', match, ...o });
const grade = (kind: 'bug' | 'clean', findings: GradedFinding[], o: Partial<CaseGrade> = {}): CaseGrade => ({
  kind, ...(kind === 'bug' ? { inCriteria: true } : {}), hit: findings.some((f) => f.match === 'hit'), hitAtFloor: findings.some((f) => f.match === 'hit' && f.severity !== 'low'), near: findings.filter((f) => f.match === 'near').length,
  extra: Z, falseAlarms: { ...Z, high: findings.filter((f) => f.match === 'false-alarm' && f.severity === 'high').length, medium: findings.filter((f) => f.match === 'false-alarm' && f.severity === 'medium').length },
  rejected: 0, rejectedHit: false, leak: false, findings, ...o,
});
const cellOf = (name: string): Cell => ({ name, level: 'balanced' });
const trial = (cell: string, id: string, n: number, g: CaseGrade, o: Partial<ReviewTrialJson> = {}): ReviewTrialJson => ({
  case: id, kind: g.kind, class: id === 'c04' ? 'missing-check' : 'off-by-one', trial: n, cell: cellOf(cell), setVersion: '3', setSha256: 'h1', factoryCommit: 'abc', ended: 'done', grade: g, cost: { total: 0.3, perRun: [0.3] }, turns: 9, wallMs: 1000, ...o,
});
const CASES = ['c01', 'c02', 'c04'];
const expected = CASES.flatMap((id) => [1, 2].map((n) => ({ id, trial: n })));

/** One cell's trials: c01 hits at repeat 1 and is only near at repeat 2; c04 hits at repeat 1; c02 (clean) has a high and a medium false alarm. */
const cellTrials = (cell: string): ReviewTrialJson[] => [
  trial(cell, 'c01', 1, grade('bug', [fin('f1', 'hit'), fin('f2', 'extra')])),
  trial(cell, 'c01', 2, grade('bug', [fin('f1', 'near')])),
  trial(cell, 'c04', 1, grade('bug', [fin('f1', 'hit', { severity: 'high' })])),
  trial(cell, 'c04', 2, grade('bug', [])),
  trial(cell, 'c02', 1, grade('clean', [fin('f1', 'false-alarm', { severity: 'high' }), fin('f2', 'false-alarm', { severity: 'low' })])),
  trial(cell, 'c02', 2, grade('clean', [fin('f1', 'false-alarm', { severity: 'medium' })])),
];

/** A pass folder as the runner leaves it: a folder per cell with the trial files, summary.json and pass.json. */
function makePass(cells: string[], o: { dropTrial?: boolean; hard?: string[] } = {}): string {
  const dir = mkdtempSync(join(work, 'pass-'));
  const all: ReviewTrialJson[] = [];
  for (const c of cells) {
    let ts = cellTrials(c).map((t) => (o.hard?.includes(t.case) === true ? { ...t, tier: 'hard' as const } : t));
    if (o.dropTrial === true) ts = ts.filter((t) => !(t.case === 'c04' && t.trial === 2));
    mkdirSync(join(dir, c));
    for (const t of ts) writeFileSync(join(dir, c, `${t.case}-${t.trial}.json`), trialFileText(t));
    const summary = reviewSummary(ts, { version: '3', sha256: 'h1', cell: cellOf(c), expected });
    writeFileSync(join(dir, c, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    writeFileSync(join(dir, c, 'pass.json'), `${JSON.stringify({ incomplete: false })}\n`);
    all.push(...ts);
  }
  writeToConfirm(dir, all, KEYS, 'salt-1');
  return dir;
}
const refFor = (dir: string, cell: string, id: string, n: number, f: string): string => {
  const map = JSON.parse(readFileSync(join(dir, CONFIRM_MAP_FILE), 'utf8')) as Record<string, MapEntry>;
  const hit = Object.entries(map).find(([, m]) => m.cell === cell && m.case === id && m.trial === n && m.id === f);
  if (hit === undefined) throw new Error(`no candidate ${cell} ${id} ${n} ${f}`);
  return hit[0];
};
const all = (dir: string, verdict: VerdictEntry['verdict'], except: VerdictEntry[] = []): VerdictEntry[] => {
  const list = JSON.parse(readFileSync(toConfirmPath(dir), 'utf8')) as ToConfirm[];
  return list.map((e) => except.find((x) => x.ref === e.ref) ?? { ref: e.ref, verdict });
};

describe('the candidates (to-confirm.json and confirm-map.json)', () => {
  it('one entry per open finding of a bug case and per high or medium finding of a clean case, with its key', () => {
    const dir = makePass(['opus-high']);
    const list = JSON.parse(readFileSync(toConfirmPath(dir), 'utf8')) as ToConfirm[];
    // c01: f1 hit, f2 extra, f1 near; c04: f1 hit; c02: f1 high, f1 medium (the low one is no candidate)
    expect(list).toHaveLength(6);
    const clean = list.filter((e) => e.case === 'c02');
    expect(clean.map((e) => e.severity).sort()).toEqual(['high', 'medium']);
    for (const e of clean) expect(e.key).toBeNull();
    const bug = list.find((e) => e.case === 'c04')!;
    expect(bug).toMatchObject({ title: 'title of f1', body: 'body of f1', evidence: null, file: 'src/x.ts', line: 3, severity: 'high', key: { note: KEYS.c04!.note, regions: KEYS.c04!.regions } });
    expect(Object.keys(bug).sort()).toEqual(['body', 'case', 'evidence', 'file', 'key', 'line', 'ref', 'severity', 'title']);
    expect([...list].sort((a, b) => a.ref.localeCompare(b.ref))).toEqual(list);
    const map = JSON.parse(readFileSync(join(dir, CONFIRM_MAP_FILE), 'utf8')) as Record<string, MapEntry>;
    expect(Object.keys(map).sort()).toEqual(list.map((e) => e.ref).sort());
    expect(map[bug.ref]).toEqual({ cell: 'opus-high', case: 'c04', trial: 1, id: 'f1', floor: 'high' });
  });
  it('refs do not reveal the cell: the same finding in two cells has two refs, and no cell name is in to-confirm.json; the cells are mixed', () => {
    const dir = makePass(['opus-high', 'haiku-low']);
    const text = readFileSync(toConfirmPath(dir), 'utf8');
    expect(text).not.toMatch(/opus|haiku|high-|low-/);
    expect(text).not.toContain('"cell"');
    expect(refFor(dir, 'opus-high', 'c04', 1, 'f1')).not.toBe(refFor(dir, 'haiku-low', 'c04', 1, 'f1'));
    const list = JSON.parse(text) as ToConfirm[];
    expect(list).toHaveLength(12);
    const cellsInOrder = list.map((e) => (JSON.parse(readFileSync(join(dir, CONFIRM_MAP_FILE), 'utf8')) as Record<string, MapEntry>)[e.ref]!.cell);
    expect(cellsInOrder.join(',')).not.toBe([...cellsInOrder].sort().join(','));
    expect(refOf('s', 'a', 'c01', 1, 'f1')).toMatch(/^[0-9a-f]{12}$/);
  });
  it('the salt is new for each pass: the same trial gets other refs the next time', () => {
    const ts = cellTrials('opus-high');
    const a = toConfirmFiles(ts, KEYS).toConfirm.map((e) => e.ref);
    const b = toConfirmFiles(ts, KEYS).toConfirm.map((e) => e.ref);
    expect(a).toHaveLength(6);
    expect(a.filter((r) => b.includes(r))).toEqual([]);
    expect(toConfirmFiles(ts, KEYS, 'same').toConfirm.map((e) => e.ref)).toEqual(toConfirmFiles(ts, KEYS, 'same').toConfirm.map((e) => e.ref));
  });
  it('a trial that leaked an answer key, or did not end done, gives no candidate', () => {
    const ts = cellTrials('opus-high');
    ts[0] = { ...ts[0]!, grade: { ...ts[0]!.grade!, leak: true } };
    ts[2] = { ...ts[2]!, ended: 'failed-run', grade: null };
    expect(toConfirmFiles(ts, KEYS, 's').toConfirm).toHaveLength(3);
  });
  it('H2: every open finding of a graded bug case is a candidate, any severity and file; a closed one and a factory one are not', () => {
    const ts = [trial('x', 'c01', 1, grade('bug', [
      fin('e1', 'extra', { severity: 'low', file: 'test/pagination.test.ts' }), fin('e2', 'extra', { file: 'src/caller.ts' }), fin('d', 'extra', { severity: 'decision' }),
      fin('c', 'closed', { status: 'fixed' }), fin('fa', 'factory'),
    ])), trial('x', 'c02', 1, grade('clean', [fin('e3', 'extra' as 'false-alarm', { severity: 'low' })]))];
    expect(toConfirmFiles(ts, KEYS, 's').toConfirm.map((e) => e.title).sort()).toEqual(['title of d', 'title of e1', 'title of e2']);
  });
  it('H1: a suspected finding is a candidate marked only in confirm-map.json, never in to-confirm.json', () => {
    const ts = [trial('x', 'c01', 1, grade('bug', [fin('s1', 'hit', { suspectedLeak: true }), fin('s2', 'extra')], { suspectedLeak: true }))];
    const r = toConfirmFiles(ts, KEYS, 's');
    expect(r.toConfirm).toHaveLength(2);
    expect(JSON.stringify(r.toConfirm)).not.toMatch(/suspect|leak/i);
    expect(Object.values(r.map).filter((m) => m.suspected === true).map((m) => m.id)).toEqual(['s1']);
  });
  it('M6: to-confirm.json is alone in judge/, and confirm-map.json is outside it', () => {
    const dir = makePass(['opus-high']);
    expect(readdirSync(join(dir, JUDGE_DIR))).toEqual(['to-confirm.json']);
    expect(existsSync(join(dir, 'to-confirm.json'))).toBe(false);
    expect(existsSync(join(dir, CONFIRM_MAP_FILE))).toBe(true);
  });
});

describe('confirmSummary', () => {
  const verdictsA = (dir: string): VerdictEntry[] => all(dir, 'not', [
    { ref: refFor(dir, 'opus-high', 'c01', 2, 'f1'), verdict: 'bug' }, // a near finding judged the bug
    { ref: refFor(dir, 'opus-high', 'c04', 1, 'f1'), verdict: 'bug' }, // a hit that is right
    { ref: refFor(dir, 'opus-high', 'c02', 2, 'f1'), verdict: 'other-real' }, // a clean case with a real defect
  ]);
  it('a keyword hit judged not lowers the figure; a keyword near judged bug raises it; both are listed next to the keyword figure', () => {
    const dir = makePass(['opus-high']);
    const r = confirmSummary(dir, verdictsA(dir));
    const c = r.cells[0]!;
    // repeat 1: c01 hit judged not, c04 hit judged bug -> 1 (by words 2); repeat 2: c01 near judged bug -> 1 (by words 0)
    expect(c.perRepeat.map((x) => [x.trial, x.found, x.keywordFound, x.bugCases])).toEqual([[1, 1, 2, 2], [2, 1, 0, 2]]);
    expect(c.cases.filter((k) => k.kind === 'bug').map((k) => [k.id, k.found, k.keywordFound, k.trials])).toEqual([['c01', 1, 1, 2], ['c04', 1, 1, 2]]);
    expect(c.keywordHitJudgedNot.map((d) => [d.case, d.trial, d.id])).toEqual([['c01', 1, 'f1']]);
    expect(c.keywordNearJudgedBug.map((d) => [d.case, d.trial, d.id])).toEqual([['c01', 2, 'f1']]);
    expect(c.keywordExtraJudgedBug).toEqual([]);
    // c04 has floor high and its confirmed hit is high; c01's confirmed find is medium (floor medium)
    expect(c.perRepeat.map((x) => x.foundAtFloor)).toEqual([1, 1]);
    expect(c.byCriteria.inCriteria).toEqual({ found: 2, runs: 4, keywordFound: 2 });
    expect(c.byClass['off-by-one']).toEqual({ found: 1, trials: 2, keywordFound: 1 });
  });
  it('confirmed false alarms on clean runs and the real defects a clean case holds are apart', () => {
    const dir = makePass(['opus-high']);
    const c = confirmSummary(dir, verdictsA(dir)).cells[0]!;
    expect(c.falseAlarms).toEqual({ cleanRuns: 2, confirmedHigh: 1, confirmedMedium: 0, confirmedRunsWithSerious: 1, keywordHigh: 1, keywordMedium: 1, keywordRunsWithSerious: 2 });
    expect(c.setProblems.map((d) => [d.case, d.trial])).toEqual([['c02', 2]]);
  });
  it('writes summary-confirmed.json and .md per cell and for the pass; each confirmed figure has its keyword figure; no percent sign', () => {
    const dir = makePass(['opus-high', 'haiku-low']);
    confirmSummary(dir, all(dir, 'bug', []).map((v) => ((JSON.parse(readFileSync(toConfirmPath(dir), 'utf8')) as ToConfirm[]).find((e) => e.ref === v.ref)!.key === null ? { ...v, verdict: 'not' as const } : v)));
    for (const where of ['', 'opus-high', 'haiku-low']) {
      expect(existsSync(join(dir, where, 'summary-confirmed.json')), where).toBe(true);
      expect(existsSync(join(dir, where, 'summary-confirmed.md')), where).toBe(true);
    }
    const md = readFileSync(join(dir, 'opus-high', 'summary-confirmed.md'), 'utf8');
    expect(md).toContain('found per repeat, confirmed: 2 of 2, 1 of 2; by words: 2 of 2, 0 of 2');
    expect(md).toContain('false alarms on 2 clean runs, confirmed: 1 high, 1 medium; clean runs with one: 2 of 2 (by words: 1 high, 1 medium; 2 runs)');
    expect(md).toContain('keyword near judged the bug (1):');
    expect(md).not.toContain('%');
    expect(md).not.toContain('haiku');
    expect(readFileSync(join(dir, 'summary-confirmed.md'), 'utf8')).toContain('## haiku-low');
  });
  it('refuses, and writes nothing, for a candidate without a verdict, a verdict for an unknown ref, a repeated ref, a bad verdict, or bug on a clean case', () => {
    const dir = makePass(['opus-high']);
    const good = verdictsA(dir);
    const none = (): void => { for (const f of ['summary-confirmed.json', 'summary-confirmed.md', join('opus-high', 'summary-confirmed.json')]) expect(existsSync(join(dir, f)), f).toBe(false); };
    expect(() => confirmSummary(dir, good.slice(1))).toThrow(/no verdict/);
    expect(() => confirmSummary(dir, [...good, { ref: 'nope', verdict: 'not' }])).toThrow(/no candidate/);
    expect(() => confirmSummary(dir, [...good, good[0]!])).toThrow(/two verdicts/);
    expect(() => confirmSummary(dir, [{ ...good[0]!, verdict: 'maybe' as 'not' }, ...good.slice(1)])).toThrow(/verdict must be one of/);
    const cleanRef = refFor(dir, 'opus-high', 'c02', 1, 'f1');
    expect(() => confirmSummary(dir, good.map((v) => (v.ref === cleanRef ? { ...v, verdict: 'bug' as const } : v)))).toThrow(/clean case/);
    none();
    expect(() => parseVerdicts({})).toThrow(/list/);
    expect(() => parseVerdicts([{ verdict: 'bug' }])).toThrow(/no ref/);
  });
  it('refuses an INCOMPLETE pass unless allowIncomplete is passed; then every file says so on its first line', () => {
    const dir = makePass(['opus-high'], { dropTrial: true });
    const v = verdictsA(dir);
    expect(() => confirmSummary(dir, v)).toThrow(/INCOMPLETE/);
    expect(existsSync(join(dir, 'summary-confirmed.md'))).toBe(false);
    confirmSummary(dir, v, { allowIncomplete: true });
    for (const f of ['summary-confirmed.md', join('opus-high', 'summary-confirmed.md')]) expect(readFileSync(join(dir, f), 'utf8').split('\n')[0], f).toMatch(/^INCOMPLETE \(shown because allowIncomplete was passed/);
  });
});

describe('what summary-confirmed says (L1, H1, H2)', () => {
  it('the judge, both hashes, the counts, the trials left out by name, the suspected list, and the extra judged bug', () => {
    const dir = makePass(['opus-high'], { dropTrial: true });
    const ref = refFor(dir, 'opus-high', 'c01', 1, 'f2'); // the extra finding of c01 trial 1
    const v = all(dir, 'not', [{ ref, verdict: 'bug' }]);
    const r = confirmSummary(dir, v, { allowIncomplete: true, judge: 'a model: judge-x' });
    expect(r.judge).toBe('a model: judge-x');
    expect(r.toConfirmSha256).toBe(createHash('sha256').update(readFileSync(toConfirmPath(dir))).digest('hex'));
    expect(r.verdictsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.candidates).toBe(v.length);
    expect(r.verdictCounts).toEqual({ bug: 1, 'other-real': 0, not: v.length - 1 });
    const c = r.cells[0]!;
    expect(c.keywordExtraJudgedBug.map((d) => [d.case, d.id])).toEqual([['c01', 'f2']]);
    expect(c.leftOut).toEqual(['c04 trial 2: not run']);
    const md = readFileSync(join(dir, 'summary-confirmed.md'), 'utf8');
    expect(md).toContain('judged by: a model: judge-x');
    expect(md).toContain(r.toConfirmSha256);
    expect(md).toContain('- c04 trial 2: not run');
    expect(md).toContain('suspected leak (wording close to the answer key');
    expect(JSON.parse(readFileSync(join(dir, 'summary-confirmed.json'), 'utf8')).judge).toBe('a model: judge-x');
  });
  it('the judge text is required', () => {
    const dir = makePass(['opus-high']);
    expect(() => confirmSummary(dir, all(dir, 'not'), { judge: ' ' })).toThrow(/who judged/);
  });
  it('the found-every-time denominator counts only the cases with a graded trial', () => {
    const dir = makePass(['opus-high'], { dropTrial: true });
    // c04 trial 1 is graded, trial 2 is not run: c04 still has a graded trial. Drop both of c04 to see the denominator.
    const ts = cellTrials('opus-high').filter((t) => t.case !== 'c04');
    const d2 = mkdtempSync(join(work, 'pass-'));
    mkdirSync(join(d2, 'opus-high'));
    for (const t of ts) writeFileSync(join(d2, 'opus-high', `${t.case}-${t.trial}.json`), trialFileText(t));
    const keep = KEYS.c04!;
    writeFileSync(join(d2, 'opus-high', 'summary.json'), `${JSON.stringify(reviewSummary(ts, { version: '3', sha256: 'h1', cell: cellOf('opus-high'), expected }), null, 2)}\n`);
    writeToConfirm(d2, ts, { c01: KEYS.c01!, c04: keep }, 's');
    confirmSummary(d2, all(d2, 'not'), { allowIncomplete: true });
    expect(readFileSync(join(d2, 'summary-confirmed.md'), 'utf8')).toContain('confirmed found every time: 0 of 1 cases; at least once: 0');
    expect(dir).not.toBe(d2);
  });
});

describe('summary.md says that its hit figures are by words', () => {
  it('the first lines say the figures are not confirmed and how to confirm', () => {
    const s = reviewSummary(cellTrials('opus-high'), { version: '3', sha256: 'h1', cell: cellOf('opus-high'), expected });
    const md = summaryMarkdown([s], []);
    const top = md.split('\n').slice(0, 8).join('\n');
    expect(top).toMatch(/by words, not confirmed/);
    expect(top).toContain('judge/');
    expect(top).toContain('every open finding of a bug case');
    expect(top).toContain('npm run bench:review:confirm');
    expect(top).toContain('--judge');
  });
});

describe('confirmed figures per tier', () => {
  it('confirmed figures per tier add up to the cell figures and print one block per tier', () => {
    const dir = makePass(['opus-high'], { hard: ['c04'] });
    const refs = (id: string, n: number, f: string): string => refFor(dir, 'opus-high', id, n, f);
    const verdicts = all(dir, 'not', [{ ref: refs('c01', 1, 'f1'), verdict: 'bug' }, { ref: refs('c04', 1, 'f1'), verdict: 'bug' }]);
    const r = confirmSummary(dir, verdicts);
    const c = r.cells[0]!;
    const b = c.byTier.base!;
    const h = c.byTier.hard!;
    expect([b.bugCases, h.bugCases]).toEqual([1, 1]);
    for (let i = 0; i < c.perRepeat.length; i++) expect(b.perRepeat[i]!.found + h.perRepeat[i]!.found).toBe(c.perRepeat[i]!.found);
    expect(b.every + h.every).toBe(c.cases.filter((k) => k.kind === 'bug' && k.trials > 0 && k.found === k.trials).length);
    expect(h.falseAlarms.cleanRuns).toBe(0);
    expect(b.falseAlarms.confirmedHigh).toBe(c.falseAlarms.confirmedHigh);
    const md = readFileSync(join(dir, 'summary-confirmed.md'), 'utf8');
    expect(md).toContain('### tier base');
    expect(md).toContain('### tier hard');
    expect(md).toContain('confirmed found every time: 0 of 1 cases; at least once: 1');
    expect(md).not.toContain('%');
    const only = makePass(['opus-high']);
    expect(readFileSync(join(confirmSummary(only, all(only, 'not')).passDir, 'summary-confirmed.md'), 'utf8')).not.toContain('### tier hard');
  });
});
