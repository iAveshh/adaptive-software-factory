import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cell, costText, dollars, sumSpends, type Spend } from '../../evidence/spend.js';
import type { ChangeView, ReviewText } from '../change.js';
import type { Health, MergedChange } from '../health.js';
import { ageText, changesText, extraRunsText } from '../text.js';
import type { Row } from '../timeline.js';
import { countUp, stopCount } from './motion.js';
import { filterChanges, NO_FILTERS, revealing, spendItems, stateOf, type Filters, type Sort, type StateFilter } from './controls.js';
import { ChangeDetail, DecisionStrip, Empty, FlipList } from './screens.js';
import { AgentBars, LeftOut, Money, moneyOf, SpendTab, type SpendView } from './spend.js';
import { aiApproved, currentRow, rowStatus, SevBadges, StageBar, StatusIcon, stagesOf, timerText, type Tone } from './timeline.js';

export { barFill, rowStatus } from './timeline.js';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const usd = (x: number) => `$${x.toFixed(2)}`;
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
  /** Makes the tile a button. */
  onOpen?(): void;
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
  return p.onOpen ? (
    <button type="button" class="kpi" data-tile={p.id} title="Open the Spend tab" onClick={p.onOpen}>
      {body}
    </button>
  ) : (
    <div class="kpi" data-tile={p.id}>
      {body}
    </div>
  );
}

const rounds = (x: number) => x.toFixed(1);

function Kpis(p: { h: Health; aiReview: boolean; onSpend(): void }) {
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
      <Kpi id="spend" label="spend at API prices" value={spent(h.costTotal)} n={h.costTotal} fmt={spent} enough={e} points={h.trends.spend} plain onOpen={p.onSpend}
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
    <div class="sec" data-section="waits">
      <h2 class="sub">
        Waits and extra runs {h.approvalWaits.length > 0 ? <span class="hint">median wait at each approval</span> : null}
      </h2>
      {h.approvalWaits.length === 0 ? null : (
        <div class="merged" data-approvals="">
          {h.approvalWaits.map((w) => (
            <span key={w.kind} class="w num" data-kind={w.kind}>
              {w.kind} <b>{ageText(w.medianMs)}</b> · {changesText(w.changes)}
            </span>
          ))}
        </div>
      )}
      <p class="note" data-extra-runs="">
        Extra agent runs: {extraRunsText(h.extraRuns)}.
      </p>
    </div>
  );
}

/** A chip's mark for its state, so the state does not rest on colour. */
const MARKS: Record<Tone, string> = { y: '●', o: '◆', b: '○', p: '↻', r: '✕', g: '✓', m: '·' };
const LEGEND: readonly (readonly [Tone, string])[] = [['y', 'waiting on a person'], ['b', 'agent working'], ['r', 'failed']];
const LEGEND_AI: readonly (readonly [Tone, string])[] = [
  ['y', 'waiting on a person'], ['o', 'waiting on a decision'], ['b', 'agent working'], ['p', 'AI review'], ['r', 'failed'],
];

