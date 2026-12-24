/** What the person picks on the board, as pure functions: which changes show, in which order, and their spend. */
import type { Spend, SpendRow } from '../../evidence/spend.js';
import type { ChangeView } from '../change.js';
import type { MergedChange } from '../health.js';
import type { Row } from '../timeline.js';
import { currentRow, rowStatus, type Tone } from './timeline.js';

/** One per tone a count shows: y, o, b, p, r. */
export type StateFilter = 'waiting' | 'decision' | 'working' | 'review' | 'failed';
export type Sort = 'people' | 'spend' | 'longest' | 'newest';
export interface Filters { state: StateFilter | null; text: string; owner: string | null; stage: Row | null; sort: Sort }
export const NO_FILTERS: Filters = { state: null, text: '', owner: null, stage: null, sort: 'people' };

const STATE_OF: Record<Tone, StateFilter | null> = { o: 'decision', y: 'waiting', b: 'working', p: 'review', r: 'failed', g: null, m: null };
export const stateOf = (v: ChangeView): StateFilter | null => STATE_OF[rowStatus(v).tone];

/** The known dollars: the spend's total, else the cost figure; null when there is none. A 0 without a run is not a figure. */
export function dollarsOf(x: { spend?: Spend | null; costUsd: number | null }): number | null {
  const total = x.spend?.total.costUsd;
  return total && !total.none ? total.sum : x.costUsd || null;
}

const since = (v: ChangeView): number => {
  const ms = v.current.since === null ? NaN : Date.parse(v.current.since);
  return Number.isNaN(ms) ? Infinity : ms;
};
const RANK: Record<Tone, number> = { o: 0, y: 0, r: 1, b: 2, p: 2, g: 3, m: 4 };

/** Highest first, unknown (null) last. */
const highest = (a: number | null, b: number | null): number => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : b - a);

const ORDER: Record<Sort, (a: ChangeView, b: ChangeView) => number> = {
  // Waiting on people first, then failed, then working, then done; longest in that state first.
  people: (a, b) => RANK[rowStatus(a).tone] - RANK[rowStatus(b).tone] || since(a) - since(b) || a.pr - b.pr,
  spend: (a, b) => highest(dollarsOf(a), dollarsOf(b)) || a.pr - b.pr,
  longest: (a, b) => since(a) - since(b) || a.pr - b.pr,
  newest: (a, b) => b.pr - a.pr,
};

export function filterChanges(list: readonly ChangeView[], f: Filters): ChangeView[] {
  const text = f.text.trim().toLowerCase();
  return list
    .filter(
      (v) =>
        (f.state === null || stateOf(v) === f.state) &&
        (f.owner === null || v.owner === f.owner) &&
        (f.stage === null || currentRow(v) === f.stage) &&
        (text === '' || `#${v.pr} ${v.title} ${v.id}`.toLowerCase().includes(text)),
    )
    .sort(ORDER[f.sort]);
}

/** `f` without the filters that would hide `v`; the rest stay as they are. */
export function revealing(v: ChangeView, f: Filters): Filters {
  const hides = (one: Partial<Filters>): boolean => filterChanges([v], { ...NO_FILTERS, ...one }).length === 0;
  return {
    ...f,
    state: hides({ state: f.state }) ? null : f.state,
    text: hides({ text: f.text }) ? '' : f.text,
    owner: hides({ owner: f.owner }) ? null : f.owner,
    stage: hides({ stage: f.stage }) ? null : f.stage,
  };
}

/** A pull request in the Spend tab: open (`open` set) or merged (`mergedAt` set). */
export interface SpendItem {
  pr: number;
  title: string;
  url: string;
  owner: string | null;
  open: ChangeView | null;
  mergedAt: string | null;
  spend: Spend | null;
  costUsd: number | null;
}

/** Open changes always count under All and Open; merged ones by days since the merge. One in both lists is merged. */
export function spendItems(
  open: readonly ChangeView[],
  merged: readonly MergedChange[],
  o: { scope: 'all' | 'open' | 'merged'; days: 7 | 14 | 28; now: number },
): SpendItem[] {
  const isMerged = new Set(merged.map((m) => m.pr));
  const opened: SpendItem[] =
    o.scope === 'merged'
      ? []
      : open
          .filter((v) => !isMerged.has(v.pr))
          .map((v) => ({ pr: v.pr, title: v.title, url: v.url, owner: v.owner, open: v, mergedAt: null, spend: v.spend ?? null, costUsd: v.costUsd }));
  const done: SpendItem[] =
    o.scope === 'open'
      ? []
      : merged.filter((m) => Date.parse(m.mergedAt) > o.now - o.days * 86_400_000).map((m) => ({ ...m, open: null }));
  return [...opened, ...done];
}

/** An agent's row of a change, or its total row for null; null when it has none. */
export function agentRow(i: SpendItem, agent: string | null): SpendRow | null {
  if (i.spend === null) return null;
  return agent === null ? i.spend.total : (i.spend.rows.find((r) => r.agent === agent) ?? null);
}

/** Highest spend first, unknown last; with an agent, only the changes that have it. */
export function rankBySpend(items: readonly SpendItem[], agent: string | null): SpendItem[] {
  const value = (i: SpendItem): number | null => {
    if (agent === null) return dollarsOf(i);
    const cost = agentRow(i, agent)!.costUsd;
    return cost.none ? null : cost.sum;
  };
  return items.filter((i) => agent === null || agentRow(i, agent) !== null).sort((a, b) => highest(value(a), value(b)) || b.pr - a.pr);
}
