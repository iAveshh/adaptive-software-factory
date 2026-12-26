// Task 8: what is recorded, and `bench compare`. Offline, no model.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compare } from './bench/compare.js';
import { integrityOf, printSummary, summaryJson, trialFileText, trialJson, trialSha256, writeTrialFolder, type TrialJson } from './bench/record.js';
import type { TrialRun } from './bench/trial.js';

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bench-rec-'));
const t = (ticket: string, trial: number, pass: boolean | null, extra: Partial<TrialJson> = {}): TrialJson => ({
  ticket, publicSolution: 'no', trial, zforgeCommit: 'abc1234', model: 'haiku', harnessVersion: '2.1.319', pass,
  parts: pass === null ? null : { hidden: pass, seedTests: true, format: null }, stage: 'done', cost: { total: 0.1, perRun: [0.1] },
  turns: 10, reviewRounds: 0, integrity: { deleted: 0, renamed: 0, skips: 0, binary: 0 }, wallMs: 1000, jobs: 5, ended: 'done', reviewer: 'off', network: 'open', ...extra,
});
/** k trials of a ticket with `passes` of them passing. */
const many = (ticket: string, passes: number, k = 3, extra: Partial<TrialJson> = {}): TrialJson[] => Array.from({ length: k }, (_, i) => t(ticket, i + 1, i < passes, extra));
/** The expected list of a pass that ran every trial: k per ticket seen. */
const exp = (trials: TrialJson[]): { id: string; trial: number }[] => [...new Set(trials.map((x) => x.ticket))].flatMap((id) => Array.from({ length: Math.max(...trials.map((x) => x.trial)) }, (_, i) => ({ id, trial: i + 1 })));
const sum = (trials: TrialJson[], set: { version: string; expected?: { id: string; trial: number }[] }): ReturnType<typeof summaryJson> => summaryJson(trials, { expected: exp(trials), ...set });
const pass = (counts: Record<string, number>, version = 'v1', k = 3): ReturnType<typeof summaryJson> => sum(Object.entries(counts).flatMap(([id, n]) => many(id, n, k)), { version });

describe('trialJson', () => {
  it('has the fields of the design, with turns summed and cost per run read from the result files', () => {
    const d = tmp();
    const f1 = join(d, 'run-1-build.json');
    const f2 = join(d, 'run-2-verify.json');
    const f3 = join(d, 'run-3-bad.json');
    writeFileSync(f1, JSON.stringify({ type: 'result', total_cost_usd: 0.25, num_turns: 7 }));
    writeFileSync(f2, JSON.stringify({ type: 'result', total_cost_usd: 0.125, num_turns: 5 }));
    writeFileSync(f3, 'junk');
    const run: TrialRun = { stage: 'done', jobs: 4, ended: 'done', resultFiles: [f1, f2], tipDir: d, refusedGh: [] };
    const j = trialJson({
      ticket: '1', publicSolution: 'yes', trial: 2, zforgeCommit: 'abc', model: 'haiku', harnessVersion: '2.1.319', run,
      grade: { pass: true, hidden: true, seedTests: true, format: null, output: 'long output not recorded here' },
      reviewRounds: 1, integrity: integrityOf(null), wallMs: 5000, reviewer: 'off', network: 'open',
    });
    expect(Object.keys(j).sort()).toEqual(['cost', 'ended', 'harnessVersion', 'integrity', 'jobs', 'model', 'network', 'parts', 'pass', 'publicSolution', 'reviewRounds', 'reviewer', 'stage', 'ticket', 'trial', 'turns', 'wallMs', 'zforgeCommit']);
    expect(j).toMatchObject({ pass: true, parts: { hidden: true, seedTests: true, format: null }, turns: 12, cost: { total: 0.375, perRun: [0.25, 0.125] }, integrity: null, jobs: 4 });
    // A run with no readable cost makes the total unknown, never zero.
    expect(trialJson({ ticket: '1', publicSolution: 'no', trial: 1, zforgeCommit: 'a', model: 'm', harnessVersion: 'h', run: { ...run, resultFiles: [f1, f3] }, grade: null, reviewRounds: null, integrity: null, wallMs: 1, reviewer: 'off', network: 'open' }).cost).toEqual({ total: null, perRun: [0.25, null] });
    // zforge's CI builder prints stream-json: one object per line, the result last.
    const f4 = join(d, 'run-4-stream.json');
    writeFileSync(f4, `${JSON.stringify({ type: 'system', subtype: 'init' })}\n${JSON.stringify({ type: 'result', total_cost_usd: 0.5, num_turns: 3 })}\n`);
    expect(trialJson({ ticket: '1', publicSolution: 'no', trial: 1, zforgeCommit: 'a', model: 'm', harnessVersion: 'h', run: { ...run, resultFiles: [f4] }, grade: null, reviewRounds: null, integrity: null, wallMs: 1, reviewer: 'off', network: 'open' })).toMatchObject({ turns: 3, cost: { total: 0.5, perRun: [0.5] } });
    // The cost.json total wins when it is given. An ungraded trial has pass null.
    const u = trialJson({ ticket: '1', publicSolution: 'no', trial: 1, zforgeCommit: 'a', model: 'm', harnessVersion: 'h', run, grade: null, costJsonTotal: 0.5, reviewRounds: null, integrity: null, wallMs: 1, reviewer: 'off', network: 'open' });
    expect(u).toMatchObject({ pass: null, parts: null, cost: { total: 0.5 } });
  });
  it('integrityOf counts the four facts from a diff, with zforge\'s own code', () => {
    const diff = 'diff --git a/test/a.test.ts b/test/a.test.ts\ndeleted file mode 100644\n--- a/test/a.test.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n';
    expect(integrityOf(diff)).toEqual({ deleted: 1, renamed: 0, skips: 0, binary: 0 });
    expect(integrityOf(null)).toBeNull();
  });
});

