import { describe, expect, it } from 'vitest';
import type { ChangeView } from '../../src/status-app/change.js';
import type { Health } from '../../src/status-app/health.js';
import type { Snapshot } from '../../src/status-app/store.js';
import { ageText, changeText, overviewText, waitingText } from '../../src/status-app/text.js';

const NOW = Date.parse('2026-12-14T12:12:00Z');
const view = (o: Partial<ChangeView> = {}): ChangeView => ({
  pr: 16, id: 'issue-15', title: 'Show sensible file sizes for empty and one-byte pastes',
  url: 'https://github.com/iAveshh/factory-trial-pastebin/pull/16', issue: 15, issueAuthor: 'me',
  stage: 'await-deploy-approval', status: 'waiting', waitingSince: '2026-12-14T12:00:00Z',
  tests: 'passed', verdict: 'APPROVE', costUsd: 0.055, deployed: null, tier: 'low', branch: 'factory/issue-15',
  updatedAt: '2026-12-14T12:00:00Z', timeline: [], current: { kind: 'waiting', since: '2026-12-14T12:00:00Z' }, owner: 'me', ...o,
});
const health = (o: Partial<Health> = {}): Health => ({
  windowDays: 14, merged: 0, mergedPrior: 0, medianTicketToMergeMs: null, waitingShare: null, costTotal: 0,
  costPerChange: null, costMissing: 0, splitLeftOut: 0, enoughHistory: false, attention: [], cleanShare: null,
  trends: { merged: [], leadMs: [], waitingShare: [], cleanShare: [], spend: [] }, prior: { leadMs: null, waitingShare: null, cleanShare: null }, recent: [],
  medianStageMs: { spec: 180_000, plan: 180_000, build: 180_000, verify: 180_000, deploy: 180_000 }, ...o,
});
const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  repo: 'iAveshh/x', login: 'me', reviewers: [], open: [], health: health(), updatedAt: NOW, paused: false, error: null, ...o,
});

describe('text answers', () => {
  it('changeText for a waiting change', () => {
    expect(changeText(view(), NOW)).toBe('#16 Show sensible file sizes for empty and one-byte pastes — waiting on deploy approval for 12m\ntests passed · review APPROVE · $0.055 · https://github.com/iAveshh/factory-trial-pastebin/pull/16');
  });
  it('state texts', () => {
    expect(changeText(view({ stage: 'await-spec-approval' }), NOW)).toContain('waiting on spec approval for');
    expect(changeText(view({ stage: 'await-plan-approval' }), NOW)).toContain('waiting on plan approval for');
    expect(changeText(view({ stage: 'await-review' }), NOW)).toContain('waiting on the high-risk review for');
    expect(changeText(view({ stage: 'pending-deployment' }), NOW)).toContain('waiting on deploy approval for');
  });
  it('non-waiting states and missing cost', () => {
    expect(changeText(view({ status: 'agent', stage: 'implement' as never, costUsd: null, tests: 'unknown' }), NOW)).toBe(
      '#16 Show sensible file sizes for empty and one-byte pastes — agent working (implement)\ntests unknown · review APPROVE · cost not reported · https://github.com/iAveshh/factory-trial-pastebin/pull/16');
    expect(changeText(view({ status: 'failed' }), NOW).split('\n')[0]).toMatch(/ — failed$/);
    expect(changeText(view({ status: 'done' }), NOW).split('\n')[0]).toMatch(/ — done$/);
  });
  it('waitingText', () => {
    expect(waitingText([])).toBe('Nothing is waiting on a person.');
    const t = waitingText([{ ...view(), mine: true }, { ...view({ pr: 17, title: 'B' }), mine: false }], NOW);
    expect(t).toContain('#16 Show sensible file sizes for empty and one-byte pastes (yours) — waiting');
    expect(t).toContain('#17 B — waiting');
  });
  it('ageText', () => {
    expect(ageText(12 * 60_000)).toBe('12m');
    expect(ageText(3 * 3600_000)).toBe('3h');
    expect(ageText(26 * 3600_000)).toBe('1d 2h');
  });
  it('overviewText', () => {
    expect(overviewText(snap())).toBe('iAveshh/x: no factory changes yet.');
    const few = overviewText(snap({ open: [view()], health: health({ merged: 2, costTotal: 0.5 }) }));
    expect(few).toContain('not enough history yet');
    expect(few).toContain('Last 14 days: 2 merged, $0.50 spent;');
    const full = overviewText(snap({
      open: [view(), view({ pr: 3, status: 'failed' })], paused: true, error: 'rate limited',
      health: health({ merged: 5, mergedPrior: 3, medianTicketToMergeMs: 26 * 3600_000, waitingShare: 0.62, costTotal: 1.234, enoughHistory: true, attention: [view()] }),
    }), NOW);
    expect(full.split('\n')[0]).toBe('rate limited');
    expect(full).toContain('iAveshh/x: 2 open, 1 waiting on people, 1 failed. (updates paused)');
    expect(full).toContain('Last 14 days: 5 merged (3 before), ticket to merge 1d 2h, 62% of tracked time waiting on people (vs agent work), $1.23 spent');
    expect(full).toContain('Needs attention:\n#16 Show sensible file sizes for empty and one-byte pastes — waiting on deploy approval for 12m');
    expect(full).not.toContain('tests passed');
  });
});
