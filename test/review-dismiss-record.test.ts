import { describe, expect, it } from 'vitest';
import { validateFindings, type Dismissal, type Finding } from '../src/review/findings.js';
import { nextRecord, parseReviewRecord, type ReviewRecord } from '../src/review/records.js';

const SIG1 = 'a'.repeat(64);
const SIG2 = 'b'.repeat(64);
const D: Dismissal = { login: 'alice', at: '2026-12-20T10:00:00.000Z', reason: 'false alarm: the caller checks for null', comment: 501, url: 'https://github.com/o/r/pull/7#issuecomment-501' };
const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 20]] as [number, number][] } };
const f = (over: Partial<Finding> = {}): Finding => ({
  id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'b', status: 'open', raisedRound: 1, ...over,
});
const gone = (over: Partial<Finding> = {}): Finding => f({ status: 'fixed', closedRound: 1, closedBy: 'dismissed', dismissed: D, ...over });
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 1, codeSig: SIG1, at: '2026-12-20T09:00:00.000Z', depth: 'balanced', restarts: 0, findings: [gone()], bodyOnly: [],
  e2e: { passed: 0, failed: 0 }, green: true,
  history: [{ round: 1, codeSig: SIG1, at: '2026-12-20T09:00:00.000Z', open: ['src/a.ts\u0000Null dereference'], serious: ['src/a.ts\u0000Null dereference'], counts: { high: 1, medium: 0, low: 0, decision: 0 } }],
  dismissReadTo: 501, ...over,
});
const round = (prev: ReviewRecord, raw: unknown, c: { changedFiles: string[]; hunks: Record<string, [number, number][]> } = ctx, codeSig = SIG2): ReviewRecord => nextRecord(prev, {
  codeSig, at: '2026-12-20T11:00:00.000Z', depth: 'balanced',
  validated: validateFindings(raw, { ...c, previous: [...prev.findings, ...prev.bodyOnly], codeChanged: codeSig !== prev.codeSig }),
  current: c, e2e: { passed: 0, failed: 0 }, answered: new Set(),
});

describe('a dismissal in the review record (S3)', () => {
  it('parses a record with a dismissed finding and the read mark, and one without them', () => {
    expect(parseReviewRecord(JSON.parse(JSON.stringify(rec())))).toEqual(rec());
    const { url: _u, ...noUrl } = D;
    expect(parseReviewRecord(rec({ findings: [gone({ dismissed: noUrl })] }))?.findings[0]!.dismissed).toEqual(noUrl);
    const { dismissReadTo: _m, ...old } = rec({ findings: [f()], green: false });
    expect(parseReviewRecord(old)).toEqual(old);
  });
  it('refuses a malformed dismissal or read mark (the record is then unreadable, never half read)', () => {
    expect(parseReviewRecord(rec({ findings: [gone({ dismissed: { ...D, comment: 0 } })] }))).toBeNull();
    expect(parseReviewRecord(rec({ findings: [gone({ dismissed: { login: 'alice' } as unknown as Dismissal })] }))).toBeNull();
    expect(parseReviewRecord(rec({ dismissReadTo: -1 }))).toBeNull();
  });
});

describe('the reviewer cannot dismiss, and cannot reopen a dismissed finding (Review Focus 1 and 4)', () => {
  it('copies no dismissal from the reviewer\'s file', () => {
    const out = validateFindings([{ id: 'n1', severity: 'high', file: 'src/a.ts', line: 12, title: 'T', body: 'b', status: 'fixed', closedBy: 'dismissed', closedRound: 1, dismissed: D }], ctx);
    expect(out.findings).toEqual([{ id: 'n1', severity: 'high', file: 'src/a.ts', line: 12, title: 'T', body: 'b', status: 'open' }]);
  });
  it('puts aside an entry for a dismissed id, whatever it says, without counting it as dropped', () => {
    for (const entry of [
      { id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'still wrong', status: 'open' },
      { id: 'h1', severity: 'decision', file: 'src/a.ts', title: 'Null dereference', body: 'now a question', status: 'open' },
      { id: 'h1', severity: 'low', file: 'src/b.ts', title: '', status: 'fixed' },
    ]) {
      const out = validateFindings([entry], { ...ctx, previous: [gone()], codeChanged: true });
      expect([out.findings, out.bodyOnly, out.dropped], JSON.stringify(entry)).toEqual([[], [], 0]);
    }
  });
  it('carries a dismissed finding closed through later rounds, on changed code, with its dismissal and the read mark', () => {
    for (const raw of [[], [{ id: 'h1', severity: 'high', file: 'src/a.ts', line: 12, title: 'Null dereference', body: 'again', status: 'open' }]]) {
      const next = round(rec(), raw);
      expect(next.findings).toEqual([gone()]);
      expect(next.bodyOnly).toEqual([]);
      expect(next.green).toBe(true);
      expect(next.dismissReadTo).toBe(501);
      expect(next.history[1]!.open).toEqual([]);
    }
  });
  it('keeps closedBy dismissed when the file leaves the change', () => {
    const next = round(rec(), [], { changedFiles: [], hunks: {} });
    const { line: _l, ...noLine } = gone();
    expect([...next.findings, ...next.bodyOnly]).toEqual([noLine]);
  });
  it('a record without a read mark gets none', () => {
    const { dismissReadTo: _m, ...old } = rec();
    expect('dismissReadTo' in round(old, [])).toBe(false);
  });
});
