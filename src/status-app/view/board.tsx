import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { ChangeView, ReviewText } from '../change.js';
import type { Health } from '../health.js';
import { ageText, changesText, extraRunsText } from '../text.js';
import type { Row } from '../timeline.js';
import { countUp, stopCount } from './motion.js';
import { DecisionStrip, Empty, FlipList, ReviewPanel, SpendTable } from './screens.js';
import { aiApproved, currentRow, laneRows, Pill, rowStatus, SevBadges, StageBar, StatusIcon, Timeline, timerText, type Tone } from './timeline.js';

export { barFill, rowStatus } from './timeline.js';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => `$${x.toFixed(2)}`;
const whole = (x: number) => String(Math.round(x));
const sign = (x: number) => (x > 0 ? '+' : '−');

const since = (v: ChangeView): number => {
  const ms = v.current.since === null ? NaN : Date.parse(v.current.since);
  return Number.isNaN(ms) ? Infinity : ms;
};
const RANK: Record<Tone, number> = { o: 0, y: 0, r: 1, b: 2, p: 2, g: 3, m: 4 };

/** Waiting on people first, then failed, then working, then done; longest in that state first. */
function boardOrder(vs: readonly ChangeView[]): ChangeView[] {
  return [...vs].sort((a, b) => RANK[rowStatus(a).tone] - RANK[rowStatus(b).tone] || since(a) - since(b) || a.pr - b.pr);
}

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
  return (
    <div class="kpi" data-tile={p.id}>
      <div class="kpi-n">{p.label}</div>
      <div class="kpi-v">
        <span ref={value} class="num" data-value="">
          {p.value}
        </span>
        {p.delta !== null ? (
          <span class={p.plain ? 'kpi-d num' : `kpi-d num tone-${tone}`} data-delta="">
            {p.delta.text}
          </span>
        ) : null}
      </div>
      {p.enough ? <Spark points={p.points} tone={tone === 'ok' ? 'ok' : 'run'} /> : <p class="kpi-none">not enough history yet</p>}
    </div>
  );
}

const rounds = (x: number) => x.toFixed(1);

function Kpis(p: { h: Health; aiReview: boolean }) {
  const { h } = p;
  const e = h.enoughHistory;
  const known = (x: number | null) => (e ? x : null);
  const lead = known(h.medianTicketToMergeMs);
  const waiting = known(h.waitingShare);
  const clean = known(h.cleanShare);
  const mergedDelta = h.merged - h.mergedPrior;
  // A merged change without a full figure: the spend figures are lower bounds.
  const plus = h.costPartial > 0 ? '+' : '';
  const spent = (x: number) => `${usd(x)}${plus}`;
  const without = plus === '' ? '' : ` · ${h.costPartial} without a full figure`;
  return (
    <div class={p.aiReview ? 'kpis six' : 'kpis'}>
      <Kpi id="merged" label="merged" value={String(h.merged)} n={h.merged} fmt={whole} enough={e} points={h.trends.merged}
        delta={{ text: mergedDelta === 0 ? 'same' : `${sign(mergedDelta)}${Math.abs(mergedDelta)}`, better: mergedDelta === 0 ? null : mergedDelta > 0 }} />
      <Kpi id="lead" label="ticket → merge" value={lead === null ? '—' : ageText(lead)} n={lead} fmt={ageText} enough={e} points={h.trends.leadMs}
        delta={e ? delta(lead, h.prior.leadMs, ageText, true) : null} />
      <Kpi id="waiting" label="waiting on people" value={waiting === null ? '—' : pct(waiting)} n={waiting} fmt={pct} enough={e} points={h.trends.waitingShare}
        delta={e ? delta(waiting, h.prior.waitingShare, pts, true) : null} />
      <Kpi id="clean" label="merged without a failed run" value={clean === null ? '—' : pct(clean)} n={clean} fmt={pct} enough={e} points={h.trends.cleanShare}
        delta={e ? delta(clean, h.prior.cleanShare, pts, false) : null} />
      <Kpi id="spend" label="spend at API prices" value={spent(h.costTotal)} n={h.costTotal} fmt={spent} enough={e} points={h.trends.spend} plain
        delta={{ text: `${h.costPerChange === null ? 'none reported' : `${h.costMissing === 0 ? spent(h.costPerChange) : `about ${usd(h.costPerChange)}`}/change`}${without}`, better: null }} />
      {p.aiReview ? (
        <Kpi id="rounds" label="AI review · avg rounds" value={h.avgReviewRounds == null ? '—' : rounds(h.avgReviewRounds)} n={h.avgReviewRounds ?? null} fmt={rounds}
          enough={e} points={h.trends.reviewRounds ?? []} delta={null} />
      ) : null}
    </div>
  );
}

