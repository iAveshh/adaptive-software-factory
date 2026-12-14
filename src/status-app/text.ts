import type { ChangeView } from './change.js';
import type { Snapshot } from './store.js';

const WAITING_ON: Record<string, string> = {
  'await-spec-approval': 'waiting on spec approval',
  'await-plan-approval': 'waiting on plan approval',
  'await-review': 'waiting on the high-risk review',
  'await-deploy-approval': 'waiting on deploy approval',
  'pending-deployment': 'waiting on deploy approval',
};

/** A duration as `12m`, `3h` or `1d 2h`. */
export function ageText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function stateText(v: ChangeView, now: number): string {
  if (v.status === 'waiting') {
    const state = WAITING_ON[v.stage] ?? 'waiting on a person';
    const since = v.waitingSince === null ? NaN : Date.parse(v.waitingSince);
    return Number.isNaN(since) ? state : `${state} for ${ageText(now - since)}`;
  }
  if (v.status === 'agent') return `agent working (${v.stage})`;
  return v.status;
}

function lines(v: ChangeView, now: number, mine: boolean): string {
  const cost = v.costUsd === null ? 'cost not reported' : `$${v.costUsd.toFixed(3)}`;
  return `#${v.pr} ${v.title}${mine ? ' (yours)' : ''} — ${stateText(v, now)}\ntests ${v.tests} · review ${v.verdict} · ${cost} · ${v.url}`;
}

/** One change: its state line, then tests, review, cost and link. */
export function changeText(v: ChangeView, now: number = Date.now()): string {
  return lines(v, now, false);
}

/** What waits on a person, one change per paragraph. */
export function waitingText(list: (ChangeView & { mine: boolean })[], now: number = Date.now()): string {
  if (list.length === 0) return 'Nothing is waiting on a person.';
  return list.map((v) => lines(v, now, v.mine)).join('\n\n');
}

/** The whole picture: counts, the last 14 days' figures, and what needs attention. */
export function overviewText(s: Snapshot, now: number = Date.now()): string {
  const h = s.health;
  const out: string[] = [];
  if (s.error) out.push(s.error);
  if (s.open.length === 0 && h.merged === 0) {
    out.push(`${s.repo}: no factory changes yet.`);
    return out.join('\n');
  }
  const waiting = s.open.filter((c) => c.status === 'waiting').length;
  const failed = s.open.filter((c) => c.status === 'failed').length;
  out.push(`${s.repo}: ${s.open.length} open, ${waiting} waiting on people, ${failed} failed.${s.paused ? ' (updates paused)' : ''}`);
  const cost = h.costTotal.toFixed(2);
  if (!h.enoughHistory || h.medianTicketToMergeMs === null) {
    out.push(`Last 14 days: ${h.merged} merged, $${cost} spent; not enough history yet for the other figures.`);
  } else {
    const share = h.waitingShare === null ? '' : `, ${Math.round(h.waitingShare * 100)}% of tracked time waiting on people (vs agent work)`;
    out.push(`Last 14 days: ${h.merged} merged (${h.mergedPrior} before), ticket to merge ${ageText(h.medianTicketToMergeMs)}${share}, $${cost} spent`);
  }
  if (h.attention.length > 0) {
    out.push('Needs attention:');
    for (const c of h.attention) out.push(lines(c, now, false).split('\n')[0]);
  }
  return out.join('\n');
}
