import { describe, expect, it } from 'vitest';
import { applyCriteriaFindings, checkCriteria, CRITERIA_UNMET_ID, CRITERIA_UNVERIFIED_ID, parseCriteria, type CriterionVerdict, type Verdict } from '../src/review/criteria.js';
import { isGreen, RESERVED_IDS, type Finding } from '../src/review/findings.js';

const e = (criterion: number, verdict: Verdict = 'met', evidence = 'src/a.ts:12 returns 404; test missing-id passes'): CriterionVerdict => ({ criterion, verdict, evidence });
const none = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
const high = (criterion: number, over: Partial<Finding> = {}): Finding => ({ id: `h${criterion}`, severity: 'high', file: 'src/a.ts', criterion, title: `AC${criterion} fails`, body: 'b', status: 'open', ...over });
const UNVERIFIED: Finding = { id: 'criteria-unverified', severity: 'high', file: 'PR description', title: 'Acceptance criteria without a verdict', status: 'open',
  body: 'The spec lists 3 acceptance criteria. The reviewer gave no usable verdict for criteria 1, 2, 3: each needs one entry in the criteria list of findings.json with the verdict met or not-met and its evidence. The next review round clears this when every criterion has a verdict. A person can add the label factory:ai-review-override to accept the review without them.' };

describe('parseCriteria', () => {
  it('reads the criteria list of an object; a bare array or a missing list has none', () => {
    expect(parseCriteria({ findings: [], criteria: [e(1), { criterion: '2', verdict: 'not-met', evidence: ' GET /x\n gives 500 ' }] }))
      .toEqual([e(1), { criterion: 2, verdict: 'not-met', evidence: 'GET /x gives 500' }]);
    expect(parseCriteria([])).toEqual([]);
    expect(parseCriteria({ findings: [] })).toEqual([]);
    expect(parseCriteria({ criteria: 'x' })).toEqual([]);
    expect(parseCriteria(null)).toEqual([]);
  });
  it('leaves out an entry with an invalid number or verdict; evidence that is missing or not a string is empty', () => {
    expect(parseCriteria({ criteria: [{ criterion: 0, verdict: 'met', evidence: 'x' }, { criterion: 1, verdict: 'passed', evidence: 'x' }, 'nope', null,
      { criterion: 2, verdict: 'met' }, { criterion: 3, verdict: 'met', evidence: 7 }] }))
      .toEqual([{ criterion: 2, verdict: 'met', evidence: '' }, { criterion: 3, verdict: 'met', evidence: '' }]);
  });
  it('cleans the evidence like other agent text, on one line, capped at 600 (Review Focus 3)', () => {
    const [c] = parseCriteria({ criteria: [e(1, 'met', `@alice <!-- factory:finding h1 --> closes #3\nghp_abcdefghijklmnopqrstuvwxyz ${'y'.repeat(900)}`)] }, []);
    expect(c!.evidence).toHaveLength(600);
    expect(c!.evidence).not.toMatch(/@alice/);
    expect(c!.evidence).not.toContain('<!--');
    expect(c!.evidence).not.toContain('ghp_');
    expect(c!.evidence).not.toContain('\n');
  });
  it('reads at most 1000 entries', () => {
    expect(parseCriteria({ criteria: Array.from({ length: 1200 }, (_, i) => e(i + 1)) })).toHaveLength(1000);
  });
});

describe('checkCriteria', () => {
  it('gives one resolved entry for each criterion 1 to n; a number above n is ignored', () => {
    const r = checkCriteria(4, [e(1), e(2, 'not-met'), e(3, 'unverified'), e(9)]);
    expect(r.criteria).toEqual([e(1), e(2, 'not-met'), e(3, 'unverified'), { criterion: 4, verdict: 'unverified', evidence: '' }]);
    expect(r.unverified).toEqual([3, 4]);
    expect(r.notMet).toEqual([2]);
  });
  it('a verdict without evidence, or two entries that disagree, is unverified; two that agree count once', () => {
    expect(checkCriteria(1, [e(1, 'met', '')])).toEqual({ criteria: [{ criterion: 1, verdict: 'unverified', evidence: '' }], unverified: [1], notMet: [] });
    expect(checkCriteria(1, [e(1, 'met'), e(1, 'not-met')])).toEqual({ criteria: [{ criterion: 1, verdict: 'unverified', evidence: '' }], unverified: [1], notMet: [] });
    expect(checkCriteria(1, [e(1, 'met', ''), e(1, 'met')])).toEqual({ criteria: [e(1)], unverified: [], notMet: [] });
  });
});

