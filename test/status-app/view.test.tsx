// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { options } from 'preact';
import type { ChangeView } from '../../src/status-app/change.js';
import type { Health } from '../../src/status-app/health.js';
import type { PollResult } from '../../src/status-app/store.js';
import { initialFrom, type Bridge } from '../../src/status-app/view/bridge.js';
import { mount } from '../../src/status-app/view/main.js';
import { ChangeCard } from '../../src/status-app/view/screens.js';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const REPO = 'iAveshh/factory-trial-pastebin';
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const MIN = 60_000;

const change = (pr: number, over: Partial<ChangeView> = {}): ChangeView => ({
  pr, id: `issue-${pr}`, title: `Change ${pr}`, url: `https://github.com/${REPO}/pull/${pr}`, issue: pr, issueAuthor: 'me',
  stage: 'await-deploy-approval', status: 'waiting', waitingSince: iso(12 * MIN), tests: 'passed', verdict: 'no blockers',
  costUsd: 0.062, deployed: null, tier: 'low' as never, branch: `factory/issue-${pr}`, updatedAt: iso(12 * MIN), ...over,
});

const health = (over: Partial<Health> = {}): Health => ({
  windowDays: 14, merged: 11, mergedPrior: 8, medianTicketToMergeMs: 28 * 3600_000, waitingShare: 0.62, costTotal: 0.94,
  costPerChange: 0.09, costMissing: 0, splitLeftOut: 0, enoughHistory: true,
  attention: [change(15, { stage: 'await-plan-approval' }), change(17, { status: 'failed', stage: 'build', waitingSince: null })], ...over,
});

const snapshot = (h: Health = health(), over: Record<string, unknown> = {}) => ({
  repo: REPO, login: 'me', reviewers: [], open: [...h.attention, change(18, { status: 'agent', stage: 'build', waitingSince: null })],
  health: h, updatedAt: NOW - 2 * MIN, paused: false, error: null, ...over,
});

const quiet = (over: Partial<PollResult> = {}): PollResult => ({ cursor: 2, changed: [], removed: [], updatedAt: NOW - 2 * MIN, paused: false, error: null, ...over });

type Initial = Awaited<ReturnType<Bridge['initial']>>;

