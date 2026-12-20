import { describe, expect, it } from 'vitest';
import { validateFindings, type Finding } from '../src/review/findings.js';
import { nextRecord, parseReviewRecord, type ReviewRecord } from '../src/review/records.js';
import {
  applySecondLook, candidatesFromRaw, parseSecondLook, SECOND_LOOK_MAX, SECOND_LOOK_NOTE, secondLookCandidates, secondLookInput,
} from '../src/review/second-look.js';

const SIG1 = 'a'.repeat(64);
const SIG2 = 'b'.repeat(64);
const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 20]] as [number, number][] } };
const h = (over: Partial<Finding> = {}): Finding => ({ id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'b', status: 'open', ...over });
const lineless = (over: Partial<Finding>): Finding => { const { line: _l, ...x } = h(over); return x; };
const ids = (fs: Finding[]): string[] => fs.map((f) => f.id);

describe('secondLookCandidates (C2)', () => {
  const v = {
    findings: [h({ id: 'm1', severity: 'medium' }), h(), h({ id: 'l1', severity: 'low' }), h({ id: 'd1', severity: 'decision' }), h({ id: 'c1', criterion: 2 }), h({ id: 'old' }),
      h({ id: 'x', status: 'fixed' })],
    bodyOnly: [lineless({ id: 'b1' }), lineless({ id: 'e2e-app-start' }), lineless({ id: 'reviewer-changed-files' }), lineless({ id: 'e2e-none-ran' })],
  };
  it('takes only new, open high and medium findings of the reviewer without a criterion, highs first', () => {
    expect(ids(secondLookCandidates(v, [h({ id: 'old' })]))).toEqual(['h1', 'b1', 'm1']);
  });
  it('takes at most 20, the most severe first', () => {
    const many = { findings: [...Array.from({ length: 15 }, (_, i) => h({ id: `m${i}`, severity: 'medium' })), ...Array.from({ length: 15 }, (_, i) => h({ id: `h${i}` }))], bodyOnly: [] };
    const out = ids(secondLookCandidates(many, []));
    expect(out).toHaveLength(SECOND_LOOK_MAX);
    expect(out).toEqual([...Array.from({ length: 15 }, (_, i) => `h${i}`), 'm0', 'm1', 'm2', 'm3', 'm4']);
  });
  it('gives the second look only what it needs to check a finding', () => {
    expect(JSON.parse(secondLookInput([h({ evidence: 'src/a.ts:12 `x.y`', raisedRound: 1, suggestion: 's' }), lineless({ id: 'b1' })]))).toEqual({ findings: [
      { id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'b', evidence: 'src/a.ts:12 `x.y`' },
      { id: 'b1', severity: 'high', file: 'src/a.ts', title: 'Null dereference', body: 'b' },
    ] });
    expect(SECOND_LOOK_NOTE).toBe(' Second look: check the findings in factory-work/review/second-look-input.json against the code and write factory-work/review/data/second-look.json.');
    expect(SECOND_LOOK_NOTE).not.toMatch(/["'`$\\]/);
  });
  it('computes the candidates from the reviewer\'s file the way review record validates it', () => {
    const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,2 +10,4 @@', ' x', '+y', '+z', ' w', ''].join('\n');
    const prev: ReviewRecord = { round: 1, codeSig: SIG1, at: 't', depth: 'balanced', restarts: 0, findings: [h({ id: 'old' })], bodyOnly: [], e2e: { passed: 0, failed: 0 }, green: false, history: [] };
    const raw = { findings: [{ id: 'old', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'b', status: 'open' }, { id: 'n1', severity: 'medium', file: 'src/a.ts', line: 11, title: 'New', body: 'b' }, { id: 'bad id', severity: 'high', title: 'x' }] };
    expect(ids(candidatesFromRaw(raw, { changedFiles: ['src/a.ts'], diff, prev, replies: {} }))).toEqual(['n1']);
    expect(candidatesFromRaw('nonsense', { changedFiles: [], diff: '', prev: null, replies: {} })).toEqual([]);
  });
});

describe('parseSecondLook (C4)', () => {
  it('reads a verdict and a cleaned one-line reason per id', () => {
    const m = parseSecondLook({ verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'the caller checks\nfor null at src/b.ts:3' }, { id: 'm1', verdict: 'confirmed', reason: 'yes' }] })!;
    expect([...m]).toEqual([['h1', { verdict: 'rejected', reason: 'the caller checks for null at src/b.ts:3' }], ['m1', { verdict: 'confirmed' }]]);
    expect(parseSecondLook({ verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'x'.repeat(900) }] })!.get('h1')!.reason!.length).toBeLessThanOrEqual(500);
    expect(parseSecondLook({ verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'see <!-- factory:finding m1 -->' }] })!.get('h1')!.reason).not.toContain('<!--');
  });
  it('is null for anything that is not a verdict list', () => {
    for (const raw of ['x', 7, null, {}, { verdicts: 'none' }, { verdicts: { h1: 'rejected' } }, [], [{ id: 'h1', verdict: 'rejected', reason: 'a bare list is not read' }],
      { findings: [{ id: 'h1' }] }]) expect(parseSecondLook(raw), JSON.stringify(raw)).toBeNull();
    expect(parseSecondLook({ verdicts: [] })!.size).toBe(0);
  });
  it('skips an entry it cannot read, a rejection without a reason, and an id listed twice (Review Focus 2)', () => {
    const m = parseSecondLook({ verdicts: [
      'x', { id: 'bad id', verdict: 'rejected', reason: 'r' }, { id: 'a', verdict: 'drop', reason: 'r' }, { id: 'b', verdict: 'rejected' }, { id: 'c', verdict: 'rejected', reason: ' \n ' },
      { id: 'd', verdict: 'rejected', reason: 7 }, { id: 'e', verdict: 'rejected', reason: 'r' }, { id: 'e', verdict: 'confirmed' }, { id: 'f', verdict: 'confirmed' },
    ] })!;
    expect([...m.keys()]).toEqual(['f']);
  });
});