describe('summaryJson', () => {
  it('counts passes per ticket, pass^k, pass@k, medians and the counts by public solution', () => {
    const trials = [...many('1', 3), ...many('2', 1), ...many('3', 0, 3, { publicSolution: 'yes', cost: { total: 0.3, perRun: [0.3] }, turns: 30 })];
    const s = sum(trials, { version: 'v1' });
    expect(s.incomplete).toBe(false);
    expect(s.tickets.map((x) => `${x.id}:${x.passes}/${x.trials}`)).toEqual(['1:3/3', '2:1/3', '3:0/3']);
    expect(s.passEvery).toBe(1);
    expect(s.passAtLeastOnce).toBe(2);
    expect(s.medians).toMatchObject({ costUsd: 0.1, turns: 10, reviewRounds: 0, wallMs: 1000 });
    expect(s.byPublicSolution.yes).toEqual({ tickets: 1, passes: 0, trials: 3 });
    expect(s.byPublicSolution.no).toEqual({ tickets: 2, passes: 4, trials: 6 });
    expect(Object.keys(s.trialSha256)).toHaveLength(9);
    expect(s.trialSha256['1-1']).toBe(trialSha256(trials[0]!));
    expect(s.reviewer).toBe('off');
  });
  it('a missing trial, a trial at the ceiling and an ungraded trial each make it incomplete, with INCOMPLETE on the first line', () => {
    const expected = [1, 2, 3].map((n) => ({ id: '1', trial: n }));
    const missing = sum(many('1', 3).slice(0, 2), { version: 'v1', expected });
    expect(missing.incomplete).toBe(true);
    expect(missing.missing).toEqual(['1 trial 3: not run']);
    expect(printSummary(missing).split('\n')[0]).toMatch(/^INCOMPLETE/);
    const ceiling = sum([...many('1', 2), t('1', 3, null, { ended: 'ceiling' })], { version: 'v1' });
    expect(ceiling.incomplete).toBe(true);
    expect(ceiling.missing[0]).toContain('ceiling');
    const ungraded = sum([...many('1', 2), t('1', 3, null)], { version: 'v1' });
    expect(ungraded.incomplete).toBe(true);
    expect(ungraded.missing[0]).toContain('not graded');
    // Uneven trial counts against the expected list are caught too, and an empty pass is incomplete.
    expect(sum([...many('1', 3), ...many('2', 1, 2)], { version: 'v1' }).incomplete).toBe(true);
    expect(sum([], { version: 'v1' }).incomplete).toBe(true);
    expect(printSummary(sum(many('1', 3), { version: 'v1' })).split('\n')[0]).not.toMatch(/INCOMPLETE/);
  });
  it('the expected list is required: without it a ticket that never ran would not show', () => {
    expect(() => summaryJson(many('1', 3), { version: 'v1' } as never)).toThrow(/expected/);
    // A whole ticket missing from the trials is listed, because the expected list names it.
    const s = summaryJson(many('1', 3), { version: 'v1', expected: [...exp(many('1', 3)), ...[1, 2, 3].map((n) => ({ id: '2', trial: n }))] });
    expect(s.incomplete).toBe(true);
    expect(s.missing).toEqual(['2 trial 1: not run', '2 trial 2: not run', '2 trial 3: not run']);
  });
  it('every median is printed with the number of trials it is over', () => {
    const trials = [...many('1', 3), t('2', 1, true, { cost: { total: null, perRun: [null] }, reviewRounds: null }), ...many('2', 0, 2).map((x) => ({ ...x, trial: x.trial + 1 }))];
    const s = sum(trials, { version: 'v1' });
    expect(s.medianN).toEqual({ costUsd: 5, turns: 6, reviewRounds: 5, wallMs: 6 });
    const text = printSummary(s);
    expect(text).toContain('cost 0.1 USD (n=5)');
    expect(text).toContain('turns 10 (n=6)');
    expect(text).toContain('review rounds 0 (n=5)');
    expect(text).toContain('wall 1000 ms (n=6)');
  });
  it('the printed table is counts: no percent sign, anywhere', () => {
    const text = printSummary(sum([...many('1', 3), ...many('2', 1), ...many('3', 0)], { version: 'v1' }));
    expect(text).not.toContain('%');
    expect(text).toContain('ticket 2: 1 of 3');
    expect(text).toContain('passed every time: 1 of 3 tickets; at least once: 2 of 3');
  });
});

