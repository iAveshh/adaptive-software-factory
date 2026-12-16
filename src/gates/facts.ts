import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryConfig, Tier } from '../config/schema.js';
import { checkDocument } from '../evidence/document.js';
import { folderDocStandard, type EvidenceFolder } from '../evidence/folder.js';
import { verifyEvidence } from '../evidence/verify.js';
import { APPROVER_ROLES, isBotLogin, reviewApproved, type GithubClient, type LabelEvent, type Review } from '../github/client.js';
import { answeredIds, readDecisions, readReplies, readReviewRecord, type ReviewRecord } from '../review/records.js';
import { noProgress } from '../review/findings.js';
import { requiredGates, type AiReviewFacts, type RunFacts } from './gates.js';

function nonBlank(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0 && readFileSync(path, 'utf8').trim() !== '';
  } catch {
    return false;
  }
}

/**
 * A non-blank spec.md; for a change opened under the documentation standard (meta.json docStandard: 1) it must also
 * be well-formed (with the Jira id in its title when the trusted config sets jira.projectKey).
 */
function specDrafted(folder: EvidenceFolder, jiraKey: string | undefined): boolean {
  const path = join(folder.root, 'spec.md');
  if (!nonBlank(path)) return false;
  if (folderDocStandard(folder) === 0) return true;
  try {
    return checkDocument('spec', readFileSync(path, 'utf8'), jiraKey === undefined ? {} : { jiraKey }).length === 0;
  } catch {
    return false;
  }
}

export function later(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

export interface FactsInput {
  folder: EvidenceFolder;
  /** The effective tier (already raised over meta.json's). */
  tier: Tier;
  config: FactoryConfig;
  /** Trusted: the newest Factory-Verified-Code trailer equals the CODE SIG of the tip. */
  codeVerified: boolean;
  specUpdatedAt?: string | undefined;
  planUpdatedAt?: string | undefined;
  /** Trusted: when the current code was verified (verified_since). */
  codeVerifiedAt?: string | undefined;
  /** With a PR: the review state, counting only reviews on commits whose CODE SIG equals the tip's. */
  /** `reviews`: the PR reviews when the caller already read them (else read here). */
  review?: { gh: GithubClient; pr: number; currentCommits: ReadonlySet<string>; reviews?: Review[] | undefined } | undefined;
  /** Trusted: the CODE SIG of the tip (the AI review records must be bound to it). */
  code?: string | undefined;
}

/** The label a person adds to go on without the AI reviewer's green. */
export const AI_REVIEW_OVERRIDE = 'factory:ai-review-override';

const ms = (s: string | undefined): number => (s === undefined ? NaN : Date.parse(s));

/** A non-bot login with write, maintain or admin access; a failed lookup is not (fail closed). One lookup per login. */
function authorised(permission: (login: string) => Promise<string | null>): (login: string) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>();
  return (login) => {
    const key = login.toLowerCase();
    if (login === '' || isBotLogin(login)) return Promise.resolve(false);
    if (!cache.has(key)) cache.set(key, permission(login).catch(() => null).then((role) => role !== null && APPROVER_ROLES.has(role)));
    return cache.get(key)!;
  };
}

/**
 * True when the override label is on (its last event is an add) and that add was made by a person with write access
 * after the latest record, a record for the tip's code: any later code change needs a fresh review.
 */
async function overrideAdded(events: LabelEvent[], rec: ReviewRecord, isPerson: (login: string) => Promise<boolean>): Promise<boolean> {
  const ordered = events
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.label === AI_REVIEW_OVERRIDE)
    .sort((a, b) => (ms(a.e.createdAt) || 0) - (ms(b.e.createdAt) || 0) || (a.e.id ?? 0) - (b.e.id ?? 0) || a.i - b.i);
  const last = ordered[ordered.length - 1]?.e;
  if (last === undefined || last.action !== 'labeled' || !(ms(last.createdAt) > ms(rec.at))) return false;
  return isPerson(last.actor);
}

/** True when a person with write access commented `/factory` after the latest record. */
async function resumeAsked(comments: { login: string; at: string }[], rec: ReviewRecord, isPerson: (login: string) => Promise<boolean>): Promise<boolean> {
  for (const c of comments) if (ms(c.at) > ms(rec.at) && (await isPerson(c.login))) return true;
  return false;
}

