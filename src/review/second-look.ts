import { clean, hunksFromDiff, oneLine, validateFindings, type Finding, type SecondLook } from './findings.js';
import { TRUSTED_FINDING_IDS } from './prompt-facts.js';
import { closeRepliedLows, type Replies, type ReviewRecord } from './records.js';

/** The most findings the second look is asked about; the rest stand. */
export const SECOND_LOOK_MAX = 20;
/** Longest reason of a rejection, after cleaning. */
export const SECOND_LOOK_REASON_CAP = 500;
export const SECOND_LOOK_SKILL = 'factory-second-look';
export const SECOND_LOOK_INPUT = 'factory-work/review/second-look-input.json';
export const SECOND_LOOK_OUTPUT = 'factory-work/review/data/second-look.json';
/** The trusted sentence the stage prompt gets for the second look's run (it starts with one space). */
export const SECOND_LOOK_NOTE = ' Second look: check the findings in factory-work/review/second-look-input.json against the code and write factory-work/review/data/second-look.json.';

/** What the second look did in a round. `checked` is the number of candidates asked; those with no valid verdict are `checked - confirmed - rejected`. `model` is set by `review record`. */
export interface SecondLookSummary { state: 'done' | 'failed' | 'skipped'; checked: number; confirmed: number; rejected: number; model?: string }

const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * The findings the second look may judge, chosen by trusted code: raised in this round (id not in `previous`), high or
 * medium, open, not factory-computed, with no criterion. All highs first, then all mediums, each in the order
 * `findings` then `bodyOnly`; at most SECOND_LOOK_MAX.
 */
export function secondLookCandidates(v: { findings: Finding[]; bodyOnly: Finding[] }, previous: Finding[]): Finding[] {
  const old = new Set(previous.map((f) => f.id));
  const all = [...v.findings, ...v.bodyOnly].filter((f) => (f.severity === 'high' || f.severity === 'medium') && f.status === 'open'
    && !old.has(f.id) && !TRUSTED_FINDING_IDS.includes(f.id) && f.criterion === undefined);
  return [...all.filter((f) => f.severity === 'high'), ...all.filter((f) => f.severity === 'medium')].slice(0, SECOND_LOOK_MAX);
}

/** The candidates of the reviewer's file, as `review record` validates it: one function for the CLI and the local run. */
export function candidatesFromRaw(raw: unknown, ctx: { changedFiles: string[]; diff: string; prev: ReviewRecord | null; replies: Replies; secrets?: string[] }): Finding[] {
  const prev = ctx.prev === null ? null : closeRepliedLows(ctx.prev, ctx.replies).rec;
  const previous = prev === null ? [] : [...prev.findings, ...prev.bodyOnly];
  const v = validateFindings(raw, {
    changedFiles: ctx.changedFiles, hunks: hunksFromDiff(ctx.diff), secrets: ctx.secrets ?? [], previous,
    replies: new Set(Object.keys(ctx.replies)), codeChanged: true,
  });
  return secondLookCandidates(v, previous);
}

/** The text of second-look-input.json: only what the second look needs to check each candidate. */
export function secondLookInput(candidates: Finding[]): string {
  const findings = candidates.map((f) => ({
    id: f.id, severity: f.severity, file: f.file, ...(f.line !== undefined ? { line: f.line } : {}), title: f.title, body: f.body,
    ...(f.evidence !== undefined ? { evidence: f.evidence } : {}),
  }));
  return JSON.stringify({ findings }, null, 2);
}

/**
 * The verdicts of the second look's file: only `{ "verdicts": [...] }` is read (null for anything else, a bare list too).
 * An entry that cannot be read, a rejection without a reason (after cleaning) and an id seen twice are left out.
 */
export function parseSecondLook(raw: unknown, secrets: string[] = []): Map<string, SecondLook> | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const list = (raw as { verdicts?: unknown }).verdicts;
  if (!Array.isArray(list)) return null;
  const out = new Map<string, SecondLook>();
  const twice = new Set<string>();
  for (const item of list) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    if (typeof o['id'] !== 'string' || !ID_RE.test(o['id'])) continue;
    let entry: SecondLook;
    if (o['verdict'] === 'confirmed') entry = { verdict: 'confirmed' };
    else if (o['verdict'] === 'rejected') {
      const reason = typeof o['reason'] === 'string' ? oneLine(clean(o['reason'], SECOND_LOOK_REASON_CAP, secrets)) : '';
      if (reason === '') continue;
      entry = { verdict: 'rejected', reason };
    } else continue;
    if (out.has(o['id']) || twice.has(o['id'])) {
      out.delete(o['id']);
      twice.add(o['id']);
      continue;
    }
    out.set(o['id'], entry);
  }
  return out;
}

/**
 * Applies the verdicts to the candidates only: `rejected` closes the finding (`fixed`, with the verdict), `confirmed`
 * marks it. Everything else stands. `v` is not mutated. No verdicts (null) is a failed second look: all stand.
 */
export function applySecondLook<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T, candidates: Finding[],
  verdicts: Map<string, SecondLook> | null): { validated: T; summary: SecondLookSummary } {
  const ids = new Set(candidates.map((f) => f.id));
  let confirmed = 0;
  let rejected = 0;
  const apply = (f: Finding): Finding => {
    const verdict = verdicts !== null && ids.has(f.id) ? verdicts.get(f.id) : undefined;
    if (verdict === undefined) return f;
    if (verdict.verdict === 'confirmed') {
      confirmed++;
      return { ...f, secondLook: { verdict: 'confirmed' } };
    }
    rejected++;
    return { ...f, status: 'fixed', secondLook: { verdict: 'rejected', ...(verdict.reason !== undefined ? { reason: verdict.reason } : {}) } };
  };
  const findings = v.findings.map(apply);
  const bodyOnly = v.bodyOnly.map(apply);
  // Only a candidate with a valid verdict counts: none of them is a failed second look; the others got no verdict and stand.
  const state = candidates.length === 0 ? 'skipped' : confirmed + rejected === 0 ? 'failed' : 'done';
  return { validated: { ...v, findings, bodyOnly }, summary: { state, checked: candidates.length, confirmed, rejected } };
}
