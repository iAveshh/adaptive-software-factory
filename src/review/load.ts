import { clean, oneLine, PR_DESCRIPTION, withTrustedFinding, type Finding } from './findings.js';
import { criteriaHeld } from './criteria.js';

export const LOAD_UNCHECKED_ID = 'load-unchecked';

/** What zforge knows about load in this round: whether a burst was sent, and whether the app can take one. */
export interface LoadFacts { burstRan: boolean; canBurst: boolean }

const filled = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

/** Longest text of the `load` object kept, as for the evidence of a criterion. */
const TEXT_CAP = 600;

/** What the reviewer said about load, kept for a person to question. */
export interface LoadSaid { needed: boolean; why?: string | undefined; by?: 'burst' | 'code' | undefined; evidence?: string | undefined }

/** The `load` object of a findings file that passed `loadProblem`, its texts cleaned; undefined for any other. */
export function loadSaid(raw: unknown, f: LoadFacts, secrets: string[]): LoadSaid | undefined {
  if (loadProblem(raw, f) !== null) return undefined;
  const o = (raw as { load: Record<string, unknown> }).load;
  const text = (v: unknown): string | undefined => (filled(v) ? oneLine(clean(oneLine(v as string), TEXT_CAP, secrets)) : undefined);
  const why = text(o.why);
  if (o.needed === false) return { needed: false, why };
  return { needed: true, why, by: o.by as 'burst' | 'code', evidence: text(o.evidence) };
}

/** Why the `load` object of the findings file does not show that load was looked at; null when it does. */
export function loadProblem(raw: unknown, f: LoadFacts): string | null {
  const load = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).load : undefined;
  if (load === null || typeof load !== 'object' || Array.isArray(load)) return 'findings.json has no load object.';
  const o = load as Record<string, unknown>;
  if (o.needed === false) return filled(o.why) ? null : 'load says no check is needed and gives no why.';
  if (o.needed !== true) return 'load.needed is not true or false.';
  if ((o.by !== 'burst' && o.by !== 'code') || !filled(o.evidence)) return 'load says a check is needed: it needs by (burst or code) and evidence.';
  if (o.by === 'burst') return f.burstRan ? null : 'load says it was checked by a burst, but no burst was sent in this review.';
  return f.canBurst && !filled(o.why) ? 'load was checked by reading only while the app was running, with no why for not sending a burst.' : null;
}

/**
 * Adds the open high `load-unchecked` finding while the reviewer has not shown that it looked at faults under load, and
 * closes it after. Asked only when the spec lists criteria; held as the criteria check is.
 */
export function applyLoadFinding<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T,
  o: LoadFacts & { n: number | undefined; raw: unknown; previous: Finding[] }): T {
  if (o.n === undefined || criteriaHeld(v)) return v;
  const problem = o.n > 0 ? loadProblem(o.raw, o) : null;
  const open: Finding | null = problem === null ? null : {
    id: LOAD_UNCHECKED_ID, severity: 'high', file: PR_DESCRIPTION, title: 'Behaviour under load was not checked', status: 'open',
    body: `${problem} The next review round clears this when it says whether the change can fail with many requests at once and shows how that was checked. A person can add the label zforge:ai-review-override to accept the review without it.`,
  };
  return withTrustedFinding(v, o.previous, open, LOAD_UNCHECKED_ID);
}
