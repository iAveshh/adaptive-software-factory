import { describe, expect, it } from 'vitest';
import { validateFindings, type Finding } from '../src/review/findings.js';
import { closeRepliedLows, nextRecord, type Replies, type ReviewRecord } from '../src/review/records.js';

const SIG1 = 'a'.repeat(64);
const SIG2 = 'b'.repeat(64);
const FP = 'src/a.ts\u0000Rename tmp';
const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 20]] as [number, number][] } };
const low = (over: Partial<Finding> = {}): Finding => ({
  id: 'l1', severity: 'low', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'b', status: 'open', raisedRound: 1, ...over,
});
const answered = (over: Partial<Finding> = {}): Finding => low({ status: 'accepted', closedRound: 1, closedBy: 'reply', ...over });
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 1, codeSig: SIG1, at: '2026-12-20T09:00:00.000Z', depth: 'balanced', restarts: 0, findings: [low()], bodyOnly: [],
  e2e: { passed: 0, failed: 0 }, green: false,
  history: [{ round: 1, codeSig: SIG1, at: '2026-12-20T09:00:00.000Z', open: [FP], serious: [], counts: { high: 0, medium: 0, low: 1, decision: 0 } }],
  ...over,
});
const R: Replies = { l1: { text: 'tmp is the name the spec uses', at: '2026-12-20T09:30:00.000Z' } };
const round = (prev: ReviewRecord, raw: unknown): ReviewRecord => nextRecord(prev, {
  codeSig: SIG2, at: '2026-12-20T11:00:00.000Z', depth: 'balanced',
  validated: validateFindings(raw, { ...ctx, previous: [...prev.findings, ...prev.bodyOnly], replies: new Set(Object.keys(R)), codeChanged: true }),
  current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set(),
});

describe('closeRepliedLows (A1, A2, A4)', () => {
  it('closes an open low that has a reply, and computes green again', () => {
    const before = rec();
    const out = closeRepliedLows(before, R);
    expect(out.closed).toEqual(['l1']);
    expect(out.rec.findings).toEqual([answered()]);
    expect(out.rec.green).toBe(true);
    expect({ ...out.rec, findings: before.findings, green: false }).toEqual(before);
    expect(before.findings[0]!.status).toBe('open');
  });
  it('finds the low in bodyOnly too', () => {
    const { line: _l, ...noLine } = low();
    expect(closeRepliedLows(rec({ findings: [], bodyOnly: [noLine] }), R).rec.bodyOnly[0]).toMatchObject({ status: 'accepted', closedBy: 'reply', closedRound: 1 });
  });
  it('changes nothing without a reply, with a blank reply, or for an id that is only a property of every object', () => {
    for (const [r, replies] of [
      [rec(), {}], [rec(), { l1: { text: ' \n\t', at: 't' } }], [rec(), { other: R['l1']! }],
      [rec({ findings: [low({ id: 'constructor' })] }), {}], [rec({ findings: [low({ id: 'toString' })] }), {}],
    ] as [ReviewRecord, Replies][]) {
      const out = closeRepliedLows(r, replies);
      expect(out.closed).toEqual([]);
      expect(out.rec).toBe(r);
    }
  });
  it('never closes a high, a medium or a decision, whatever the replies say (Review Focus 1)', () => {
    for (const severity of ['high', 'medium', 'decision'] as const) {
      const r = rec({ findings: [low({ severity })] });
      expect(closeRepliedLows(r, R).rec).toBe(r);
    }
  });
  it('leaves a low that is already closed as it is', () => {
    const r = rec({ findings: [low({ status: 'fixed', closedRound: 1, closedBy: 'fix' })] });
    expect(closeRepliedLows(r, R).rec).toBe(r);
  });
  it('never closes a factory-computed finding, also one recorded as low that has a reply (A4, Review Focus 8)', () => {
    const r = rec({ findings: [low({ id: 'e2e-none-ran', title: 'No end-to-end check ran' }), low()] });
    const out = closeRepliedLows(r, { ...R, 'e2e-none-ran': { text: 'not needed here', at: '2026-12-20T09:30:00.000Z' } });
    expect(out.closed).toEqual(['l1']);
    expect(out.rec.findings.map((f) => [f.id, f.status])).toEqual([['e2e-none-ran', 'open'], ['l1', 'accepted']]);
    expect(out.rec.green).toBe(false);
    const only = rec({ findings: [low({ id: 'e2e-none-ran' })] });
    expect(closeRepliedLows(only, { 'e2e-none-ran': R['l1']! }).rec).toBe(only);
  });
  it('closes only for a reply written after the record (a reply at or before the record time, or one whose time does not parse, is old)', () => {
    for (const at of ['2026-12-20T09:00:00.000Z', '2026-12-20T08:00:00.000Z', 'soon', '']) {
      const r = rec();
      const out = closeRepliedLows(r, { l1: { text: 'old text', at } }, '2026-12-20T12:00:00.000Z');
      expect(out.closed).toEqual([]);
      expect(out.rec).toBe(r);
    }
  });
  it('stamps closedAt with the given time on each low it closes', () => {
    const out = closeRepliedLows(rec(), R, '2026-12-20T12:00:00.000Z');
    expect(out.rec.findings[0]).toMatchObject({ status: 'accepted', closedBy: 'reply', closedRound: 1, closedAt: '2026-12-20T12:00:00.000Z' });
    expect(closeRepliedLows(rec(), R).rec.findings[0]).not.toHaveProperty('closedAt');
  });
  it('is not green while something else blocks, and never green with a decision', () => {
    expect(closeRepliedLows(rec({ findings: [low(), low({ id: 'm1', severity: 'medium', title: 'Bug' })] }), R).rec.green).toBe(false);
    expect(closeRepliedLows(rec({ findings: [low(), low({ id: 'd1', severity: 'decision', title: 'Which?' })] }), R).rec.green).toBe(false);
  });
});

