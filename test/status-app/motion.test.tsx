// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PollResult } from '../../src/status-app/store.js';
import { mount } from '../../src/status-app/view/main.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aiChange, board, change, changeScreen, fakeBridge, health, inFlight, iso, quiet, NOW, REPO, review, reviewText, waiting, type Initial } from './view-fixtures.js';

type Call = { el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions; kind: string };
let animateCalls: Call[] = [];

const kindOf = (el: Element): string =>
  el.matches('[data-ring]') ? 'pulse' : el.matches('.seg-fill') ? 'fill' : el.matches('[data-badge]') ? 'fade' : el.matches('[data-ghost]') ? 'leave' : el.matches('[data-pr]') ? 'slide' : 'other';

let root: HTMLElement;
let unmount: (() => void) | null = null;
const q = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const flush = () => vi.advanceTimersByTimeAsync(0);
const nextPoll = () => vi.advanceTimersByTimeAsync(5000);
const trends = async () => {
  q('[data-tab="trends"]')[0]!.click();
  await flush();
};

async function start(initial: Initial, polls: PollResult[] = []) {
  unmount?.();
  const bridge = fakeBridge(initial, polls);
  unmount = mount(root, bridge);
  await flush();
  return bridge;
}

const reduce = (on: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: on && query === '(prefers-reduced-motion: reduce)', media: query })) as typeof window.matchMedia;
};

const realRect = Element.prototype.getBoundingClientRect;
/** Lays list items out 40px apart by their place among their siblings, so FLIP sees moves. */
function stackLayout() {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const i = this.parentElement === null ? 0 : [...this.parentElement.children].indexOf(this);
    return { x: 0, y: i * 40, left: 0, top: i * 40, right: 300, bottom: i * 40 + 32, width: 300, height: 32, toJSON: () => ({}) } as DOMRect;
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  animateCalls = [];
  reduce(false);
  Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, opts?: number | KeyframeAnimationOptions) {
    animateCalls.push({ el: this, keyframes: keyframes as Keyframe[], opts: opts as KeyframeAnimationOptions, kind: kindOf(this) });
    return { cancel() {}, finish() {}, finished: Promise.resolve(), onfinish: null } as unknown as Animation;
  };
  root = document.createElement('div');
  document.body.append(root);
});

afterEach(async () => {
  // Every animation, in every test, moves only transform and opacity.
  for (const c of animateCalls) for (const k of c.keyframes) for (const p of Object.keys(k)) expect(['transform', 'opacity', 'offset', 'easing']).toContain(p);
  unmount?.();
  unmount = null;
  root.remove();
  Element.prototype.getBoundingClientRect = realRect;
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
});

const verifying = change(16, { stage: 'verify', status: 'agent', waitingSince: null });
const atDeploy = change(16, { stage: 'await-deploy-approval', status: 'waiting' });