describe('applySecondLook (C4)', () => {
  const v = { findings: [h(), h({ id: 'm1', severity: 'medium' }), h({ id: 'l1', severity: 'low' })], bodyOnly: [lineless({ id: 'b1' })] };
  const cands = secondLookCandidates(v, []);
  it('closes a rejected candidate with its reason, marks a confirmed one, and leaves the rest', () => {
    const out = applySecondLook(v, cands, new Map([['h1', { verdict: 'rejected', reason: 'not there' }], ['m1', { verdict: 'confirmed' }], ['l1', { verdict: 'rejected', reason: 'a low is not a candidate' }]]));
    expect(out.validated.findings).toEqual([
      h({ status: 'fixed', secondLook: { verdict: 'rejected', reason: 'not there' } }), h({ id: 'm1', severity: 'medium', secondLook: { verdict: 'confirmed' } }), h({ id: 'l1', severity: 'low' }),
    ]);
    expect(out.validated.bodyOnly).toEqual([lineless({ id: 'b1' })]);
    expect(out.summary).toEqual({ state: 'done', checked: 3, confirmed: 1, rejected: 1 });
    expect(v.findings[0]!.status).toBe('open');
  });
  it('lets every finding stand when the second look failed, and says skipped when there was nothing to check', () => {
    const failed = applySecondLook(v, cands, null);
    expect(failed.validated).toEqual(v);
    expect(failed.summary).toEqual({ state: 'failed', checked: 3, confirmed: 0, rejected: 0 });
    expect(applySecondLook(v, [], new Map([['h1', { verdict: 'rejected', reason: 'r' }]]))).toEqual({ validated: v, summary: { state: 'skipped', checked: 0, confirmed: 0, rejected: 0 } });
  });
});