function fakeBridge(initial: Initial, polls: PollResult[] = []) {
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

let root: HTMLElement;
let unmount: (() => void) | null = null;
const q = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const text = () => root.textContent ?? '';
const flush = () => vi.advanceTimersByTimeAsync(0);
const click = async (sel: string) => {
  const el = q(sel)[0];
  if (el === undefined) throw new Error(`no ${sel}`);
  el.click();
  await flush();
};

async function start(initial: Initial, polls: PollResult[] = []) {
  const bridge = fakeBridge(initial, polls);
  unmount = mount(root, bridge);
  await flush();
  return bridge;
}

const overview = (h?: Health, over?: Record<string, unknown>): Initial => ({ screen: 'overview', data: { screen: 'overview', snapshot: snapshot(h, over), cursor: 1 }, cursor: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  unmount?.();
  unmount = null;
  root.remove();
  // Let Preact's after-paint queue (effects, cleanups) drain on the fake clock before it is thrown away.
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
});

describe('status view', () => {
  it('renders the overview tiles and attention list from the initial result', async () => {
    await start(overview());
    expect(q('[data-tile]').length).toBe(4);
    expect(q('[data-attention] li').length).toBe(2);
    expect(text()).toContain(REPO);
    expect(q('[data-tile="merged"] [data-value]')[0]?.textContent).toBe('11');
    expect(q('[data-tile="lead"] [data-value]')[0]?.textContent).toBe('1d 4h');
    expect(q('[data-tile="waiting"] [data-value]')[0]?.textContent).toBe('62%');
    expect(q('[data-tile="cost"] [data-value]')[0]?.textContent).toBe('$0.94');
    expect(q('[data-split] [data-part]').map((e) => e.dataset['part'])).toEqual(['agent', 'people']);
  });

  it('shows not enough history instead of figures', async () => {
    await start(overview(health({ enoughHistory: false, merged: 2, medianTicketToMergeMs: null, waitingShare: null })));
    expect(text()).toContain('not enough history yet');
    expect(q('[data-tile="lead"] [data-value]')[0]?.textContent).toBe('—');
    expect(q('[data-split]').length).toBe(0);
  });

  it('a fresh repository shows a calm empty state', async () => {
    await start(overview(health({ merged: 0, mergedPrior: 0, enoughHistory: false, attention: [] }), { open: [] }));
    expect(text()).toContain('No factory changes yet');
    expect(q('[data-tile]').length).toBe(0);
  });

  it('polls every 5 s and applies differences', async () => {
    const bridge = await start({ screen: 'change', data: { screen: 'change', change: change(16), cursor: null }, cursor: null }, [
      quiet({ cursor: 3, changed: [change(16)] }),
      quiet({ cursor: 4, changed: [change(16, { stage: 'done', status: 'done', waitingSince: null })] }),
    ]);
    expect(q('[data-pr="16"] [data-badge]')[0]?.textContent).toBe('DEPLOY APPROVAL');
    await vi.advanceTimersByTimeAsync(4999);
    expect(bridge.poll).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(bridge.poll).toHaveBeenLastCalledWith(null);
    await vi.advanceTimersByTimeAsync(5000);
    expect(bridge.poll).toHaveBeenLastCalledWith(3);
    expect(q('[data-pr="16"] [data-badge]')[0]?.textContent).toBe('DONE');
    expect(q('[data-pr="16"] [data-seg]').map((e) => e.dataset['state'])).toEqual(['done', 'done', 'done', 'done', 'done']);
  });

  it('the stage bar has five segments, done up to the current stage', async () => {
    await start({ screen: 'change', data: { screen: 'change', change: change(16, { stage: 'build', status: 'failed', waitingSince: null }), cursor: null }, cursor: null });
    expect(q('[data-seg]').map((e) => `${e.dataset['seg']}:${e.dataset['state']}`)).toEqual(['spec:done', 'plan:done', 'build:fail', 'verify:todo', 'deploy:todo']);
    expect(q('[data-badge]')[0]?.textContent).toBe('FAILED');
  });

  it('clicking an attention item opens its card in place, and back returns', async () => {
    await start(overview());
    await click('[data-attention] li');
    expect(q('[data-card]').length).toBe(1);
    expect(q('[data-card]')[0]?.dataset['pr']).toBe('15');
    expect(q('[data-tile]').length).toBe(0);
    await click('[data-back]');
    expect(q('[data-card]').length).toBe(0);
    expect(q('[data-tile]').length).toBe(4);
  });

  it('a change that stops waiting leaves the attention list after a poll; a newly failed one joins', async () => {
    await start(overview(), [quiet({ changed: [change(15, { status: 'agent', stage: 'build', waitingSince: null }), change(18, { status: 'failed', stage: 'build', waitingSince: null })] })]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(q('[data-attention] li').map((e) => e.dataset['pr'])).toEqual(['17', '18']);
  });

  it('buttons open the pull request, its diff and the evidence folder', async () => {
    const bridge = await start({ screen: 'change', data: { screen: 'change', change: change(16), cursor: null }, cursor: null });
    await click('[data-action="pr"]');
    await click('[data-action="diff"]');
    await click('[data-action="evidence"]');
    expect(bridge.openLink.mock.calls.map((c) => c[0])).toEqual([
      `https://github.com/${REPO}/pull/16`,
      `https://github.com/${REPO}/pull/16/files`,
      `https://github.com/${REPO}/tree/factory/issue-16/factory-evidence/issue-16`,
    ]);
    expect(q('[data-fallback]').length).toBe(0);
  });

  it('Open PR calls openLink; on refusal shows the link as text', async () => {
    const bridge = await start({ screen: 'change', data: { screen: 'change', change: change(16), cursor: null }, cursor: null });
    bridge.openLink.mockResolvedValue(false);
    await click('[data-action="pr"]');
    expect(bridge.openLink).toHaveBeenCalledWith(`https://github.com/${REPO}/pull/16`);
    expect(q('[data-fallback]')[0]?.textContent).toContain('https://github.com/iAveshh/factory-trial-pastebin/pull/16');
  });

  it('paused footer while the server backs off', async () => {
    await start(overview(), [quiet({ paused: true, updatedAt: NOW - 3 * MIN })]);
    expect(text()).toMatch(/updated 2m(?! ·)/);
    await vi.advanceTimersByTimeAsync(5000);
    expect(text()).toMatch(/updated \d+m · paused/);
  });

  it('shows the error line without hiding the content', async () => {
    await start(overview(), [quiet({ error: 'GitHub said 403: no access to deployments' })]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(q('[data-error]')[0]?.textContent).toContain('no access to deployments');
    expect(q('[data-tile]').length).toBe(4);
  });

  it('a failing poll shows a line and keeps polling', async () => {
    const bridge = await start(overview());
    bridge.poll.mockRejectedValueOnce(new Error('host gone'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(q('[data-error]').length).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(bridge.poll).toHaveBeenCalledTimes(2);
    expect(q('[data-error]').length).toBe(0);
  });

  it('the waiting list marks yours, drops changes that stop waiting and adds new ones', async () => {
    const list = [{ ...change(15), mine: true }, { ...change(19, { issueAuthor: 'someone' }), mine: false }];
    await start(
      { screen: 'waiting', data: { screen: 'waiting', list, snapshot: { repo: REPO, login: 'me', updatedAt: NOW, paused: false, error: null }, cursor: 1 }, cursor: 1 },
      [quiet({ changed: [change(15, { status: 'agent', stage: 'deploy', waitingSince: null }), change(20)], removed: [19] })],
    );
    expect(q('[data-card]').map((e) => e.dataset['pr'])).toEqual(['15', '19']);
    expect(q('[data-pr="15"] [data-mine]').length).toBe(1);
    expect(q('[data-pr="19"] [data-mine]').length).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(q('[data-card]').map((e) => e.dataset['pr'])).toEqual(['20']);
    expect(q('[data-pr="20"] [data-mine]').length).toBe(0);
  });

  it('the waiting time ticks each minute without re-rendering the card', async () => {
    let renderCount = 0;
    const prev = options.diffed;
    options.diffed = (vnode) => {
      if ((vnode.type as unknown) === ChangeCard) renderCount++;
      prev?.(vnode);
    };
    try {
      // The first poll (cursor null) repeats the same change; equal content must not re-render the card.
      await start({ screen: 'change', data: { screen: 'change', change: change(16), cursor: null }, cursor: null }, [quiet({ changed: [change(16)] })]);
      expect(q('[data-waiting]')[0]?.textContent).toBe('12m');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(q('[data-waiting]')[0]?.textContent).toBe('13m');
      expect(renderCount).toBe(1);
    } finally {
      options.diffed = prev;
    }
  });

  it('follows the host theme', async () => {
    const bridge = await start(overview());
    expect(document.documentElement.dataset['theme']).toBe('dark');
    bridge.setTheme('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });

  it('long titles are truncated with the full title on hover', async () => {
    const long = 'A very long change title '.repeat(8);
    await start({ screen: 'change', data: { screen: 'change', change: change(16, { title: long }), cursor: null }, cursor: null });
    expect(q('[data-card] [title]').some((e) => e.getAttribute('title') === long)).toBe(true);
  });

  it('reads the first tool result; a text-only answer becomes the error screen', () => {
    expect(initialFrom({ structuredContent: { screen: 'overview', snapshot: {}, cursor: 4 } })).toEqual({ screen: 'overview', data: { screen: 'overview', snapshot: {}, cursor: 4 }, cursor: 4 });
    expect(initialFrom({ structuredContent: { screen: 'change', change: {}, cursor: null } }).cursor).toBeNull();
    expect(initialFrom({ content: [{ type: 'text', text: 'Bad credentials' }] })).toEqual({ screen: 'error', data: 'Bad credentials', cursor: null });
  });

  it('a text-only first answer shows its line, then the overview once a poll brings figures', async () => {
    await start({ screen: 'error', data: 'Cannot reach GitHub right now; updates are paused and will retry.', cursor: null }, [
      quiet({ changed: snapshot().open, health: health() }),
    ]);
    expect(q('[data-error]')[0]?.textContent).toContain('Cannot reach GitHub');
    await vi.advanceTimersByTimeAsync(5000);
    expect(q('[data-tile]').length).toBe(4);
    expect(text()).toContain(REPO);
    expect(q('[data-error]').length).toBe(0);
  });
});
