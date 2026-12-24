import { useEffect, useState } from 'preact/hooks';
import type { ChangeView } from '../change.js';
import { currentRow } from './timeline.js';

export { elapsed } from './timeline.js';

/** How long one toast stays up. */
export const TOAST_MS = 2500;

/** The time now, refreshed every `ms` by one interval for the component that asks (the card, not each row). */
export function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** The counts of an AI review round as a toast says them. */
const roundText = (r: NonNullable<ChangeView['review']>) => `${r.counts.high} high, ${r.counts.medium} medium, ${r.counts.low} low`;

/**
 * The toasts one poll's differences give, in order: a stage done (with the tests when the build is done and they are
 * known), a new AI review round with its counts, a decision answered (by `decider`'s login), then for yours waiting on
 * your decision, AI approved and waiting on you, or waiting on you; failed; then merged (or closed, when `merged` does
 * not know it) for each removed change. Changes not seen before give none.
 */
export function toastsFrom(
  prev: ReadonlyMap<number, ChangeView>,
  changed: ChangeView[],
  removed: number[],
  mine: (pr: number) => boolean,
  merged: (pr: number) => boolean = () => false,
  decider: (pr: number, findingKey: string) => string | null = () => null,
): string[] {
  const out: string[] = [];
  for (const v of changed) {
    const was = prev.get(v.pr);
    if (was === undefined) continue;
    const row = currentRow(was);
    const before = was.timeline.find((e) => e.row === row)?.state;
    const after = v.timeline.find((e) => e.row === row)?.state;
    if (row !== null && before !== 'done' && after === 'done') {
      out.push(row === 'build' && v.tests !== 'unknown' ? `#${v.pr} build done · tests ${v.tests}` : `#${v.pr} ${row} done`);
    }
    const r = v.aiReview === true ? v.review : undefined;
    if (r !== undefined && r.round > (was.review?.round ?? 0)) out.push(`#${v.pr} review r${r.round}: ${roundText(r)}`);
    if (r !== undefined) {
      const waited = new Set((was.review?.items ?? []).filter((i) => i.state === 'waiting').map((i) => i.key));
      // One toast per change, however many decisions one poll shows answered.
      const answered = r.items.find((i) => i.state === 'decided' && waited.has(i.key));
      if (answered !== undefined) out.push(`${decider(v.pr, answered.key) ?? 'someone'} decided on #${v.pr}`);
    }
    if (mine(v.pr)) {
      if (v.current.kind === 'waiting-decision' && was.current.kind !== 'waiting-decision') out.push(`#${v.pr} waiting on your decision`);
      else if (r?.green === true && v.current.kind === 'waiting' && !(was.review?.green === true && was.current.kind === 'waiting')) out.push(`#${v.pr} AI approved · waiting on you`);
      else if (v.status === 'waiting' && was.status !== 'waiting') out.push(`#${v.pr} waiting on you`);
    }
    if (v.status === 'limited' && was.status !== 'limited') out.push(`#${v.pr} paused at the usage limit`);
    if (v.status === 'failed' && was.status !== 'failed') out.push(`#${v.pr} failed`);
  }
  for (const pr of removed) if (prev.has(pr)) out.push(`#${pr} ${merged(pr) ? 'merged' : 'closed'}`);
  return out;
}