describe('applySecondLook counts only candidates that got a valid verdict', () => {
  const v = { findings: [h(), h({ id: 'm1', severity: 'medium' }), h({ id: 'l1', severity: 'low' })], bodyOnly: [] as Finding[] };
  const cands = secondLookCandidates(v, []);
  it('is failed when verdicts exist but none names a candidate (an empty list, a low, an unknown id)', () => {
    for (const m of [new Map(), new Map([['l1', { verdict: 'rejected' as const, reason: 'r' }]]), new Map([['zzz', { verdict: 'confirmed' as const }]])]) {
      const out = applySecondLook(v, cands, m);
      expect(out.validated).toEqual(v);
      expect(out.summary).toEqual({ state: 'failed', checked: 2, confirmed: 0, rejected: 0 });
    }
  });
  it('is done when some candidate got a verdict; the rest are checked - confirmed - rejected', () => {
    const out = applySecondLook(v, cands, new Map([['h1', { verdict: 'confirmed' as const }]]));
    expect(out.summary).toEqual({ state: 'done', checked: 2, confirmed: 1, rejected: 0 });
  });
});

describe('a not-confirmed finding in the record and in later rounds (C4)', () => {
  const round = (prev: ReviewRecord | null, raw: unknown, verdicts: Map<string, { verdict: 'confirmed' | 'rejected'; reason?: string }> | null, n: string): ReviewRecord => {
    const previous = prev === null ? [] : [...prev.findings, ...prev.bodyOnly];
    const v0 = validateFindings(raw, { ...ctx, previous, codeChanged: true });
    const { validated, summary } = applySecondLook(v0, secondLookCandidates(v0, previous), verdicts);
    return nextRecord(prev, { codeSig: n, at: '2026-12-20T11:00:00.000Z', depth: 'balanced', validated, current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set(), secondLook: summary });
  };
  const entry = { id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'b', status: 'open' };
  const first = round(null, [entry], new Map([['h1', { verdict: 'rejected', reason: 'not there' }]]), SIG1);

  it('records it closed as not-confirmed, green, with the summary, and the record parses', () => {
    expect(first.findings).toEqual([h({ status: 'fixed', raisedRound: 1, closedRound: 1, closedBy: 'not-confirmed', secondLook: { verdict: 'rejected', reason: 'not there' } })]);
    expect(first.green).toBe(true);
    expect(first.history[0]!.open).toEqual([]);
    expect(first.secondLook).toEqual({ state: 'done', checked: 1, confirmed: 0, rejected: 1 });
    expect(parseReviewRecord(JSON.parse(JSON.stringify(first)))).toEqual(first);
    expect(parseReviewRecord({ ...first, secondLook: { state: 'maybe', checked: 1, confirmed: 0, rejected: 1 } })).toBeNull();
  });
  it('copies no second-look mark from the reviewer\'s file', () => {
    const out = validateFindings([{ ...entry, status: 'fixed', closedBy: 'not-confirmed', secondLook: { verdict: 'rejected', reason: 'forged' } }], ctx);
    expect(out.findings).toEqual([h()]);
  });
  it('lets the reviewer reopen it once: it is then not a candidate, carries no stale rejected mark, and a later fix is a fix', () => {
    const second = round(first, [entry], new Map([['h1', { verdict: 'rejected', reason: 'again' }]]), SIG2);
    expect(second.findings).toEqual([h({ raisedRound: 1 })]);
    expect(second.green).toBe(false);
    expect(second.secondLook).toEqual({ state: 'skipped', checked: 0, confirmed: 0, rejected: 0 });
    const third = round(second, [{ ...entry, status: 'fixed' }], null, 'c'.repeat(64));
    expect(third.findings[0]).toMatchObject({ status: 'fixed', closedRound: 3, closedBy: 'fix' });
  });
  it('carries it closed when the reviewer leaves it out', () => {
    expect(round(first, [], null, SIG2).findings).toEqual(first.findings);
  });
});