/** The median wait at each approval that has data, and the extra agent runs; nothing without enough history (the figures say so). */
function Waits(p: { h: Health }) {
  const { h } = p;
  if (!h.enoughHistory) return null;
  return (
    <div class="waits">
      {h.approvalWaits.length === 0 ? null : (
        <div data-approvals="">
          <h2 class="sub">Median wait at each approval</h2>
          <div class="merged">
            {h.approvalWaits.map((w) => (
              <span key={w.kind} class="w num" data-kind={w.kind}>
                {w.kind} <b>{ageText(w.medianMs)}</b> · {changesText(w.changes)}
              </span>
            ))}
          </div>
        </div>
      )}
      <p class="note" data-extra-runs="">
        Extra agent runs: {extraRunsText(h.extraRuns)}.
      </p>
    </div>
  );
}

/** One column per stage with each open change as a chip where it sits now. */
export function Lane(p: { list: readonly ChangeView[] }) {
  const rows = laneRows(p.list);
  const at = new Map<Row, ChangeView[]>(rows.map((r) => [r, []]));
  for (const v of p.list) {
    const row = currentRow(v);
    if (row !== null) at.get(row)?.push(v);
  }
  return (
    <div class="flow">
      <div class="flow-l tone-mut">
        <span>Where everything is right now</span>
        <span data-lane-legend="">
          {rows.length === 6
            ? 'blue = agent working · purple = AI review · amber = waiting on a person · orange = decision · red = failed'
            : 'blue = agent working · amber = waiting on a person · red = failed'}
        </span>
      </div>
      <div class="lane" data-lane="" data-n={rows.length === 6 ? '6' : undefined}>
        {rows.map((r) => {
          const here = at.get(r) ?? [];
          return (
            <div key={r} class="lane-col" data-col={r}>
              <div class="lane-h">
                <span>{r}</span>
                <span class="num">{here.length > 0 ? here.length : ''}</span>
              </div>
              <div class="toks">
                {here.map((v) => (
                  <span key={v.pr} class="tok num" data-tok={String(v.pr)} data-tone={rowStatus(v).tone} title={v.title}>
                    #{v.pr}
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface RowsProps {
  list: readonly ChangeView[];
  open: number | null;
  lines: ReadonlyMap<number, string>;
  reviewText: ReadonlyMap<number, ReviewText>;
  medianMs: Partial<Record<Row, number>> | null;
  /** The card's clock, ticking every second. */
  now: number;
  onToggle(pr: number): void;
}

/**
 * Every open change with its owner, stage bar, status and timer (and, with the AI reviewer on, its review badges);
 * a row opens its stage timeline and, with the reviewer on, its comments panel.
 */
export function Rows(p: RowsProps) {
  const now = p.now;
  return (
    <FlipList tag="ul" attrs={{ class: 'rows', 'data-rows': '' }} keys={p.list.map((v) => String(v.pr))}>
      {p.list.map((v) => {
        const st = rowStatus(v);
        const timer = timerText(v, now);
        return (
          <li key={v.pr} data-pr={String(v.pr)} data-tone={st.tone}>
            <button type="button" class="row" data-ai={v.aiReview === true ? '' : undefined} aria-expanded={p.open === v.pr} onClick={() => p.onToggle(v.pr)}>
              <StatusIcon tone={st.tone} />
              <span class="title" title={v.title}>
                <span class="id num">#{v.pr}</span>
                {v.title}
              </span>
              <span class="own">{v.owner === null ? '—' : `@${v.owner}`}</span>
              <StageBar v={v} medianMs={p.medianMs} now={now} />
              {v.aiReview === true ? (
                <span class="rv">
                  <SevBadges v={v} />
                </span>
              ) : null}
              <span class="st num" data-status="" data-tone={st.tone} data-green={aiApproved(v) ? '' : undefined}>
                {timer === '' ? st.text : `${st.text} · ${timer}`}
              </span>
            </button>
            {p.open === v.pr ? <Timeline v={v} line={p.lines.get(v.pr)} medianMs={p.medianMs} now={now} /> : null}
            {p.open === v.pr && v.aiReview === true ? <ReviewPanel v={v} text={p.reviewText.get(v.pr)} /> : null}
          </li>
        );
      })}
    </FlipList>
  );
}

/** Changes merged in the last 7 days, each with its ticket-to-merge time. */
export function Recent(p: { recent: Health['recent'] }) {
  return (
    <div class="recent" data-recent="">
      <h2 class="sub">Recently merged · last 7 days</h2>
      {p.recent.length === 0 ? (
        <p class="note">Nothing merged in the last 7 days.</p>
      ) : (
        <div class="merged">
          {p.recent.map((r) => (
            <span key={r.pr} class="m num" data-pr={String(r.pr)} title={r.title}>
              #{r.pr} · {ageText(r.leadMs)}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export interface BoardProps {
  repo: string | null;
  /** Null until the figures arrive (the board was opened from the chips). */
  health: Health | null;
  /** Every open change. */
  list: readonly ChangeView[];
  open: number | null;
  lines: ReadonlyMap<number, string>;
  reviewText: ReadonlyMap<number, ReviewText>;
  /** The card's clock, ticking every second. */
  now: number;
  onToggle(pr: number): void;
}

/** Header counts, five figures with trends (six with the AI reviewer on), the wait at each approval and extra runs, any decisions waiting, the stage lane, the in-flight rows, then recently merged. */
export function Board(p: BoardProps) {
  const rows = boardOrder(p.list);
  const tones = rows.map((v) => rowStatus(v).tone);
  const count = (t: Tone) => tones.filter((x) => x === t).length;
  const h = p.health;
  const ai = p.list.some((v) => v.aiReview === true);
  const head = (
    <header class="hd" data-board-head="">
      <b class="hd-t" title={p.repo ?? 'Zforge'}>
        {p.repo ?? 'Zforge'}
      </b>
      <Pill id="working" tone="b" n={count('b')} label="working" />
      <Pill id="waiting" tone="y" n={count('y')} label="waiting on people" />
      {ai ? <Pill id="review" tone="p" n={count('p')} label="in review" /> : null}
      {ai ? <Pill id="decision" tone="o" n={count('o')} label="waiting on a decision" /> : null}
      <Pill id="failed" tone="r" n={count('r')} label="failed" />
      <span class="hd-r num tone-mut">last 14 days</span>
    </header>
  );
  if (h !== null && rows.length === 0 && h.merged === 0) {
    return (
      <>
        {head}
        <Empty title="No zforge changes yet" body="The board fills in when zforge opens its first pull request." />
      </>
    );
  }
  return (
    <>
      {head}
      <section class="screen board">
        {h === null ? <p class="note">Loading the 14-day figures…</p> : <Kpis h={h} aiReview={ai} />}
        {h === null ? null : <Waits h={h} />}
        {h?.spend ? <SpendTable title="By agent · merged in the last 14 days, at API prices" spend={h.spend} /> : null}
        <DecisionStrip list={rows} reviewText={p.reviewText} />
        <Lane list={rows} />
        <div class="inflight">
          <h2 class="sub">
            In flight <span class="num tone-mut">{rows.length}</span>
          </h2>
          {/* The list stays mounted when empty, so the last row can still fade out. */}
          <Rows list={rows} open={p.open} lines={p.lines} reviewText={p.reviewText} medianMs={h?.medianStageMs ?? null} now={p.now} onToggle={p.onToggle} />
          {rows.length === 0 ? <p class="note">Nothing is in flight.</p> : null}
        </div>
        {h === null ? null : <Recent recent={h.recent} />}
      </section>
    </>
  );
}
