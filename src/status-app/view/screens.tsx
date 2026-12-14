import { Component, createContext, createRef, type ComponentChildren, type FunctionComponent } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ChangeView } from '../change.js';
import type { Health } from '../health.js';
import { ageText } from '../text.js';
import { captureGhosts, captureRects, countUp, crossFade, fillSegment, flip, pulse, stopCount } from './motion.js';

/** Opens a URL through the host; resolves false when the host refuses. */
export const OpenLink = createContext<(url: string) => Promise<boolean>>(async () => false);

export const SEGMENTS = ['spec', 'plan', 'build', 'verify', 'deploy'] as const;
const SEGMENT_OF: Record<string, number> = {
  'draft-spec': 0,
  'await-spec-approval': 0,
  'draft-plan': 1,
  'await-plan-approval': 1,
  build: 2,
  verify: 3,
  'await-review': 3,
  'await-deploy-approval': 4,
  'pending-deployment': 4,
  deploy: 4,
  done: 5,
};
const WAITING_ON: Record<string, string> = {
  'await-spec-approval': 'spec approval',
  'await-plan-approval': 'plan approval',
  'await-review': 'review',
  'await-deploy-approval': 'deploy approval',
  'pending-deployment': 'deploy approval',
};

export type SegState = 'done' | 'wait' | 'run' | 'fail' | 'todo';

/** Each of the five segments' state for a change. */
export function segments(v: ChangeView): SegState[] {
  const at = SEGMENT_OF[v.stage] ?? 0;
  const current: SegState = v.status === 'waiting' ? 'wait' : v.status === 'failed' ? 'fail' : v.status === 'done' ? 'done' : 'run';
  return SEGMENTS.map((_, i) => (v.status === 'done' || i < at ? 'done' : i === at ? current : 'todo'));
}

/** The status badge's words. */
export function badgeText(v: ChangeView): string {
  if (v.status === 'done') return 'DONE';
  if (v.status === 'failed') return 'FAILED';
  if (v.status === 'waiting') return (WAITING_ON[v.stage] ?? 'waiting').toUpperCase();
  return `AGENT · ${SEGMENTS[Math.min(SEGMENT_OF[v.stage] ?? 0, 4)]}`.toUpperCase();
}

/** `owner/name` from a pull request URL. */
export function repoOf(url: string): string | null {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url);
  return m?.[1] ?? null;
}

const isGitHub = (url: string) => url.startsWith('https://github.com/');
/** Each path segment encoded, `/` kept between them. */
const pathOf = (p: string) => p.split('/').map(encodeURIComponent).join('/');

const since = (iso: string | null): number | null => {
  const t = iso === null ? NaN : Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/** An age that ticks by the minute on its own, so the card around it never re-renders for the clock. */
export function Age(p: { from: number; fresh?: string; data?: string }) {
  const [, setTick] = useState(0);
  const ms = Date.now() - p.from;
  useEffect(() => {
    const left = 60_000 - (Math.max(0, Date.now() - p.from) % 60_000);
    const id = setTimeout(() => setTick((n) => n + 1), left);
    return () => clearTimeout(id);
  });
  const text = p.fresh !== undefined && ms < 60_000 ? p.fresh : ageText(ms);
  return (
    <span class="age num" data-waiting={p.data === 'waiting' ? '' : undefined}>
      {text}
    </span>
  );
}

/** Re-renders only when a prop changes by identity. */
function memo<P extends object>(C: FunctionComponent<P>) {
  return class Memo extends Component<P> {
    override shouldComponentUpdate(next: P): boolean {
      const a = this.props as Record<string, unknown>;
      const b = next as Record<string, unknown>;
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const k of keys) if (k !== 'children' && a[k] !== b[k]) return true;
      return false;
    }
    override render(p: P) {
      return <C {...p} />;
    }
  };
}

/**
 * A list whose keyed (`data-pr`) children slide when they enter, leave or reorder.
 * Before each update it notes where children are and copies the ones leaving (compared by PR number);
 * after it, `flip` animates. Nothing moves on first paint.
 */
