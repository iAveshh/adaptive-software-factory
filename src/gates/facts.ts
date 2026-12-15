import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryConfig, Tier } from '../config/schema.js';
import { checkDocument } from '../evidence/document.js';
import { folderDocStandard, type EvidenceFolder } from '../evidence/folder.js';
import { verifyEvidence } from '../evidence/verify.js';
import { reviewApproved, type GithubClient, type Review } from '../github/client.js';
import { requiredGates, type RunFacts } from './gates.js';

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
  if (o.review !== undefined) {
    const { gh, pr, currentCommits } = o.review;
    // Trusted review state for the high-tier human reviewer (A4): only configured, non-bot reviewers count.
    facts.reviewApproved = reviewApproved(o.review.reviews ?? (await gh.reviews(pr)), o.config.reviewers, currentCommits);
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
