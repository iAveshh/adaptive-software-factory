import { describe, expect, it } from 'vitest';
import { aiReviewFactsOf } from '../src/gates/facts.js';
import { nextStage, type RunFacts } from '../src/gates/gates.js';
import type { Dismissal, Finding } from '../src/review/findings.js';
import type { ReviewRecord } from '../src/review/records.js';

const [S1, S2, S3] = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)];
const X = 'src/a.ts\u0000X';
const Y = 'src/a.ts\u0000Y';
const D: Dismissal = { login: 'alice', at: '2026-12-20T10:00:00.000Z', reason: 'false alarm', comment: 501 };
const f = (over: Partial<Finding> = {}): Finding => ({ id: 'x', severity: 'high', file: 'src/a.ts', line: 12, title: 'X', body: 'b', status: 'open', raisedRound: 1, ...over });
const gone = (over: Partial<Finding> = {}): Finding => f({ status: 'fixed', closedRound: 3, closedBy: 'dismissed', dismissed: D, ...over });
const h = (round: number, codeSig: string, open: string[]): ReviewRecord['history'][number] =>
  ({ round, codeSig, at: `2026-12-20T0${round}:00:00.000Z`, open, serious: open, counts: { high: open.length, medium: 0, low: 0, decision: 0 } });
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  round: 3, codeSig: S3, at: '2026-12-20T09:00:00.000Z', depth: 'balanced', restarts: 0, findings: [gone()], bodyOnly: [],
  e2e: { passed: 0, failed: 0 }, green: true, history: [h(1, S1, [X]), h(2, S2, [X]), h(3, S3, [X])], ...over,
});
const base: RunFacts = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, deployUpdatedAt: '2026-12-20T08:30:00.000Z' };

describe('the green time after a dismissal (Review Focus 3)', () => {
  it('is the dismissal comment\'s time when that is later than the record', () => {
    expect(aiReviewFactsOf(rec(), {}, {}, S3)).toMatchObject({ green: true, greenAt: '2026-12-20T10:00:00.000Z' });
    expect(aiReviewFactsOf(rec({ findings: [gone(), gone({ id: 'z', title: 'Z', dismissed: { ...D, at: '2026-12-20T10:30:00.000Z' } })] }), {}, {}, S3).greenAt).toBe('2026-12-20T10:30:00.000Z');
  });
  it('stays the record\'s time when the dismissal is older, unreadable or absent', () => {
    expect(aiReviewFactsOf(rec({ findings: [gone({ dismissed: { ...D, at: '2026-12-20T08:00:00.000Z' } })] }), {}, {}, S3).greenAt).toBe('2026-12-20T09:00:00.000Z');
    expect(aiReviewFactsOf(rec({ findings: [gone({ dismissed: { ...D, at: 'soon' } })] }), {}, {}, S3).greenAt).toBe('2026-12-20T09:00:00.000Z');
    expect(aiReviewFactsOf(rec({ findings: [f({ status: 'fixed' })] }), {}, {}, S3).greenAt).toBe('2026-12-20T09:00:00.000Z');
  });
  it('an approval given before the dismissal does not count; one given after it does', () => {
    const facts: RunFacts = { ...base, aiReview: aiReviewFactsOf(rec(), {}, {}, S3) };
    const stage = (at: string) => nextStage(['deploy'], [{ gate: 'deploy', actor: 'alice', at }], [], facts, 'medium', 'label');
    expect(stage('2026-12-20T09:30:00.000Z')).toBe('await-deploy-approval');
    expect(stage('2026-12-20T10:00:00.000Z')).toBe('await-deploy-approval');
    expect(stage('2026-12-20T10:00:01.000Z')).toBe('deploy');
  });
  it('a record for other code is never green, dismissed or not', () => {
    expect(aiReviewFactsOf(rec(), {}, {}, S1)).toMatchObject({ green: false, reviewedCode: false });
  });
});

describe('the no-progress pause leaves dismissed findings out (S4)', () => {
  const stuck = (x: Finding, more: Finding[] = []): ReviewRecord =>
    rec({ green: false, findings: [x, f({ id: 'y', title: 'Y', raisedRound: 3 }), ...more], history: [h(1, S1, [X]), h(2, S2, [X]), h(3, S3, [X, Y])] });
  it('is paused while the finding that stayed open for three rounds is open', () => {
    expect(aiReviewFactsOf(stuck(f()), {}, {}, S3).paused).toBe(true);
  });
  it('is not paused once that finding is dismissed: the builder gets the new finding', () => {
    const ai = aiReviewFactsOf(stuck(gone()), {}, {}, S3);
    expect(ai.paused).toBe(false);
    expect(nextStage([], [], [], { ...base, aiReview: ai }, 'medium')).toBe('ai-fix');
  });
  it('keeps a fingerprint that a still open finding shares with the dismissed one', () => {
    expect(aiReviewFactsOf(stuck(gone(), [f({ id: 'x2', line: 30 })]), {}, {}, S3).paused).toBe(true);
  });
  it('a record with only reviewer-owed findings left waits for a person, as before', () => {
    const owed = f({ id: 'criteria-unverified', file: 'PR description', line: undefined, title: 'Acceptance criteria without a verdict', raisedRound: 3 });
    const ai = aiReviewFactsOf(rec({ green: false, findings: [gone()], bodyOnly: [owed] }), {}, {}, S3);
    expect(ai.reviewerOwed).toBe(true);
    expect(nextStage([], [], [], { ...base, aiReview: ai }, 'medium')).toBe('await-ai-review-help');
  });
});