class FlipList extends Component<{ tag: 'ul' | 'section'; keys: readonly string[]; attrs: Record<string, string>; children?: ComponentChildren }> {
  private el = createRef<HTMLElement>();
  override getSnapshotBeforeUpdate(prev: { keys: readonly string[] }) {
    const el = this.el.current;
    const keys = this.props.keys;
    if (el === null || (prev.keys.length === keys.length && prev.keys.every((k, i) => k === keys[i]))) return null;
    return { before: captureRects(el), ghosts: captureGhosts(el, prev.keys.filter((k) => !keys.includes(k))) };
  }
  override componentDidUpdate(_p: unknown, _s: unknown, snap: { before: Map<string, DOMRect>; ghosts: Map<string, Element> } | null) {
    if (snap !== null && this.el.current !== null) flip(this.el.current, snap.before, snap.ghosts);
  }
  override render() {
    const Tag = this.props.tag;
    return (
      <Tag ref={this.el as never} {...this.props.attrs}>
        {this.props.children}
      </Tag>
    );
  }
}

/**
 * After a re-render of the same change: fill segments that changed state, cross-fade a changed badge,
 * and pulse once when it becomes failed. Compares the previous and next view of the same PR number.
 */
function useCardMotion(v: ChangeView, card: { current: HTMLElement | null }) {
  const prev = useRef<ChangeView | null>(null);
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = v;
    const el = card.current;
    if (was === null || was === v || was.pr !== v.pr || el === null) return;
    const before = segments(was);
    const after = segments(v);
    const fills = el.querySelectorAll('.seg-fill');
    after.forEach((s, i) => {
      const f = fills[i];
      if (f !== undefined && s !== before[i] && s !== 'todo') fillSegment(f);
    });
    const badge = el.querySelector('[data-badge]');
    if (badge !== null && (badgeText(was) !== badgeText(v) || was.status !== v.status)) crossFade(badge);
    const ring = el.querySelector('[data-ring]');
    if (ring !== null && v.status === 'failed' && was.status !== 'failed') pulse(ring);
  });
}

function Seg(p: { name: string; state: SegState }) {
  return (
    <li class="seg" data-seg={p.name} data-state={p.state}>
      <span class="seg-track">
        <span class="seg-fill" />
      </span>
      <span class="seg-label">{p.name}</span>
    </li>
  );
}

const TESTS_TONE = { passed: 'ok', failed: 'bad', unknown: 'mut' } as const;

/** One change: id, title, badge, five-segment stage bar, facts and links. */
export function ChangeCard(p: { v: ChangeView; mine?: boolean; gone?: boolean }) {
  const { v } = p;
  const open = useContext(OpenLink);
  const [refused, setRefused] = useState<string | null>(null);
  const repo = repoOf(v.url);
  const states = segments(v);
  const waitFrom = v.status === 'waiting' ? since(v.waitingSince) : null;
  const card = useRef<HTMLElement | null>(null);
  useCardMotion(v, card);
  const go = (url: string) => () => {
    // Only GitHub links leave the card; anything else (or a host that refuses or throws) becomes copyable text.
    if (!isGitHub(url)) return setRefused(url);
    open(url).then(
      (ok) => setRefused(ok ? null : url),
      () => setRefused(url),
    );
  };
  return (
    <article ref={card} class="card" data-card="" data-pr={String(v.pr)} data-status={v.status}>
      <span class="card-ring" data-ring="" aria-hidden="true" />
      <header class="card-head">
        <span class="id num">#{v.pr}</span>
        <span class="title" title={v.title}>
          {v.title}
        </span>
        {p.mine ? (
          <span class="mine" data-mine="">
            yours
          </span>
        ) : null}
        <span class="badge" data-badge="" data-tone={v.status}>
          {badgeText(v)}
        </span>
      </header>
      <ol class="stages" aria-label={`stage: ${v.stage}`}>
        {SEGMENTS.map((name, i) => (
          <Seg key={name} name={name} state={states[i] ?? 'todo'} />
        ))}
      </ol>
      <dl class="kv">
        <dt>tests</dt>
        <dd class={`num tone-${TESTS_TONE[v.tests]}`} data-tests="">
          {v.tests}
        </dd>
        <dt>review</dt>
        <dd class={v.verdict === 'pending' ? 'tone-mut' : ''} data-review="">
          {v.verdict}
        </dd>
        <dt>cost</dt>
        <dd class={v.costUsd === null ? 'tone-mut' : 'num'} data-cost="">
          {v.costUsd === null ? 'not reported' : `$${v.costUsd.toFixed(3)}`}
        </dd>
        <dt>waiting</dt>
        <dd class={waitFrom === null ? 'tone-mut' : 'tone-wait'}>{waitFrom === null ? '—' : <Age from={waitFrom} data="waiting" />}</dd>
      </dl>
      <div class="acts">
        <button type="button" class="btn" data-action="pr" onClick={go(v.url)}>
          Open PR
        </button>
        <button type="button" class="btn" data-action="diff" onClick={go(`${v.url}/files`)}>
          Diff
        </button>
        {repo !== null ? (
          <button type="button" class="btn" data-action="evidence" onClick={go(`https://github.com/${repo}/tree/${pathOf(v.branch)}/factory-evidence/${pathOf(v.id)}`)}>
            Evidence
          </button>
        ) : null}
        <span class="branch num" title={v.branch}>
          {v.branch}
        </span>
      </div>
      {refused !== null ? (
        <p class="fallback" data-fallback="">
          The chat app did not open the link. Copy it: <code class="sel">{refused}</code>
        </p>
      ) : null}
      {p.gone ? <p class="note">No longer open: merged or closed.</p> : null}
    </article>
  );
}

