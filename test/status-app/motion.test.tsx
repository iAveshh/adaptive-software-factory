// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PollResult } from '../../src/status-app/store.js';
import { mount } from '../../src/status-app/view/main.js';
import { change, changeScreen, fakeBridge, health, overview, quiet, NOW, REPO, type Initial } from './view-fixtures.js';

type Call = { el: Element; keyframes: Keyframe[]; opts: KeyframeAnimationOptions; kind: string };
let animateCalls: Call[] = [];

const kindOf = (el: Element): string =>
  el.matches('[data-ring]') ? 'pulse' : el.matches('.seg-fill') ? 'fill' : el.matches('[data-badge]') ? 'fade' : el.matches('[data-ghost]') ? 'leave' : el.matches('[data-pr]') ? 'slide' : 'other';

let root: HTMLElement;
let unmount: (() => void) | null = null;
const q = (sel: string) => [...root.querySelectorAll<HTMLElement>(sel)];
const flush = () => vi.advanceTimersByTimeAsync(0);
const nextPoll = () => vi.advanceTimersByTimeAsync(5000);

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
    await start(overview());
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
    await start(overview(), [quiet({ health: health({ merged: 21 }) })]);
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
    const bridge = fakeBridge(overview(), [quiet({ health: health({ waitingShare: 0.9 }) }), quiet({ health: health({ waitingShare: null }) })]);
    unmount = mount(root, bridge, { pollMs: 300 });
    await flush();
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
    await start(overview(), [quiet({ health: health({ merged: 21 }) })]);
    await nextPoll();
    await vi.advanceTimersByTimeAsync(100);
    const el = q('[data-tile="merged"] [data-value]')[0]!;
    const shown = el.textContent;
    expect(shown).not.toBe('21');
    q('[data-attention] li')[0]!.click(); // the card opens in place; the tiles unmount
    await flush();
    expect(el.isConnected).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(el.textContent).toBe(shown);
  });

  it('a new figure mid-count counts on from the number shown', async () => {
    const bridge = fakeBridge(overview(), [quiet({ health: health({ merged: 21 }) }), quiet({ health: health({ merged: 31 }) })]);
    unmount = mount(root, bridge, { pollMs: 100 });
    await flush();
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

  it('reordering slides items (FLIP 250 ms)', async () => {
    stackLayout();
    const h = health();
    await start(overview(h), [quiet({ health: { ...h, attention: [...h.attention].reverse() } })]);
    expect(q('[data-attention] li').map((e) => e.dataset['pr'])).toEqual(['15', '17']);
    await nextPoll();
    expect(q('[data-attention] li').map((e) => e.dataset['pr'])).toEqual(['17', '15']);
    const slides = animateCalls.filter((c) => c.kind === 'slide');
    expect(slides.some((c) => c.opts.duration === 250)).toBe(true);
    const of17 = slides.find((c) => c.el.getAttribute('data-pr') === '17');
    expect(of17?.keyframes.map((k) => k.transform)).toEqual(['translate(0px, 40px)', 'none']);
  });

  it('an item that joins the attention list fades and slides in', async () => {
    await start(overview(), [quiet({ changed: [change(18, { status: 'failed', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    const enter = animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '18');
    expect(enter).toHaveLength(1);
    expect(enter[0]?.opts.duration).toBe(250);
    expect(enter[0]?.keyframes.map((k) => k.opacity)).toEqual([0, 1]);
  });

  it('an item that leaves fades out as a ghost, removed after 250 ms', async () => {
    await start(overview(), [quiet({ changed: [change(15, { status: 'agent', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    expect(q('[data-attention] li[data-pr]').map((e) => e.dataset['pr'])).toEqual(['17']);
    const ghosts = q('[data-attention] [data-ghost]');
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

  it('the last item leaving the attention list still fades out', async () => {
    const h = health({ attention: [change(15)] });
    await start(overview(h, { open: [change(15)] }), [quiet({ changed: [change(15, { status: 'agent', stage: 'build', waitingSince: null })] })]);
    await nextPoll();
    expect(q('[data-attention] li[data-pr]')).toHaveLength(0);
    expect(q('[data-ghost]')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(q('[data-ghost]')).toHaveLength(0);
  });

  it('the first item joining an empty attention list fades in', async () => {
    await start(overview(health({ attention: [] }), { open: [change(18, { status: 'agent', stage: 'build', waitingSince: null })] }), [
      quiet({ changed: [change(18, { status: 'failed', stage: 'build', waitingSince: null })] }),
    ]);
    await nextPoll();
    expect(animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '18')).toHaveLength(1);
  });

  it('the waiting list slides cards in and out', async () => {
    const list = [{ ...change(15), mine: true }, { ...change(19), mine: false }];
    await start({ screen: 'waiting', data: { screen: 'waiting', list, snapshot: { repo: REPO, updatedAt: NOW, paused: false, error: null }, cursor: 1 }, cursor: 1 }, [
      quiet({ changed: [change(20)], removed: [19] }),
    ]);
    await nextPoll();
    expect(q('[data-card]:not([data-ghost])').map((e) => e.dataset['pr'])).toEqual(['15', '20']);
    expect(animateCalls.filter((c) => c.kind === 'leave')).toHaveLength(1);
    expect(animateCalls.filter((c) => c.kind === 'slide' && c.el.getAttribute('data-pr') === '20')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250);
    expect(q('[data-ghost]')).toHaveLength(0);
  });

  it('prefers-reduced-motion: no animate calls at all', async () => {
    reduce(true);
    stackLayout();
    const h = health();
    await start(overview(h), [
      quiet({ changed: [change(15, { status: 'agent', stage: 'build', waitingSince: null }), change(18, { status: 'failed', stage: 'build', waitingSince: null })] }),
      quiet({ health: { ...h, merged: 21, attention: [h.attention[1]!, change(18, { status: 'failed', stage: 'build', waitingSince: null })].reverse() } }),
    ]);
    await nextPoll();
    await nextPoll();
    // Everything lands at once: final figures, no ghosts.
    expect(q('[data-tile="merged"] [data-value]')[0]?.textContent).toBe('21');
    expect(q('[data-ghost]')).toHaveLength(0);
    await start(changeScreen(verifying), [quiet({ changed: [change(16, { stage: 'verify', status: 'failed', waitingSince: null })] })]);
    await nextPoll();
    expect(q('[data-badge]').at(-1)?.textContent).toBe('FAILED');
    expect(animateCalls).toHaveLength(0);
  });
});
