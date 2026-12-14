import type { ChangeView } from './change.js';

const waited = (c: ChangeView, now: number): number => {
  const t = c.waitingSince === null ? NaN : Date.parse(c.waitingSince);
  return Number.isNaN(t) ? -Infinity : now - t;
};

/**
 * Every change waiting on a person, yours first (you opened the ticket, or it is a review you are a reviewer for),
 * then the rest; within each, the longest wait first.
 */
export function waitingFor(changes: ChangeView[], login: string, reviewers: string[], now: number): (ChangeView & { mine: boolean })[] {
  const me = login.toLowerCase();
  const isReviewer = reviewers.some((r) => r.toLowerCase() === me);
  return changes
    .filter((c) => c.status === 'waiting')
    .map((c) => ({
      ...c,
      mine: (c.issueAuthor !== null && c.issueAuthor.toLowerCase() === me) || (c.stage === 'await-review' && isReviewer),
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || waited(b, now) - waited(a, now));
}