const Card = memo(ChangeCard);

/** A tile's figure; with `n` and `fmt`, a change counts from the old number to the new one. */
function Tile(p: { id: string; label: string; value: string; detail: ComponentChildren; tone?: string; n?: number | null; fmt?: (n: number) => string }) {
  const value = useRef<HTMLDivElement | null>(null);
  const prev = useRef<number | null>(null);
  const n = p.fmt === undefined ? null : (p.n ?? null);
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = n;
    const el = value.current;
    if (el === null || was === n) return;
    if (was !== null && n !== null && p.fmt !== undefined) countUp(el, was, n, p.fmt);
    else stopCount(el); // the figure became (or stopped being) unknown: show the rendered text as it is
  });
  // Only on unmount (layout-effect cleanups run before every re-run): a count must not outlive its tile.
  useEffect(() => {
    const el = value.current;
    return () => {
      if (el !== null) stopCount(el);
    };
  }, []);
  return (
    <div class="tile" data-tile={p.id}>
      <div class="tile-l">{p.label}</div>
      <div ref={value} class="tile-v num" data-value="">
        {p.value}
      </div>
      <div class={`tile-d tone-${p.tone ?? 'mut'}`}>{p.detail}</div>
    </div>
  );
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => `$${x.toFixed(2)}`;
const whole = (x: number) => String(Math.round(x));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Figures(p: { h: Health }) {
  const { h } = p;
  const enough = h.enoughHistory;
  const delta = h.merged - h.mergedPrior;
  return (
    <>
      <div class="tiles">
        <Tile id="merged" label="Merged" value={String(h.merged)} n={h.merged} fmt={whole} detail={delta === 0 ? 'same as prior' : `${delta > 0 ? '+' : '−'}${Math.abs(delta)} vs prior`} tone={delta > 0 ? 'ok' : 'mut'} />
        <Tile id="lead" label="Ticket → merge" value={enough && h.medianTicketToMergeMs !== null ? ageText(h.medianTicketToMergeMs) : '—'} n={enough ? h.medianTicketToMergeMs : null} fmt={ageText} detail="median" />
        <Tile id="waiting" label="Waiting vs agent work" value={enough && h.waitingShare !== null ? pct(h.waitingShare) : '—'} n={enough ? h.waitingShare : null} fmt={pct} detail="share waiting on people" tone={enough && h.waitingShare !== null ? 'wait' : 'mut'} />
        <Tile id="cost" label="Cost" value={usd(h.costTotal)} n={h.costTotal} fmt={usd} detail={h.costPerChange === null ? 'none reported' : `${usd(h.costPerChange)} / change`} />
      </div>
      {!enough ? (
        <p class="note">Lead time and split: not enough history yet (3 merged changes in 14 days needed).</p>
      ) : h.waitingShare === null ? (
        <p class="note">No stage times yet to split agent work from waiting.</p>
      ) : (
        <div class="split" data-split="">
          <SplitRow part="agent" label="agent work" share={1 - h.waitingShare} />
          <SplitRow part="people" label="waiting on people" share={h.waitingShare} />
          {h.splitLeftOut > 0 ? <p class="note">{plural(h.splitLeftOut, 'change', 'changes')} left out: stage times unknown.</p> : null}
        </div>
      )}
      {h.costMissing > 0 ? <p class="note">{plural(h.costMissing, 'change', 'changes')} did not report a cost.</p> : null}
    </>
  );
}

function SplitRow(p: { part: 'agent' | 'people'; label: string; share: number }) {
  return (
    <div class="split-row" data-part={p.part}>
      <span class="split-l">{p.label}</span>
      <span class="split-track">
        <span class="split-fill" style={{ transform: `scaleX(${Math.max(0, Math.min(1, p.share))})` }} />
      </span>
      <span class="split-v num">{pct(p.share)}</span>
    </div>
  );
}

