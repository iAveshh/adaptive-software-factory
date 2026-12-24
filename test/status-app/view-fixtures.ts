import { vi } from 'vitest';
import { summarize } from '../../src/evidence/spend.js';
import type { RunCost } from '../../src/evidence/cost.js';
import type { ChangeView, ReviewText } from '../../src/status-app/change.js';
import type { Health, MergedChange } from '../../src/status-app/health.js';
import type { PollResult } from '../../src/status-app/store.js';
import type { Current, TimelineEntry } from '../../src/status-app/timeline.js';
import type { Bridge } from '../../src/status-app/view/bridge.js';

/** Shared fixtures for the view tests (view.test.tsx, motion.test.tsx). */
export const NOW = Date.parse('2026-12-14T12:00:00Z');
export const REPO = 'iAveshh/zforge-trial-pastebin';
export const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
export const MIN = 60_000;

const ROW_OF: Record<string, TimelineEntry['row']> = {
  'draft-spec': 'spec', 'await-spec-approval': 'spec', 'draft-plan': 'plan', 'await-plan-approval': 'plan', build: 'build',
  verify: 'verify', 'await-review': 'verify', 'await-deploy-approval': 'deploy', 'pending-deployment': 'deploy', deploy: 'deploy',
};
const KIND_OF: Record<ChangeView['status'], Current['kind']> = { agent: 'agent-ci', waiting: 'waiting', failed: 'failed', limited: 'limited', done: 'done' };

/** A change; its timeline and current state follow its stage and status unless given. */
export const change = (pr: number, over: Partial<ChangeView> = {}): ChangeView => {
  const stage = over.stage ?? 'await-deploy-approval';
  const status = over.status ?? 'waiting';
  const since = status === 'waiting' ? iso(12 * MIN) : iso(4 * MIN);
  return {
    pr, id: `issue-${pr}`, title: `Change ${pr}`, url: `https://github.com/${REPO}/pull/${pr}`, issue: pr, issueAuthor: 'me',
    stage, status, waitingSince: iso(12 * MIN), tests: 'passed', verdict: 'no blockers',
    costUsd: 0.062, deployed: null, tier: 'low' as never, branch: `zforge/issue-${pr}`, updatedAt: iso(12 * MIN),
    timeline: stage === 'done' ? timeline(null) : timeline(ROW_OF[stage] ?? 'deploy'), current: { kind: KIND_OF[status], since }, owner: 'me', ...over,
  };
};

/** Five timeline rows: those before `current` done, the rest todo (all done when `current` is null). */
export const timeline = (current: TimelineEntry['row'] | null = 'deploy'): TimelineEntry[] => {
  const rows: TimelineEntry['row'][] = ['spec', 'plan', 'build', 'verify', 'deploy'];
  const at = current === null ? rows.length : rows.indexOf(current);
  return rows.map((row, i) => ({ row, state: i < at ? 'done' : i === at ? 'current' : 'todo', agent: [], wait: [], approvedBy: null, local: false }));
};

/** Fourteen trend points, with a gap. */
const trend = (from: number, step: number) => Array.from({ length: 14 }, (_, i) => (i === 3 ? null : from + i * step));

