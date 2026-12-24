import type { ChangeView } from './change.js';

const ago = (s: string | null, now: number): number => {
  const t = s === null ? NaN : Date.parse(s);
  return Number.isNaN(t) ? -Infinity : now - t;
};
const waited = (c: ChangeView, now: number): number => ago(c.waitingSince, now);
/** How long the change has been in its current state (waiting, failed or working). */
const lasted = (c: ChangeView, now: number): number => ago(c.current.since ?? c.waitingSince, now);

/** Yours: you opened the ticket, or it is a review (or a spec or plan approval) that waits for you as a reviewer. */
export function isMine(login: string, reviewers: string[]): (c: ChangeView) => boolean {
  const me = login.toLowerCase();
  const isReviewer = reviewers.some((r) => r.toLowerCase() === me);
  return (c) => (c.issueAuthor !== null && c.issueAuthor.toLowerCase() === me) || (c.stage === 'await-review' && isReviewer)
    || (c.approvers?.some((r) => r.toLowerCase() === me) ?? false);
}

/** Yours first, then the longest wait first: the order of the waiting list (the server's text and the view's chips). */
export function sortWaiting<T extends { v: ChangeView; mine: boolean }>(items: T[], now: number): T[] {
  return [...items].sort((a, b) => Number(b.mine) - Number(a.mine) || waited(b.v, now) - waited(a.v, now));
}

/**
 * Every change waiting on a person, yours first (you opened the ticket, or it is a review you are a reviewer for),
 * then the rest; within each, the longest wait first.
 */
export function waitingFor(changes: ChangeView[], login: string, reviewers: string[], now: number): (ChangeView & { mine: boolean })[] {
  const mine = isMine(login, reviewers);
  const items = changes.filter((c) => c.status === 'waiting').map((v) => ({ v, mine: mine(v) }));
  return sortWaiting(items, now).map(({ v, mine }) => ({ ...v, mine }));
}

/** Waiting on a person (an approval, or `/zforge` after a usage limit) or for a member's local run: amber on the board. */
const waits = (v: ChangeView): boolean => v.status === 'waiting' || v.status === 'limited' || v.current.kind === 'waiting-local';

/**
 * The in-flight order of changes already marked yours or not: yours and waiting (on a person or a local run) first,
 * then the other waiting and failed changes, then the ones an agent is working on (and any others); within each group,
 * the longest in its state first.
 */
export function sortInFlight<T extends { v: ChangeView; mine: boolean }>(items: T[], now: number): T[] {
  const group = (x: T): number => (waits(x.v) && x.mine ? 0 : waits(x.v) || x.v.status === 'failed' ? 1 : 2);
  return [...items].sort((a, b) => group(a) - group(b) || lasted(b.v, now) - lasted(a.v, now));
}

/** Every open change in the in-flight order (sortInFlight), each marked yours or not. */
export function inFlightOrder(open: ChangeView[], login: string, reviewers: string[], now: number): { v: ChangeView; mine: boolean }[] {
  const mine = isMine(login, reviewers);
  return sortInFlight(open.map((v) => ({ v, mine: mine(v) })), now);
}