function AttentionItem(p: { v: ChangeView; onSelect: (pr: number) => void }) {
  const { v } = p;
  const failed = v.status === 'failed';
  const from = failed ? since(v.updatedAt) : since(v.waitingSince);
  return (
    <li data-pr={String(v.pr)} data-tone={v.status} onClick={() => p.onSelect(v.pr)}>
      <button type="button" class="att">
        <span class="dot" aria-hidden="true" />
        <span class="id num">#{v.pr}</span>
        <span class="title" title={v.title}>
          {v.title}
        </span>
        <span class="what">{failed ? `${SEGMENTS[Math.min(SEGMENT_OF[v.stage] ?? 0, 4)]} failed` : (WAITING_ON[v.stage] ?? 'waiting')}</span>
        <span class="att-age">{from === null ? '' : <Age from={from} />}</span>
      </button>
    </li>
  );
}

export interface OverviewProps {
  health: Health;
  openCount: number;
  attention: ChangeView[];
  focus: ChangeView | null;
  focusGone: boolean;
  onSelect: (pr: number) => void;
  onBack: () => void;
}

/** Figures for 14 days, where the time goes, then what needs attention; a picked change opens in place. */
export function Overview(p: OverviewProps) {
  if (p.focus !== null) {
    return (
      <section class="screen">
        <button type="button" class="back" data-back="" onClick={p.onBack}>
          ← Overview
        </button>
        <Card v={p.focus} gone={p.focusGone} />
      </section>
    );
  }
  if (p.openCount === 0 && p.health.merged === 0) return <Empty title="No factory changes yet" body="Cards appear here when the factory opens its first pull request." />;
  return (
    <section class="screen">
      <Figures h={p.health} />
      <div class="attention">
        <h2 class="sub">
          Needs attention <span class="num tone-mut">{p.attention.length}</span>
        </h2>
        {/* The list stays mounted when empty, so the last item can still fade out. */}
        <FlipList tag="ul" attrs={{ 'data-attention': '' }} keys={p.attention.map((v) => String(v.pr))}>
          {p.attention.map((v) => (
            <AttentionItem key={v.pr} v={v} onSelect={p.onSelect} />
          ))}
        </FlipList>
        {p.attention.length === 0 ? <p class="note">Nothing is waiting on a person or failed.</p> : null}
      </div>
    </section>
  );
}

/** Every change waiting on a person, yours first. */
export function WaitingList(p: { items: { v: ChangeView; mine: boolean }[] }) {
  return (
    <>
      <FlipList tag="section" attrs={{ class: 'screen stack' }} keys={p.items.map(({ v }) => String(v.pr))}>
        {p.items.map(({ v, mine }) => (
          <Card key={v.pr} v={v} mine={mine} />
        ))}
      </FlipList>
      {p.items.length === 0 ? <Empty title="Nothing is waiting on a person" body="Changes that need an approval or a review show up here." /> : null}
    </>
  );
}

/** One change on its own. */
export function ChangeScreen(p: { v: ChangeView; gone: boolean }) {
  return (
    <section class="screen">
      <Card v={p.v} gone={p.gone} />
    </section>
  );
}

function Empty(p: { title: string; body: string }) {
  return (
    <div class="empty" data-empty="">
      <p class="empty-t">{p.title}</p>
      <p class="note">{p.body}</p>
    </div>
  );
}

export function Header(p: { title: string; meta?: string; count?: string }) {
  return (
    <header class="hd">
      <b class="hd-t" title={p.title}>
        {p.title}
      </b>
      {p.meta ? <span class="tone-mut">{p.meta}</span> : null}
      {p.count ? <span class="hd-r num tone-mut">{p.count}</span> : null}
    </header>
  );
}

/** `updated <age>`, `· paused` while the server backs off, and the one-line error under everything. */
export function Footer(p: { updatedAt: number | null; paused: boolean; error: string | null }) {
  return (
    <footer class="ft">
      {p.updatedAt !== null ? (
        <p class="ft-l tone-mut">
          updated <Age from={p.updatedAt} fresh="now" />
          {p.paused ? <span class="tone-wait"> · paused</span> : null}
        </p>
      ) : null}
      {p.error !== null ? (
        <p class="err" data-error="" role="status" title={p.error}>
          {p.error}
        </p>
      ) : null}
    </footer>
  );
}
