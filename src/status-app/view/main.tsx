import { render } from 'preact';
import type { ChangeView } from '../change.js';
import type { Health } from '../health.js';
import type { PollResult } from '../store.js';
import { createAppBridge, type Bridge, type Initial, type Theme } from './bridge.js';
import { ChangeScreen, Footer, Header, OpenLink, Overview, repoOf, WaitingList } from './screens.js';

/** What the view knows: the latest view of each change it has seen, and the screen's own order of them. */
export interface Model {
  screen: 'overview' | 'waiting' | 'in-flight' | 'change' | 'error';
  repo: string | null;
  views: ReadonlyMap<number, ChangeView>;
  /** Changes that were merged or closed (or missing from a full answer). */
  gone: ReadonlySet<number>;
  /** Attention order (overview), list order (waiting) or the one change (change). */
  order: readonly number[];
  mine: ReadonlyMap<number, boolean>;
  health: Health | null;
  /** The change shown as a card: the change screen's, or one picked on the overview. */
  focus: number | null;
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
  focus: null, updatedAt: null, paused: false, error: null, lost: false,
};

const byPr = (vs: ChangeView[]) => new Map(vs.map((v) => [v.pr, v]));
const status = (s: unknown) => (isObj(s) ? { updatedAt: typeof s['updatedAt'] === 'number' ? s['updatedAt'] : null, paused: s['paused'] === true, error: typeof s['error'] === 'string' ? s['error'] : null } : {});

/** The model for the tool result the card was opened with. */
export function fromInitial(i: Initial): Model {
  const d = isObj(i.data) ? i.data : {};
  // Until the board has its own screen, it shows as the overview.
  if ((i.screen === 'overview' || i.screen === 'board') && isObj(d['snapshot'])) {
    const s = d['snapshot'];
    const h = s['health'];
    if (Array.isArray(s['open']) && isObj(h) && Array.isArray(h['attention'])) {
      const health = h as unknown as Health;
      return {
        ...blank, ...status(s), screen: 'overview', repo: typeof s['repo'] === 'string' ? s['repo'] : null,
        views: byPr((s['open'] as unknown[]).filter(isView)), health, order: health.attention.map((v) => v.pr),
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
  // Until the chips have their own screen, every change in flight shows as the waiting list does.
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
  if (screen === 'overview') return v.status === 'waiting' || v.status === 'failed';
  if (screen === 'waiting') return v.status === 'waiting';
  return screen === 'in-flight';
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
    if (screen === 'error') screen = 'overview';
    if (screen === 'overview') order = p.health.attention.map((v) => v.pr);
  }
  // A change that newly needs a person (or failed) joins at the end; the server's next full answer orders it.
  for (const v of p.changed) if (belongs(screen, v) && !order.includes(v.pr)) order.push(v.pr);
  const anyView = [...views.values()][0];
  const repo = m.repo ?? (anyView === undefined ? null : repoOf(anyView.url));
  return { ...m, screen, repo, views, gone, health, order, updatedAt: p.updatedAt, paused: p.paused, error: p.error, lost: false };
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
  select(pr: number): void;
  back(): void;
}

function App(p: { model: Model | null; on: Actions }) {
  const m = p.model;
  if (m === null) return <p class="loading tone-mut">Loading factory status…</p>;
  const error = m.lost ? LOST : m.error;
  const open = [...m.views.keys()].filter((pr) => !m.gone.has(pr)).length;
  let head = null;
  let body = null;
  if (m.screen === 'overview' && m.health !== null) {
    const focus = m.focus === null ? null : (m.views.get(m.focus) ?? null);
    head = <Header title={m.repo ?? 'Factory'} meta="last 14 days" count={`${open} open`} />;
    body = (
      <Overview health={m.health} openCount={open} attention={listed(m)} focus={focus} focusGone={m.focus !== null && m.gone.has(m.focus)} onSelect={p.on.select} onBack={p.on.back} />
    );
  } else if (m.screen === 'waiting' || m.screen === 'in-flight') {
    // The view objects themselves go to the cards (not copies), so unchanged cards skip re-rendering.
    const items = listed(m).map((v) => ({ v, mine: m.mine.get(v.pr) === true }));
    head = <Header title={m.screen === 'waiting' ? 'Waiting on people' : 'In flight'} meta={m.repo ?? undefined} count={String(items.length)} />;
    body = <WaitingList items={items} />;
  } else if (m.screen === 'change' && m.focus !== null) {
    const v = m.views.get(m.focus);
    if (v !== undefined) body = <ChangeScreen v={v} gone={m.gone.has(m.focus)} />;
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
    select: (pr) => model && update({ ...model, focus: pr }),
    back: () => model && update({ ...model, focus: null }),
  };

  const tick = async () => {
    timer = null;
    if (stopped) return;
    const asked = cursor;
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
