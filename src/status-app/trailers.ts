import type { RunFacts } from '../gates/gates.js';

/** One pull request commit, as the factory's evidence trailers describe it. */
export interface EvidenceCommit {
  sha: string;
  /** Committer date (ISO). */
  at: string;
  subject: string;
  /** Files named by `Factory-Evidence-Changed:`; empty when there is no such trailer. */
  changed: string[];
  /** The 64-hex `Factory-Verified-Code:` value; null for `none` or no trailer. */
  verifiedCode: string | null;
  /** The commit carries a `Factory-Verified-Code: ` line (any value), as the workflow tests it. */
  verifiedTrailer: boolean;
  /** A local run's evidence commit: a `Factory-Local-Run: ` line and no `Factory-Verified-Code` line, as the workflow tests it. */
  localRun: boolean;
}

type RawCommit = { sha: string; commit: { message: string; committer: { date: string } } };

const EVIDENCE_SUBJECT = 'factory: evidence for';

/** The commits of `/pulls/{n}/commits`, in the order the API returns them (oldest first). */
export function parseCommits(commits: RawCommit[]): EvidenceCommit[] {
  return commits.map((c) => {
    const lines = c.commit.message.split('\n');
    const changedLine = lines.find((l) => l.startsWith('Factory-Evidence-Changed:'));
    const verifiedLines = lines.filter((l) => l.startsWith('Factory-Verified-Code: '));
    // As the workflow reads it: the last valid value wins; anything else means not verified.
    const values = verifiedLines.map((l) => /^Factory-Verified-Code: ([0-9a-f]{64}|none)$/.exec(l)?.[1]).filter(Boolean);
    const last = values[values.length - 1];
    return {
      sha: c.sha,
      at: c.commit.committer.date,
      subject: lines[0],
      changed: changedLine ? changedLine.slice('Factory-Evidence-Changed:'.length).trim().split(/\s+/).filter(Boolean) : [],
      verifiedCode: last && last !== 'none' ? last : null,
      verifiedTrailer: verifiedLines.length > 0,
      // As the workflow's local_pushed: a `Factory-Local-Run: ` line and no Factory-Verified-Code line (CI's own persist
      // commits carry one).
      localRun: lines.some((l) => l.startsWith('Factory-Local-Run: ')) && !lines.some((l) => l.startsWith('Factory-Verified-Code')),
    };
  });
}

/**
 * The commits that carry the head's code: the newest commit that is not an evidence commit and every commit after it
 * (all commits when there is no such commit). As the factory's review commits: an approval given on any other commit
 * is stale, because code was pushed after it.
 */
export function currentCodeCommits(cs: EvidenceCommit[]): Set<string> {
  let from = 0;
  cs.forEach((c, i) => {
    if (!c.subject.startsWith(EVIDENCE_SUBJECT)) from = i;
  });
  return new Set(cs.slice(from).map((c) => c.sha));
}

/** Every commit whose `Factory-Evidence-Changed:` lists `name`, oldest first. */
export const commitsListing = (cs: EvidenceCommit[], name: string): EvidenceCommit[] =>
  cs.filter((c) => c.changed.includes(name)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

const newestChanging = (cs: EvidenceCommit[], name: string): EvidenceCommit | undefined =>
  [...cs].reverse().find((c) => c.changed.includes(name));

/** Newest first: a code commit or a trailer decides; an evidence commit without a trailer is passed over. */
const deciderIndex = (newestFirst: EvidenceCommit[]): number =>
  newestFirst.findIndex((c) => !c.subject.startsWith(EVIDENCE_SUBJECT) || c.verifiedTrailer);

/** The CODE SIG the tip was verified at (the deciding commit's `Factory-Verified-Code:`); null when the tip is not verified. */
export function verifiedCodeOf(cs: EvidenceCommit[]): string | null {
  const newestFirst = [...cs].reverse();
  const decider = deciderIndex(newestFirst);
  return decider >= 0 ? newestFirst[decider].verifiedCode : null;
}

/** The gate facts the commits show; `deployJson` is `deploy.json` at the head (anything but `success: true` is not deployed). */
export function factsFromCommits(cs: EvidenceCommit[], deployJson: unknown): RunFacts {
  const spec = newestChanging(cs, 'spec.md');
  const plan = newestChanging(cs, 'plan.md');
  const facts: RunFacts = {
    specDrafted: spec !== undefined,
    planDrafted: plan !== undefined,
    built: newestChanging(cs, 'test-output.txt') !== undefined,
    verified: false,
    deployed: (deployJson as { success?: unknown } | null)?.success === true,
  };
  if (spec) facts.specUpdatedAt = spec.at;
  if (plan) facts.planUpdatedAt = plan.at;

  const newestFirst = [...cs].reverse();
  const decider = deciderIndex(newestFirst);
  const code = decider >= 0 ? newestFirst[decider].verifiedCode : null;
  if (code !== null) {
    facts.verified = true;
    let since = newestFirst[decider].at;
    for (const c of newestFirst.slice(decider + 1)) {
      if (c.verifiedCode === code) since = c.at;
      else if (c.subject.startsWith(EVIDENCE_SUBJECT) && !c.verifiedTrailer) continue;
      else break;
    }
    facts.deployUpdatedAt = since;
  }
  return facts;
}
