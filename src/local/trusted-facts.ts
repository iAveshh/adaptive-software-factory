/**
 * The workflow's trusted facts (src/ci/script.ts: code_sig, verified_trailer, verified_since, path_time,
 * effective_tier, evidence_times, review_commits, compute_facts) in TypeScript, for a local run that must pick the
 * same stage CI would. The shell stays the CI source of truth; test/local-trusted-facts.test.ts pins parity by running
 * the shell functions on the same repository.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryConfig, Tier } from '../config/schema.js';
import type { EvidenceFolder } from '../evidence/folder.js';
import { nextStage, requiredGates, type RunFacts, type Stage } from '../gates/gates.js';
import { approvalsFromEvents, authorisedApprovals, WORKFLOW_BOT, type GithubClient } from '../github/client.js';
import { classifyRisk, raiseOnly } from '../risk/tier.js';
import { deriveFacts } from '../cli/facts.js';

/** Runs git with these arguments in the repository; resolves to stdout, rejects on a non-zero exit. */
export type Git = (args: string[]) => Promise<string>;

/** The factory record files (the workflow's RECORD_NAMES): excluded from the CODE SIG. */
export const RECORD_NAMES: readonly string[] = ['meta.json', 'spec.md', 'plan.md', 'review.md', 'security.md', 'test-output.txt', 'test-result.json', 'cost.json', 'checkpoints.json', 'deploy.json'];

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * CODE SIG of a commit (as code_sig): sha256 hex of `git ls-tree -r -z <commit>` without the records of regular
 * non-executable files named in RECORD_NAMES directly in factory-evidence/<changeId>/. Throws when the commit is not
 * readable. Paths are handled as the Git callback decodes them (UTF-8): a non-UTF-8 path name gives a different sig
 * than the shell's, i.e. "not verified" (fail closed).
 */
export async function codeSig(git: Git, commit: string, changeId: string): Promise<string> {
  await git(['cat-file', '-e', `${commit}^{commit}`]);
  const out = await git(['ls-tree', '-r', '-z', commit]);
  const record = new RegExp(`^100644 blob [0-9a-f]+\\tfactory-evidence/${reEscape(changeId)}/(${RECORD_NAMES.map(reEscape).join('|')})$`);
  const records = out.split('\0');
  if (records[records.length - 1] === '') records.pop();
  const kept = records.filter((r) => !record.test(r)).map((r) => r + '\0').join('');
  return createHash('sha256').update(kept, 'utf8').digest('hex');
}

const TRAILER = /^Factory-Verified-Code: ([0-9a-f]{64}|none)$/;

