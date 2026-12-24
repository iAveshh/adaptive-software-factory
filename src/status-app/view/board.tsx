import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cell, dollars, sumSpends } from '../../evidence/spend.js';
import type { ChangeView, ReviewText } from '../change.js';
import type { Health, MergedChange } from '../health.js';
import { ageText, changesText, extraRunsText } from '../text.js';
import type { Row } from '../timeline.js';
import { countUp, stopCount } from './motion.js';
import { filterChanges, NO_FILTERS, spendItems, stateOf, type Filters, type Sort, type StateFilter } from './controls.js';
import { ChangeDetail, DecisionStrip, Empty, FlipList } from './screens.js';
import { Money, moneyOf, SpendTab, type SpendView } from './spend.js';
import { aiApproved, rowStatus, SevBadges, StageBar, StatusIcon, stagesOf, timerText } from './timeline.js';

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

const TABS = [['changes', 'Changes'], ['spend', 'Spend'], ['trends', 'Trends']] as const;
type Tab = (typeof TABS)[number][0];
const SORTS: readonly (readonly [Sort, string])[] = [['people', 'Needs people first'], ['spend', 'Highest spend'], ['longest', 'Longest in this state'], ['newest', 'Newest']];
const COUNTS: readonly (readonly [StateFilter, string])[] = [['waiting', 'waiting on people'], ['working', 'agents working'], ['failed', 'failed']];

/** The search box and the person, stage and sort pickers of the Changes tab. */
function Controls(p: { filters: Filters; owners: readonly string[]; stages: readonly Row[]; onChange(change: Partial<Filters>): void }) {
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
      <select data-control="stage" aria-label="Stage" value={f.stage ?? ''} onChange={(e) => p.onChange({ stage: (value(e) || null) as Row | null })}>
        <option value="">All stages</option>
        {p.stages.map((r) => (
          <option key={r} value={r}>
            {r}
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
 * The repository and theme switch, four counts that filter (or open the spend), and three tabs: the open changes, their
 * spend with the merged ones, and the 14-day figures. What is picked here is local, so a poll keeps it.
 */
export function Board(p: BoardProps) {
  const [tab, setTab] = useState<Tab>('changes');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [spendView, setSpendView] = useState<SpendView>({ scope: 'all', days: 14, agent: null, open: null });
  const h = p.health;

  const owners = [...new Set(p.list.flatMap((v) => (v.owner === null ? [] : [v.owner])))].sort();
  const stages = stagesOf(p.list);
  // A picked person or stage that no open change has any more is dropped, so the list is not silently empty.
  const owner = filters.owner !== null && owners.includes(filters.owner) ? filters.owner : null;
  const stage = filters.stage !== null && stages.includes(filters.stage) ? filters.stage : null;
  const picked: Filters = { ...filters, owner, stage };
  useLayoutEffect(() => {
    if (owner !== filters.owner || stage !== filters.stage) setFilters({ ...filters, owner, stage });
  }, [owner, stage]);

  const head = (
    <header class="hd" data-board-head="">
      <b class="hd-t" title={p.repo ?? 'Zforge'}>
        {p.repo ?? 'Zforge'}
      </b>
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
      </>
    );
  }

  const openTab = (t: Tab) => {
    setTab(t);
    if (t === 'spend' && p.merged === null) p.onNeedMerged();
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
  const items14 = spendItems(p.list, p.merged ?? [], { scope: 'all', days: 14, now: p.now });
  const total14 = sumSpends(items14.map((i) => i.spend))?.total.costUsd;
  const spent14 = p.merged === null ? '…' : total14 && !total14.none ? cell(total14, dollars) : items14.length === 0 ? '—' : 'unknown';

  const all = filterChanges(p.list, NO_FILTERS);
  const shown = filterChanges(p.list, picked);
  return (
    <>
      {head}
      <div class="counts">
        {COUNTS.map(([state, label]) => {
          const n = states.filter((s) => s === state).length;
          return (
            <button key={state} type="button" data-count={state} data-zero={n === 0 ? '' : undefined}
              aria-pressed={tab === 'changes' && filters.state === state}
              onClick={() => {
                setFilters({ ...picked, state: tab === 'changes' && filters.state === state ? null : state });
                openTab('changes');
              }}>
              <b class="num">{n}</b>
              <span>{label}</span>
            </button>
          );
        })}
        <button type="button" data-count="spend" aria-pressed={tab === 'spend'} onClick={() => openTab('spend')}>
          <b class="num">{spent14}</b>
          <span>spend, 14 days</span>
        </button>
      </div>
      <nav class="tabs" role="tablist" onKeyDown={onKey}>
        {TABS.map(([t, label]) => (
          <button key={t} type="button" role="tab" data-tab={t} aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} onClick={() => openTab(t)}>
            {label}
          </button>
        ))}
      </nav>
      <section class="screen board" role="tabpanel" key={tab}>
        {tab === 'changes' ? (
          <>
            <DecisionStrip list={all} reviewText={p.reviewText} />
            <Controls filters={picked} owners={owners} stages={stages} onChange={(c) => setFilters({ ...picked, ...c })} />
            {/* The list stays mounted when empty, so the last row can still fade out. */}
            <Rows list={shown} open={p.open} lines={p.lines} reviewText={p.reviewText} medianMs={h?.medianStageMs ?? null} now={p.now} onToggle={p.onToggle} />
            {p.list.length === 0 ? <p class="note">Nothing is in flight.</p> : null}
            {p.list.length > 0 && shown.length === 0 ? (
              <p class="note">
                Nothing matches.{' '}
                <button type="button" class="link" data-action="clear" onClick={() => setFilters({ ...NO_FILTERS, sort: filters.sort })}>
                  Clear filters
                </button>
              </p>
            ) : null}
            <p class="note">Dollars are Claude Code's estimate at API prices. On a Claude licence they are not a bill.</p>
          </>
        ) : tab === 'spend' ? (
          <SpendTab
            items={spendItems(p.list, p.merged ?? [], { scope: spendView.scope, days: spendView.days, now: p.now })}
            loading={p.merged === null && spendView.scope !== 'open'}
            view={spendView}
            now={p.now}
            onView={(c) => setSpendView((v) => ({ ...v, ...c }))}
          />
        ) : h === null ? (
          <p class="note">Loading the 14-day figures…</p>
        ) : (
          <>
            <Kpis h={h} aiReview={p.list.some((v) => v.aiReview === true)} />
            <Waits h={h} />
            <Recent recent={h.recent} />
          </>
        )}
      </section>
    </>
  );
}
