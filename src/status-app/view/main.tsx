import { render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ChangeView, ReviewText } from '../change.js';
import type { Health, MergedChange } from '../health.js';
import type { PollResult } from '../store.js';
import { isMine, sortInFlight, sortWaiting } from '../waiting.js';
import { createAppBridge, type Bridge, type Initial, type PollAsk, type Theme } from './bridge.js';
import { Board } from './board.js';
import { Chips } from './chips.js';
import { TOAST_MS, toastsFrom, useNow } from './live.js';
import { slideIn } from './motion.js';
import { OpenedContext, useOpenedStore } from './opened.js';
import { Pill, rowStatus } from './timeline.js';
import { ChangeScreen, Footer, Header, OpenLink, repoOf } from './screens.js';

/** What the view knows: the latest view of each change it has seen, and the screen's own order of them. */
export interface Model {
  screen: 'board' | 'waiting' | 'in-flight' | 'change' | 'error';
  repo: string | null;
  views: ReadonlyMap<number, ChangeView>;
  /** Changes that were merged or closed (or missing from a full answer). */
  gone: ReadonlySet<number>;
  /** The changes on the screen's list, in the order they first came (the chips and the board sort for themselves). */
  order: readonly number[];
  /** Which changes are the viewer's, from the latest view of each (the server's flags until a poll, or with no login). */
  mine: ReadonlyMap<number, boolean>;
  /** The viewer and the repository's reviewers, when the first answer said, to tell which changes are theirs. */
  login: string | null;
  reviewers: readonly string[];
  health: Health | null;
  /** The changes merged in the last 28 days; null until a poll brings them. */
  merged: readonly MergedChange[] | null;
  /** The change shown as a card on the change screen. */
  focus: number | null;
  /** Each running local agent's latest line, by PR: view-only text, replaced by every poll. */
  lines: ReadonlyMap<number, string>;
  /** Each change's AI review and comment text, by PR: view-only untrusted text, kept from the poll that last sent it. */
  reviewText: ReadonlyMap<number, ReviewText>;
  /** The change whose stage timeline is open on the board or the chips. */
  open: number | null;
  /** Toasts to show, one at a time: the first is on screen. */
  toasts: readonly string[];
  /** How many toasts have been shown and dropped (keys the one on screen, so each slides in afresh). */
  toastsShown: number;
  updatedAt: number | null;
  paused: boolean;
  error: string | null;
  /** The last poll itself failed (host or server unreachable). */
  lost: boolean;
}

const LOST = 'Lost contact with the zforge server; retrying.';
const NOT_LOADED = 'Could not load the zforge status.';
/** How long the first answer may take before the card says it could not load. */
const INITIAL_MS = 10_000;
const UNREADABLE = 'The zforge server sent an answer this card cannot read.';

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isView = (x: unknown): x is ChangeView => isObj(x) && typeof x['pr'] === 'number' && typeof x['status'] === 'string';

const blank: Model = {
  screen: 'error', repo: null, views: new Map(), gone: new Set(), order: [], mine: new Map(), login: null, reviewers: [],
  health: null, merged: null, focus: null, lines: new Map(), reviewText: new Map(), open: null, toasts: [], toastsShown: 0, updatedAt: null, paused: false, error: null, lost: false,
};

const THEME_KEY = 'zforge-status-theme';
/** The theme the person picked before; null without one, or where storage cannot be read. */
function storedTheme(): Theme | null {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' || t === 'dark' ? t : null;
  } catch {
    return null;
  }
}

/** Toasts that may wait behind the one on screen. */
const MAX_PENDING = 3;

const byPr = (vs: ChangeView[]) => new Map(vs.map((v) => [v.pr, v]));
const status = (s: unknown) =>
  isObj(s)
    ? {
        updatedAt: typeof s['updatedAt'] === 'number' ? s['updatedAt'] : null, paused: s['paused'] === true, error: typeof s['error'] === 'string' ? s['error'] : null,
        login: typeof s['login'] === 'string' && s['login'] !== '' ? s['login'] : null,
        reviewers: Array.isArray(s['reviewers']) ? (s['reviewers'] as unknown[]).filter((r): r is string => typeof r === 'string') : [],
      }
    : {};

