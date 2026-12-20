import { sliceSafe } from '../cli/pr-body.js';
import { clean, oneLine, PR_DESCRIPTION, withTrustedFinding, type Finding } from './findings.js';

export type Verdict = 'met' | 'not-met' | 'unverified';

/** One acceptance criterion with the reviewer's verdict and its evidence (one line). */
export interface CriterionVerdict { criterion: number; verdict: Verdict; evidence: string }

export const CRITERIA_UNVERIFIED_ID = 'criteria-unverified';
export const CRITERIA_UNMET_ID = 'criteria-unmet';

/**
 * Findings that mean CI may have lost the reviewer's `criteria` list: the check is held while one is an open high. The
 * factory's own are always open highs; the same id written by the reviewer with another severity holds nothing.
 */
export const HOLD_CRITERIA_IDS: readonly string[] = ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed', 'reviewer-changed-files'];

const VERDICTS: readonly string[] = ['met', 'not-met', 'unverified'];
const MAX_ENTRIES = 1000;
const EVIDENCE_CAP = 600;
/** Longest quoted reason per criterion in the `criteria-unverified` body. */
const REASON_CAP = 200;
const BODY_CAP = 2000;

/** A whole number above 0, or a string of digits for one; anything else is absent. */
function positiveInt(v: unknown): number | undefined {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** The valid entries of `raw.criteria`, at most 1000; none for a bare array or a missing list. */
export function parseCriteria(raw: unknown, secrets: string[] = []): CriterionVerdict[] {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const list = (raw as Record<string, unknown>).criteria;
  if (!Array.isArray(list)) return [];
  const out: CriterionVerdict[] = [];
  for (const item of list) {
    if (out.length >= MAX_ENTRIES) break;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const criterion = positiveInt(o.criterion);
    if (criterion === undefined || typeof o.verdict !== 'string' || !VERDICTS.includes(o.verdict)) continue;
    const evidence = typeof o.evidence === 'string' ? clean(oneLine(o.evidence), EVIDENCE_CAP, secrets) : '';
    out.push({ criterion, verdict: o.verdict as Verdict, evidence: oneLine(evidence) });
  }
  return out;
}

/** One resolved entry for each number 1 to n. A verdict without evidence, or entries that disagree, is unverified. */
export function checkCriteria(n: number, entries: CriterionVerdict[]): { criteria: CriterionVerdict[]; unverified: number[]; notMet: number[] } {
  const criteria: CriterionVerdict[] = [];
  const unverified: number[] = [];
  const notMet: number[] = [];
  for (let i = 1; i <= n; i++) {
    const mine = entries.filter((x) => x.criterion === i);
    const first = mine[0];
    let r: CriterionVerdict = { criterion: i, verdict: 'unverified', evidence: '' };
    if (first !== undefined && mine.every((x) => x.verdict === first.verdict)) {
      const evidence = mine.find((x) => x.evidence !== '')?.evidence;
      if (first.verdict === 'unverified') r = { criterion: i, verdict: 'unverified', evidence: evidence ?? '' };
      else if (evidence !== undefined) r = { criterion: i, verdict: first.verdict, evidence };
    }
    criteria.push(r);
    if (r.verdict === 'unverified') unverified.push(i);
    else if (r.verdict === 'not-met') notMet.push(i);
  }
  return { criteria, unverified, notMet };
}

const list = (nums: number[]): string => nums.join(', ');

/**
 * Adds the open high `criteria-unverified` and `criteria-unmet` findings when a criterion has no usable verdict (or the
 * reviewer could not check it: an explicit `unverified` with evidence, whose reason the body quotes), or is not met with
 * no open high finding for it, and closes them after. Held (nothing changed) when the spec cannot be read
 * (`n` undefined) or this round's input holds an open high finding in `HOLD_CRITERIA_IDS`. `criteria` is returned only when
 * the check ran with n above 0. `v` is not changed.
 */
export function applyCriteriaFindings<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T,
  o: { n: number | undefined; entries: CriterionVerdict[]; previous: Finding[]; round: Finding[] }): { validated: T; criteria?: CriterionVerdict[] } {
  const held = [...v.findings, ...v.bodyOnly].some((f) => f.severity === 'high' && f.status === 'open' && HOLD_CRITERIA_IDS.includes(f.id));
  if (o.n === undefined || held) return { validated: v };
  const { criteria, unverified, notMet } = checkCriteria(o.n, o.entries);
  const unmet = notMet.filter((c) => !o.round.some((f) => f.status === 'open' && f.severity === 'high' && f.criterion === c));
  let openUnverified: Finding | null = null;
  if (unverified.length > 0) {
    const count = o.n === 1 ? '1 acceptance criterion' : `${o.n} acceptance criteria`;
    const which = (nums: number[]): string => (nums.length === 1 ? `criterion ${nums[0]}` : `criteria ${list(nums)}`);
    // An explicit `unverified` with evidence is the reviewer saying it could not check; anything else gave no usable verdict.
    const couldNot = unverified.filter((c) => criteria[c - 1]!.evidence !== '');
    const noVerdict = unverified.filter((c) => criteria[c - 1]!.evidence === '');
    const parts = [`The spec lists ${count}.`];
    // The instruction comes before the reasons, so the body cap can never cut it.
    if (couldNot.length > 0) {
      parts.push('A criterion the reviewer could not check keeps the change from green until a person decides: a person checks it and adds the label factory:ai-review-override to accept the review, or makes it checkable and comments /factory to run the reviewer again.');
    }
    if (noVerdict.length > 0) {
      parts.push(`The reviewer gave no usable verdict for ${which(noVerdict)}: each needs one entry in the criteria list of findings.json with the verdict met or not-met and its evidence. The next review round clears this when every criterion has a verdict.`);
    }
    if (couldNot.length > 0) {
      // The reason is agent text: cleaned again (as the posted table does), one line, cut at REASON_CAP (the posted
      // table keeps the full text).
      const lines = couldNot.map((c) => `- Criterion ${c}: ${oneLine(clean(criteria[c - 1]!.evidence, REASON_CAP, []))}`).join('\n');
      parts.push(`The reviewer could not check ${which(couldNot)}:\n\n${lines}`);
    } else parts.push('A person can add the label factory:ai-review-override to accept the review without them.');
    openUnverified = {
      id: CRITERIA_UNVERIFIED_ID, severity: 'high', file: PR_DESCRIPTION, title: 'Acceptance criteria without a verdict', status: 'open',
      body: sliceSafe(parts.join(' '), BODY_CAP),
    };
  }
  let openUnmet: Finding | null = null;
  if (unmet.length > 0) {
    const one = unmet.length === 1;
    const lines = unmet.map((c) => `- Criterion ${c}: ${criteria[c - 1]!.evidence}`).join('\n');
    openUnmet = {
      id: CRITERIA_UNMET_ID, severity: 'high', file: PR_DESCRIPTION, title: 'Acceptance criteria not met, with no finding', status: 'open',
      body: sliceSafe(`The reviewer marked ${one ? `criterion ${unmet[0]}` : `criteria ${list(unmet)}`} as not met but raised no open high finding for ${one ? 'it' : 'them'}. What the reviewer saw:\n\n${lines}\n\nThe change is not green until the reviewer marks ${one ? 'it' : 'them'} met.`, BODY_CAP),
    };
  }
  let validated = withTrustedFinding(v, o.previous, openUnverified, CRITERIA_UNVERIFIED_ID);
  validated = withTrustedFinding(validated, o.previous, openUnmet, CRITERIA_UNMET_ID);
  return o.n > 0 ? { validated, criteria } : { validated };
}
