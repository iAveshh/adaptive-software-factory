import { describe, expect, it } from 'vitest';
import { summarize } from '../../src/evidence/spend.js';
import type { RunCost } from '../../src/evidence/cost.js';
import type { MergedChange } from '../../src/status-app/health.js';
import { agentRow, drillDown, filterChanges, NO_FILTERS, rankBySpend, shortStatus, spendItems, stageSpend, stateOf, type Filters } from '../../src/status-app/view/controls.js';
import { change, iso, MIN, NOW, timeline6 } from './view-fixtures.js';

const DAY = 24 * 3600_000;
const run = (stage: string, costUsd: number | null): RunCost => ({ stage, model: null, costUsd });
const spendOf = (...runs: RunCost[]) => summarize({ costUsd: runs.reduce((a, r) => a + (r.costUsd ?? 0), 0), runs });
const spent = (usd: number) => ({ costUsd: usd, spend: spendOf(run('build', usd)) });

const list = [
  change(17, { title: 'Block holidays', status: 'failed', stage: 'build', waitingSince: null, owner: 'asha', current: { kind: 'failed', since: iso(30 * MIN) }, ...spent(1) }),
  change(18, { title: 'Team calendar', status: 'agent', stage: 'build', waitingSince: null, owner: 'ravi', current: { kind: 'agent-ci', since: iso(5 * MIN) }, ...spent(3) }),
  change(19, { title: 'Export CSV', stage: 'await-plan-approval', owner: 'asha', current: { kind: 'waiting', since: iso(90 * MIN) }, costUsd: null, spend: null }),
  change(20, { title: 'Half-day holidays', stage: 'await-deploy-approval', owner: 'ravi', current: { kind: 'waiting', since: iso(10 * MIN) }, ...spent(2) }),
];
const prs = (f: Partial<Filters>) => filterChanges(list, { ...NO_FILTERS, ...f }).map((v) => v.pr);

describe('filterChanges', () => {
  it('names the state each count filters by', () => {
    expect(list.map(stateOf)).toEqual(['failed', 'working', 'waiting', 'waiting']);
    expect(stateOf(change(1, { current: { kind: 'waiting-decision', since: null }, aiReview: true }))).toBe('decision');
    expect(stateOf(change(1, { status: 'agent', stage: 'ai-review', current: { kind: 'ai-review', since: null }, aiReview: true }))).toBe('review');
    expect(stateOf(change(1, { status: 'done', stage: 'done' }))).toBeNull();
  });
  it('filters by state, text, owner and stage, alone and together', () => {
    expect(prs({ state: 'waiting' })).toEqual([19, 20]);
    expect(prs({ state: 'failed' })).toEqual([17]);
    expect(prs({ owner: 'asha' })).toEqual([19, 17]);
    expect(prs({ stage: 'build' })).toEqual([17, 18]);
    expect(prs({ owner: 'ravi', state: 'waiting' })).toEqual([20]);
    expect(prs({ stage: 'build', text: 'calendar' })).toEqual([18]);
    expect(prs({ state: 'working', owner: 'asha' })).toEqual([]);
  });
  it('searches the title, the number and the id, whatever the case', () => {
    expect(prs({ text: 'HOLIDAYS' })).toEqual([20, 17]);
    expect(prs({ text: '#17' })).toEqual([17]);
    expect(prs({ text: ' 17 ' })).toEqual([17]);
    expect(prs({ text: 'issue-18' })).toEqual([18]);
  });
  it('sorts: needs people first, highest spend (unknown last), longest in this state, newest', () => {
    expect(prs({})).toEqual([19, 20, 17, 18]);
    expect(prs({ sort: 'spend' })).toEqual([18, 20, 17, 19]);
    expect(prs({ sort: 'longest' })).toEqual([19, 17, 20, 18]);
    expect(prs({ sort: 'newest' })).toEqual([20, 19, 18, 17]);
  });
});

const merged = (pr: number, ago: number, usd: number | null): MergedChange => ({
  pr, title: `m${pr}`, url: `https://github.com/o/r/pull/${pr}`, owner: 'meera', mergedAt: new Date(NOW - ago).toISOString(),
  costUsd: usd, spend: usd === null ? null : spendOf(run('verify', usd)),
  leadMs: DAY, waits: {}, failedRun: false, extraRuns: 0, reviewRounds: null,
});
const done = [merged(9, DAY, 5), merged(8, 10 * DAY, null), merged(7, 20 * DAY, 4), merged(20, 2 * DAY, 2.5)];
const items = (scope: 'all' | 'open' | 'merged', days: 7 | 14 | 28 = 14) => spendItems(list, done, { scope, days, now: NOW }).map((i) => i.pr).sort((a, b) => a - b);

