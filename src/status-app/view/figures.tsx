/** The figures of the last 14 days, each with its drill-down: the merged changes behind it. */
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { dollars } from '../../evidence/spend.js';
import type { Health, MergedChange } from '../health.js';
import { ageText } from '../text.js';
import { drillDown, type Tile } from './controls.js';
import { extraRunsSeen, MergedDetail, waitsText } from './merged.js';
import { countUp, stopCount } from './motion.js';
import { moneyOf } from './spend.js';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const whole = (x: number) => String(Math.round(x));
const sign = (x: number) => (x > 0 ? '+' : '−');

type Delta = { text: string; better: boolean | null } | null;

/** The change against the prior window; `lowerIsBetter` for lead time and waiting. */
function delta(now: number | null, before: number | null, fmt: (abs: number) => string, lowerIsBetter: boolean): Delta {
  if (now === null || before === null) return null;
  const d = now - before;
  const shown = fmt(Math.abs(d));
  if (shown === fmt(0)) return { text: 'same', better: null };
  return { text: `${sign(d)}${shown}`, better: lowerIsBetter ? d < 0 : d > 0 };
}
const pts = (abs: number) => `${Math.round(abs * 100)} pts`;

/** A 14-point trend: line, area at 12% and an end dot; `null` points break the line. */
export function Spark(p: { points: readonly (number | null)[]; tone: 'ok' | 'run' }) {
  const known = p.points.filter((x): x is number => x !== null);
  const W = 100;
  const H = 26;
  if (known.length === 0) return <svg class="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" />;
  const min = Math.min(...known);
  const span = Math.max(...known) - min || 1;
  const n = p.points.length;
  const at = (v: number, i: number): [number, number] => [n === 1 ? W : (i * W) / (n - 1), H - 3 - ((v - min) / span) * (H - 6)];
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  p.points.forEach((v, i) => {
    if (v === null) {
      if (run.length > 0) runs.push(run);
      run = [];
    } else run.push(at(v, i));
  });
  if (run.length > 0) runs.push(run);
  const d = (r: [number, number][]) => r.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const end = runs.at(-1)?.at(-1);
  return (
    <svg class="spark" data-tone={p.tone} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {runs.map((r, i) => (
        <g key={i}>
          <path class="spark-a" d={`${d(r)} L${r.at(-1)![0].toFixed(1)} ${H} L${r[0]![0].toFixed(1)} ${H}Z`} />
          <path class="spark-l" data-line="" d={d(r)} vector-effect="non-scaling-stroke" />
        </g>
      ))}
      {end !== undefined ? <circle class="spark-d" cx={end[0].toFixed(1)} cy={end[1].toFixed(1)} r="2.4" /> : null}
    </svg>
  );
}

/** One figure: label, value (counting from the old number to the new), change against the prior window, trend. */
export function Kpi(p: {
  id: string;
  label: string;
  value: string;
  n: number | null;
  fmt: (n: number) => string;
  delta: Delta;
  /** Spend's change is a rate, not a judgement: it gets no colour. */
  plain?: boolean;
  points: readonly (number | null)[];
  enough: boolean;
  /** Said in the tooltip: what does not fit on the tile. */
  note?: string;
  /** Its drill-down is open. */
  open: boolean;
  onOpen(): void;
}) {
  const value = useRef<HTMLDivElement | null>(null);
  const prev = useRef<number | null>(null);
  useLayoutEffect(() => {
    const was = prev.current;
    prev.current = p.n;
    const el = value.current;
    if (el === null || was === p.n) return;
    if (was !== null && p.n !== null) countUp(el, was, p.n, p.fmt);
    else stopCount(el); // the figure became (or stopped being) unknown: show the rendered text as it is
  });
  // Only on unmount (layout-effect cleanups run before every re-run): a count must not outlive its tile.
  useEffect(() => {
    const el = value.current;
    return () => {
      if (el !== null) stopCount(el);
    };
  }, []);
  const tone = p.plain || p.delta?.better !== true ? 'mut' : 'ok';
  const body = (
    <>
      <span class="kpi-n">{p.label}</span>
      <span class="kpi-v">
        <span ref={value} class="num" data-value="">
          {p.value}
        </span>
        {p.delta !== null ? (
          <span class={p.plain ? 'kpi-d num' : `kpi-d num tone-${tone}`} data-delta="">
            {p.delta.text}
          </span>
        ) : null}
      </span>
      {p.enough ? <Spark points={p.points} tone={tone === 'ok' ? 'ok' : 'run'} /> : <span class="kpi-none">not enough history yet</span>}
    </>
  );
  return (
    <button type="button" class="kpi" data-tile={p.id} aria-expanded={p.open} title={p.note} onClick={p.onOpen}>
      {body}
    </button>
  );
}

const rounds = (x: number) => x.toFixed(1);