describe('motion', () => {
  it('no animation on first paint', async () => {
    await start(board());
    await start(changeScreen(change(17, { status: 'failed', stage: 'build', waitingSince: null })));
    const list = [{ ...change(15), mine: true }, { ...change(19), mine: false }];
    await start({ screen: 'waiting', data: { screen: 'waiting', list, snapshot: { repo: REPO, updatedAt: NOW, paused: false, error: null }, cursor: 1 }, cursor: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(animateCalls).toHaveLength(0);
  });

  it('a completed stage fills its segment with transform only', async () => {
    await start(changeScreen(verifying), [quiet({ changed: [atDeploy] })]);
    await nextPoll();
    const fills = animateCalls.filter((c) => c.kind === 'fill');
    expect(fills[0]?.el.closest('[data-seg]')?.getAttribute('data-seg')).toBe('verify');
    expect(animateCalls[0]?.keyframes.every((k) => Object.keys(k).every((p) => ['transform', 'opacity', 'offset', 'easing'].includes(p)))).toBe(true);
    expect(animateCalls[0]?.keyframes.map((k) => k.transform)).toEqual(['scaleX(0)', 'scaleX(1)']);
    expect(animateCalls[0]?.opts.duration).toBe(400);
    expect(animateCalls[0]?.opts.easing).toBe('ease-out');
    // The next segment, now waiting, fills in too; segments already done do not move.
    expect(fills.map((c) => c.el.closest('[data-seg]')?.getAttribute('data-seg'))).toEqual(['verify', 'deploy']);
  });

  it('the badge cross-fades when its words change', async () => {
    await start(changeScreen(verifying), [quiet({ changed: [atDeploy] })]);
    await nextPoll();
    const fades = animateCalls.filter((c) => c.kind === 'fade');
    expect(fades).toHaveLength(1);
    expect(fades[0]?.opts.duration).toBe(200);
    expect(fades[0]?.keyframes.map((k) => k.opacity)).toEqual([0, 1]);
  });

  it('a failure pulses once', async () => {
    const failed = change(16, { stage: 'build', status: 'failed', waitingSince: null });
    await start(changeScreen(change(16, { stage: 'build', status: 'agent', waitingSince: null })), [
      quiet({ changed: [failed] }),
      quiet({ changed: [{ ...failed, tests: 'failed' }] }),
      quiet({ changed: [change(16, { stage: 'build', status: 'agent', waitingSince: null })] }),
      quiet({ changed: [failed] }),
    ]);
    await nextPoll();
    const pulses = () => animateCalls.filter((c) => c.kind === 'pulse');
    expect(pulses()).toHaveLength(1);
    expect(pulses()[0]?.keyframes.every((k) => Object.keys(k).every((p) => ['opacity', 'offset', 'easing'].includes(p)))).toBe(true);
    await nextPoll(); // same failure, new facts: no second pulse
    expect(pulses()).toHaveLength(1);
    await nextPoll(); // retried...
    await nextPoll(); // ...and failed again: a new failure pulses
    expect(pulses()).toHaveLength(2);
  });

  it('figures count up from the old value to the new one over 600 ms', async () => {
    await start(board(), [quiet({ health: health({ merged: 21 }) })]);
    await trends();
    const merged = () => q('[data-tile="merged"] [data-value]')[0]?.textContent;
    expect(merged()).toBe('11');
    await nextPoll();
    await vi.advanceTimersByTimeAsync(300);
    const mid = Number(merged());
    expect(mid).toBeGreaterThan(11);
    expect(mid).toBeLessThan(21);
    await vi.advanceTimersByTimeAsync(400);
    expect(merged()).toBe('21');
    // A later render with the same figure keeps the final text.
    await nextPoll();
    expect(merged()).toBe('21');
  });

  it('a figure that becomes unknown mid-count stops counting', async () => {
    const bridge = fakeBridge(board(), [quiet({ health: health({ waitingShare: 0.9 }) }), quiet({ health: health({ waitingShare: null }) })]);
    unmount = mount(root, bridge, { pollMs: 300 });
    await flush();
    await trends();
    const waiting = () => q('[data-tile="waiting"] [data-value]')[0]?.textContent;
    await vi.advanceTimersByTimeAsync(300); // first poll: 62% → 90% starts counting
    await vi.advanceTimersByTimeAsync(100);
    expect(waiting()).not.toBe('90%');
    await vi.advanceTimersByTimeAsync(200); // second poll, mid-count: unknown
    expect(waiting()).toBe('—');
    await vi.advanceTimersByTimeAsync(600);
    expect(waiting()).toBe('—');
  });

  it('a count stops when its tile unmounts', async () => {
    await start(board(), [quiet({ health: health({ merged: 21 }) })]);
    await trends();
    await nextPoll();
    await vi.advanceTimersByTimeAsync(100);
    const el = q('[data-tile="merged"] [data-value]')[0]!;
    const shown = el.textContent;
    expect(shown).not.toBe('21');
    unmount?.(); // the tiles unmount
    unmount = null;
    await flush();
    expect(el.isConnected).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(el.textContent).toBe(shown);
  });

  it('a new figure mid-count counts on from the number shown', async () => {
    const bridge = fakeBridge(board(), [quiet({ health: health({ merged: 21 }) }), quiet({ health: health({ merged: 31 }) })]);
    unmount = mount(root, bridge, { pollMs: 100 });
    await flush();
    await trends();
    const merged = () => Number(q('[data-tile="merged"] [data-value]')[0]?.textContent);
    await vi.advanceTimersByTimeAsync(100); // 11 → 21 starts
    await vi.advanceTimersByTimeAsync(90);
    const shown = merged();
    expect(shown).toBeLessThan(21);
    await vi.advanceTimersByTimeAsync(30); // 21 → 31 arrives mid-count
    expect(merged()).toBeLessThan(21);
    await vi.advanceTimersByTimeAsync(700);
    expect(merged()).toBe(31);
  });

  it('reordering slides rows (FLIP 250 ms)', async () => {
    stackLayout();
    const two = { open: [change(15), change(17, { status: 'failed', stage: 'build', waitingSince: null })] };
    await start(board(health(), two), [
      quiet({ changed: [change(15, { status: 'failed', stage: 'build', waitingSince: null }), change(17)] }),
    ]);
    expect(q('[data-rows] > li').map((e) => e.dataset['pr'])).toEqual(['15', '17']);
    await nextPoll();
    expect(q('[data-rows] > li').map((e) => e.dataset['pr'])).toEqual(['17', '15']);
    const slides = animateCalls.filter((c) => c.kind === 'slide');
    expect(slides.some((c) => c.opts.duration === 250)).toBe(true);
    const of17 = slides.find((c) => c.el.getAttribute('data-pr') === '17');
    expect(of17?.keyframes.map((k) => k.transform)).toEqual(['translate(0px, 40px)', 'none']);
  });

  it('a row that joins fades and slides in', async () => {
    await start(board(), [quiet({ changed: [change(30, { status: 'failed', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    const enter = animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '30');
    expect(enter).toHaveLength(1);
    expect(enter[0]?.opts.duration).toBe(250);
    expect(enter[0]?.keyframes.map((k) => k.opacity)).toEqual([0, 1]);
  });

  it('a row that leaves fades out as a ghost, removed after 250 ms', async () => {
    await start(board(), [quiet({ removed: [15] })]);
    await nextPoll();
    expect(q('[data-rows] > li[data-pr]:not([data-ghost])').map((e) => e.dataset['pr'])).not.toContain('15');
    const ghosts = q('[data-rows] [data-ghost]');
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0]?.textContent).toContain('Change 15');
    expect(ghosts[0]?.getAttribute('aria-hidden')).toBe('true');
    const leave = animateCalls.filter((c) => c.kind === 'leave');
    expect(leave).toHaveLength(1);
    expect(leave[0]?.opts.duration).toBe(250);
    expect(leave[0]?.keyframes.map((k) => k.opacity)).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(250);
    expect(q('[data-ghost]')).toHaveLength(0);
  });

  it('the last row leaving still fades out', async () => {
    await start(board(health(), { open: [change(15)] }), [quiet({ removed: [15] })]);
    await nextPoll();
    expect(q('[data-rows] > li[data-pr]:not([data-ghost])')).toHaveLength(0);
    expect(q('[data-ghost]')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(q('[data-ghost]')).toHaveLength(0);
  });

  it('the first row joining an empty board fades in', async () => {
    await start(board(health(), { open: [] }), [quiet({ changed: [change(18, { status: 'failed', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    expect(animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '18')).toHaveLength(1);
  });

  it('the waiting chips slide in and out', async () => {
    const list = [{ ...change(15), mine: true }, { ...change(19), mine: false }];
    await start(waiting(list), [
      quiet({ changed: [change(20)], removed: [19] }),
    ]);
    await nextPoll();
    expect(q('[data-chips] > li:not([data-ghost])').map((e) => e.dataset['pr'])).toEqual(['15', '20']);
    expect(animateCalls.filter((c) => c.kind === 'leave')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '20')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(q('[data-ghost]')).toHaveLength(0);
  });

  it('prefers-reduced-motion: no animate calls at all', async () => {
    reduce(true);
    stackLayout();
    const h = health();
    await start(board(h), [
      quiet({ changed: [change(15, { status: 'agent', stage: 'build', waitingSince: null }), change(18, { status: 'failed', stage: 'build', waitingSince: null })], removed: [17] }),
      quiet({ health: { ...h, merged: 21 } }),
    ]);
    await nextPoll();
    await nextPoll();
    // Everything lands at once: final figures, no ghosts.
    expect(q('[data-ghost]')).toHaveLength(0);
    await trends();
    expect(q('[data-tile="merged"] [data-value]')[0]?.textContent).toBe('21');
    expect(q('[data-ghost]')).toHaveLength(0);
    await start(changeScreen(verifying), [quiet({ changed: [change(16, { stage: 'verify', status: 'failed', waitingSince: null })] })]);
    await nextPoll();
    expect(q('[data-badge]').at(-1)?.textContent).toBe('FAILED');
    expect(animateCalls).toHaveLength(0);
  });
  it('a running timer ticks every second with no poll', async () => {
    const bridge = await start(inFlight([{ v: change(18, { status: 'agent', stage: 'build', waitingSince: null, current: { kind: 'agent-ci', since: iso(0) } }) }]));
    const status = () => q('[data-pr="18"] [data-status]')[0]?.textContent;
    expect(status()).toBe('build · agent · 0m00s');
    await vi.advanceTimersByTimeAsync(3000);
    expect(status()).toBe('build · agent · 0m03s');
    expect(bridge.poll).not.toHaveBeenCalled();
  });

  it('a start time ahead of our clock reads 0m00s, not a negative time', async () => {
    await start(inFlight([{ v: change(18, { status: 'agent', stage: 'build', waitingSince: null, current: { kind: 'agent-ci', since: iso(-30_000) } }) }]));
    expect(q('[data-pr="18"] [data-status]')[0]?.textContent).toBe('build · agent · 0m00s');
  });

  it('a running bar grows with transform: scaleX as the timer ticks', async () => {
    await start(inFlight([{ v: change(18, { status: 'agent', stage: 'build', waitingSince: null, current: { kind: 'agent-ci', since: iso(0) } }) }]));
    const bar = () => q('[data-pr="18"] .sg')[2]?.querySelector('i')?.style.transform;
    expect(bar()).toBe('scaleX(0)');
    await vi.advanceTimersByTimeAsync(18_000); // a tenth of the 3-minute median
    expect(bar()).toBe('scaleX(0.1)');
  });

  it('one toast at a time, each for 2.5 s, the next queued behind it', async () => {
    await start(board(), [quiet({ changed: [change(18, { status: 'failed', stage: 'build', waitingSince: null })], removed: [21] })]);
    expect(q('.toast')).toHaveLength(0);
    await nextPoll();
    expect(q('.toast').map((e) => e.textContent)).toEqual(['#18 failed']);
    const slide = animateCalls.filter((c) => c.el.matches('.toast'));
    expect(slide).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2499);
    expect(q('.toast').map((e) => e.textContent)).toEqual(['#18 failed']);
    await vi.advanceTimersByTimeAsync(1);
    expect(q('.toast').map((e) => e.textContent)).toEqual(['#21 closed']);
    await vi.advanceTimersByTimeAsync(2500);
    expect(q('.toast')).toHaveLength(0);
  });

  it('first render: no toast and no animation class on any row', async () => {
    await start(board());
    expect(q('.toast')).toHaveLength(0);
    for (const li of q('[data-rows] > li')) for (const el of [li, ...li.querySelectorAll('*')]) expect(el.getAttribute('class') ?? '').not.toMatch(/anim|enter|slide|fade/);
    expect(q('.app[data-live]')).toHaveLength(0); // the waiting stripe starts after the first tick
    await vi.advanceTimersByTimeAsync(1000);
    expect(q('.app[data-live]')).toHaveLength(1);
  });

  it('prefers-reduced-motion: no animation or transition styles, the stripe stopped, toasts without sliding', async () => {
    reduce(true);
    await start(board(), [quiet({ changed: [change(18, { status: 'failed', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    expect(q('.toast').map((e) => e.textContent)).toEqual(['#18 failed']);
    const stripes = q('.stripe');
    expect(stripes.length).toBeGreaterThan(0);
    for (const s of stripes) expect(s.classList.contains('no-motion')).toBe(true);
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      expect(el.style.animation).toBe('');
      expect(el.style.transition).toBe('');
    }
    expect(animateCalls).toHaveLength(0);
  });

  it('prefers-reduced-motion with AI review: the card, badges, panel and toasts land without animating', async () => {
    reduce(true);
    const reviewing = aiChange(33, { stage: 'ai-review', status: 'agent', waitingSince: null, current: { kind: 'ai-review', since: iso(0) }, review: review(33, { round: 1 }) });
    await start(changeScreen(reviewing), [quiet({ cursor: 3, changed: [aiChange(33)], reviewText: { 33: reviewText() } })]);
    await nextPoll();
    expect(q('[data-badge]')[0]?.textContent).toBe('DECISION');
    expect(q('[data-comments="33"] [data-item]')).toHaveLength(4);
    await start(inFlight([{ v: reviewing, mine: true }]), [quiet({ changed: [aiChange(33)], reviewText: { 33: reviewText() } })]);
    await nextPoll();
    expect(q('.toast').map((e) => e.textContent)).toEqual(['#33 review r2: 0 high, 1 medium, 1 low']);
    await q('[data-pr="33"] .chip')[0]!.click();
    await flush();
    expect(q('[data-comments="33"]')).toHaveLength(1);
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      expect(el.style.animation).toBe('');
      expect(el.style.transition).toBe('');
    }
    expect(animateCalls).toHaveLength(0);
  });

  it('AI review styles keep motion to the existing rules: no new animations or transitions in the AI review section', () => {
    const css = readFileSync(join(process.cwd(), 'src/status-app/view/theme.css'), 'utf8');
    const section = css.slice(css.indexOf('/* ---- AI review'), css.indexOf('/* ---- Narrow chats'));
    expect(section.length).toBeGreaterThan(0);
    expect(section).not.toMatch(/animation|transition/);
  });
});