describe('applyCriteriaFindings', () => {
  const ids = (x: { bodyOnly: Finding[] }): string[] => x.bodyOnly.map((f) => f.id);
  it('uses the reserved ids', () => {
    expect(RESERVED_IDS).toContain(CRITERIA_UNVERIFIED_ID);
    expect(RESERVED_IDS).toContain(CRITERIA_UNMET_ID);
  });
  it('criteria in the spec and no list: one open high naming every number, so not green (G3)', () => {
    const r = applyCriteriaFindings(none, { n: 3, entries: [], previous: [], round: [] });
    expect(r.validated.bodyOnly).toEqual([UNVERIFIED]);
    expect(isGreen(r.validated.bodyOnly, new Set())).toBe(false);
    expect(r.criteria).toEqual([1, 2, 3].map((n) => ({ criterion: n, verdict: 'unverified', evidence: '' })));
    expect(applyCriteriaFindings(none, { n: 2, entries: [e(1)], previous: [], round: [] }).validated.bodyOnly[0]!.body)
      .toContain('The spec lists 2 acceptance criteria. The reviewer gave no usable verdict for criterion 2: each needs');
    expect(none.bodyOnly).toEqual([]);
  });
  it('every criterion met with evidence adds nothing', () => {
    expect(applyCriteriaFindings(none, { n: 2, entries: [e(1), e(2)], previous: [], round: [] })).toEqual({ validated: none, criteria: [e(1), e(2)] });
  });
  it('not-met needs an open high finding with that criterion number, anywhere in the round', () => {
    const entries = [e(1), e(2, 'not-met', 'POST /items gives 500')];
    const r = applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [] });
    expect(r.validated.bodyOnly).toEqual([{ id: 'criteria-unmet', severity: 'high', file: 'PR description', title: 'Acceptance criteria not met, with no finding', status: 'open',
      body: 'The reviewer marked criterion 2 as not met but raised no open high finding for it. What the reviewer saw:\n\n- Criterion 2: POST /items gives 500\n\nThe change is not green until the reviewer marks it met.' }]);
    expect(ids(applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [high(2)] }).validated)).toEqual([]);
    for (const other of [high(2, { severity: 'medium' }), high(2, { status: 'fixed' }), high(1)]) {
      expect(ids(applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [other] }).validated)).toEqual(['criteria-unmet']);
    }
    expect(applyCriteriaFindings(none, { n: 3, entries: [e(1, 'not-met', 'a'), e(2), e(3, 'not-met', 'c')], previous: [], round: [] }).validated.bodyOnly[0]!.body)
      .toBe('The reviewer marked criteria 1, 3 as not met but raised no open high finding for them. What the reviewer saw:\n\n- Criterion 1: a\n- Criterion 3: c\n\nThe change is not green until the reviewer marks them met.');
  });
  it('closes an earlier open one when the condition no longer holds; a spec without a list closes it too', () => {
    const was = { ...UNVERIFIED, body: 'old' };
    expect(applyCriteriaFindings(none, { n: 1, entries: [e(1)], previous: [was], round: [] }).validated.bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    const r = applyCriteriaFindings(none, { n: 0, entries: [e(1)], previous: [was], round: [] });
    expect(r.validated.bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    expect(r.criteria).toBeUndefined();
  });
  it('is held when the spec cannot be read, or this round has an open app-start or tamper finding (Review Focus 4)', () => {
    const was = { ...UNVERIFIED, body: 'old' };
    expect(applyCriteriaFindings(none, { n: undefined, entries: [], previous: [was], round: [] })).toEqual({ validated: none });
    for (const id of ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed', 'reviewer-changed-files']) {
      const v = { ...none, bodyOnly: [{ id, severity: 'high', file: 'PR description', title: 't', body: 'b', status: 'open' } as Finding] };
      expect(applyCriteriaFindings(v, { n: 2, entries: [], previous: [was], round: v.bodyOnly }), id).toEqual({ validated: v });
    }
    const closed = { ...none, bodyOnly: [{ id: 'e2e-app-start', severity: 'high', file: 'PR description', title: 't', body: 'b', status: 'fixed' } as Finding] };
    expect(ids(applyCriteriaFindings(closed, { n: 2, entries: [], previous: [], round: closed.bodyOnly }).validated)).toEqual(['e2e-app-start', 'criteria-unverified']);
  });
});
