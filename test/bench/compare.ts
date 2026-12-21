// `bench compare`: the design's rule. A move is 0 of k to k of k, or the reverse. Test support, never bundled.
import type { SummaryJson } from './record.js';

export interface Comparison {
  moved: { id: string; dir: 'up' | 'down' }[];
  /** Tickets whose pass count changed without being a move: "changed, within noise". */
  noise: string[];
  verdict: 'better' | 'worse' | 'no difference shown' | 'not comparable';
}

/**
 * Not comparable: a different set version or set hash (review bench), either pass incomplete, different tickets, or a different number of
 * trials for any ticket (a move is 0 of k to k of k, so k must be the same). Better needs at least two
 * tickets up and none down; worse the reverse; anything else is "no difference shown".
 */
export type Comparable = Pick<SummaryJson, 'setVersion' | 'incomplete' | 'tickets'> & { /** The review bench's set hash; two passes with different hashes are not comparable. */ setSha256?: string };
export function compare(a: Comparable, b: Comparable): Comparison {
  const ids = (s: Comparable): string => s.tickets.map((t) => t.id).join(',');
  const sameK = a.tickets.every((x) => b.tickets.find((y) => y.id === x.id)?.trials === x.trials);
  if (a.setVersion !== b.setVersion || a.setSha256 !== b.setSha256 || a.incomplete || b.incomplete || ids(a) !== ids(b) || !sameK) return { moved: [], noise: [], verdict: 'not comparable' };
  const moved: Comparison['moved'] = [];
  const noise: string[] = [];
  for (const x of a.tickets) {
    const y = b.tickets.find((t) => t.id === x.id)!;
    if (x.passes === y.passes && x.trials === y.trials) continue;
    if (x.passes === 0 && y.trials > 0 && y.passes === y.trials) moved.push({ id: x.id, dir: 'up' });
    else if (y.passes === 0 && x.trials > 0 && x.passes === x.trials) moved.push({ id: x.id, dir: 'down' });
    else noise.push(x.id);
  }
  const up = moved.filter((m) => m.dir === 'up').length;
  const down = moved.length - up;
  const verdict = up >= 2 && down === 0 ? 'better' : down >= 2 && up === 0 ? 'worse' : 'no difference shown';
  return { moved, noise, verdict };
}
