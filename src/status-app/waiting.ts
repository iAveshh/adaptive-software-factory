import type { ChangeView } from './change.js';

const ago = (s: string | null, now: number): number => {
  const t = s === null ? NaN : Date.parse(s);
  return Number.isNaN(t) ? -Infinity : now - t;
};
const waited = (c: ChangeView, now: number): number => ago(c.waitingSince, now);
/** How long the change has been in its current state (waiting, failed or working). */
const lasted = (c: ChangeView, now: number): number => ago(c.current.since ?? c.waitingSince, now);

/** Yours: you opened the ticket, or it is a review you are a reviewer for. */
export function isMine(login: string, reviewers: string[]): (c: ChangeView) => boolean {
  const me = login.toLowerCase();
  const isReviewer = reviewers.some((r) => r.toLowerCase() === me);
  return (c) => (c.issueAuthor !== null && c.issueAuthor.toLowerCase() === me) || (c.stage === 'await-review' && isReviewer);
}

/**
 * Every change waiting on a person, yours first (you opened the ticket, or it is a review you are a reviewer for),
 * then the rest; within each, the longest wait first.
 */
export function waitingFor(changes: ChangeView[], login: string, reviewers: string[], now: number): (ChangeView & { mine: boolean })[] {
  const mine = isMine(login, reviewers);
  return changes
    .filter((c) => c.status === 'waiting')
    .map((c) => ({ ...c, mine: mine(c) }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || waited(b, now) - waited(a, now));
}

/**
 * Every open change: yours and waiting on a person first, then the other waiting and failed changes, then the ones an
 * agent is working on (and any others); within each group, the longest in its state first.
 */
export function inFlightOrder(open: ChangeView[], login: string, reviewers: string[], now: number): { v: ChangeView; mine: boolean }[] {
  const mine = isMine(login, reviewers);
  const group = (x: { v: ChangeView; mine: boolean }): number =>
    x.v.status === 'waiting' && x.mine ? 0 : x.v.status === 'waiting' || x.v.status === 'failed' ? 1 : 2;
  return open
    .map((v) => ({ v, mine: mine(v) }))
    .sort((a, b) => group(a) - group(b) || lasted(b.v, now) - lasted(a.v, now));
}