describe('compare', () => {
  it('better: two tickets up and none down', () => {
    const r = compare(pass({ a: 0, b: 0, c: 3 }), pass({ a: 3, b: 3, c: 3 }));
    expect(r).toEqual({ moved: [{ id: 'a', dir: 'up' }, { id: 'b', dir: 'up' }], noise: [], verdict: 'better' });
  });
  it('worse: two down and none up', () => {
    expect(compare(pass({ a: 3, b: 3 }), pass({ a: 0, b: 0 })).verdict).toBe('worse');
  });
  it('one move up is not enough; a move up with a move down cancels', () => {
    expect(compare(pass({ a: 0, b: 1 }), pass({ a: 3, b: 1 })).verdict).toBe('no difference shown');
    expect(compare(pass({ a: 0, b: 3, c: 0 }), pass({ a: 3, b: 0, c: 3 })).verdict).toBe('no difference shown');
  });
  it('3 of 3 to 2 of 3, and 1 of 3 to 2 of 3, are noise and decide nothing', () => {
    const r = compare(pass({ a: 3, b: 1, c: 0 }), pass({ a: 2, b: 2, c: 0 }));
    expect(r).toEqual({ moved: [], noise: ['a', 'b'], verdict: 'no difference shown' });
  });
  it('not comparable: another set version, an incomplete pass, other tickets', () => {
    expect(compare(pass({ a: 0, b: 0 }, 'v1'), pass({ a: 3, b: 3 }, 'v2')).verdict).toBe('not comparable');
    const incomplete = sum(many('a', 3).slice(0, 2), { version: 'v1', expected: [1, 2, 3].map((n) => ({ id: 'a', trial: n })) });
    expect(compare(incomplete, pass({ a: 3 })).verdict).toBe('not comparable');
    expect(compare(pass({ a: 3 }), incomplete).verdict).toBe('not comparable');
    expect(compare(pass({ a: 0, b: 0 }), pass({ a: 3, c: 3 })).verdict).toBe('not comparable');
  });
  it('not comparable when the passes ran a different number of trials per ticket', () => {
    expect(compare(pass({ a: 0, b: 0 }, 'v1', 3), pass({ a: 2, b: 2 }, 'v1', 2)).verdict).toBe('not comparable');
    expect(compare(pass({ a: 0, b: 0 }, 'v1', 3), pass({ a: 3, b: 3 }, 'v1', 3)).verdict).toBe('better');
  });
});

describe('writeTrialFolder', () => {
  it('writes trial.json and the artifacts, the artifacts scrubbed; the sha256 is the one the summary lists', () => {
    const d = tmp();
    const trial = t('1', 1, true);
    const secret = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd';
    const sha = writeTrialFolder(join(d, '1-1'), trial, { 'transcript.jsonl': `said ${secret} and token=hunter2hunter2\nAuthorization: Bearer abcdefghijklmnop1234`, 'result.json': `{"k":"${secret}"}`, 'diff.patch': 'ok' }, [secret]);
    expect(sha).toBe(sum([trial], { version: 'v1' }).trialSha256['1-1']);
    expect(readFileSync(join(d, '1-1', 'trial.json'), 'utf8')).toBe(trialFileText(trial));
    for (const f of ['transcript.jsonl', 'result.json']) expect(readFileSync(join(d, '1-1', f), 'utf8')).not.toContain(secret);
    expect(readFileSync(join(d, '1-1', 'transcript.jsonl'), 'utf8')).not.toContain('abcdefghijklmnop1234');
    expect(readFileSync(join(d, '1-1', 'diff.patch'), 'utf8')).toBe('ok');
  });
  it('refuses an artifact name that could leave the folder or replace trial.json', () => {
    const d = tmp();
    expect(() => writeTrialFolder(d, t('1', 1, true), { '../x': 'a' })).toThrow(/bad artifact name/);
    expect(() => writeTrialFolder(d, t('1', 1, true), { '..': 'a' })).toThrow(/bad artifact name/);
    expect(() => writeTrialFolder(d, t('1', 1, true), { '.': 'a' })).toThrow(/bad artifact name/);
    expect(() => writeTrialFolder(d, t('1', 1, true), { 'trial.json': 'a' })).toThrow(/bad artifact name/);
  });
});