describe('the reviewer cannot keep a replied low open (A3)', () => {
  const prev = rec({ findings: [answered()], green: true });
  it('puts aside an entry for a low closed by a reply, whatever it says, without counting it as dropped', () => {
    for (const entry of [
      { id: 'l1', severity: 'low', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'still a nit', status: 'open' },
      { id: 'l1', severity: 'medium', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'now a medium', status: 'open' },
      { id: 'l1', severity: 'low', file: 'src/b.ts', title: '', status: 'fixed' },
    ]) {
      const out = validateFindings([entry], { ...ctx, previous: prev.findings, codeChanged: true });
      expect([out.findings, out.bodyOnly, out.dropped], JSON.stringify(entry)).toEqual([[], [], 0]);
    }
  });
  it('lists the put-aside ids, once each, and leaves the key out when none was put aside', () => {
    const entry = { id: 'l1', severity: 'low', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'again', status: 'open' };
    const dismissed = low({ id: 'h1', status: 'fixed', closedRound: 1, closedBy: 'dismissed' });
    const out = validateFindings([entry, { ...entry, id: 'h1' }, { ...entry, id: 'n1', title: 'New' }], { ...ctx, previous: [...prev.findings, dismissed], codeChanged: true });
    expect(out.putAside).toEqual(['l1', 'h1']);
    expect(out.findings.map((x) => x.id)).toEqual(['n1']);
    expect(out.dropped).toBe(0);
    expect(validateFindings([{ ...entry, id: 'n1' }], { ...ctx, previous: prev.findings })).not.toHaveProperty('putAside');
  });
  it('carries it closed through later rounds', () => {
    const next = round(prev, [{ id: 'l1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'again', status: 'open' }]);
    expect(next.findings).toEqual([answered()]);
    expect(next.green).toBe(true);
    expect(next.history[1]!.open).toEqual([]);
  });
  it('keeps a new low with the same file and title open: new ids are not matched (decision 2)', () => {
    const entry = { id: 'l9', severity: 'low', file: 'src/a.ts', line: 14, title: 'Rename tmp', body: 'again', status: 'open' };
    const out = validateFindings([entry], { ...ctx, previous: prev.findings });
    expect(out.findings).toEqual([{ id: 'l9', severity: 'low', file: 'src/a.ts', line: 14, title: 'Rename tmp', body: 'again', status: 'open' }]);
    const next = round(prev, [entry]);
    expect(next.findings.find((f) => f.id === 'l9')).toEqual({ id: 'l9', severity: 'low', file: 'src/a.ts', line: 14, title: 'Rename tmp', body: 'again', status: 'open', raisedRound: 2 });
    expect(next.findings.find((f) => f.id === 'l1')).toEqual(answered());
    expect(next.green).toBe(false);
  });
});
