/**
 * The merge line's schedule, `line.json` of `refs/zforge/line`: whose turn it is and who waits. It is a schedule, never
 * a permission: the agent's job token could write it, so everything that allows a merge is read again from GitHub and Git.
 */
import { z } from 'zod';

const changeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
const request = z.number().int().positive();
const lineSchema = z.strictObject({
  // `dispatched`: the turn's run was started. A turn saved without it is started again, with the same token.
  turn: z.strictObject({ change: changeId, request, since: z.string(), token: z.string(), dispatched: z.boolean() }).nullable(),
  // `paused`: when a turn of the change last stopped at a usage limit; it waits behind the others until a run ends without one.
  entries: z.record(changeId, z.strictObject({ request, state: z.enum(['queued', 'held']), paused: z.string().optional() })),
});

export type LineState = z.infer<typeof lineSchema>;

const empty = (): LineState => ({ turn: null, entries: {} });

/** `bad`: there is a file and it cannot be used (the caller warns); the line then counts as empty. */
export function parseLine(text: string | null): { state: LineState; bad: boolean } {
  if (text === null) return { state: empty(), bad: false };
  try {
    const r = lineSchema.safeParse(JSON.parse(text));
    if (r.success) return { state: r.data, bad: false };
  } catch {
    /* not JSON */
  }
  return { state: empty(), bad: true };
}

type Entry = LineState['entries'][string];

/** The order of the line: the oldest request first (comment ids grow with time); paused changes last, the longest paused first. */
export const lineOrder = ([, a]: [string, Entry], [, b]: [string, Entry]): number =>
  Number(a.paused !== undefined) - Number(b.paused !== undefined) || (a.paused ?? '').localeCompare(b.paused ?? '') || a.request - b.request;

/** Who gets the next turn: the first queued change in the line's order. Null during a turn. */
export function nextInLine(s: LineState): string | null {
  if (s.turn !== null) return null;
  const queued = Object.entries(s.entries).filter(([, e]) => e.state === 'queued').sort(lineOrder);
  return queued[0]?.[0] ?? null;
}

const TURN_MS = 6 * 3600_000;
/** How far ahead of this runner's clock a turn may start and still count. */
const SKEW_MS = 5 * 60_000;

/** The turn is older than 6 hours, or its time cannot be right (unreadable, or ahead: it would never end). */
export function turnLost(s: LineState, now: Date): boolean {
  if (s.turn === null) return false;
  const age = now.getTime() - Date.parse(s.turn.since);
  return !(age <= TURN_MS && age >= -SKEW_MS);
}
