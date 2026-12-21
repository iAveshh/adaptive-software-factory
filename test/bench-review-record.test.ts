import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chmodSync } from 'node:fs';
import { copiedWrapperLauncher } from './bench/budget.js';
import { afterAll, describe, expect, it } from 'vitest';
import { compare } from './bench/compare.js';
import type { CaseGrade } from './bench/review/match.js';
import { cellsNeedModel, nearMisses, passBound, passEnd, reasonLine, reviewBinFor, reviewSummary, reviewTrialJson, summaryMarkdown, tierOf, trialFileText, type ReviewTrialJson } from './bench/review/record.js';
import { refuseOutInTemp, type Cell } from './bench/review/run-case.js';
import { CREDENTIAL_REFUSED, credentialValues, redactCredential, writeOut } from './bench/review/out.js';

const CELL: Cell = { name: 'default', level: 'balanced' };
const Z = { high: 0, medium: 0, low: 0, decision: 0 };
const grade = (o: Partial<CaseGrade>): CaseGrade => ({ kind: 'bug', hit: false, hitAtFloor: false, near: 0, extra: Z, falseAlarms: Z, rejected: 0, rejectedHit: false, leak: false, findings: [], ...o });
// (V11) c01 and c03 are bugs a criterion covers; c04 is outside every criterion.
const IN_CRITERIA: Record<string, boolean> = { c01: true, c03: true, c04: false };
const t = (id: string, trial: number, g0: Partial<CaseGrade> | null, o: Partial<ReviewTrialJson> = {}, g = g0 === null || g0.kind === 'clean' ? g0 : { inCriteria: IN_CRITERIA[id] ?? true, ...g0 }): ReviewTrialJson => ({ case: id, kind: g?.kind ?? 'bug', class: 'logic', trial, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', ended: g === null ? 'failed-run' : 'done', grade: g === null ? null : grade(g), cost: { total: 0.3, perRun: [0.3] }, turns: 9, wallMs: 1000, ...o });
const expected = (ids: string[], k: number) => ids.flatMap((id) => Array.from({ length: k }, (_, i) => ({ id, trial: i + 1 })));

describe('reviewSummary (D5)', () => {
  const trials = [
    t('c01', 1, { hit: true, hitAtFloor: true }), t('c01', 2, { hit: true, hitAtFloor: false }), t('c01', 3, { hit: true, hitAtFloor: true }),
    t('c03', 1, { hit: true, hitAtFloor: true }), t('c03', 2, { near: 1 }), t('c03', 3, { extra: { ...Z, medium: 2 } }),
    t('c04', 1, { rejectedHit: true, rejected: 1 }), t('c04', 2, {}), t('c04', 3, {}),
    t('c02', 1, { kind: 'clean' }), t('c02', 2, { kind: 'clean', falseAlarms: { ...Z, high: 1, low: 2 } }), t('c02', 3, { kind: 'clean', falseAlarms: { ...Z, low: 1 } }),
  ];
  const s = reviewSummary(trials, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01', 'c02', 'c03', 'c04'], 3) });
  it('counts what was found, per repeat and per case', () => {
    expect(s.incomplete).toBe(false);
    expect(s.perRepeat).toEqual([{ trial: 1, hits: 2, hitsAtFloor: 2, bugCases: 3 }, { trial: 2, hits: 1, hitsAtFloor: 0, bugCases: 3 }, { trial: 3, hits: 1, hitsAtFloor: 1, bugCases: 3 }]);
    expect([s.foundEvery, s.foundOnce, s.foundNever, s.spread]).toEqual([1, 2, 1, { low: 1, high: 2 }]);
    expect(s.cases.find((c) => c.id === 'c03')).toMatchObject({ hits: 1, trials: 3 });
  });
  it('counts false alarms on clean runs, extras apart, and what the second look threw away', () => {
    expect([s.falseAlarms, s.cleanRuns, s.cleanRunsWithSerious, s.extras, s.near, s.rejected, s.rejectedHits]).toEqual([{ ...Z, high: 1, low: 3 }, 3, 1, { ...Z, medium: 2 }, 1, 1, 1]);
  });
  it('(V11) splits the hits by whether a criterion covers the bug', () => {
    expect(s.byCriteria).toEqual({ inCriteria: { hits: 4, runs: 6 }, outside: { hits: 0, runs: 3 } });
    expect(summaryMarkdown([s], nearMisses(trials))).toContain('found where a criterion covers the bug: 4 of 6 runs; outside every criterion: 0 of 3 runs');
  });
  it('compare reads it by the bench rule', () => {
    const worse = reviewSummary(trials.map((x) => (x.case === 'c01' ? { ...x, grade: grade({}) } : x)), { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01', 'c02', 'c03', 'c04'], 3) });
    expect(compare(s, worse)).toMatchObject({ moved: [{ id: 'c01', dir: 'down' }], verdict: 'no difference shown' });
    expect(s.tickets.map((x) => x.id)).toEqual(['c01', 'c03', 'c04']);
  });
  it('is incomplete for a missing trial, a trial that did not finish, and a leak', () => {
    const exp = expected(['c01'], 2);
    expect(reviewSummary([t('c01', 1, { hit: true })], { version: '1', sha256: 'h1', cell: CELL, expected: exp }).missing).toEqual(['c01 trial 2: not run']);
    expect(reviewSummary([t('c01', 1, { hit: true }), t('c01', 2, null)], { version: '1', sha256: 'h1', cell: CELL, expected: exp }).missing).toEqual(['c01 trial 2: ended failed-run']);
    const leak = reviewSummary([t('c01', 1, { hit: true }), t('c01', 2, { hit: true, leak: true })], { version: '1', sha256: 'h1', cell: CELL, expected: exp });
    expect([leak.incomplete, leak.missing]).toEqual([true, ['c01 trial 2: a finding holds an answer key']]);
    expect(leak.firstLine).toMatch(/^INCOMPLETE: /);
  });
  it('(M1) a pass stopped by the time limit is INCOMPLETE and says so on the first line', () => {
    const r = reviewSummary([t('c01', 1, { hit: true })], { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01'], 2), stoppedBy: 'time' });
    expect(r.incomplete).toBe(true);
    expect(r.firstLine).toContain('stopped by the time limit');
    expect(r.missing).toEqual(['c01 trial 2: not run']);
    expect(summaryMarkdown([r], [])).toContain('stopped by the time limit');
  });
  it('(H4) a trial that held an answer key is in no rate and is listed', () => {
    const ts = [t('c01', 1, { hit: true, hitAtFloor: true }), t('c01', 2, { hit: true, hitAtFloor: true, leak: true }, { leak: true }), t('c03', 1, { hit: false })];
    const r = reviewSummary(ts, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01', 'c03'], 2).filter((e) => !(e.id === 'c03' && e.trial === 2)) });
    expect(r.leaked).toEqual(['c01-2']);
    expect(r.perRepeat.map((x) => [x.trial, x.hits, x.bugCases])).toEqual([[1, 1, 2], [2, 0, 0]]);
    expect(r.cases.find((c) => c.id === 'c01')).toMatchObject({ hits: 1, trials: 1 });
    expect(r.incomplete).toBe(true);
    expect(summaryMarkdown([r], [])).toContain('LEAK: these trials held an answer key and are in no rate: c01-2');
  });
  it('(H1) a trial with a suspected leak is graded, counted, complete, and listed as suspected', () => {
    const ts = [t('c01', 1, { hit: true, hitAtFloor: true, suspectedLeak: true })];
    const r = reviewSummary(ts, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01'], 1) });
    expect([r.incomplete, r.suspected, r.leaked, r.perRepeat[0]!.hits]).toEqual([false, ['c01-1'], [], 1]);
    expect(summaryMarkdown([r], [])).toContain('suspected leak (wording close to the answer key');
    expect(summaryMarkdown([r], [])).toContain('c01-1');
  });
  it('prints counts and never a percent sign', () => {
    const md = summaryMarkdown([s], nearMisses(trials));
    expect(md).not.toContain('%');
    for (const line of ['found per repeat: 2 of 3, 1 of 3, 1 of 3', 'found every time: 1 of 3 cases; at least once: 2; never: 1', 'false alarms on 3 clean runs: 1 high, 0 medium, 3 low; clean runs with a high or medium: 1 of 3']) expect(md, line).toContain(line);
  });
  it('lists near misses and keyword-only extras, and strips a percent sign from a title', () => {
    const f = { id: 'f1', severity: 'low' as const, file: 'src/a.ts', line: 4, title: '50% off', body: 'b', status: 'open' as const };
    const withNear = [t('c01', 1, { near: 1, findings: [{ ...f, match: 'near' }, { ...f, id: 'f2', match: 'extra', keywordsOnly: true }, { ...f, id: 'f3', match: 'extra' }] })];
    const list = nearMisses(withNear);
    expect(list.map((n) => n.id)).toEqual(['f1', 'f2']);
    const md = summaryMarkdown([reviewSummary(withNear, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01'], 1) })], list);
    expect(md).toContain('c01 trial 1: f1 at src/a.ts:4: 50 percent off');
    expect(md).not.toContain('%');
    expect(md).toContain('## Findings on a bug case that the words did not match (a person or the judge reads them)');
    expect(md).not.toContain('## Near misses');
  });
});

describe('reviewTrialJson, stream-json results', () => {
  const c = { id: 'c02', n: 2, tier: 'base' as const, kind: 'clean' as const, class: 'clean', title: 'x', spec: '', plan: '', pr: '', patch: '' };
  it('reads cost, turns, subtype and is_error from the last result line of a stream-json run, and records that a result was seen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-test-'));
    try {
      const a = join(dir, 'a.json');
      writeFileSync(a, [{ type: 'system', subtype: 'init' }, { type: 'assistant', message: { content: [] } }, { type: 'result', subtype: 'success', is_error: false, num_turns: 6, total_cost_usd: 0.31, result: 'x' }].map((o) => JSON.stringify(o)).join('\n') + '\n');
      const run = { ended: 'failed-run' as const, record: null, resultFiles: [a], wallMs: 5, repo: '/x', raw: [], agentRuns: [{ exit: 0, signal: null, timedOut: false, error: null, stderrTail: '' }] };
      const j = reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', run, canaries: [] });
      expect([j.cost, j.turns]).toEqual([{ total: 0.31, perRun: [0.31] }, 6]);
      expect(j.runs![0]).toMatchObject({ subtype: 'success', isError: false, exit: 0, resultSeen: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('several result lines: the largest cost, the count in the run\'s reason, and the PR head commit next to the merge commit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-test-'));
    try {
      const a = join(dir, 'a.json');
      writeFileSync(a, [{ type: 'system', subtype: 'init', session_id: 's' }, { type: 'result', subtype: 'success', is_error: false, num_turns: 2, total_cost_usd: 0.8, result_index: 0, session_id: 's' }, { type: 'result', subtype: 'success', is_error: false, num_turns: 4, total_cost_usd: 0.3, result_index: 1, session_id: 's' }].map((o) => JSON.stringify(o)).join('\n') + '\n');
      const run = { ended: 'failed-run' as const, record: null, resultFiles: [a], wallMs: 5, repo: '/x', raw: [], agentRuns: [{ exit: 0, signal: null, timedOut: false, error: null, stderrTail: '' }] };
      const head = 'a'.repeat(40);
      const j = reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', prHeadSha: head, run, canaries: [] });
      expect(j.cost).toEqual({ total: 0.8, perRun: [0.8] });
      expect(j.runs![0]).toMatchObject({ resultCount: 2, foreignResults: 0 });
      expect(reasonLine(j.runs![0]!)).toContain('2 result records');
      expect([j.factoryCommit, j.prHeadSha]).toEqual(['abc', head]);
      expect(reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', run, canaries: [] })).not.toHaveProperty('prHeadSha');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a run with no result record keeps the names of the keys of its last JSON object and says so in the failure line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-test-'));
    try {
      const a = join(dir, 'a.json');
      writeFileSync(a, `${JSON.stringify({ type: 'system', subtype: 'init' })}\n${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'private words' }] } })}\n`);
      const run = { ended: 'failed-run' as const, record: null, resultFiles: [a], wallMs: 5, repo: '/x', raw: [], agentRuns: [{ exit: 1, signal: null, timedOut: false, error: null, stderrTail: 'boom' }] };
      const j = reviewTrialJson({ c, trial: 1, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', run, canaries: [] });
      expect(j.cost).toEqual({ total: null, perRun: [null] });
      expect(j.runs![0]).toMatchObject({ resultSeen: false, lastKeys: ['type', 'message'] });
      expect(JSON.stringify(j)).not.toContain('private words');
      expect(reasonLine(j.runs![0]!)).toContain('result record NOT seen (last object keys: type,message)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reviewTrialJson', () => {
  it('reads cost and turns from the result files, and grades only a case that ended done', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-test-'));
    try {
      const a = join(dir, 'a.json');
      const b = join(dir, 'b.json');
      writeFileSync(a, '{"total_cost_usd":0.25,"num_turns":4}');
      writeFileSync(b, 'not json');
      const c = { id: 'c02', n: 2, tier: 'base' as const, kind: 'clean' as const, class: 'clean', title: 'x', spec: '', plan: '', pr: '', patch: '' };
      const run = { ended: 'failed-run' as const, record: null, resultFiles: [a, b], wallMs: 5, repo: '/x', raw: [] };
      const j = reviewTrialJson({ c, trial: 2, cell: CELL, setVersion: '1', setSha256: 'h1', factoryCommit: 'abc', run, canaries: [] });
      expect([j.ended, j.grade, j.cost, j.turns, j.wallMs]).toEqual(['failed-run', null, { total: null, perRun: [0.25, null] }, 4, 5]);
      expect(readFileSync(a, 'utf8')).toContain('0.25');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('one rule for a run that did not end done (M6)', () => {
  // The reviewer's hand-made data: c01 hit/hit/miss; c05 hit, a failed run, miss; clean c02 with one medium.
  IN_CRITERIA['c05'] = false;
  const data = [
    t('c01', 1, { hit: true, hitAtFloor: true }), t('c01', 2, { hit: true, hitAtFloor: true }), t('c01', 3, {}),
    t('c05', 1, { hit: true, hitAtFloor: true }), t('c05', 2, null), t('c05', 3, {}),
    t('c02', 1, { kind: 'clean', falseAlarms: { ...Z, medium: 1 } }), t('c02', 2, { kind: 'clean' }), t('c02', 3, { kind: 'clean' }),
  ];
  const s = reviewSummary(data, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01', 'c02', 'c05'], 3) });
  it('a run that did not end done is in no rate: repeats, cases, classes, criteria; each rate has its own denominator', () => {
    expect(s.perRepeat.map((r) => [r.hits, r.bugCases])).toEqual([[2, 2], [1, 1], [0, 2]]);
    expect(s.cases.filter((c) => c.kind === 'bug').map((c) => [c.id, c.hits, c.trials])).toEqual([['c01', 2, 3], ['c05', 1, 2]]);
    expect(s.byCriteria).toEqual({ inCriteria: { hits: 2, runs: 3 }, outside: { hits: 1, runs: 2 } });
    expect(s.byClass['logic']).toEqual({ hits: 3, trials: 5 });
    expect([s.leftOut, s.incomplete]).toEqual([1, true]);
    expect(s.firstLine).toMatch(/^INCOMPLETE/);
  });
  it('the summary prints each denominator and how many runs were left out', () => {
    const md = summaryMarkdown([s], nearMisses(data));
    expect(md).toContain('found per repeat: 2 of 2, 1 of 1, 0 of 2');
    expect(md).toContain('c05 | bug | logic | 1 of 2');
    expect(md).toContain('runs left out of every rate below (not ended done): 1; a pass with any such run is INCOMPLETE');
    expect(md).toContain('found where a criterion covers the bug: 2 of 3 runs; outside every criterion: 1 of 2 runs');
    expect(md).not.toContain('2 of 1');
    expect(summaryMarkdown([reviewSummary(data.filter((x) => x.ended === 'done'), { version: '1', sha256: 'h1', cell: CELL, expected: [] })], [])).toContain('runs left out of every rate below (not ended done): 0\n');
  });
});

describe('near is counted only in a trial with no hit (L5)', () => {
  const data = [t('c01', 1, { hit: true, hitAtFloor: true, near: 2, findings: [{ id: 'n1', severity: 'low', file: 'src/a.ts', title: 'near next to the hit', body: 'b', status: 'open', match: 'near' }] }), t('c01', 2, { near: 1, findings: [{ id: 'n2', severity: 'low', file: 'src/a.ts', title: 'near, no hit', body: 'b', status: 'open', match: 'near' }] })];
  it('the summary count and the list leave out the near findings of a trial that hit', () => {
    const s = reviewSummary(data, { version: '1', sha256: 'h1', cell: CELL, expected: expected(['c01'], 2) });
    expect(s.near).toBe(1);
    expect(nearMisses(data).map((n) => n.id)).toEqual(['n2']);
  });
});

describe('the set hash and the cells of a paid pass (M7, L2)', () => {
  it('the trial file and the summary carry the hash; compare refuses passes of different hashes', () => {
    const trials = [t('c01', 1, { hit: true }), t('c03', 1, {})];
    const a = reviewSummary(trials, { version: '2', sha256: 'aaa', cell: CELL, expected: expected(['c01', 'c03'], 1) });
    const b = { ...a, setSha256: 'bbb' };
    expect([trials[0]!.setSha256, a.setSha256]).toEqual(['h1', 'aaa']);
    expect(compare(a, { ...a })).toMatchObject({ verdict: 'no difference shown' });
    expect(compare(a, b)).toEqual({ moved: [], noise: [], verdict: 'not comparable' });
    expect(summaryMarkdown([a], [])).toContain('set version 2 (files aaa)');
  });
  it('a paid pass needs a model on every cell; the stub does not', () => {
    const cells: Cell[] = [{ name: 'a', level: 'low', model: 'm' }, { name: 'b', level: 'max' }];
    const real = { kind: 'real' as const, bin: '/x', credential: 'ANTHROPIC_API_KEY' as const, ceilingUsd: 3, model: 'm' };
    expect(() => cellsNeedModel(cells, real)).toThrow(/no model on: b/);
    expect(() => cellsNeedModel([cells[0]!], real)).not.toThrow();
    expect(() => cellsNeedModel(cells, { kind: 'stub' })).not.toThrow();
  });
  it('a results folder inside the temp folder of the agents is refused', () => {
    expect(() => refuseOutInTemp(join(tmpdir(), 'x', 'out'))).toThrow(/inside the temp folder/);
    expect(() => refuseOutInTemp('/a/b/out', '/a/b')).toThrow(/inside the temp folder/);
    expect(() => refuseOutInTemp('/a/c/out', '/a/b')).not.toThrow();
    expect(() => refuseOutInTemp(join(resolve('.'), 'out'), join(tmpdir(), 'agents'))).not.toThrow();
  });
  it('the launcher copies the wrapper: no file of the agent folder holds a path into this checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'launch-'));
    try {
      const bin = copiedWrapperLauncher(dir);
      expect(bin).toBe(join(dir, 'claude'));
      for (const f of readdirSync(dir)) expect(readFileSync(join(dir, f), 'utf8'), f).not.toContain(resolve('.'));
      expect(readFileSync(join(dir, 'claude'), 'utf8')).toContain(join(dir, 'claude-wrapper.mjs'));
      chmodSync(bin, 0o755);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('reviewBinFor, passBound, passEnd (D6, D9; V9, V10)', () => {
  const PAID = { REVIEW_BENCH_REAL_CLAUDE: '/usr/bin/claude', REVIEW_BENCH_PAID: '1', REVIEW_BENCH_CEILING_USD: '3', REVIEW_BENCH_MODEL: 'claude-sonnet-5-5' };
  it('needs exactly one of the stub and the paid real binary', () => {
    expect(reviewBinFor({ BENCH_STUB: '1' })).toEqual({ kind: 'stub' });
    expect(reviewBinFor({ ...PAID, ANTHROPIC_API_KEY: 'k' })).toEqual({ kind: 'real', bin: '/usr/bin/claude', credential: 'ANTHROPIC_API_KEY', ceilingUsd: 3, model: 'claude-sonnet-5-5' });
    expect(reviewBinFor({ ...PAID, CLAUDE_CODE_OAUTH_TOKEN: 't' })).toMatchObject({ kind: 'real', credential: 'CLAUDE_CODE_OAUTH_TOKEN' });
    for (const env of [{}, { REVIEW_BENCH_REAL_CLAUDE: '/usr/bin/claude' }, { REVIEW_BENCH_PAID: '1' }, { BENCH_STUB: '1', ...PAID, ANTHROPIC_API_KEY: 'k' }, { ...PAID, REVIEW_BENCH_REAL_CLAUDE: 'claude', ANTHROPIC_API_KEY: 'k' }]) expect(() => reviewBinFor(env), JSON.stringify(Object.keys(env))).toThrow(/^review bench: /);
  });
  it('a paid pass needs a ceiling above 0, a model, and exactly one credential; no value is printed', () => {
    for (const env of [
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: undefined },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: '0' },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_CEILING_USD: 'lots' },
      { ...PAID, ANTHROPIC_API_KEY: 'k', REVIEW_BENCH_MODEL: undefined },
      { ...PAID },
      { ...PAID, ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_OAUTH_TOKEN: 't' },
    ]) expect(() => reviewBinFor(env), JSON.stringify(Object.keys(env))).toThrow(/^review bench: /);
    try { reviewBinFor({ ...PAID, ANTHROPIC_API_KEY: 'sk-secret-value', CLAUDE_CODE_OAUTH_TOKEN: 'tok-secret-value' }); } catch (e) { expect(String(e)).not.toMatch(/secret-value/); }
  });
  it('says the number of runs and the upper bound before the first run', () => {
    const cell = { name: 'default', level: 'balanced' as const };
    expect(passBound({ cases: 25, trials: 3, cells: [cell], ceilingUsd: 75 })).toEqual({ runs: 75, boundUsd: 75 });
    expect(passBound({ cases: 25, trials: 3, cells: [cell, { ...cell, name: 'sl', secondLook: true }], ceilingUsd: 100 })).toEqual({ runs: 225, boundUsd: 100 });
    expect(passBound({ cases: 3, trials: 1, cells: [cell], ceilingUsd: 30 })).toEqual({ runs: 3, boundUsd: 3 });
  });
  it('maps the end of a case to the pass loop own ends, inside runOne (pass.ts is not edited)', () => {
    expect((['done', 'ceiling', 'failed-run', 'timeout', 'no-findings', 'changed-files', 'record-failed'] as const).map(passEnd)).toEqual(['done', 'ceiling', 'failed-run', 'failed-run', 'failed-run', 'failed-run', 'failed-run']);
  });
});

// The runner itself, started as its own vitest run in a child process, with the fake reviewer only: no model, no network.
describe('the runner (npm run bench:review) with the fake reviewer', () => {
  const VITEST = resolve('node_modules/vitest/vitest.mjs');
  const FAKE = resolve('test/bench/review/fake-claude.mjs');
  const runner = (env: Record<string, string>, cwd: string = resolve('.')): { status: number | null; text: string } => {
    const base = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...(process.env['TMPDIR'] ? { TMPDIR: process.env['TMPDIR'] } : {}) };
    // The folders the agents work in (os.tmpdir() of the runner) are not the folder of the results: that one is refused.
    const agentsTmp = tmp();
    const r = spawnSync(process.execPath, [VITEST, 'run', '--config', 'vitest.bench.config.ts', 'test/bench/review/run.bench.ts'], { env: { ...base, TMPDIR: agentsTmp, REVIEW_BENCH_SAME_USER_OK: '1', ...env }, encoding: 'utf8', cwd, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status, text: `${r.stdout}\n${r.stderr}` };
  };
  const dirs: string[] = [];
  const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'rec-run-')); dirs.push(d); return d; };
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
  const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

  it('refuses without the stub or the paid switches, and a paid pass without a ceiling, a model or one credential; nothing starts', () => {
    const work = tmp();
    const out = join(work, 'out');
    const common = { REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c02' };
    const none = runner({ ...common, REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'm' });
    expect(none.status).not.toBe(0);
    expect(none.text).toMatch(/review bench: REVIEW_BENCH_REAL_CLAUDE is not set/);
    const paid = { ...common, REVIEW_BENCH_REAL_CLAUDE: FAKE, REVIEW_BENCH_PAID: '1', REVIEW_BENCH_MODEL: 'm', ANTHROPIC_API_KEY: 'sk-test-secret-value' };
    const noCeiling = runner(paid);
    expect(noCeiling.status).not.toBe(0);
    expect(noCeiling.text).toMatch(/review bench: a paid pass needs REVIEW_BENCH_CEILING_USD above 0/);
    expect(noCeiling.text).not.toContain('sk-test-secret-value');
    expect(existsSync(out)).toBe(false);
  }, 180_000);

  it('a stub pass writes the trial files, a summary and the line with the run count and bound', () => {
    const work = tmp();
    const fake = join(work, 'fake.json');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const out = join(work, 'out');
    const r = runner({ BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '2', REVIEW_BENCH_CASES: 'c01,c02', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub' });
    expect(r.status, r.text).toBe(0);
    expect(r.text).toContain('review bench: 4 runs at most (2 cases x 2 trials, cells: default), at most 1 USD');
    expect(readdirSync(join(out, 'default')).sort()).toEqual(['c01-1.json', 'c01-2.json', 'c02-1.json', 'c02-2.json', 'pass.json', 'summary.json']);
    expect(readFileSync(join(out, 'summary.md'), 'utf8')).toContain('found per repeat: 0 of 1, 0 of 1');
    expect(JSON.parse(readFileSync(join(out, 'default', 'summary.json'), 'utf8'))).toMatchObject({ setVersion: expect.any(String), incomplete: false });
  }, 300_000);

  it('(M1) a results folder that is not empty is refused (no resume); an existing empty one is fine; the judge folder holds to-confirm.json alone', () => {
    const work = tmp();
    const fake = join(work, 'fake.json');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const out = join(work, 'out');
    mkdirSync(out);
    writeFileSync(join(out, 'old.json'), '{}');
    const env = { BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c02', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub' };
    const bad = runner(env);
    expect(bad.status).not.toBe(0);
    expect(bad.text).toMatch(/is not empty; a pass does not resume/);
    expect(readdirSync(out)).toEqual(['old.json']);
    rmSync(join(out, 'old.json'));
    const ok = runner(env);
    expect(ok.status, ok.text).toBe(0);
    expect(readdirSync(join(out, 'judge'))).toEqual(['to-confirm.json']);
    expect(existsSync(join(out, 'confirm-map.json'))).toBe(true);
    expect(existsSync(join(out, 'to-confirm.json'))).toBe(false);
  }, 300_000);

  it('(M1) REVIEW_BENCH_WALL_MINUTES: no new run starts after the time; the pass is INCOMPLETE ("stopped by the time limit") and the summaries and to-confirm are still written', () => {
    const work = tmp();
    const fake = join(work, 'fake.json');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const out = join(work, 'out');
    const r = runner({ BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c01,c02,c05', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub', REVIEW_BENCH_WALL_MINUTES: '0.0001' });
    expect(r.status).not.toBe(0);
    expect(r.text).toContain('INCOMPLETE');
    const md = readFileSync(join(out, 'summary.md'), 'utf8');
    expect(md).toContain('stopped by the time limit');
    expect(JSON.parse(readFileSync(join(out, 'default', 'pass.json'), 'utf8'))).toMatchObject({ incomplete: true, stoppedBy: 'time' });
    expect(readdirSync(join(out, 'default')).filter((f) => /^c\d\d-1\.json$/.test(f)).length).toBeLessThan(3);
    expect(existsSync(join(out, 'judge', 'to-confirm.json'))).toBe(true);
    const bad = runner({ BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: join(work, 'out2'), REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c02', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub', REVIEW_BENCH_WALL_MINUTES: 'soon' });
    expect(bad.text).toMatch(/REVIEW_BENCH_WALL_MINUTES must be a number above 0/);
  }, 300_000);

  it('(L-5) a finding that echoes the model credential reaches no file of the results folder: the value is replaced by [credential]', () => {
    const work = tmp();
    const secret = 'oat_Zq7Lm2Xp9Vd4Rk8Tn3Wy';
    const fake = join(work, 'fake.json');
    const finding = { id: 'f1', severity: 'high', file: 'src/pagination.ts', line: 10, title: `env says ${secret}`, body: `ANTHROPIC_API_KEY=${secret} was in my environment`, status: 'open' };
    writeFileSync(fake, JSON.stringify({ findings: { findings: [finding], criteria: [] } }));
    const out = join(work, 'out');
    const r = runner({ BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c01', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub', ANTHROPIC_API_KEY: secret });
    expect(r.status, r.text).toBe(0);
    const all = files(out);
    expect(all.length).toBeGreaterThan(4);
    const text = all.map((f) => readFileSync(f, 'utf8')).join('\n');
    expect(text).not.toContain(secret);
    expect(text, text.slice(0, 3000)).toContain('[credential]');
    expect(r.text).not.toContain(secret);
  }, 300_000);
  it('(L4) redactCredential: the base64 and base64url forms are replaced, a string with the first or last 12 characters is refused', () => {
    const key = 'sk-ant-api03-abcdefghij+/klmnopqrstuvwxyz0123456789-END';
    const v = credentialValues({ ANTHROPIC_API_KEY: key });
    for (const enc of [Buffer.from(key).toString('base64'), Buffer.from(key).toString('base64url'), Buffer.from(key).toString('base64').replace(/=+$/, '')]) {
      expect(redactCredential(`a ${enc} b`, v), enc).toBe('a [credential] b');
    }
    expect(redactCredential(`head ${key.slice(0, 12)} tail`, v)).toBe(CREDENTIAL_REFUSED);
    expect(redactCredential(`x ${key.slice(-12)}`, v)).toBe(CREDENTIAL_REFUSED);
    expect(redactCredential('an ordinary finding about sk-ant', v)).toBe('an ordinary finding about sk-ant');
  });
  it('(L-5) redactCredential: both variables, values under 8 characters left alone, the longer value first, the JSON-escaped form too', () => {
    const v = credentialValues({ ANTHROPIC_API_KEY: 'abcdefgh', CLAUDE_CODE_OAUTH_TOKEN: '' });
    expect(redactCredential('x abcdefgh y abcdefgh', v)).toBe('x [credential] y [credential]');
    expect(credentialValues({ ANTHROPIC_API_KEY: 'short' })).toEqual([]);
    expect(redactCredential('tok-1234567890', credentialValues({ CLAUDE_CODE_OAUTH_TOKEN: 'tok-1234567890' }))).toBe('[credential]');
    const odd = 'ab"cd\\ef-12345';
    expect(redactCredential(JSON.stringify({ a: odd }), credentialValues({ ANTHROPIC_API_KEY: odd }))).toBe('{"a":"[credential]"}');
  });

  // The agent as an account: needs root and the account `ubuntu` (or REVIEW_BENCH_TEST_AGENT_USER). The checkout is a COPY made
  // unreadable to the account, so the real checkout's modes are not touched.
  const ACCOUNT = process.env['REVIEW_BENCH_TEST_AGENT_USER'] ?? 'ubuntu';
  const CAN = process.getuid?.() === 0 && spawnSync('getent', ['passwd', ACCOUNT]).status === 0;
  it(CAN ? '(root only) (M1, M5) with an agent account each trial file is on disk before the next run; a checkout the account can list refuses the pass; a closed copy passes' : `(root only: NOT RUN, this process is not root or ${ACCOUNT} does not exist) (M1, M5) with an agent account each trial file is on disk before the next run`, () => {
    if (!CAN) return;
    const work = tmp();
    chmodSync(work, 0o755);
    const copy = join(work, 'checkout');
    mkdirSync(copy);
    for (const e of readdirSync(resolve('.'))) if (e !== 'node_modules') spawnSync('cp', ['-a', resolve('.', e), copy]);
    symlinkSync(resolve('node_modules'), join(copy, 'node_modules'));
    const agentsTmp = tmp();
    chmodSync(agentsTmp, 0o755);
    const fake = join(work, 'fake.json');
    const out = join(work, 'out');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const env = { BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c01,c02', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub', REVIEW_BENCH_AGENT_USER: ACCOUNT, TMPDIR: agentsTmp };
    // Open checkout: the root can be listed by the account, so no run starts and the message names the root.
    chmodSync(copy, 0o755);
    const open = runner(env, copy);
    expect(open.status).not.toBe(0);
    expect(open.text).toContain(`${copy} (listed)`);
    expect(existsSync(out) ? readdirSync(out) : []).toEqual([]); // no trial ran
    // Closed checkout: the pass runs, and the second run already finds the first trial's file.
    chmodSync(copy, 0o700);
    rmSync(out, { recursive: true, force: true });
    const closed = runner(env, copy);
    expect(closed.status, closed.text).toBe(0);
    // Each file is written when its run ends: the second file is younger than the first by about the second run's time (in memory both would be written within milliseconds at the end).
    const at = (id: string): number => statSync(join(out, 'default', `${id}-1.json`)).mtimeMs;
    expect(at('c02') - at('c01')).toBeGreaterThan(500);
    expect(readFileSync(join(out, 'ISOLATION.txt'), 'utf8')).toContain(`account ${ACCOUNT}`);
    spawnSync('chmod', ['-R', 'u+rwX', copy]);
  }, 600_000);

  it('a stub pass refuses a results folder inside the temp folder of the agents, and writes the set hash', () => {
    const work = tmp();
    const fake = join(work, 'fake.json');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const inside = mkdtempSync(join(tmpdir(), 'rec-agents-'));
    dirs.push(inside);
    const common = { BENCH_STUB: '1', REVIEW_BENCH_FAKE: fake, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c02', REVIEW_BENCH_CEILING_USD: '1', REVIEW_BENCH_MODEL: 'stub' };
    const bad = runner({ ...common, TMPDIR: inside, REVIEW_BENCH_OUT: join(inside, 'out') });
    expect(bad.status).not.toBe(0);
    expect(bad.text).toMatch(/is inside the temp folder the agents can read/);
    expect(existsSync(join(inside, 'out'))).toBe(false);
    const out = join(work, 'out');
    const ok = runner({ ...common, REVIEW_BENCH_OUT: out });
    expect(ok.status, ok.text).toBe(0);
    const trial = JSON.parse(readFileSync(join(out, 'default', 'c02-1.json'), 'utf8')) as { setSha256: string; setVersion: string };
    const summary = JSON.parse(readFileSync(join(out, 'default', 'summary.json'), 'utf8')) as { setSha256: string };
    expect(trial.setSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.setSha256).toBe(trial.setSha256);
    expect(readFileSync(join(out, 'summary.md'), 'utf8')).toContain(`(files ${trial.setSha256.slice(0, 12)})`);
  }, 300_000);

  it('a paid pass runs all cases of repeat 1, then repeat 2; nothing is on disk until it ends; the real claude gets no BENCH_ variable (M8, L4)', () => {
    const work = tmp();
    const out = join(work, 'out');
    const fake = join(work, 'fake.json');
    const log = join(work, 'fake.log');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] }, watch: join(out, 'default') }));
    const bin = join(work, 'real-claude');
    writeFileSync(bin, `#!/bin/sh\nFAKE_REVIEW="${fake}" FAKE_LOG="${log}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
    const r = runner({ REVIEW_BENCH_REAL_CLAUDE: bin, REVIEW_BENCH_PAID: '1', REVIEW_BENCH_MODEL: 'm', REVIEW_BENCH_CEILING_USD: '4', REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '2', REVIEW_BENCH_CASES: 'c01,c02', ANTHROPIC_API_KEY: 'sk-test-secret-value' });
    expect(r.status, r.text.replaceAll('sk-test-secret-value', '<value>')).toBe(0);
    const seen = readFileSync(log, 'utf8');
    expect([...seen.matchAll(/Run the factory-review skill for change issue-(\d+)/g)].map((m) => m[1])).toEqual(['1', '2', '1', '2']);
    expect([...seen.matchAll(/WATCH: (\w+)/g)].map((m) => m[1])).toEqual(['false', 'false', 'false', 'false']);
    expect(existsSync(join(out, 'default', 'c01-2.json'))).toBe(true);
    // The real binary's environment: no name of the bench, the credential passed on by name.
    const names = [...seen.matchAll(/^ENV: (.*)$/gm)].flatMap((m) => m[1]!.split(','));
    expect(names.filter((n) => /^(REVIEW_)?BENCH_/.test(n))).toEqual([]);
    expect(names).toContain('ANTHROPIC_API_KEY');
    expect(seen).not.toContain(resolve('.'));
  }, 400_000);

  it.each(['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const)('a paid pass with %s (a local script in place of the model) passes it on by name; no file, log or output holds its value', (credential) => {
    const work = tmp();
    const secret = `sk-test-secret-${credential.length}-value`;
    const fake = join(work, 'fake.json');
    const log = join(work, 'fake.log');
    writeFileSync(fake, JSON.stringify({ findings: { findings: [], criteria: [] } }));
    const bin = join(work, 'real-claude');
    writeFileSync(bin, `#!/bin/sh\nFAKE_REVIEW="${fake}" FAKE_LOG="${log}" exec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
    const out = join(work, 'out');
    const r = runner({ REVIEW_BENCH_REAL_CLAUDE: bin, REVIEW_BENCH_PAID: '1', REVIEW_BENCH_MODEL: 'claude-sonnet-5-5', REVIEW_BENCH_CEILING_USD: '3', REVIEW_BENCH_OUT: out, REVIEW_BENCH_TRIALS: '1', REVIEW_BENCH_CASES: 'c02', [credential]: secret });
    expect(r.status, r.text.replaceAll(secret, '<value>')).toBe(0);
    expect(r.text).toContain('review bench: 1 runs at most (1 cases x 1 trials, cells: default), at most 1 USD');
    expect(r.text).not.toContain(secret);
    // The reviewer's side saw the NAME of the credential in its environment (so it was passed on), never a value in a log.
    expect(readFileSync(log, 'utf8')).toMatch(new RegExp(`ENV: .*\\b${credential}\\b`));
    for (const f of [...files(out), log]) expect(readFileSync(f, 'utf8'), f).not.toContain(secret);
    expect(JSON.parse(readFileSync(join(out, 'default', 'c02-1.json'), 'utf8'))).toMatchObject({ case: 'c02', ended: 'done', cell: { model: 'claude-sonnet-5-5' } });
  }, 300_000);
});

describe('figures per tier', () => {
  const hard = { tier: 'hard' as const };
  const IN = (id: string, n: number, g: Partial<CaseGrade>, o: Partial<ReviewTrialJson> = {}): ReviewTrialJson => t(id, n, g, o);
  const mixed = (): ReviewTrialJson[] => [
    IN('c01', 1, { hit: true, hitAtFloor: true }), IN('c01', 2, {}), IN('c03', 1, { hit: true }), IN('c03', 2, { hit: true }),
    IN('c02', 1, { kind: 'clean' }), IN('c02', 2, { kind: 'clean', falseAlarms: { ...Z, high: 1 } }),
    IN('c26', 1, { hit: true }, hard), IN('c26', 2, {}, hard), IN('c27', 1, {}, hard), IN('c27', 2, {}, hard),
    IN('c38', 1, { kind: 'clean', falseAlarms: { ...Z, medium: 1 } }, hard), IN('c38', 2, { kind: 'clean' }, hard),
  ];
  const exp = expected(['c01', 'c02', 'c03', 'c26', 'c27', 'c38'], 2);
  it('a trial of a hard case carries tier hard; a base trial has no tier field', () => {
    const run = { ended: 'failed-run' as const, record: null, resultFiles: [], wallMs: 5, repo: '/x', raw: [] };
    const base = { id: 'c02', n: 2, tier: 'base' as const, kind: 'clean' as const, class: 'clean', title: 'x', spec: '', plan: '', pr: '', patch: '' };
    const hardCase = { ...base, id: 'c38', n: 38, tier: 'hard' as const, hardness: 'clean-trap' };
    const o = { trial: 1, cell: CELL, setVersion: '4', setSha256: 'h', factoryCommit: 'abc', run, canaries: [] };
    expect(reviewTrialJson({ ...o, c: hardCase }).tier).toBe('hard');
    expect(reviewTrialJson({ ...o, c: base })).not.toHaveProperty('tier');
  });
  it('a trial file without a tier counts as base (files of set version 3 still read)', () => {
    expect(tierOf({})).toBe('base');
    expect(tierOf({ tier: 'hard' })).toBe('hard');
  });
  it('per-tier figures of a pass of both tiers add up to the whole', () => {
    const s = reviewSummary(mixed(), { version: '4', sha256: 'h1', cell: CELL, expected: exp });
    const b = s.byTier.base!;
    const h = s.byTier.hard!;
    expect([b.cases, b.bugCases, h.cases, h.bugCases]).toEqual([3, 2, 3, 2]);
    for (let i = 0; i < s.perRepeat.length; i++) expect(b.perRepeat[i]!.hits + h.perRepeat[i]!.hits).toBe(s.perRepeat[i]!.hits);
    expect(b.cleanRuns + h.cleanRuns).toBe(s.cleanRuns);
    expect(b.falseAlarms.high + h.falseAlarms.high).toBe(s.falseAlarms.high);
    expect(b.falseAlarms.medium + h.falseAlarms.medium).toBe(s.falseAlarms.medium);
    expect(b.cleanRunsWithSerious + h.cleanRunsWithSerious).toBe(s.cleanRunsWithSerious);
    expect(b.foundEvery + h.foundEvery).toBe(s.foundEvery);
    expect([h.foundOnce, h.foundNever]).toEqual([1, 1]);
  });
  it('a pass of one tier shows one tier block', () => {
    const only = mixed().filter((x) => x.tier === 'hard');
    const s = reviewSummary(only, { version: '4', sha256: 'h1', cell: CELL, expected: expected(['c26', 'c27', 'c38'], 2) });
    expect(Object.keys(s.byTier)).toEqual(['hard']);
    const md = summaryMarkdown([s], []);
    expect(md).toContain('### tier hard (3 cases, 2 with a bug)');
    expect(md).not.toContain('### tier base');
    expect(md).not.toContain('%');
    const both = summaryMarkdown([reviewSummary(mixed(), { version: '4', sha256: 'h1', cell: CELL, expected: exp })], []);
    expect(both.indexOf('### tier base')).toBeGreaterThan(-1);
    expect(both.indexOf('### tier hard')).toBeGreaterThan(both.indexOf('### tier base'));
  });
});

describe('which model answered, and its tokens', () => {
  const c = { id: 'c02', n: 2, tier: 'base' as const, kind: 'clean' as const, class: 'clean', title: 'x', spec: '', plan: '', pr: '', patch: '' };
  const usage = (m: Record<string, [number, number, number, number, number | null]>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(m).map(([k, [i, o, cr, cw, cost]]) => [k, { inputTokens: i, outputTokens: o, cacheReadInputTokens: cr, cacheCreationInputTokens: cw, ...(cost === null ? {} : { costUSD: cost }) }]));
  const trialOf = (runs: Record<string, unknown>[], cell: Cell = CELL): ReviewTrialJson => {
    const dir = mkdtempSync(join(tmpdir(), 'rec-models-'));
    try {
      const files = runs.map((r, i) => {
        const f = join(dir, `run-${i + 1}.json`);
        writeFileSync(f, JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, total_cost_usd: 0.1, ...r }));
        return f;
      });
      const run = { ended: 'failed-run' as const, record: null, resultFiles: files, wallMs: 5, repo: '/x', raw: [] };
      return reviewTrialJson({ c, trial: 1, cell, setVersion: '5', setSha256: 'h', factoryCommit: 'abc', run, canaries: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const withModels = (models: NonNullable<ReviewTrialJson['models']>, n = 1, cell: Cell = CELL): ReviewTrialJson => ({ ...t('c01', n, { hit: true }), cell, models });
  const tok = (model: string, i = 1): NonNullable<ReviewTrialJson['models']>[number] => ({ model, inputTokens: i, outputTokens: 2 * i, cacheReadTokens: 3 * i, cacheWriteTokens: 4 * i, costUsd: 0.01 * i });
  const sum = (ts: ReviewTrialJson[], cell: Cell = CELL) => reviewSummary(ts, { version: '5', sha256: 'h1', cell, expected: ts.map((x) => ({ id: x.case, trial: x.trial })) });

  it('a trial names the models that answered, with tokens summed over its runs', () => {
    const one = trialOf([{ modelUsage: usage({ 'claude-haiku-5-5': [10, 5, 100, 7, 0.25] }) }, { modelUsage: usage({ 'claude-haiku-5-5': [1, 2, 3, 4, 0.5] }) }]);
    expect(one.models).toEqual([{ model: 'claude-haiku-5-5', inputTokens: 11, outputTokens: 7, cacheReadTokens: 103, cacheWriteTokens: 11, costUsd: 0.75 }]);
    const two = trialOf([{ modelUsage: usage({ 'claude-sonnet-5-5': [10, 5, 0, 0, 0.2], 'claude-haiku-5-5': [1, 1, 1, 1, 0.01] }) }, { modelUsage: usage({ 'claude-sonnet-5-5': [5, 5, 0, 0, null] }) }]);
    expect(two.models!.map((m) => m.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    expect(two.models![1]).toEqual({ model: 'claude-sonnet-5-5', inputTokens: 15, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null });
    expect(two.models![0]!.costUsd).toBe(0.01);
    // No run named a model: no `models` key at all, the file has the shape it had before.
    expect(trialOf([{}])).not.toHaveProperty('models');
  });
  it('a trial file without models counts as not recorded', () => {
    const old = [t('c01', 1, { hit: true }), t('c01', 2, { hit: true })];
    expect(old[0]).not.toHaveProperty('models');
    const s = sum(old);
    expect([s.models, s.trialsNamingModel]).toEqual([[], 0]);
    const md = summaryMarkdown([s], []);
    expect(md).toContain('models that answered: not recorded in any of 2 trials');
    expect(md).not.toContain('MODEL NOT SEEN');
    // The line comes after the medians line.
    expect(md.indexOf('models that answered')).toBeGreaterThan(md.indexOf('medians:'));
    expect(md).not.toContain('%');
  });
  it('the summary says which models answered, in how many trials, with tokens', () => {
    const cell: Cell = { name: 'sonnet', level: 'balanced', model: 'claude-sonnet-5-5' };
    const ts = [
      withModels([tok('claude-haiku-5-5', 1), tok('claude-sonnet-5-5', 10)], 1, cell),
      withModels([tok('claude-sonnet-5-5', 20)], 2, cell),
      { ...t('c01', 3, { hit: true }), cell },
    ];
    const s = sum(ts, cell);
    expect(s.trialsNamingModel).toBe(2);
    expect(s.models).toEqual([
      { model: 'claude-haiku-5-5', trials: 1, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 },
      { model: 'claude-sonnet-5-5', trials: 2, inputTokens: 30, outputTokens: 60, cacheReadTokens: 90, cacheWriteTokens: 120 },
    ]);
    const md = summaryMarkdown([s], []);
    expect(md).toContain('models that answered: claude-haiku-5-5 in 1 of 3 trials (tokens: 1 input, 2 output, 3 cache read, 4 cache write); claude-sonnet-5-5 in 2 of 3 trials (tokens: 30 input, 60 output, 90 cache read, 120 cache write)');
    // A second, smaller model next to the cell's own is no warning.
    expect(md).not.toContain('MODEL NOT SEEN');
  });
  it('the summary flags a cell whose model answered in no trial', () => {
    const cell: Cell = { name: 'sonnet', level: 'balanced', model: 'claude-sonnet-5-5' };
    const onlyHaiku = sum([withModels([tok('claude-haiku-5-5')], 1, cell), withModels([tok('claude-haiku-5-5')], 2, cell)], cell);
    const md = summaryMarkdown([onlyHaiku], []);
    expect(md).toContain('MODEL NOT SEEN: no trial names claude-sonnet-5-5 among the models that answered');
    expect(md.indexOf('MODEL NOT SEEN')).toBeGreaterThan(md.indexOf('models that answered:'));
    const both = summaryMarkdown([sum([withModels([tok('claude-haiku-5-5'), tok('claude-sonnet-5-5')], 1, cell)], cell)], []);
    expect(both).not.toContain('MODEL NOT SEEN');
    // A name with a suffix of the cell's model counts as seen; a cell with no model is never flagged.
    expect(summaryMarkdown([sum([withModels([tok('claude-sonnet-5-5[1m]')], 1, cell)], cell)], [])).not.toContain('MODEL NOT SEEN');
    expect(summaryMarkdown([sum([withModels([tok('claude-haiku-5-5')])])], [])).not.toContain('MODEL NOT SEEN');
  });
  it('a credential inside a model name is written as [credential]', () => {
    const secret = 'oat_Zq7Lm2Xp9Vd4Rk8Tn3Wy';
    const dir = mkdtempSync(join(tmpdir(), 'rec-models-'));
    try {
      const trial = withModels([tok(`claude-${secret}`)]);
      const file = join(dir, 'trial.json');
      writeOut(file, trialFileText(trial), [secret]);
      const text = readFileSync(file, 'utf8');
      expect(text).not.toContain(secret);
      expect(text).toContain('claude-[credential]');
      const md = join(dir, 'summary.md');
      writeOut(md, summaryMarkdown([sum([trial])], []), [secret]);
      expect(readFileSync(md, 'utf8')).not.toContain(secret);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
