import { describe, expect, it } from 'vitest';
import { aiReviewFactsOf } from '../src/gates/facts.js';
import type { Finding } from '../src/review/findings.js';
import type { Replies, ReviewRecord } from '../src/review/records.js';

const SIG = 'a'.repeat(64);
const FP = 'src/a.ts\u0000Rename tmp';
const BUG = 'src/a.ts\u0000Bug';
const low = (over: Partial<Finding> = {}): Finding => ({
  id: 'l1', severity: 'low', file: 'src/a.ts', line: 12, title: 'Rename tmp', body: 'b', status: 'accepted', raisedRound: 1, closedRound: 5, closedBy: 'reply', ...over,
});
const bug: Finding = { id: 'm1', severity: 'medium', file: 'src/a.ts', line: 13, title: 'Bug', body: 'b', status: 'open', raisedRound: 5 };
const hist = (round: number, open: string[], serious: string[] = []): ReviewRecord['history'][number] => ({
  round, codeSig: String(round).repeat(64), at: `2026-12-20T0${round}:00:00.000Z`, open, serious, counts: { high: 0, medium: serious.length, low: open.length - serious.length, decision: 0 },
});
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 5, codeSig: SIG, at: '2026-12-20T05:00:00.000Z', depth: 'balanced', restarts: 0, findings: [low()], bodyOnly: [],
  e2e: { passed: 0, failed: 0 }, green: true, history: [1, 2, 3, 4, 5].map((n) => hist(n, [FP])), ...over,
});
const R = (at: string): Replies => ({ l1: { text: 'kept', at } });

describe('greenAt after a reply closed a low (A6)', () => {
  it('is the reply time when that is later than the record', () => {
    expect(aiReviewFactsOf(rec(), R('2026-12-20T05:30:00.000Z'), {}, SIG).greenAt).toBe('2026-12-20T05:30:00.000Z');
  });
  it('is the record time for an older reply, a reply time that does not parse, and a reply to a finding not closed by it', () => {
    expect(aiReviewFactsOf(rec(), R('2026-12-20T04:00:00.000Z'), {}, SIG).greenAt).toBe('2026-12-20T05:00:00.000Z');
    expect(aiReviewFactsOf(rec(), R('soon'), {}, SIG).greenAt).toBe('2026-12-20T05:00:00.000Z');
    expect(aiReviewFactsOf(rec({ findings: [low({ status: 'fixed', closedBy: 'fix' })] }), R('2026-12-20T05:30:00.000Z'), {}, SIG).greenAt).toBe('2026-12-20T05:00:00.000Z');
  });
});

describe('greenAt uses the time the low was closed (closedAt)', () => {
  it('counts the close time, not the earlier reply time', () => {
    const closed = rec({ findings: [low({ closedAt: '2026-12-20T06:00:00.000Z' })] });
    expect(aiReviewFactsOf(closed, R('2026-12-20T05:30:00.000Z'), {}, SIG).greenAt).toBe('2026-12-20T06:00:00.000Z');
  });
  it('falls back to the reply time when closedAt is missing or does not parse', () => {
    expect(aiReviewFactsOf(rec({ findings: [low({ closedAt: 'later' })] }), R('2026-12-20T05:30:00.000Z'), {}, SIG).greenAt).toBe('2026-12-20T05:30:00.000Z');
  });
});

describe('the pause after a reply closed a low (A6)', () => {
  const notGreen = (findings: Finding[]): ReviewRecord => rec({ green: false, findings, history: [...[1, 2, 3, 4].map((n) => hist(n, [FP])), hist(5, [FP, BUG], [BUG])] });
  it('does not hold the other findings at the five-round backstop', () => {
    expect(aiReviewFactsOf(notGreen([low(), bug]), R('2026-12-20T05:30:00.000Z'), {}, SIG).paused).toBe(false);
  });
  it('still pauses when the low is open, or another open finding has the same fingerprint', () => {
    expect(aiReviewFactsOf(notGreen([low({ status: 'open', closedRound: undefined, closedBy: undefined }), bug]), {}, {}, SIG).paused).toBe(true);
    expect(aiReviewFactsOf(notGreen([low(), low({ id: 'l2', status: 'open', closedRound: undefined, closedBy: undefined }), bug]), R('2026-12-20T05:30:00.000Z'), {}, SIG).paused).toBe(true);
  });
});
