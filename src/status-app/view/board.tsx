import { Fragment } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cell, costText, dollars, sumSpends, type Spend } from '../../evidence/spend.js';
import type { ChangeView, ReviewText } from '../change.js';
import type { Health, MergedChange } from '../health.js';
import { ageText, changesText, extraRunsText } from '../text.js';
import type { Row } from '../timeline.js';
import type { Theme } from './bridge.js';
import { filterChanges, NO_FILTERS, revealing, shortStatus, spendItems, stateOf, type Filters, type Sort, type StateFilter, type Tile } from './controls.js';
import { Figures } from './figures.js';
import { Recent } from './merged.js';
import { loadPrefs, savePrefs, type Prefs, type Section } from './prefs.js';
import { ChangeDetail, DecisionStrip, decisionsOf, Empty, FlipList } from './screens.js';
import { AgentBars, LeftOut, Money, moneyOf, SpendTab, type SpendView } from './spend.js';
import { aiApproved, currentRow, Pill, rowStatus, rowTimer, SevBadges, StageBar, StatusIcon, stagesFor, type Tone } from './timeline.js';
import { ViewMenu } from './view-menu.js';

export { barFill, rowStatus } from './timeline.js';

/** The median wait at each approval that has data, and the extra agent runs; nothing without enough history (the figures say so). */
function Waits(p: { h: Health }) {
  const { h } = p;
  if (!h.enoughHistory) return null;
  return (
    <div class="sec" data-section="waits">
      <h2 class="sub">{h.approvalWaits.length > 0 ? 'Median wait at each approval' : 'Extra agent runs'}</h2>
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
/** The original's legend, each colour with its mark. */
const LEGEND: readonly (readonly [Tone, string])[] = [['b', 'blue = agent working'], ['y', 'amber = waiting on a person'], ['r', 'red = failed']];
const LEGEND_AI: readonly (readonly [Tone, string])[] = [
  ['b', 'blue = agent working'], ['p', 'purple = AI review'], ['y', 'amber = waiting on a person'], ['o', 'orange = decision'], ['r', 'red = failed'],
];

/** One column per stage with each open change as a chip where it sits now; a head filters the list, a chip opens. */
function Lane(p: { list: readonly ChangeView[]; ai: boolean; stage: Row | null; onStage(stage: Row): void; onPick(v: ChangeView): void }) {
  const rows = stagesFor(p.ai);
  return (
    <div class="sec" data-section="lane">
      <div class="flow-l">
        <h2>Where everything is right now</h2>
        <p class="legend" data-lane-legend="">
          {(p.ai ? LEGEND_AI : LEGEND).map(([tone, words], i) => (
            <Fragment key={tone}>
              {i === 0 ? null : ' · '}
              <span data-tone={tone}>
                <i aria-hidden="true">{MARKS[tone]}</i> {words}
              </span>
            </Fragment>
          ))}
        </p>
      </div>
      <div class="lane" data-lane="" data-n={p.ai ? '6' : undefined}>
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
    </div>
  );
}

/** What the open changes have used so far: a lower bound (`+`) when one of them gave no full figure. */
function usedSoFar(list: readonly ChangeView[]): string {
  const total = sumSpends(list.map((v) => v.spend ?? null))?.total.costUsd;
  return total && !total.none ? `${cell(total, dollars)} so far` : 'spend not reported';
}

/** The merged changes' spend by agent over the figures' 14 days; an agent leads to the Spend view with it picked. */
function Agents(p: { spend: Spend | null | undefined; onSpend(agent: string | null): void }) {
  return (
    <div class="sec" data-section="agents" data-agents-14="">
      <h2 class="sub">
        Spend by agent · merged in the last 14 days
        <button type="button" class="link sub-r" data-action="spend" onClick={() => p.onSpend(null)}>
          By pull request →
        </button>
      </h2>
      {p.spend && p.spend.rows.length > 0 ? (
        <>
          <AgentBars spend={p.spend} onGo={p.onSpend} />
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
  /** Without owner and stage bar. */
  compact: boolean;
  onToggle(pr: number): void;
}

/** A row's state in a few words and its timer; the full words are the tooltip and what a screen reader hears. */
function RowState(p: { v: ChangeView; now: number }) {
  const { v } = p;
  const st = rowStatus(v);
  const { agent, timer } = rowTimer(v, p.now);
  const joined = (words: string, between: string) => (timer === '' ? words : `${words}${between}${timer}`);
  const full = joined(st.text, ' · ');
  return (
    <span class="st num" data-status="" data-tone={st.tone} data-green={aiApproved(v) ? '' : undefined} title={full}>
      <span data-short="" aria-hidden="true">
        {joined(aiApproved(v) ? 'AI approved' : shortStatus(v), agent ? ' ' : ' · ')}
      </span>
      <span class="sr">{full}</span>
    </span>
  );
}

/** The listed changes on one line each: title, open findings, owner, stage bar, state and dollars; a row opens to its detail. */
export function Rows(p: RowsProps) {
  const now = p.now;
  return (
    <FlipList tag="ul" attrs={{ class: p.compact ? 'rows compact' : 'rows', 'data-rows': '' }} keys={p.list.map((v) => String(v.pr))}>
      {p.list.map((v) => {
        const st = rowStatus(v);
        return (
          <li key={v.pr} data-pr={String(v.pr)} data-tone={st.tone}>
            <button type="button" class="row" aria-expanded={p.open === v.pr} onClick={() => p.onToggle(v.pr)}>
              <StatusIcon tone={st.tone} />
              <span class="tc">
                <span class="title" title={v.title}>
                  <span class="id num">#{v.pr}</span>
                  {v.title}
                </span>
                <SevBadges v={v} short />
              </span>
              {p.compact ? null : (
                <span class="own" title={v.owner === null ? undefined : `@${v.owner}`}>
                  {v.owner === null ? '' : `@${v.owner}`}
                </span>
              )}
              {p.compact ? null : <StageBar v={v} medianMs={p.medianMs} now={now} />}
              <RowState v={v} now={now} />
              <Money {...moneyOf(v.spend, v.costUsd)} quiet />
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

const TABS = [['overview', 'Board'], ['spend', 'Spend']] as const;
type Tab = (typeof TABS)[number][0];
const SORTS: readonly (readonly [Sort, string])[] = [['people', 'Needs people first'], ['spend', 'Highest spend'], ['longest', 'Longest in this state'], ['newest', 'Newest']];
/** The header pills of the original board, which filter the list; the last value marks those only the AI reviewer has. */
const PILLS: readonly (readonly [StateFilter, Tone, string, boolean])[] = [
  ['working', 'b', 'working', false], ['waiting', 'y', 'waiting on people', false], ['review', 'p', 'in review', true],
  ['decision', 'o', 'waiting on a decision', true], ['failed', 'r', 'failed', false],
];

/** How long ago the figures were read, to the second under a minute. */
const agoText = (ms: number): string => `${ms < 60_000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : ageText(ms)} ago`;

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
  updatedAt: number | null;
  paused: boolean;
  /** The theme the person picked; null follows the app. */
  theme: Theme | null;
  onTheme(theme: Theme | null): void;
  onToggle(pr: number): void;
  /** Ask for the merged changes now, not at the next poll. */
  onNeedMerged(): void;
}

/**
 * The header (repository, Board or Spend, View, how fresh the data is, and pills that filter), then the board in the
 * original's order: the 14-day figures, the waits, the decisions that wait, the stage lane, the open changes, spend by
 * agent and what was merged. The Spend view adds spend up over open and merged changes. What is picked here is local,
 * so a poll keeps it.
 */
export function Board(p: BoardProps) {
  const [tab, setTab] = useState<Tab>('overview');
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [filters, setFilters] = useState<Omit<Filters, 'sort'>>(NO_FILTERS);
  const [menu, setMenu] = useState(false);
  const [drill, setDrill] = useState<{ tile: Tile | null; pr: number | null }>({ tile: null, pr: null });
  const [recent, setRecent] = useState<number | null>(null);
  const [allDecisions, setAllDecisions] = useState(false);
  const [allRecent, setAllRecent] = useState(false);
  const [spendView, setSpendView] = useState<SpendView>({ scope: 'all', days: 14, agent: null, open: null });
  const h = p.health;
  const nav = useRef<HTMLElement | null>(null);
  const viewButton = useRef<HTMLButtonElement | null>(null);
  /** The row a lane chip asked for, until it is on screen. */
  const wanted = useRef<number | null>(null);
  const lists = useRef<HTMLDivElement | null>(null);

  const keep = (next: Prefs) => {
    setPrefs(next);
    savePrefs(next);
  };
  const owners = [...new Set(p.list.flatMap((v) => (v.owner === null ? [] : [v.owner])))].sort();
  // The figures carry review rounds only with the AI reviewer on, which holds with no change open too.
  const ai = p.list.some((v) => v.aiReview === true) || h?.avgReviewRounds !== undefined;
  const stages = stagesFor(ai);
  // A picked person, stage or pill that the open changes no longer have is dropped, so the list is not silently empty.
  const state = !ai && (filters.state === 'review' || filters.state === 'decision') ? null : filters.state;
  const owner = filters.owner !== null && owners.includes(filters.owner) ? filters.owner : null;
  const stage = filters.stage !== null && stages.includes(filters.stage) ? filters.stage : null;
  const picked: Filters = { ...filters, state, owner, stage, sort: prefs.sort };
  useLayoutEffect(() => {
    if (state !== filters.state || owner !== filters.owner || stage !== filters.stage) setFilters(picked);
  }, [state, owner, stage]);
  // A change opened under a figure or a chip that is no longer merged within reach is closed.
  const gone = (pr: number | null) => pr !== null && p.merged !== null && !p.merged.some((m) => m.pr === pr);
  useLayoutEffect(() => {
    if (gone(drill.pr)) setDrill({ ...drill, pr: null });
    if (gone(recent)) setRecent(null);
  }, [p.merged]);
  useLayoutEffect(() => {
    const row = wanted.current === null ? null : lists.current?.querySelector<HTMLElement>(`li[data-pr="${wanted.current}"]:not([data-ghost])`);
    if (!row) return;
    wanted.current = null;
    row.scrollIntoView?.({ block: 'nearest' });
    row.querySelector<HTMLElement>('.row')?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    if (!menu) return;
    const close = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenu(false);
      viewButton.current?.focus();
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [menu]);

  const openTab = (t: Tab) => {
    setTab(t);
    if (t === 'spend' && p.merged === null) p.onNeedMerged();
  };
  /** Back to the board with the list on it, whatever View hides. */
  const toList = () => {
    setTab('overview');
    if (prefs.hidden.includes('flight')) keep({ ...prefs, hidden: prefs.hidden.filter((s) => s !== 'flight') });
  };
  /** From the board's 14-day spend by agent: the Spend view on the same merged changes, so its total is the one shown. */
  const toSpend = (agent: string | null) => {
    setSpendView({ scope: 'merged', days: 14, agent, open: null });
    openTab('spend');
    // What was clicked goes away with the board: the focus goes to the view that opened.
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
  const waiting = decisionsOf(p.list).length > 0;
  const age = p.updatedAt === null ? null : agoText(p.now - p.updatedAt);
  const head = (
    <header class="bh" data-board-head="">
      <div class="hd">
        <b class="hd-t" title={p.repo ?? 'Zforge'}>
          {p.repo ?? 'Zforge'}
        </b>
        <nav ref={nav} class="segmented tabs" role="tablist" onKeyDown={onKey}>
          {TABS.map(([t, label]) => (
            <button key={t} type="button" role="tab" data-tab={t} aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} onClick={() => openTab(t)}>
              {label}
            </button>
          ))}
        </nav>
        <button ref={viewButton} type="button" class="btn" data-action="view" aria-expanded={menu} onClick={() => setMenu(!menu)}>
          View
        </button>
        {age === null ? null : (
          <span class="hd-r num tone-mut" data-updated="">
            {p.paused ? <span class="tone-wait">paused</span> : 'live'} · updated {age}
          </span>
        )}
      </div>
      <div class="pills">
        {PILLS.filter(([, , , aiOnly]) => ai || !aiOnly).map(([of, tone, label]) => (
          <Pill key={of} id={of} tone={tone} n={states.filter((s) => s === of).length} label={label} pressed={state === of}
            onClick={() => {
              toList();
              setFilters({ ...picked, state: state === of && tab === 'overview' ? null : of });
            }} />
        ))}
      </div>
      {menu ? <ViewMenu prefs={prefs} theme={p.theme} waiting={waiting} onPrefs={keep} onTheme={p.onTheme} /> : null}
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

  const all = filterChanges(p.list, NO_FILTERS);
  const shown = filterChanges(p.list, picked);
  const pick = (v: ChangeView) => {
    toList();
    wanted.current = v.pr;
    // A new object even with nothing to clear, so the effect runs when the row is already open.
    setFilters(revealing(v, picked));
    if (p.open !== v.pr) p.onToggle(v.pr);
  };
  const need = () => {
    if (p.merged === null) p.onNeedMerged();
  };
  const show = (s: Section) => !prefs.hidden.includes(s) || (s === 'decisions' && waiting);
  return (
    <>
      {head}
      <section class="screen board" role="tabpanel" key={tab}>
        {tab === 'overview' ? (
          <>
            {!show('figures') ? null : (
              <div class="sec" data-section="figures">
                {h === null ? (
                  <p class="note">Loading the 14-day figures…</p>
                ) : (
                  <Figures h={h} aiReview={ai} merged={p.merged} tile={drill.tile} change={drill.pr} now={p.now}
                    onTile={(tile) => {
                      need();
                      setDrill({ tile: drill.tile === tile ? null : tile, pr: null });
                    }}
                    onChange={(pr) => setDrill({ ...drill, pr: drill.pr === pr ? null : pr })} />
                )}
              </div>
            )}
            {h === null ? null : <LeftOut n={h.closedLeftOut} />}
            {h === null || !show('waits') ? null : <Waits h={h} />}
            {show('decisions') ? <DecisionStrip list={all} reviewText={p.reviewText} now={p.now} all={allDecisions} onAll={() => setAllDecisions(!allDecisions)} /> : null}
            {show('lane') ? <Lane list={all} ai={ai} stage={stage} onStage={(r) => { toList(); setFilters({ ...picked, stage: stage === r ? null : r }); }} onPick={pick} /> : null}
            {!show('flight') ? null : (
              <div ref={lists} class="sec inflight" data-section="flight">
                <h2 class="sub">
                  In flight <span class="num tone-mut">{p.list.length}</span>
                  {p.list.length > 0 ? (
                    <span class="num sub-r" data-flight-total="">
                      {usedSoFar(p.list)}
                    </span>
                  ) : null}
                </h2>
                <Controls filters={picked} owners={owners}
                  onChange={({ sort, ...c }) => {
                    if (sort !== undefined) keep({ ...prefs, sort });
                    setFilters({ ...picked, ...c });
                  }} />
                {/* The list stays mounted when empty, so the last row can still fade out. */}
                <Rows list={shown} open={p.open} lines={p.lines} reviewText={p.reviewText} medianMs={h?.medianStageMs ?? null} now={p.now} compact={prefs.compact} onToggle={p.onToggle} />
                {p.list.length === 0 ? <p class="note">Nothing is in flight.</p> : null}
                {p.list.length > 0 && shown.length === 0 ? (
                  <p class="note">
                    Nothing matches.{' '}
                    <button type="button" class="link" data-action="clear"
                      onClick={() => {
                        // This button goes away with the filters.
                        lists.current?.querySelector<HTMLElement>('[data-control="search"]')?.focus();
                        setFilters(NO_FILTERS);
                      }}>
                      Clear filters
                    </button>
                  </p>
                ) : null}
              </div>
            )}
            {h === null || !show('agents') ? null : <Agents spend={h.spend} onSpend={toSpend} />}
            {h === null || !show('recent') ? null : (
              <Recent recent={h.recent} total={h.recentTotal} all={allRecent} merged={p.merged} open={recent}
                onAll={() => {
                  need();
                  setAllRecent(!allRecent);
                }}
                onOpen={(pr) => {
                  need();
                  setRecent(recent === pr ? null : pr);
                }} />
            )}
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