function Tiles(p: { h: Health; aiReview: boolean; open: Tile | null; onOpen(tile: Tile): void }) {
  const { h } = p;
  const e = h.enoughHistory;
  const known = (x: number | null) => (e ? x : null);
  const lead = known(h.medianTicketToMergeMs);
  const waiting = known(h.waitingShare);
  const clean = known(h.cleanShare);
  const mergedDelta = h.merged - h.mergedPrior;
  // A merged change without a full figure: the spend figures are lower bounds.
  const plus = h.costPartial > 0 ? '+' : '';
  const spent = (x: number) => `${dollars(x)}${plus}`;
  // No merged change with a figure: unknown, which is not $0.00.
  const none = h.merged > 0 && h.costMissing === h.merged;
  const tile = (id: Tile) => ({ id, open: p.open === id, onOpen: () => p.onOpen(id) });
  return (
    <div class={p.aiReview ? 'kpis six' : 'kpis'}>
      <Kpi {...tile('merged')} label="Merged · 14d" value={String(h.merged)} n={h.merged} fmt={whole} enough={e} points={h.trends.merged}
        delta={{ text: mergedDelta === 0 ? 'same' : `${sign(mergedDelta)}${Math.abs(mergedDelta)}`, better: mergedDelta === 0 ? null : mergedDelta > 0 }} />
      <Kpi {...tile('lead')} label="Ticket → merge" value={lead === null ? '—' : ageText(lead)} n={lead} fmt={ageText} enough={e} points={h.trends.leadMs}
        delta={e ? delta(lead, h.prior.leadMs, ageText, true) : null} />
      <Kpi {...tile('waiting')} label="Waiting on people" value={waiting === null ? '—' : pct(waiting)} n={waiting} fmt={pct} enough={e} points={h.trends.waitingShare}
        delta={e ? delta(waiting, h.prior.waitingShare, pts, true) : null} />
      <Kpi {...tile('clean')} label="No failed run" value={clean === null ? '—' : pct(clean)} n={clean} fmt={pct} enough={e} points={h.trends.cleanShare}
        delta={e ? delta(clean, h.prior.cleanShare, pts, false) : null} />
      <Kpi {...tile('spend')} label="Spend · 14d" value={none ? '—' : spent(h.costTotal)} n={none ? null : h.costTotal} fmt={spent} enough={e} points={h.trends.spend} plain note={plus === '' ? undefined : `${h.costPartial} merged without a full figure`}
        delta={{ text: none ? 'not reported' : h.costPerChange === null ? 'none reported' : `${h.costMissing === 0 ? spent(h.costPerChange) : `~${dollars(h.costPerChange)}`} each`, better: null }} />
      {p.aiReview ? (
        <Kpi {...tile('rounds')} label="Review rounds" value={h.avgReviewRounds == null ? '—' : rounds(h.avgReviewRounds)} n={h.avgReviewRounds ?? null} fmt={rounds}
          enough={e} points={h.trends.reviewRounds ?? []} delta={null} />
      ) : null}
    </div>
  );
}

const ORDER: Record<Tile, string> = {
  merged: 'newest first', lead: 'slowest first', waiting: 'longest wait first', clean: 'with a failed run, most extra runs first',
  spend: 'highest spend first', rounds: 'most review rounds first',
};
const NAMES: Record<Tile, string> = {
  merged: 'Merged', lead: 'Ticket → merge', waiting: 'Waiting on people', clean: 'Failed runs', spend: 'Spend', rounds: 'Review rounds',
};

/** What a drill-down line says about its change: the part of it the figure counts. */
function valueOf(tile: Tile, m: MergedChange, now: number): string {
  switch (tile) {
    case 'merged':
      return `${ageText(now - Date.parse(m.mergedAt))} ago`;
    case 'lead':
      return Number.isFinite(m.leadMs) ? ageText(m.leadMs) : 'unknown';
    case 'waiting':
      return waitsText(m);
    case 'clean':
      return extraRunsSeen(m.extraRuns);
    case 'spend':
      return moneyOf(m.spend, m.costUsd).usd;
    case 'rounds':
      return `${m.reviewRounds} round${m.reviewRounds === 1 ? '' : 's'}`;
  }
}

function Drill(p: { tile: Tile; h: Health; merged: readonly MergedChange[] | null; open: number | null; now: number; onOpen(pr: number): void }) {
  const list = p.merged === null ? [] : drillDown(p.tile, p.merged, p.now);
  const partial = p.tile === 'spend' && p.h.costPartial > 0 ? ` · ${p.h.costPartial} without a full figure` : '';
  return (
    <div class="drill" data-drill={p.tile}>
      <p class="drill-h">
        {NAMES[p.tile]} <span class="tone-mut">· merged in the last 14 days, {ORDER[p.tile]}{partial}</span>
      </p>
      {p.merged === null ? <p class="note">Loading merged changes…</p> : list.length === 0 ? <p class="note">No merged change here.</p> : null}
      <ul class="lines">
        {list.map((m) => (
          <li key={m.pr}>
            <button type="button" class="line" data-drill-line="" data-pr={String(m.pr)} aria-expanded={p.open === m.pr} onClick={() => p.onOpen(m.pr)}>
              <span class="num tone-mut">#{m.pr}</span>
              <span class="title" title={m.title}>{m.title}</span>
              <span class="num line-v">{valueOf(p.tile, m, p.now)}</span>
            </button>
            {p.open === m.pr ? <MergedDetail m={m} /> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface FiguresProps {
  h: Health;
  aiReview: boolean;
  merged: readonly MergedChange[] | null;
  /** The tile whose drill-down is open, and the change opened in it. */
  tile: Tile | null;
  change: number | null;
  now: number;
  onTile(tile: Tile): void;
  onChange(pr: number): void;
}

/** The tiles, and under them the open one's merged changes. */
export function Figures(p: FiguresProps) {
  // The AI review tile goes with the reviewer, and its drill-down with it.
  const tile = p.tile === 'rounds' && !p.aiReview ? null : p.tile;
  return (
    <>
      <Tiles h={p.h} aiReview={p.aiReview} open={tile} onOpen={p.onTile} />
      {tile === null ? null : <Drill tile={tile} h={p.h} merged={p.merged} open={p.change} now={p.now} onOpen={p.onChange} />}
    </>
  );
}
