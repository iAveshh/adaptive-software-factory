import { vi } from 'vitest';
import type { ChangeView } from '../../src/status-app/change.js';
import type { Health } from '../../src/status-app/health.js';
import type { PollResult } from '../../src/status-app/store.js';
import type { TimelineEntry } from '../../src/status-app/timeline.js';
import type { Bridge } from '../../src/status-app/view/bridge.js';

/** Shared fixtures for the view tests (view.test.tsx, motion.test.tsx). */
export const NOW = Date.parse('2026-12-14T12:00:00Z');
export const REPO = 'iAveshh/factory-trial-pastebin';
export const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
export const MIN = 60_000;

export const change = (pr: number, over: Partial<ChangeView> = {}): ChangeView => ({
  pr, id: `issue-${pr}`, title: `Change ${pr}`, url: `https://github.com/${REPO}/pull/${pr}`, issue: pr, issueAuthor: 'me',
  stage: 'await-deploy-approval', status: 'waiting', waitingSince: iso(12 * MIN), tests: 'passed', verdict: 'no blockers',
  costUsd: 0.062, deployed: null, tier: 'low' as never, branch: `factory/issue-${pr}`, updatedAt: iso(12 * MIN),
  timeline: timeline(), current: { kind: 'waiting', since: iso(12 * MIN) }, owner: 'me', ...over,
});

/** Five timeline rows: those before `current` done, the rest todo. */
export const timeline = (current: TimelineEntry['row'] = 'deploy'): TimelineEntry[] => {
  const rows: TimelineEntry['row'][] = ['spec', 'plan', 'build', 'verify', 'deploy'];
  const at = rows.indexOf(current);
  return rows.map((row, i) => ({ row, state: i < at ? 'done' : i === at ? 'current' : 'todo', agent: [], wait: [], approvedBy: null, local: false }));
};

export const health = (over: Partial<Health> = {}): Health => ({
  windowDays: 14, merged: 11, mergedPrior: 8, medianTicketToMergeMs: 28 * 3600_000, waitingShare: 0.62, costTotal: 0.94,
  costPerChange: 0.09, costMissing: 0, splitLeftOut: 0, enoughHistory: true,
  cleanShare: 0.9, trends: { merged: [], leadMs: [], waitingShare: [], cleanShare: [], spend: [] }, prior: { leadMs: null, waitingShare: null, cleanShare: null }, recent: [],
  medianStageMs: { spec: 180_000, plan: 180_000, build: 180_000, verify: 180_000, deploy: 180_000 },
  attention: [change(15, { stage: 'await-plan-approval' }), change(17, { status: 'failed', stage: 'build', waitingSince: null })], ...over,
});

export const snapshot = (h: Health = health(), over: Record<string, unknown> = {}) => ({
  repo: REPO, login: 'me', reviewers: [], open: [...h.attention, change(18, { status: 'agent', stage: 'build', waitingSince: null })],
  health: h, updatedAt: NOW - 2 * MIN, paused: false, error: null, ...over,
});

export const quiet = (over: Partial<PollResult> = {}): PollResult => ({ cursor: 2, changed: [], removed: [], updatedAt: NOW - 2 * MIN, paused: false, error: null, lines: {}, ...over });

export type Initial = Awaited<ReturnType<Bridge['initial']>>;

export function fakeBridge(initial: Initial, polls: PollResult[] = []) {
  let theme: 'light' | 'dark' = 'dark';
  const cbs: ((t: 'light' | 'dark') => void)[] = [];
  return {
    initial: async () => initial,
    poll: vi.fn(async (_cursor: number | null) => polls.shift() ?? quiet()),
    openLink: vi.fn(async (_url: string) => true),
    theme: () => theme,
    onTheme: (cb: (t: 'light' | 'dark') => void) => void cbs.push(cb),
    setTheme(t: 'light' | 'dark') {
      theme = t;
      for (const cb of cbs) cb(t);
    },
  };
}

export const overview = (h?: Health, over?: Record<string, unknown>): Initial => ({ screen: 'overview', data: { screen: 'overview', snapshot: snapshot(h, over), cursor: 1 }, cursor: 1 });

export const changeScreen = (v: ChangeView): Initial => ({ screen: 'change', data: { screen: 'change', change: v, cursor: null }, cursor: null });