describe('spendItems', () => {
  it('takes open and merged changes by scope and days since the merge', () => {
    expect(items('open')).toEqual([17, 18, 19]);
    expect(items('merged', 7)).toEqual([9, 20]);
    expect(items('merged', 14)).toEqual([8, 9, 20]);
    expect(items('merged', 28)).toEqual([7, 8, 9, 20]);
    expect(items('all', 7)).toEqual([9, 17, 18, 19, 20]);
  });
  it('counts a pull request in both lists once, as merged', () => {
    const twenty = spendItems(list, done, { scope: 'all', days: 14, now: NOW }).filter((i) => i.pr === 20);
    expect(twenty).toHaveLength(1);
    expect(twenty[0]).toMatchObject({ open: null, costUsd: 2.5, owner: 'meera' });
    expect(spendItems(list, done, { scope: 'open', days: 14, now: NOW }).some((i) => i.pr === 20)).toBe(false);
  });
  it('agentRow gives an agent’s row, or the total; null without one', () => {
    const [a] = spendItems(list, [], { scope: 'open', days: 14, now: NOW });
    expect(agentRow(a!, 'Build')?.costUsd.sum).toBe(1);
    expect(agentRow(a!, null)?.agent).toBe('Total');
    expect(agentRow(a!, 'Verify')).toBeNull();
    expect(agentRow({ ...a!, spend: null }, null)).toBeNull();
  });
  it('rankBySpend: highest first, unknown last; with an agent only those that have it', () => {
    const all = spendItems(list, done, { scope: 'all', days: 28, now: NOW });
    expect(rankBySpend(all, null).map((i) => i.pr)).toEqual([9, 7, 18, 20, 17, 19, 8]);
    expect(rankBySpend(all, 'Verify').map((i) => i.pr)).toEqual([9, 7, 20]);
    const noFigure = { ...all[0]!, pr: 30, spend: spendOf(run('verify', null)), costUsd: null };
    expect(rankBySpend([noFigure, ...all], 'Verify').map((i) => i.pr)).toEqual([9, 7, 20, 30]);
  });
});

describe('drillDown', () => {
  const m = (pr: number, ago: number, o: Partial<MergedChange> = {}): MergedChange => ({ ...merged(pr, ago, 1), ...o });
  const all = [
    m(1, DAY, { leadMs: 2 * DAY, waits: { spec: MIN }, extraRuns: 0, reviewRounds: 1, costUsd: 3, spend: spendOf(run('verify', 3)) }),
    m(2, 3 * DAY, { leadMs: 5 * DAY, waits: { spec: 5 * MIN, plan: 5 * MIN }, failedRun: true, extraRuns: 2, reviewRounds: null, costUsd: null, spend: null }),
    m(3, 2 * DAY, { leadMs: DAY, waits: {}, failedRun: true, extraRuns: null, reviewRounds: 4, costUsd: 7, spend: spendOf(run('verify', 7)) }),
    m(4, 20 * DAY, { leadMs: 9 * DAY, waits: { spec: 100 * MIN }, failedRun: true, reviewRounds: 9 }),
  ];
  const of = (t: Parameters<typeof drillDown>[0]) => drillDown(t, all, NOW).map((x) => x.pr);
  it('lists the merged changes of the 14 days behind each figure, in the order that answers it', () => {
    expect(of('merged')).toEqual([1, 3, 2]);
    expect(of('lead')).toEqual([2, 1, 3]);
    expect(of('waiting')).toEqual([2, 1]);
    expect(of('clean')).toEqual([2, 3]);
    expect(of('spend')).toEqual([3, 1, 2]);
    expect(of('rounds')).toEqual([3, 1]);
  });
});

describe('stageSpend', () => {
  it('puts each agent on its stage, and Other, earlier runs and a stage the change has no row for apart', () => {
    const spend = summarize({ costUsd: 20, runs: ['draft-spec', 'draft-plan', 'build', 'human-fix', 'verify', 'ci-fix', 'ai-review', 'second-look', 'ai-fix', 'deploy', 'mystery'].map((s) => run(s, 1)) });
    const on = stageSpend(change(1, { aiReview: true, timeline: timeline6(), spend }));
    const names = (row: 'spec' | 'build' | 'verify' | 'review' | 'deploy') => on.byRow.get(row)?.map((r) => r.agent);
    expect(names('spec')).toEqual(['Spec']);
    expect(names('build')).toEqual(['Build', 'Requested fixes']);
    expect(names('verify')).toEqual(['Verify', 'CI fixes']);
    expect(names('review')).toEqual(['AI review', 'Second look', 'AI review fixes']);
    expect(names('deploy')).toEqual(['Deploy check']);
    expect(on.rest.map((r) => r.agent)).toEqual(['Other', 'Earlier runs']);
    const off = stageSpend(change(1, { spend }));
    expect(off.byRow.get('review')).toBeUndefined();
    expect(off.rest.map((r) => r.agent)).toEqual(['AI review', 'Second look', 'AI review fixes', 'Other', 'Earlier runs']);
  });
  it('has nothing without spend', () => {
    expect(stageSpend(change(1, { spend: null }))).toEqual({ byRow: new Map(), rest: [] });
  });
});

describe('shortStatus', () => {
  it('says each state in a few words', () => {
    const of = (o: Parameters<typeof change>[1]) => shortStatus(change(1, o));
    expect(of({ stage: 'await-spec-approval' })).toBe('spec approval');
    expect(of({ stage: 'await-plan-approval', approvers: ['a'] })).toBe('plan approval');
    expect(of({ stage: 'await-review' })).toBe('code review');
    expect(of({ stage: 'await-deploy-approval' })).toBe('deploy approval');
    expect(of({ stage: 'await-ai-review-help' })).toBe('review paused');
    expect(of({ stage: 'await-ci' })).toBe('your CI');
    expect(of({ current: { kind: 'waiting-decision', since: null } })).toBe('decision');
    expect(of({ current: { kind: 'waiting-local', since: null } })).toBe('local run');
    expect(of({ status: 'agent', stage: 'build', current: { kind: 'agent-ci', since: null } })).toBe('build · agent');
    expect(of({ status: 'agent', stage: 'ai-review', aiReview: true, current: { kind: 'ai-review', since: null }, timeline: timeline6() })).toBe('review · r1');
    expect(of({ status: 'failed', stage: 'build' })).toBe('build failed');
    expect(of({ status: 'done', stage: 'done' })).toBe('done');
  });
});