/** The model for the tool result the card was opened with. */
export function fromInitial(i: Initial): Model {
  const d = isObj(i.data) ? i.data : {};
  if (i.screen === 'board' && isObj(d['snapshot'])) {
    const s = d['snapshot'];
    const h = s['health'];
    if (Array.isArray(s['open']) && isObj(h) && isObj(h['trends']) && isObj(h['prior']) && Array.isArray(h['recent'])) {
      const open = (s['open'] as unknown[]).filter(isView);
      return {
        ...blank, ...status(s), screen: 'board', repo: typeof s['repo'] === 'string' ? s['repo'] : null,
        views: byPr(open), health: h as unknown as Health, order: open.map((v) => v.pr),
      };
    }
  }
  if (i.screen === 'waiting' && Array.isArray(d['list'])) {
    const list = (d['list'] as unknown[]).filter(isView) as (ChangeView & { mine?: boolean })[];
    const s = isObj(d['snapshot']) ? d['snapshot'] : {};
    return {
      ...blank, ...status(s), screen: 'waiting', repo: typeof s['repo'] === 'string' ? s['repo'] : null,
      views: byPr(list), order: list.map((v) => v.pr), mine: new Map(list.map((v) => [v.pr, v.mine === true])),
    };
  }
  if (i.screen === 'in-flight' && Array.isArray(d['list'])) {
    const list = (d['list'] as unknown[]).filter((x): x is { v: ChangeView; mine?: unknown } => isObj(x) && isView(x['v']));
    const s = isObj(d['snapshot']) ? d['snapshot'] : {};
    return {
      ...blank, ...status(s), screen: 'in-flight', repo: typeof s['repo'] === 'string' ? s['repo'] : null,
      views: byPr(list.map((x) => x.v)), order: list.map((x) => x.v.pr), mine: new Map(list.map((x) => [x.v.pr, x.mine === true])),
    };
  }
  if (i.screen === 'change' && isView(d['change'])) {
    const v = d['change'];
    return { ...blank, screen: 'change', repo: repoOf(v.url), views: byPr([v]), order: [v.pr], focus: v.pr };
  }
  return { ...blank, error: typeof i.data === 'string' && i.screen === 'error' ? i.data : UNREADABLE };
}

const same = (a: ChangeView, b: ChangeView) => JSON.stringify(a) === JSON.stringify(b);

/** Whether a change belongs in the screen's list. */
function belongs(screen: Model['screen'], v: ChangeView): boolean {
  if (screen === 'waiting') return v.status === 'waiting';
  return screen === 'in-flight' || screen === 'board';
}