/** Value of one commit's Factory-Verified-Code trailer (the last valid line, else none); null when it has none. */
function trailerOf(body: string): string | null {
  const lines = body.split('\n');
  if (!lines.some((l) => l.startsWith('Factory-Verified-Code: '))) return null;
  const v = lines.map((l) => TRAILER.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  return v.length > 0 ? v[v.length - 1]![1]! : 'none';
}

/** verified_trailer: the newest Factory-Verified-Code value reachable from tip (topological order), or none. */
async function verifiedTrailer(git: Git, tip: string): Promise<string> {
  let body = '';
  try {
    body = await git(['log', '--topo-order', '-1', '--format=%B', '--grep=^Factory-Verified-Code: ', tip]);
  } catch {
    /* none */
  }
  const v = body.split('\n').map((l) => TRAILER.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  return v.length > 0 ? v[v.length - 1]![1]! : 'none';
}

const isoSeconds = (unix: number): string => new Date(unix * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** verified_since: when CODE SIG `sig` became verified on tip (oldest commit of the unbroken run, hardened); null when not. */
async function verifiedSince(git: Git, tip: string, sig: string): Promise<string | null> {
  let log = '';
  try {
    log = await git(['log', '--topo-order', '-z', '--format=%ct%n%B', tip]);
  } catch {
    /* fail closed: empty */
  }
  let inRun = false;
  let mx = 0;
  let bad = false;
  for (const r of log.split('\0')) {
    if (r.trim() === '') continue;
    const i = r.indexOf('\n');
    const ct = Number(i < 0 ? r : r.slice(0, i));
    if (!Number.isFinite(ct) || ct <= 0) {
      bad = true;
      break;
    }
    const t = trailerOf(i < 0 ? '' : r.slice(i + 1));
    if (t === null) {
      if (inRun) mx = Math.max(mx, ct);
      continue;
    }
    if (t !== sig) {
      if (inRun) mx = Math.max(mx, ct);
      break;
    }
    inRun = true;
    mx = ct;
  }
  return inRun && !bad && /^[0-9a-f]{64}$/.test(sig) ? isoSeconds(mx) : null;
}

/**
 * As verified_trailer + verified_since: verified iff the newest Factory-Verified-Code trailer on tip's history equals
 * codeSig(tip); `at` is when that code became verified (null when not verified or unknown).
 */
export async function verifiedAt(git: Git, tip: string, changeId: string): Promise<{ verified: boolean; at: string | null }> {
  const sig = await codeSig(git, tip, changeId);
  if ((await verifiedTrailer(git, tip)) !== sig) return { verified: false, at: null };
  return { verified: true, at: await verifiedSince(git, tip, sig) };
}

/**
 * As path_time: the newest committer date (ISO, seconds, Z) among the commits on tip that touched
 * factory-evidence/<id>/<file> or that name the file in a Factory-Evidence-Changed trailer; null when none.
 */
export async function pathTime(git: Git, tip: string, changeId: string, file: 'spec.md' | 'plan.md'): Promise<string | null> {
  const touched = await git(['log', '--format=%ct', tip, '--', `factory-evidence/${changeId}/${file}`]);
  const named = await git(['log', '-E', '--format=%ct', `--grep=^Factory-Evidence-Changed:.* ${file}( |$)`, tip]);
  const times = `${touched}\n${named}`.split('\n').filter((l) => l.trim() !== '').map(Number);
  return times.length > 0 ? isoSeconds(Math.max(...times)) : null;
}

/** meta.json's tier, or low when it is missing or unreadable (as meta_tier: only ever a floor). */
function metaTier(folder: EvidenceFolder): Tier {
  try {
    const t = (JSON.parse(readFileSync(join(folder.root, 'meta.json'), 'utf8')) as { tier?: unknown } | null)?.tier;
    if (t === 'low' || t === 'medium' || t === 'high') return t;
  } catch {
    /* low */
  }
  return 'low';
}

/**
 * As effective_tier (`classify --pr --issue --floor <meta tier>`): the PR's changed paths, its current and ever-added
 * labels, and the issue's labels. Without a PR the branch's own changed paths (base...tip) stand in for the PR diff
 * (the workflow has no paths then; this only ever raises the tier). Does not rewrite meta.json.
 */
async function effectiveTier(o: { git: Git; gh: GithubClient; tip: string; base: string; changeId: string; pr: number | null; config: FactoryConfig; folder: EvidenceFolder }): Promise<Tier> {
  let changedPaths: string[];
  let labels: string[] = [];
  if (o.pr !== null) {
    changedPaths = await o.gh.changedPaths(o.pr);
    const added = (await o.gh.labelEvents(o.pr)).filter((e) => e.action === 'labeled').map((e) => e.label);
    labels = [...new Set([...(await o.gh.labels(o.pr)), ...added])];
  } else {
    changedPaths = (await o.git(['diff', '--name-only', '-z', `${o.base}...${o.tip}`])).split('\0').filter(Boolean);
  }
  const issue = /^issue-([0-9]+)$/.exec(o.changeId);
  if (issue) labels = [...new Set([...labels, ...(await o.gh.issueLabels(Number(issue[1])))])];
  return raiseOnly(classifyRisk(o.config, { changedPaths, labels }), metaTier(o.folder));
}

/** As review_commits: the PR review commits that are readable here and whose CODE SIG equals the tip's. */
async function reviewCommits(git: Git, gh: GithubClient, pr: number, tipSig: string, changeId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = new Set((await gh.reviews(pr)).map((r) => r.commitId).filter((c): c is string => typeof c === 'string' && /^[0-9a-f]{40}$/.test(c)));
  for (const c of ids) {
    try {
      if ((await codeSig(git, c, changeId)) === tipSig) out.add(c);
    } catch {
      /* unreadable commit: does not count */
    }
  }
  return out;
}

/**
 * The stage CI would run next for this change at `tip`: the effective tier, the trusted facts (as compute_facts, with
 * the code verification, spec/plan and verification times from git) and the authorised gate approvals of the PR
 * (none without a PR), fed to nextStage. `evidenceDir` is the work tree's factory-evidence folder at `tip`.
 */
export async function localStage(o: {
  git: Git;
  gh: GithubClient;
  tip: string;
  base: string;
  changeId: string;
  pr: number | null;
  config: FactoryConfig;
  evidenceDir: string;
}): Promise<{ stage: Stage; tier: Tier; facts: RunFacts }> {
  const folder: EvidenceFolder = { root: join(o.evidenceDir, o.changeId), changeId: o.changeId };
  const tier = await effectiveTier({ ...o, folder });
  const tipSig = await codeSig(o.git, o.tip, o.changeId);
  const code = await verifiedAt(o.git, o.tip, o.changeId);
  const facts = await deriveFacts({
    folder,
    tier,
    config: o.config,
    codeVerified: code.verified,
    specUpdatedAt: (await pathTime(o.git, o.tip, o.changeId, 'spec.md')) ?? undefined,
    planUpdatedAt: (await pathTime(o.git, o.tip, o.changeId, 'plan.md')) ?? undefined,
    codeVerifiedAt: code.at ?? undefined,
    review: o.pr === null ? undefined : { gh: o.gh, pr: o.pr, currentCommits: await reviewCommits(o.git, o.gh, o.pr, tipSig, o.changeId) },
  });
  const approvals = o.pr === null ? [] : await authorisedApprovals(approvalsFromEvents(await o.gh.labelEvents(o.pr)), (l) => o.gh.permission(l));
  const stage = nextStage(requiredGates(o.config, tier), approvals, [WORKFLOW_BOT], facts, tier, o.config.deploy.approval);
  return { stage, tier, facts };
}