export const health = (over: Partial<Health> = {}): Health => ({
  windowDays: 14, merged: 11, mergedPrior: 8, medianTicketToMergeMs: 28 * 3600_000, waitingShare: 0.62, costTotal: 0.94,
  costPerChange: 0.09, topSpend: [], costMissing: 0, costPartial: 0, splitLeftOut: 0, closedLeftOut: 0, enoughHistory: true,
  cleanShare: 0.9, trends: { merged: trend(3, 0.6), leadMs: trend(40 * 3600_000, -900_000), waitingShare: trend(0.7, -0.006), cleanShare: trend(0.8, 0.008), spend: trend(0.05, 0.07), reviewRounds: trend(2, 0.05) },
  prior: { leadMs: 34 * 3600_000, waitingShare: 0.67, cleanShare: 0.95 },
  recent: [{ pr: 12, title: 'Merged change 12', leadMs: 26 * 3600_000 }, { pr: 11, title: 'Merged change 11', leadMs: 5 * 3600_000 }], recentTotal: 2,
  medianStageMs: { spec: 180_000, plan: 180_000, build: 180_000, verify: 180_000, review: 180_000, deploy: 180_000 },
  approvalWaits: [{ kind: 'spec', medianMs: 2 * 3600_000, changes: 9 }, { kind: 'plan', medianMs: 45 * MIN, changes: 8 }, { kind: 'deploy', medianMs: 12 * MIN, changes: 1 }],
  extraRuns: { total: 7, changes: 10 },
  ...over,
});

export const snapshot = (h: Health = health(), over: Record<string, unknown> = {}) => ({
  repo: REPO, login: 'me', reviewers: [], open: [
    change(15, { stage: 'await-plan-approval' }),
    change(17, { status: 'failed', stage: 'build', waitingSince: null }),
    change(18, { status: 'agent', stage: 'build', waitingSince: null }),
    change(19, { status: 'agent', stage: 'draft-spec', waitingSince: null, current: { kind: 'agent-local', since: iso(2 * MIN) }, owner: 'priya' }),
    change(20, { status: 'agent', stage: 'verify', waitingSince: null, current: { kind: 'agent-ci', since: iso(30 * MIN) } }),
    change(21, { stage: 'await-review', owner: 'sam', waitingSince: iso(40 * MIN), current: { kind: 'waiting', since: iso(40 * MIN) } }),
  ],
  health: h, updatedAt: NOW - 2 * MIN, paused: false, error: null, ...over,
});

export const quiet = (over: Partial<PollResult> = {}): PollResult => ({ repo: REPO, cursor: 2, changed: [], removed: [], updatedAt: NOW - 2 * MIN, paused: false, error: null, lines: {}, reviewText: {}, ...over });

export type Initial = Awaited<ReturnType<Bridge['initial']>>;

export function fakeBridge(initial: Initial, polls: PollResult[] = []) {
  let theme: 'light' | 'dark' = 'dark';
  const cbs: ((t: 'light' | 'dark') => void)[] = [];
  return {
    initial: async () => initial,
    poll: vi.fn(async (_cursor: number | null, _o?: { merged?: boolean; reviewText?: boolean }) => polls.shift() ?? quiet()),
    openLink: vi.fn(async (_url: string) => true),
    theme: () => theme,
    onTheme: (cb: (t: 'light' | 'dark') => void) => void cbs.push(cb),
    setTheme(t: 'light' | 'dark') {
      theme = t;
      for (const cb of cbs) cb(t);
    },
  };
}

export const board = (h?: Health, over?: Record<string, unknown>): Initial => ({ screen: 'board', data: { screen: 'board', snapshot: snapshot(h, over), cursor: 1 }, cursor: 1 });

const status = (reviewers: string[]) => ({ repo: REPO, login: 'me', reviewers, updatedAt: NOW, paused: false, error: null });
export const inFlight = (list: { v: ChangeView; mine?: boolean }[], reviewers: string[] = []): Initial => ({ screen: 'in-flight', data: { screen: 'in-flight', list, snapshot: status(reviewers), cursor: 1 }, cursor: 1 });
export const waiting = (list: (ChangeView & { mine?: boolean })[], reviewers: string[] = []): Initial => ({ screen: 'waiting', data: { screen: 'waiting', list, snapshot: status(reviewers), cursor: 1 }, cursor: 1 });

export const changeScreen = (v: ChangeView): Initial => ({ screen: 'change', data: { screen: 'change', change: v, cursor: null }, cursor: null });