/** Applies one poll answer; `full` when it was asked with no cursor (then `changed` is every open change). */
export function applyPoll(m: Model, p: PollResult, full: boolean): Model {
  const shown = new Map([...m.views].filter(([pr]) => !m.gone.has(pr)));
  const next = byPr(p.changed);
  const theirs = m.login === null ? null : isMine(m.login, [...m.reviewers]);
  // Yours follows the latest view (a change that reaches review becomes a reviewer's, one that leaves it stops being);
  // without a login, the server's flags from the first answer are all there is.
  const mineOf = (v: ChangeView): boolean => (theirs === null ? m.mine.get(v.pr) === true : theirs(v));
  // A removed change was merged when the figures list it among the recent merges; otherwise it was closed.
  const recent = (p.health ?? m.health)?.recent ?? [];
  const merged = (pr: number): boolean => recent.some((r) => r.pr === pr);
  // Who answered a decision: the newest person's comment on it in this poll's text.
  const decider = (pr: number, key: string): string | null =>
    (p.reviewText?.[pr]?.comments ?? []).filter((c) => c.kind === 'person' && c.findingKey === key).at(-1)?.author || null;
  const all = [...m.toasts, ...toastsFrom(shown, p.changed, p.removed, (pr) => { const v = next.get(pr); return v !== undefined && mineOf(v); }, merged, decider)];
  // At most MAX_PENDING wait behind the one on screen; a burst (say, after a reconnect) drops its oldest.
  const toasts = all.length <= MAX_PENDING + 1 ? all : m.toasts.length > 0 ? [all[0]!, ...all.slice(-MAX_PENDING)] : all.slice(-(MAX_PENDING + 1));
  const views = new Map(m.views);
  const gone = new Set(m.gone);
  if (full) for (const pr of views.keys()) gone.add(pr);
  for (const v of p.changed) {
    const old = views.get(v.pr);
    // Keep the old object when nothing changed, so its card does not re-render.
    if (old === undefined || !same(old, v)) views.set(v.pr, v);
    gone.delete(v.pr);
  }
  for (const pr of p.removed) gone.add(pr);
  const mine = new Map([...views].map(([pr, v]) => [pr, mineOf(v)]));
  let screen = m.screen;
  let health = m.health;
  let order = [...m.order];
  if (p.health !== undefined) {
    health = p.health;
    if (screen === 'error') screen = 'board';
  }
  // A change that newly belongs joins the list; the screen sorts it into place.
  for (const v of p.changed) if (belongs(screen, v) && !order.includes(v.pr)) order.push(v.pr);
  const anyView = [...views.values()][0];
  const repo = p.repo ?? m.repo ?? (anyView === undefined ? null : repoOf(anyView.url));
  const lines = new Map(Object.entries(p.lines ?? {}).map(([pr, line]) => [Number(pr), line]));
  // A changed change brings its whole text (none when it has no entry); a removed one takes its text away.
  const reviewText = new Map(full ? [] : m.reviewText);
  for (const v of p.changed) if (p.reviewText?.[v.pr] === undefined) reviewText.delete(v.pr);
  // Also the texts of changes that did not change, when the poll was asked for them.
  for (const [pr, text] of Object.entries(p.reviewText ?? {})) reviewText.set(Number(pr), text);
  for (const pr of p.removed) reviewText.delete(pr);
  return { ...m, screen, repo, views, gone, mine, health, merged: p.merged ?? m.merged, order, lines, reviewText, toasts, updatedAt: p.updatedAt, paused: p.paused, error: p.error, lost: false };
}

/** The screen's list without changes that left it, in the order they came (the board sorts it itself). */
export function listed(m: Model): ChangeView[] {
  const out: ChangeView[] = [];
  for (const pr of m.order) {
    const v = m.views.get(pr);
    if (v !== undefined && !m.gone.has(pr) && belongs(m.screen, v)) out.push(v);
  }
  return out;
}

/**
 * The chips of the waiting or in-flight screen, sorted afresh from the latest views as the server sorts its text
 * (waitingFor, inFlightOrder), so "needs you first" holds as changes move.
 */
export function chipItems(m: Model, now: number): { v: ChangeView; mine: boolean }[] {
  const items = listed(m).map((v) => ({ v, mine: m.mine.get(v.pr) === true }));
  return m.screen === 'waiting' ? sortWaiting(items, now) : sortInFlight(items, now);
}

interface Actions {
  /** Opens a change's stage timeline, or closes it when it is open. */
  toggle(pr: number): void;
  /** Shows the full board in place of the chips. */
  board(): void;
  /** Picks light or dark, or (null) follows the app again, and keeps the choice. */
  theme(pick: Theme | null): void;
  /** Polls now, for the merged changes. */
  needMerged(): void;
}

/** The toast on screen, over the card's top-right corner (absolutely placed, so the card keeps its height). */
function Toast(p: { text: string }) {
  const el = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (el.current !== null) slideIn(el.current);
  }, []);
  return (
    <div ref={el} class="toast" role="status">
      {p.text}
    </div>
  );
}

