import { render } from 'preact';
import type { ChangeView } from '../change.js';
import type { Health } from '../health.js';
import type { PollResult } from '../store.js';
import { createAppBridge, type Bridge, type Initial, type Theme } from './bridge.js';
import { Board } from './board.js';
import { Chips } from './chips.js';
import { Pill, rowStatus } from './timeline.js';
import { ChangeScreen, Footer, Header, OpenLink, repoOf } from './screens.js';

/** What the view knows: the latest view of each change it has seen, and the screen's own order of them. */
export interface Model {
  screen: 'board' | 'waiting' | 'in-flight' | 'change' | 'error';
  repo: string | null;
  views: ReadonlyMap<number, ChangeView>;
  /** Changes that were merged or closed (or missing from a full answer). */
  gone: ReadonlySet<number>;
  /** The server's list order (waiting, in flight) or the one change (change); the board sorts for itself. */
  order: readonly number[];
  mine: ReadonlyMap<number, boolean>;
  health: Health | null;
  /** The change shown as a card on the change screen. */
  focus: number | null;
  /** Each running local agent's latest line, by PR: view-only text, replaced by every poll. */
  lines: ReadonlyMap<number, string>;
  /** The change whose stage timeline is open on the board or the chips. */
  open: number | null;
  /** Toasts waiting to show (Task 7 fills these). */
  toasts: readonly string[];
  updatedAt: number | null;
  paused: boolean;
  error: string | null;
  /** The last poll itself failed (host or server unreachable). */
  lost: boolean;
}

const LOST = 'Lost contact with the factory server; retrying.';
const NOT_LOADED = 'Could not load the factory status.';
/** How long the first answer may take before the card says it could not load. */
const INITIAL_MS = 10_000;
const UNREADABLE = 'The factory server sent an answer this card cannot read.';

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isView = (x: unknown): x is ChangeView => isObj(x) && typeof x['pr'] === 'number' && typeof x['status'] === 'string';

const blank: Model = {
  screen: 'error', repo: null, views: new Map(), gone: new Set(), order: [], mine: new Map(), health: null,
  focus: null, lines: new Map(), open: null, toasts: [], updatedAt: null, paused: false, error: null, lost: false,
};

const byPr = (vs: ChangeView[]) => new Map(vs.map((v) => [v.pr, v]));
const status = (s: unknown) => (isObj(s) ? { updatedAt: typeof s['updatedAt'] === 'number' ? s['updatedAt'] : null, paused: s['paused'] === true, error: typeof s['error'] === 'string' ? s['error'] : null } : {});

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
  let screen = m.screen;
  let health = m.health;
  let order = [...m.order];
  if (p.health !== undefined) {
    health = p.health;
    if (screen === 'error') screen = 'board';
  }
  // A change that newly belongs joins at the end; the server's next full answer orders it.
  for (const v of p.changed) if (belongs(screen, v) && !order.includes(v.pr)) order.push(v.pr);
  const anyView = [...views.values()][0];
  const repo = m.repo ?? (anyView === undefined ? null : repoOf(anyView.url));
  const lines = new Map(Object.entries(p.lines ?? {}).map(([pr, line]) => [Number(pr), line]));
  return { ...m, screen, repo, views, gone, health, order, lines, updatedAt: p.updatedAt, paused: p.paused, error: p.error, lost: false };
}

/** The screen's list, in order, without changes that left it. */
export function listed(m: Model): ChangeView[] {
  const out: ChangeView[] = [];
  for (const pr of m.order) {
    const v = m.views.get(pr);
    if (v !== undefined && !m.gone.has(pr) && belongs(m.screen, v)) out.push(v);
  }
  return out;
}

interface Actions {
  /** Opens a change's stage timeline, or closes it when it is open. */
  toggle(pr: number): void;
  /** Shows the full board in place of the chips. */
  board(): void;
}

function App(p: { model: Model | null; on: Actions }) {
  const m = p.model;
  if (m === null) return <p class="loading tone-mut">Loading factory status…</p>;
  const error = m.lost ? LOST : m.error;
  let head = null;
  let body = null;
  if (m.screen === 'board') {
    // The board draws its own header, with live counts.
    body = <Board repo={m.repo} health={m.health} list={listed(m)} open={m.open} lines={m.lines} onToggle={p.on.toggle} />;
  } else if (m.screen === 'waiting' || m.screen === 'in-flight') {
    // The view objects themselves go to the chips (not copies).
    const items = listed(m).map((v) => ({ v, mine: m.mine.get(v.pr) === true }));
    const working = items.filter(({ v }) => rowStatus(v).tone === 'b').length;
    const yours = items.filter(({ v, mine }) => mine && rowStatus(v).tone === 'y').length;
    head = (
      <Header title={m.screen === 'waiting' ? 'Waiting on people' : 'In flight'} meta={m.repo ?? undefined}>
        <Pill id="working" tone="b" n={working} label="working" />
        <Pill id="waiting" tone="y" n={yours} label="waiting on you" />
      </Header>
    );
    body = (
      <Chips items={items} open={m.open} lines={m.lines} medianMs={m.health?.medianStageMs ?? null} waitingOnly={m.screen === 'waiting'} onToggle={p.on.toggle} onBoard={p.on.board} />
    );
  } else if (m.screen === 'change' && m.focus !== null) {
    const v = m.views.get(m.focus);
    if (v !== undefined) body = <ChangeScreen v={v} gone={m.gone.has(m.focus)} line={m.lines.get(m.focus)} medianMs={m.health?.medianStageMs ?? null} />;
  }
  return (
    <div class="app">
      {head}
      {body ?? (error === null ? <p class="loading tone-mut">Nothing to show yet.</p> : null)}
      <Footer updatedAt={m.updatedAt} paused={m.paused} error={error} />
    </div>
  );
}

/**
 * Renders the card into `root`, then polls `factory_poll` every `pollMs` (5 s) and applies the differences.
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

  const theme = (t: Theme) => {
    if (stopped) return;
    html.dataset['theme'] = t;
    html.style.colorScheme = t;
  };
  theme(bridge.theme());
  bridge.onTheme(theme);

  const openLink = (url: string) => bridge.openLink(url);
  const draw = () =>
    render(
      <OpenLink.Provider value={openLink}>
        <App model={model} on={on} />
      </OpenLink.Provider>,
      root,
    );
  const update = (next: Model) => {
    if (stopped) return;
    model = next;
    draw();
  };
  const on: Actions = {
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
      const p = await bridge.poll(asked);
      if (stopped || model === null) return;
      cursor = p.cursor;
      update(applyPoll(model, p, asked === null));
    } catch {
      if (stopped || model === null) return;
      update({ ...model, lost: true });
    } finally {
      if (!stopped) timer = setTimeout(() => void tick(), pollMs);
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
    // Polling starts either way: after a failed first answer it asks for everything and may still recover.
    timer = setTimeout(() => void tick(), pollMs);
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
    render(null, root);
  };
}

/** Browser entry: the bundled page has `<div id="factory-status">`. */
const el = typeof document === 'undefined' ? null : document.getElementById('factory-status');
if (el !== null) mount(el, createAppBridge());