const SIX: TimelineEntry['row'][] = ['spec', 'plan', 'build', 'verify', 'review', 'deploy'];
/** Six timeline rows (the AI reviewer on): those before `current` done, the rest todo. */
export const timeline6 = (current: TimelineEntry['row'] = 'review'): TimelineEntry[] =>
  SIX.map((row, i) => ({ row, state: i < SIX.indexOf(current) ? 'done' : i === SIX.indexOf(current) ? 'current' : 'todo', agent: [], wait: [], approvedBy: null, local: false }));

export const prUrl = (pr: number, frag: string) => `https://github.com/${REPO}/pull/${pr}#${frag}`;

/** An AI review: one decision waiting, one medium and one low open, one high fixed. */
export const review = (pr: number, over: Partial<NonNullable<ChangeView['review']>> = {}): NonNullable<ChangeView['review']> => ({
  round: 2, green: false, counts: { high: 0, medium: 1, low: 1, decision: 1 }, e2e: { passed: 3, failed: 1 },
  items: [
    { key: 'h1', severity: 'high', file: 'utils.ts', line: 44, state: 'fixed', round: 1, url: prUrl(pr, 'h1') },
    { key: 'l1', severity: 'low', file: 'utils.ts', line: 51, state: 'open', round: 1, url: prUrl(pr, 'l1') },
    { key: 'm1', severity: 'medium', file: 'utils.spec.ts', line: 90, state: 'open', round: 2, url: prUrl(pr, 'm1') },
    { key: 'd1', severity: 'decision', file: 'worker/index.ts', line: 42, state: 'waiting', round: 2, url: prUrl(pr, 'd1') },
  ],
  ...over,
});

/** A change with the AI reviewer on, waiting on a decision unless told otherwise. */
export const aiChange = (pr: number, over: Partial<ChangeView> = {}): ChangeView =>
  change(pr, {
    stage: 'await-decision', status: 'waiting', aiReview: true, timeline: timeline6('review'),
    current: { kind: 'waiting-decision', since: iso(5 * MIN) }, review: review(pr), ...over,
  });

/** The text of `review(pr)`'s findings, plus comments. */
export const reviewText = (comments: ReviewText['comments'] = []): ReviewText => ({
  findings: {
    h1: { id: 'h1', title: 'Criterion 1 fails', body: 'b' },
    l1: { id: 'l1', title: 'url_parsed could be parsed', body: 'b' },
    m1: { id: 'm1', title: 'New test does not cover an empty string', body: 'b' },
    d1: { id: 'd1', title: 'Expiry limit: spec says 30 days, config allows 90', body: 'b' },
  },
  comments,
});

/** One agent run; `tokens`: thousands of input tokens, none when 0. */
export const run = (stage: string, costUsd: number | null, tokens = 100, failed = false): RunCost => ({
  stage, model: null, costUsd, billing: 'api', ...(failed ? { failed } : {}),
  ...(tokens === 0 ? {} : { tokens: { input: tokens * 1000, cacheWrite: 0, cacheRead: 0, output: 0 } }),
});

/** A change's `spend` and `costUsd` from its runs. */
export const spent = (...runs: RunCost[]) => {
  const costUsd = runs.reduce((a, r) => a + (r.costUsd ?? 0), 0);
  return { costUsd: runs.every((r) => r.costUsd === null) ? null : costUsd, spend: summarize({ costUsd, runs }) };
};

export const mergedChange = (pr: number, daysAgo: number, runs: RunCost[] | null, over: Partial<MergedChange> = {}): MergedChange => ({
  pr, title: `Merged change ${pr}`, url: `https://github.com/${REPO}/pull/${pr}`, owner: 'meera', mergedAt: iso(daysAgo * 24 * 60 * MIN),
  leadMs: 5 * 3600_000, waits: {}, failedRun: false, extraRuns: 0, reviewRounds: null,
  ...(runs === null ? { costUsd: null, spend: null } : spent(...runs)), ...over,
});