function App(p: { model: Model | null; theme: Theme | null; on: Actions }) {
  // One clock for the whole card: timers and running bars advance every second with no extra polls.
  const now = useNow(1000);
  // The waiting stripe starts moving after the first tick, so nothing moves on first paint.
  const [start] = useState(now);
  const m = p.model;
  // What is open inside a change goes when the change does (the one-change screen keeps showing its own).
  const opened = useOpenedStore((pr) => m !== null && m.gone.has(pr) && pr !== m.focus && !m.merged?.some((x) => x.pr === pr));
  if (m === null) return <p class="loading tone-mut">Loading zforge status…</p>;
  const error = m.lost ? LOST : m.error;
  let head = null;
  let body = null;
  if (m.screen === 'board') {
    // The board draws its own header, with live counts.
    body = (
      <Board repo={m.repo} health={m.health} merged={m.merged} list={listed(m)} open={m.open} lines={m.lines} reviewText={m.reviewText} now={now}
        updatedAt={m.updatedAt} paused={m.paused} theme={p.theme} onTheme={p.on.theme} onToggle={p.on.toggle} onNeedMerged={p.on.needMerged} />
    );
  } else if (m.screen === 'waiting' || m.screen === 'in-flight') {
    // The view objects themselves go to the chips (not copies).
    const items = chipItems(m, now);
    const working = items.filter(({ v }) => rowStatus(v).tone === 'b').length;
    const yours = items.filter(({ v, mine }) => mine && rowStatus(v).tone === 'y').length;
    // With the AI reviewer on: the changes in review, and the decisions that wait on you.
    const ai = items.some(({ v }) => v.aiReview === true);
    const reviewing = items.filter(({ v }) => rowStatus(v).tone === 'p').length;
    const decisions = items.filter(({ v, mine }) => mine && rowStatus(v).tone === 'o').length;
    head = (
      <Header title={m.screen === 'waiting' ? 'Waiting on people' : 'In flight'} meta={m.repo ?? undefined}>
        <Pill id="working" tone="b" n={working} label="working" />
        <Pill id="waiting" tone="y" n={yours} label="waiting on you" />
        {ai ? <Pill id="review" tone="p" n={reviewing} label="in review" /> : null}
        {ai ? <Pill id="decision" tone="o" n={decisions} label={decisions === 1 ? 'decision for you' : 'decisions for you'} /> : null}
      </Header>
    );
    body = (
      <Chips items={items} open={m.open} lines={m.lines} reviewText={m.reviewText} medianMs={m.health?.medianStageMs ?? null} waitingOnly={m.screen === 'waiting'} now={now} onToggle={p.on.toggle} onBoard={p.on.board} />
    );
  } else if (m.screen === 'change' && m.focus !== null) {
    const v = m.views.get(m.focus);
    if (v !== undefined) body = <ChangeScreen v={v} gone={m.gone.has(m.focus)} line={m.lines.get(m.focus)} text={m.reviewText.get(m.focus)} medianMs={m.health?.medianStageMs ?? null} now={now} />;
  }
  return (
    <OpenedContext.Provider value={opened}>
      <div class="app" data-live={now === start ? undefined : ''}>
        {head}
        {body ?? (error === null ? <p class="loading tone-mut">Nothing to show yet.</p> : null)}
        {/* The board says how fresh it is in its header. */}
        <Footer updatedAt={m.screen === 'board' ? null : m.updatedAt} paused={m.paused} error={error} />
        {m.toasts[0] === undefined ? null : <Toast key={m.toastsShown} text={m.toasts[0]} />}
      </div>
    </OpenedContext.Provider>
  );
}

/**
 * Renders the card into `root`, then polls `zforge_poll` every `pollMs` (5 s) and applies the differences.
 * Returns a function that stops polling and unmounts.
 */
