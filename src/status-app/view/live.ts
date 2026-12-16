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

/**
 * The toasts one poll's differences give, in order: a stage done (with the tests when the build is done and they are
 * known), waiting on you, failed; then merged (or closed, when `merged` does not know it) for each removed change.
 * Changes not seen before give none.
 */
export function toastsFrom(
  prev: ReadonlyMap<number, ChangeView>,
  changed: ChangeView[],
  removed: number[],
  mine: (pr: number) => boolean,
  merged: (pr: number) => boolean = () => false,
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
    if (v.status === 'waiting' && was.status !== 'waiting' && mine(v.pr)) out.push(`#${v.pr} waiting on you`);
    if (v.status === 'failed' && was.status !== 'failed') out.push(`#${v.pr} failed`);
  }
  for (const pr of removed) if (prev.has(pr)) out.push(`#${pr} ${merged(pr) ? 'merged' : 'closed'}`);
  return out;
}