/** The AI reviewer's facts from its records, bound to the tip's CODE SIG (`code`; none: nothing counts as reviewed); `rec` is the latest record. */
function aiReviewFacts(root: string, rec: ReviewRecord | null, code: string | undefined): AiReviewFacts {
  const reviewedCode = rec !== null && code !== undefined && rec.codeSig === code;
  const out: AiReviewFacts = {
    enabled: true, reviewedCode, green: false, repliesNewer: false, onlyDecisionsOpen: false, resumeRequested: false, paused: false, overridden: false,
  };
  if (rec === null) return out;
  if (reviewedCode && rec.green) {
    out.green = true;
    out.greenAt = rec.at;
  }
  // A corrupt replies or decisions record reads as empty: green comes only from the record, so this never makes it green.
  const replies = readReplies(root) ?? {};
  const decisions = readDecisions(root) ?? {};
  const answers = [...Object.values(replies), ...Object.values(decisions)].map((x) => ms(x.at));
  out.repliesNewer = answers.some((t) => t > ms(rec.at));
  const all = [...rec.findings, ...rec.bodyOnly];
  const answered = answeredIds(decisions, all);
  out.onlyDecisionsOpen = all.every((f) => f.severity === 'decision' || (f.severity === 'low' ? f.status !== 'open' : f.status === 'fixed'))
    && all.some((f) => f.severity === 'decision' && !answered.has(f.id));
  out.paused = !rec.green && noProgress(rec.history);
  return out;
}

/** The run facts from the evidence folder and the trusted inputs (shared by `facts` and the local run). */
export async function deriveFacts(o: FactsInput): Promise<RunFacts> {
  const p = (n: string): string => join(o.folder.root, n);
  let deployed = false;
  try {
    deployed = (JSON.parse(readFileSync(p('deploy.json'), 'utf8')) as { success?: unknown } | null)?.success === true;
  } catch {
    /* missing or unreadable: not deployed */
  }
  const jiraKey = o.config.jira?.projectKey;
  const facts: RunFacts = {
    specDrafted: specDrafted(o.folder, jiraKey),
    planDrafted: nonBlank(p('plan.md')),
    built: nonBlank(p('test-output.txt')),
    // codeVerified (workflow, trusted): the newest Factory-Verified-Code trailer on the remote branch equals the
    // CODE SIG of its tip, i.e. this exact code passed a trusted verify-stage test run. Evidence files alone never
    // suffice: without the flag, verified is false (fail closed).
    verified: verifyEvidence(o.folder, o.tier, requiredGates(o.config, o.tier), { exclude: ['deploy.json'], jiraKey }).complete && o.codeVerified,
    deployed,
  };
  if (o.specUpdatedAt !== undefined) facts.specUpdatedAt = o.specUpdatedAt;
  if (o.planUpdatedAt !== undefined) facts.planUpdatedAt = o.planUpdatedAt;
  if (o.codeVerifiedAt !== undefined) facts.deployUpdatedAt = o.codeVerifiedAt;
  let ai: AiReviewFacts | undefined;
  if (o.config.aiReview.enabled) {
    const rec = readReviewRecord(o.folder.root);
    ai = aiReviewFacts(o.folder.root, rec, o.code);
    // Labels and comments need the pull request: without one nothing is overridden or resumed.
    const r = o.review;
    if (r !== undefined && rec !== null) {
      const isPerson = authorised((l) => r.gh.permission(l));
      ai.overridden = ai.reviewedCode && (await overrideAdded(await r.gh.labelEvents(r.pr), rec, isPerson));
      ai.resumeRequested = await resumeAsked(await r.gh.factoryComments(r.pr), rec, isPerson);
    }
    facts.aiReview = ai;
  }
  if (o.review !== undefined) {
    const { gh, pr, currentCommits } = o.review;
    let reviews = o.review.reviews ?? (await gh.reviews(pr));
    // With the AI reviewer on (not overridden), an approval counts only when submitted after the green record.
    if (ai !== undefined && !ai.overridden) {
      const greenAt = ms(ai.greenAt);
      reviews = reviews.filter((r) => r.state.toUpperCase() !== 'APPROVED' || ms(r.submittedAt) > greenAt);
    }
    // Trusted review state for the high-tier human reviewer (A4): only configured, non-bot reviewers count.
    facts.reviewApproved = reviewApproved(reviews, o.config.reviewers, currentCommits);
    // Durable fail-closed revocation (m-1): every approval older than the newest workflow revocation comment is stale,
    // whatever happened to the labels. A read failure throws (fail closed).
    const rev = (await gh.revocations(pr)).map((t) => new Date(Date.parse(t)).toISOString()).sort();
    const newest = rev[rev.length - 1];
    if (newest !== undefined) {
      facts.specUpdatedAt = later(facts.specUpdatedAt, newest);
      facts.planUpdatedAt = later(facts.planUpdatedAt, newest);
      // Only raise an existing verification time: a revocation alone must not make a deploy approvable.
      if (facts.deployUpdatedAt !== undefined) facts.deployUpdatedAt = later(facts.deployUpdatedAt, newest);
    }
  }
  return facts;
}