export function mount(root: HTMLElement, bridge: Bridge, opts: { pollMs?: number } = {}): () => void {
  const pollMs = opts.pollMs ?? 5000;
  const html = root.ownerDocument.documentElement;
  let model: Model | null = null;
  let cursor: number | null = null;
  /** The next poll asks for everything (cursor null), even if one already in flight answers first. */
  let askAll = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Drops the toast on screen once it has had its 2.5 s. */
  let toastTimer: ReturnType<typeof setTimeout> | null = null;

  // The card follows the host's theme until the person picks one; the pick is kept where storage works.
  let hostTheme = bridge.theme();
  let ownTheme = storedTheme();
  /** The next poll comes at once. */
  let soon = false;
  /** The first answer had no review text: ask for it until a poll has succeeded. */
  let wantText = false;

  const applyTheme = () => {
    html.dataset['theme'] = ownTheme ?? hostTheme;
    html.style.colorScheme = ownTheme ?? hostTheme;
    // A pick that differs from the app uses only our own colours, so the two never mix.
    if (ownTheme !== null && ownTheme !== hostTheme) html.dataset['own'] = '';
    else delete html.dataset['own'];
  };
  applyTheme();

  const openLink = (url: string) => bridge.openLink(url);
  const draw = () =>
    render(
      <OpenLink.Provider value={openLink}>
        <App model={model} theme={ownTheme} on={on} />
      </OpenLink.Provider>,
      root,
    );
  const update = (next: Model) => {
    if (stopped) return;
    model = next;
    draw();
    if (toastTimer === null && next.toasts.length > 0) {
      toastTimer = setTimeout(() => {
        toastTimer = null;
        if (model !== null) update({ ...model, toasts: model.toasts.slice(1), toastsShown: model.toastsShown + 1 });
      }, TOAST_MS);
    }
  };
  bridge.onTheme((t) => {
    if (stopped) return;
    hostTheme = t;
    applyTheme();
    draw();
  });
  const on: Actions = {
    theme: (pick) => {
      ownTheme = pick;
      try {
        localStorage.setItem(THEME_KEY, pick ?? 'app');
      } catch {
        // A sandboxed frame: the pick holds for this view.
      }
      applyTheme();
      draw();
    },
    needMerged: () => {
      // A poll under way (no timer) is followed by another at once.
      if (timer === null) soon = true;
      else {
        clearTimeout(timer);
        void tick();
      }
    },
    toggle: (pr) => model && update({ ...model, open: model.open === pr ? null : pr }),
    board: () => {
      if (model === null) return;
      // Opened from the chips, the figures are not here yet: the next poll asks for everything, so they come.
      if (model.health === null) askAll = true;
      update({ ...model, screen: 'board', open: null });
    },
  };

  const tick = async () => {
    timer = null;
    if (stopped) return;
    const asked = askAll ? null : cursor;
    askAll = false;
    try {
      const ask: PollAsk = {
        ...(model?.screen === 'board' && model.merged === null ? { merged: true } : {}),
        // A full answer (asked with no cursor) has every text anyway.
        ...(wantText && asked !== null ? { reviewText: true } : {}),
      };
      const p = await (Object.keys(ask).length > 0 ? bridge.poll(asked, ask) : bridge.poll(asked));
      if (stopped || model === null) return;
      wantText = false;
      cursor = p.cursor;
      update(applyPoll(model, p, asked === null));
    } catch {
      if (stopped || model === null) return;
      update({ ...model, lost: true });
    } finally {
      if (!stopped) timer = setTimeout(() => void tick(), soon && model?.merged === null ? 0 : pollMs);
      soon = false;
    }
  };

  draw();
  let settled = false;
  const first = (next: Model, from: number | null) => {
    if (settled || stopped) return;
    settled = true;
    if (timer !== null) clearTimeout(timer);
    cursor = from;
    update(next);
    wantText = from !== null;
    // Polling starts either way: after a failed first answer it asks for everything and may still recover.
    // With the AI reviewer on, the questions and findings are still to come: poll at once.
    const textDue = wantText && [...next.views.values()].some((v) => v.aiReview === true);
    timer = setTimeout(() => void tick(), textDue ? 0 : pollMs);
  };
  const failed = () => first({ ...blank, error: NOT_LOADED }, null);
  timer = setTimeout(failed, INITIAL_MS);
  // Through a promise chain, so a synchronous throw (from the bridge or while reading the answer) fails too.
  Promise.resolve()
    .then(() => bridge.initial())
    .then((i) => first(fromInitial(i), i.cursor))
    .catch(failed);

  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    if (toastTimer !== null) clearTimeout(toastTimer);
    render(null, root);
  };
}

/** Browser entry: the bundled page has `<div id="zforge-status">`. */
const el = typeof document === 'undefined' ? null : document.getElementById('zforge-status');
if (el !== null) mount(el, createAppBridge());