/** One column per stage with each open change as a chip where it sits now; a head filters the list, a chip opens. */
function Lane(p: { list: readonly ChangeView[]; stage: Row | null; onStage(stage: Row): void; onPick(v: ChangeView): void }) {
  const rows = stagesOf(p.list);
  return (
    <div class="sec" data-section="lane">
      <h2 class="sub">Where everything is right now</h2>
      <div class="lane" data-lane="" data-n={rows.length === 6 ? '6' : undefined}>
        {rows.map((r) => {
          const here = p.list.filter((v) => currentRow(v) === r);
          return (
            <div key={r} class="lane-col" data-col={r}>
              <button type="button" class="lane-h" data-stage={r} aria-pressed={p.stage === r} onClick={() => p.onStage(r)}>
                <span>{r}</span>
                <b class="num">{here.length > 0 ? here.length : ''}</b>
              </button>
              <div class="toks">
                {here.map((v) => {
                  const st = rowStatus(v);
                  return (
                    <button key={v.pr} type="button" class="tok num" data-tok={String(v.pr)} data-tone={st.tone} title={`#${v.pr} ${v.title} · ${st.text}`}
                      aria-label={`#${v.pr} ${v.title}, ${st.text}`} onClick={() => p.onPick(v)}>
                      <i aria-hidden="true">{MARKS[st.tone]}</i>
                      #{v.pr}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <p class="note legend" data-lane-legend="">
        {(rows.length === 6 ? LEGEND_AI : LEGEND).map(([tone, words], i) => (
          <Fragment key={tone}>
            {i === 0 ? null : ' · '}
            <span data-tone={tone}>
              <i aria-hidden="true">{MARKS[tone]}</i> {words}
            </span>
          </Fragment>
        ))}
      </p>
    </div>
  );
}

/** What the open changes have used so far: a lower bound (`+`) when one of them gave no full figure. */
function usedSoFar(list: readonly ChangeView[]): string {
  const total = sumSpends(list.map((v) => v.spend ?? null))?.total.costUsd;
  return total && !total.none ? `${cell(total, dollars)} so far` : 'spend not reported';
}

/** The merged changes' spend by agent over the figures' 14 days, with the way to the Spend tab. */
function Agents(p: { spend: Spend | null | undefined; onSpend(): void }) {
  return (
    <div class="sec" data-section="agents" data-agents-14="">
      <h2 class="sub">
        Spend by agent <span class="hint">merged in the last 14 days</span>
        <button type="button" class="link sub-r" data-action="spend" onClick={p.onSpend}>
          By pull request →
        </button>
      </h2>
      {p.spend && p.spend.rows.length > 0 ? (
        <>
          <AgentBars spend={p.spend} />
          <p class="note">{costText(p.spend)}</p>
        </>
      ) : (
        <p class="note">No figures by agent.</p>
      )}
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

/** The listed changes with their owner, status and timer, review badges, stage bar and spend; a row opens to its detail. */
export function Rows(p: RowsProps) {
  const now = p.now;
  return (
    <FlipList tag="ul" attrs={{ class: 'rows', 'data-rows': '' }} keys={p.list.map((v) => String(v.pr))}>
      {p.list.map((v) => {
        const st = rowStatus(v);
        const timer = timerText(v, now);
        return (
          <li key={v.pr} data-pr={String(v.pr)} data-tone={st.tone}>
            <button type="button" class="row" aria-expanded={p.open === v.pr} onClick={() => p.onToggle(v.pr)}>
              <StatusIcon tone={st.tone} />
              <span class="who">
                <span class="title" title={v.title}>
                  <span class="id num">#{v.pr}</span>
                  {v.title}
                </span>
                <span class="meta">
                  {v.owner === null ? null : <span class="own">@{v.owner}</span>}
                  {v.owner === null ? null : ' · '}
                  <span class="st num" data-status="" data-tone={st.tone} data-green={aiApproved(v) ? '' : undefined}>
                    {timer === '' ? st.text : `${st.text} · ${timer}`}
                  </span>
                  <SevBadges v={v} />
                </span>
              </span>
              <StageBar v={v} medianMs={p.medianMs} now={now} />
              <Money {...moneyOf(v.spend, v.costUsd)} />
              <span class="mk" aria-hidden="true">{p.open === v.pr ? '−' : '+'}</span>
            </button>
            {p.open === v.pr ? (
              <ChangeDetail v={v} line={p.lines.get(v.pr)} text={p.reviewText.get(v.pr)} medianMs={p.medianMs} now={now} />
            ) : null}
          </li>
        );
      })}
    </FlipList>
  );
}

/** Changes merged in the last 7 days, each with its ticket-to-merge time and, once the merged changes are there, its dollars. */
function Recent(p: { recent: Health['recent']; merged: readonly MergedChange[] | null }) {
  return (
    <div class="sec" data-section="recent" data-recent="">
      <h2 class="sub">
        Recently merged <span class="hint">last 7 days · ticket to merge</span>
      </h2>
      {p.recent.length === 0 ? (
        <p class="note">Nothing merged in the last 7 days.</p>
      ) : (
        <ul class="done">
          {p.recent.map((r) => {
            const m = p.merged?.find((x) => x.pr === r.pr);
            return (
              <li key={r.pr} data-pr={String(r.pr)}>
                <span class="id num">#{r.pr}</span>
                <span class="title" title={r.title}>
                  {r.title}
                </span>
                <span class="num tone-mut">{ageText(r.leadMs)}</span>
                <span class="num done-usd" {...(m ? { 'data-money': '' } : {})}>
                  {m ? moneyOf(m.spend, m.costUsd).usd : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const TABS = [['overview', 'Overview'], ['spend', 'Spend']] as const;
type Tab = (typeof TABS)[number][0];
const SORTS: readonly (readonly [Sort, string])[] = [['people', 'Needs people first'], ['spend', 'Highest spend'], ['longest', 'Longest in this state'], ['newest', 'Newest']];
/** The header counts of the original board; the last value marks those only the AI reviewer has. */
const COUNTS: readonly (readonly [StateFilter, string, boolean])[] = [
  ['waiting', 'waiting on people', false], ['decision', 'waiting on a decision', true], ['working', 'agents working', false],
  ['review', 'in AI review', true], ['failed', 'failed', false],
];

/** The search box and the person and sort pickers of the list. */
function Controls(p: { filters: Filters; owners: readonly string[]; onChange(change: Partial<Filters>): void }) {
  const f = p.filters;
  const value = (e: Event): string => (e.currentTarget as HTMLInputElement | HTMLSelectElement).value;
  return (
    <div class="ctl">
      <input type="search" data-control="search" aria-label="Search" placeholder="Search title or number" value={f.text} onInput={(e) => p.onChange({ text: value(e) })} />
      <select data-control="owner" aria-label="Person" value={f.owner ?? ''} onChange={(e) => p.onChange({ owner: value(e) || null })}>
        <option value="">Everyone</option>
        {p.owners.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
      <select data-control="sort" aria-label="Sort" value={f.sort} onChange={(e) => p.onChange({ sort: value(e) as Sort })}>
        {SORTS.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

export interface BoardProps {
  repo: string | null;
  /** Null until the figures arrive (the board was opened from the chips). */
  health: Health | null;
  /** The changes merged in the last 28 days; null until a poll brings them. */
  merged: readonly MergedChange[] | null;
  /** Every open change. */
  list: readonly ChangeView[];
  open: number | null;
  lines: ReadonlyMap<number, string>;
  reviewText: ReadonlyMap<number, ReviewText>;
  /** The card's clock, ticking every second. */
  now: number;
  theme: 'light' | 'dark';
  onTheme(): void;
  onToggle(pr: number): void;
  /** Ask for the merged changes now, not at the next poll. */
  onNeedMerged(): void;
}

/**
 * The repository and theme switch, then two tabs. The overview holds, in order: counts that filter the list, the
 * decisions that wait, the 14-day figures, the stage lane, the open changes, spend by agent, the waits and what was
 * merged. The Spend tab adds spend up over open and merged changes. What is picked here is local, so a poll keeps it.
 */
export function Board(p: BoardProps) {
  const [tab, setTab] = useState<Tab>('overview');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [spendView, setSpendView] = useState<SpendView>({ scope: 'all', days: 14, agent: null, open: null });
  const h = p.health;
  const nav = useRef<HTMLElement | null>(null);
  /** The row a lane chip asked for, until it is on screen. */
  const wanted = useRef<number | null>(null);
  const lists = useRef<HTMLDivElement | null>(null);

  const owners = [...new Set(p.list.flatMap((v) => (v.owner === null ? [] : [v.owner])))].sort();
  const stages = stagesOf(p.list);
  const ai = p.list.some((v) => v.aiReview === true);
  // A picked person, stage or count that the open changes no longer have is dropped, so the list is not silently empty.
  const state = !ai && (filters.state === 'review' || filters.state === 'decision') ? null : filters.state;
  const owner = filters.owner !== null && owners.includes(filters.owner) ? filters.owner : null;
  const stage = filters.stage !== null && stages.includes(filters.stage) ? filters.stage : null;
  const picked: Filters = { ...filters, state, owner, stage };
  useLayoutEffect(() => {
    if (state !== filters.state || owner !== filters.owner || stage !== filters.stage) setFilters(picked);
  }, [state, owner, stage]);
  useLayoutEffect(() => {
    const row = wanted.current === null ? null : lists.current?.querySelector<HTMLElement>(`li[data-pr="${wanted.current}"]:not([data-ghost])`);
    if (!row) return;
    wanted.current = null;
    row.scrollIntoView?.({ block: 'nearest' });
    row.querySelector<HTMLElement>('.row')?.focus({ preventScroll: true });
  });

  const head = (
    <header class="hd" data-board-head="">
      <b class="hd-t" title={p.repo ?? 'Zforge'}>
        {p.repo ?? 'Zforge'}
      </b>
      <span class="tone-mut">last 14 days</span>
      <button type="button" class="link hd-r" data-action="theme" onClick={p.onTheme}>
        {p.theme === 'dark' ? 'Light' : 'Dark'}
      </button>
    </header>
  );
  if (h !== null && p.list.length === 0 && h.merged === 0 && !p.merged?.length) {
    return (
      <>
        {head}
        <Empty title="No zforge changes yet" body="The board fills in when zforge opens its first pull request." />
        <LeftOut n={h.closedLeftOut} />
      </>
    );
  }

  const openTab = (t: Tab) => {
    setTab(t);
    if (t === 'spend' && p.merged === null) p.onNeedMerged();
  };
  /** From the overview's 14-day figures: the Spend tab opens on the same merged changes, so its total is the one clicked. */
  const toSpend = () => {
    setSpendView({ scope: 'merged', days: 14, agent: null, open: null });
    openTab('spend');
    // What was clicked goes away with the overview: the focus goes to the tab that opened.
    nav.current?.querySelector<HTMLElement>('[data-tab="spend"]')?.focus({ preventScroll: true });
    nav.current?.scrollIntoView?.({ block: 'nearest' });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex(([t]) => t === tab) + step + TABS.length) % TABS.length]![0];
    openTab(next);
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };

  const states = p.list.map(stateOf);
  const all = filterChanges(p.list, NO_FILTERS);
  const shown = filterChanges(p.list, picked);
  const pick = (v: ChangeView) => {
    wanted.current = v.pr;
    // A new object even with nothing to clear, so the effect runs when the row is already open.
    setFilters(revealing(v, picked));
    if (p.open !== v.pr) p.onToggle(v.pr);
  };
  return (
    <>
      {head}
      <nav ref={nav} class="tabs" role="tablist" onKeyDown={onKey}>
        {TABS.map(([t, label]) => (
          <button key={t} type="button" role="tab" data-tab={t} aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} onClick={() => openTab(t)}>
            {label}
          </button>
        ))}
      </nav>
      <section class="screen board" role="tabpanel" key={tab}>
        {tab === 'overview' ? (
          <>
            <div class="sec counts" data-section="counts">
              {COUNTS.filter(([, , aiOnly]) => ai || !aiOnly).map(([of, label]) => {
                const n = states.filter((s) => s === of).length;
                return (
                  <button key={of} type="button" data-count={of} data-zero={n === 0 ? '' : undefined} aria-pressed={state === of}
                    onClick={() => setFilters({ ...picked, state: state === of ? null : of })}>
                    <b class="num">{n}</b>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
            <DecisionStrip list={all} reviewText={p.reviewText} now={p.now} />
            <div class="sec" data-section="figures">
              <h2 class="sub">
                The last 14 days <span class="hint">against the 14 days before</span>
              </h2>
              {h === null ? <p class="note">Loading the 14-day figures…</p> : <Kpis h={h} aiReview={ai} onSpend={toSpend} />}
              {h === null ? null : <LeftOut n={h.closedLeftOut} />}
            </div>
            <Lane list={all} stage={stage} onStage={(r) => setFilters({ ...picked, stage: stage === r ? null : r })} onPick={pick} />
            <div ref={lists} class="sec" data-section="flight">
              <h2 class="sub">
                In flight <span class="num tone-mut">{p.list.length}</span>
                {p.list.length > 0 ? (
                  <span class="num sub-r hint" data-flight-total="">
                    {usedSoFar(p.list)}
                  </span>
                ) : null}
              </h2>
              <Controls filters={picked} owners={owners} onChange={(c) => setFilters({ ...picked, ...c })} />
              {/* The list stays mounted when empty, so the last row can still fade out. */}
              <Rows list={shown} open={p.open} lines={p.lines} reviewText={p.reviewText} medianMs={h?.medianStageMs ?? null} now={p.now} onToggle={p.onToggle} />
              {p.list.length === 0 ? <p class="note">Nothing is in flight.</p> : null}
              {p.list.length > 0 && shown.length === 0 ? (
                <p class="note">
                  Nothing matches.{' '}
                  <button type="button" class="link" data-action="clear"
                    onClick={() => {
                      // This button goes away with the filters.
                      lists.current?.querySelector<HTMLElement>('[data-control="search"]')?.focus();
                      setFilters({ ...NO_FILTERS, sort: filters.sort });
                    }}>
                    Clear filters
                  </button>
                </p>
              ) : null}
            </div>
            {h === null ? null : <Agents spend={h.spend} onSpend={toSpend} />}
            {h === null ? null : <Waits h={h} />}
            {h === null ? null : <Recent recent={h.recent} merged={p.merged} />}
            <p class="sec note" data-section="dollars">
              Dollars are Claude Code's estimate at API prices. On a Claude licence they are not a bill.
            </p>
          </>
        ) : (
          <SpendTab
            items={spendItems(p.list, p.merged ?? [], { scope: spendView.scope, days: spendView.days, now: p.now })}
            loading={p.merged === null && spendView.scope !== 'open'}
            leftOut={h?.closedLeftOut ?? 0}
            view={spendView}
            now={p.now}
            onView={(c) => setSpendView((v) => ({ ...v, ...c }))}
          />
        )}
      </section>
    </>
  );
}
