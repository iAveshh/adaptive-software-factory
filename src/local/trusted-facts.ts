/**
 * The workflow's trusted facts (src/ci/script.ts: code_sig, verified_trailer, verified_since, path_time,
 * effective_tier, evidence_times, review_commits, compute_facts) in TypeScript, for a local run that must pick the
 * same stage CI would. The shell stays the CI source of truth; test/local-trusted-facts.test.ts pins parity by running
 * the shell functions on the same repository.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CiCommit } from '../checks/state.js';
import { specPlanApprovers, type ZforgeConfig, type Tier } from '../config/schema.js';
import type { EvidenceFolder } from '../evidence/folder.js';
import { nextStage, requiredGates, type RunFacts, type Stage } from '../gates/gates.js';
import { approvalsFromEvents, authorisedApprovals, WORKFLOW_BOT, type GithubClient, type Review } from '../github/client.js';
import { classifyRisk, raiseOnly } from '../risk/tier.js';
import { deriveFacts } from '../gates/facts.js';
import { issueNumberOf } from '../change-id.js';

/** Runs git with these arguments in the repository; resolves to stdout, rejects on a non-zero exit. */
export type Git = (args: string[]) => Promise<string>;

/** The zforge record files (the workflow's RECORD_NAMES): excluded from the CODE SIG. */
export const RECORD_NAMES: readonly string[] = [
  'meta.json', 'spec.md', 'plan.md', 'review.md', 'security.md', 'test-output.txt', 'test-result.json', 'cost.json', 'checkpoints.json',
  'deploy.json', 'pr.md', 'ticket.md', 'baseline.json', 'ai-review.json', 'ai-review-replies.json', 'ai-review-decisions.json', 'ai-review-posted.json', 'review-findings.json', 'review-e2e.md', 'review-e2e.json', 'review-e2e-log.jsonl',
  'review-replies-input.json', 'review-fix-empty.json', 'network.json',
];
/**
 * Record file names given as patterns, after RECORD_NAMES in the workflow's list (extended regular expressions that
 * grep -E and JavaScript read alike): the reviewer's e2e screenshots. Also excluded from the CODE SIG.
 */
export const RECORD_PATTERNS: readonly string[] = ['review-e2e-[0-9]+\\.png'];

/** codeSig cannot reproduce the shell's bytes: a path name of the commit is not UTF-8. */
class UndecodablePaths extends Error {
  constructor(commit: string) {
    super(`${commit}: a path name is not UTF-8; its code signature cannot be computed`);
  }
}

const reEscape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * CODE SIG of a commit (as code_sig): sha256 hex of `git ls-tree -r -z <commit>` without the records of regular
 * non-executable files named in RECORD_NAMES (or matching RECORD_PATTERNS) directly in zforge-evidence/<changeId>/.
 * Throws when the commit is not readable, and when the listing holds U+FFFD: the Git callback decodes stdout as UTF-8,
 * so a path name that is not UTF-8 could not be hashed byte-for-byte as the shell does (verifiedAt treats it as not
 * verified).
 */
export async function codeSig(git: Git, commit: string, changeId: string): Promise<string> {
  await git(['cat-file', '-e', `${commit}^{commit}`]);
  const out = await git(['ls-tree', '-r', '-z', commit]);
  if (out.includes('\uFFFD')) throw new UndecodablePaths(commit);
  const record = new RegExp(`^100644 blob [0-9a-f]+\\tzforge-evidence/${reEscape(changeId)}/(${[...RECORD_NAMES.map(reEscape), ...RECORD_PATTERNS].join('|')})$`);
  const records = out.split('\0');
  if (records[records.length - 1] === '') records.pop();
  const kept = records.filter((r) => !record.test(r)).map((r) => r + '\0').join('');
  return createHash('sha256').update(kept, 'utf8').digest('hex');
}

/**
 * A commit zforge made (as the workflow's ci_commits): a `Zforge-*` trailer line anywhere in its message, or a subject
 * starting "zforge: " or "format: ". Every claim, evidence and fix commit of both paths carries a trailer or such a subject.
 */
export function isZforgeMessage(message: string): boolean {
  return /^Zforge-[A-Za-z-]+: /m.test(message) || /^(zforge|format): /.test(message);
}

/**
 * The commits whose checks count for the client's CI (as the workflow's ci_commits): the first-parent commits of `tip`
 * (newest first, not those of `base`, at most 50) that carry the tip's CODE SIG, up to the first commit with other code.
 * `zforge` marks the commits zforge made: their green run never clears a failure (src/checks/state.ts).
 */
export async function ciCommits(git: Git, tip: string, base: string, changeId: string): Promise<CiCommit[]> {
  const tipSig = await codeSig(git, tip, changeId);
  const list = (await git(['rev-list', '--first-parent', '--max-count=50', tip, '--not', base])).split('\n').map((l) => l.trim()).filter((l) => /^[0-9a-f]{40}$/.test(l));
  const out: CiCommit[] = [];
  for (const sha of list) {
    let sig: string;
    try {
      sig = await codeSig(git, sha, changeId);
    } catch {
      break;
    }
    if (sig !== tipSig) break;
    out.push({ sha, ...(isZforgeMessage(await git(['log', '-1', '--format=%B', sha])) ? { zforge: true } : {}) });
  }
  return out;
}

const TRAILER = /^Zforge-Verified-Code: ([0-9a-f]{64}|none)$/;

/** Value of one commit's Zforge-Verified-Code trailer (the last valid line, else none); null when it has none. */
function trailerOf(body: string): string | null {
  const lines = body.split('\n');
  if (!lines.some((l) => l.startsWith('Zforge-Verified-Code: '))) return null;
  const v = lines.map((l) => TRAILER.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  return v.length > 0 ? v[v.length - 1]![1]! : 'none';
}

/**
 * verified_trailer: the newest Zforge-Verified-Code value on the change's own commits up to tip (tip --not base, M1:
 * a commit merged in from the default branch never counts; topological order), or none.
 */
async function verifiedTrailer(git: Git, tip: string, base: string): Promise<string> {
  let body = '';
  try {
    body = await git(['log', '--topo-order', '-1', '--format=%B', '--grep=^Zforge-Verified-Code: ', tip, '--not', base]);
  } catch {
    /* none */
  }
  const v = body.split('\n').map((l) => TRAILER.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  return v.length > 0 ? v[v.length - 1]![1]! : 'none';
}

const isoSeconds = (unix: number): string => new Date(unix * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** verified_since: when CODE SIG `sig` became verified on tip (oldest commit of the unbroken run, hardened; own commits only, M1); null when not. */
async function verifiedSince(git: Git, tip: string, sig: string, base: string): Promise<string | null> {
  let log = '';
  try {
    log = await git(['log', '--topo-order', '-z', '--format=%ct%n%B', tip, '--not', base]);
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
 * As verified_trailer + verified_since: verified iff the newest Zforge-Verified-Code trailer on tip's history equals
 * codeSig(tip); `at` is when that code became verified (null when not verified or unknown).
 */
export async function verifiedAt(git: Git, tip: string, changeId: string, base: string): Promise<{ verified: boolean; at: string | null }> {
  let sig: string;
  try {
    sig = await codeSig(git, tip, changeId);
  } catch (e) {
    if (e instanceof UndecodablePaths) return { verified: false, at: null };
    throw e;
  }
  if ((await verifiedTrailer(git, tip, base)) !== sig) return { verified: false, at: null };
  return { verified: true, at: await verifiedSince(git, tip, sig, base) };
}

/**
 * As own_re: matches the subject of the commits zforge makes for this change. Another open change merged into the branch
 * brings its own such commits, which are not on the default branch: its records must never count for this one.
 */
export const ownSubject = (changeId: string): string =>
  `^zforge: (command for |evidence for |stamp for |usage limit for |ci fix for |update zforge/)${reEscape(changeId)}( |$)`;

/**
 * As path_time: the newest committer date (ISO, seconds, Z) among the commits on tip that touched
 * zforge-evidence/<id>/<file> or that name the file in a Zforge-Evidence-Changed trailer; null when none. The workflow
 * always passes `--not BASE_SHA` (M1: only this change's own commits), and localStage passes `notBase`.
 */
export async function pathTime(git: Git, tip: string, changeId: string, file: 'spec.md' | 'plan.md' | 'ticket.md', notBase?: string): Promise<string | null> {
  // notBase: only this change's own commits (path_time ticket.md --not "$BASE_SHA").
  const range = notBase === undefined ? [tip] : [tip, '--not', notBase];
  const touched = await git(['log', '--format=%ct', ...range, '--', `zforge-evidence/${changeId}/${file}`]);
  const named = await git(['log', '-E', '--all-match', '--format=%ct', `--grep=^Zforge-Evidence-Changed:.* ${file}( |$)`, `--grep=${ownSubject(changeId)}`, ...range]);
  const times = `${touched}\n${named}`.split('\n').filter((l) => l.trim() !== '').map(Number);
  return times.length > 0 ? isoSeconds(Math.max(...times)) : null;
}

/**
 * As ticket_snap: the newest Zforge-Ticket-Sig on this change's own commits (tip --not base, and ownSubject), or null.
 */
export async function ticketSnap(git: Git, tip: string, base: string, changeId: string): Promise<string | null> {
  let body = '';
  try {
    body = await git(['log', '-E', '--all-match', '--topo-order', '-1', '--format=%B', '--grep=^Zforge-Ticket-Sig: ', `--grep=${ownSubject(changeId)}`, tip, '--not', base]);
  } catch {
    /* none */
  }
  const v = body.split('\n').map((l) => /^Zforge-Ticket-Sig: ([0-9a-f]{64})$/.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  return v.length > 0 ? v[v.length - 1]![1]! : null;
}

/** meta.json's tier, or low when it is missing or unreadable (as meta_tier: only ever a floor). */
export function metaTier(read: () => string): Tier {
  try {
    const t = (JSON.parse(read()) as { tier?: unknown } | null)?.tier;
    if (t === 'low' || t === 'medium' || t === 'high') return t;
  } catch {
    /* low */
  }
  return 'low';
}

/**
 * As effective_tier (`classify --pr --issue --floor <meta tier>`): the PR's changed paths, its current and ever-added
 * labels, and the issue's labels. Without a PR the branch's own changed paths (base...tip) stand in for the PR diff
 * (the workflow has no paths then; the diff only ever raises the tier over the no-paths result). Does not rewrite
 * meta.json.
 */
export async function effectiveTier(o: {
  git: Git; gh: Pick<GithubClient, 'changedPaths' | 'labels' | 'labelEvents' | 'issueLabels'>; tip: string; base: string; changeId: string; pr: number | null; config: ZforgeConfig;
  /** meta.json's tier: only ever a floor. */
  meta: Tier;
}): Promise<Tier> {
  let changedPaths: string[] | null = [];
  let labels: string[] = [];
  if (o.pr !== null) {
    changedPaths = await o.gh.changedPaths(o.pr);
    const added = (await o.gh.labelEvents(o.pr)).filter((e) => e.action === 'labeled').map((e) => e.label);
    labels = [...new Set([...(await o.gh.labels(o.pr)), ...added])];
  }
  const issueNo = issueNumberOf(o.changeId);
  if (issueNo !== null) labels = [...new Set([...labels, ...(await o.gh.issueLabels(issueNo))])];
  let tier = classifyRisk(o.config, { changedPaths, labels });
  if (o.pr === null) {
    // The workflow's classify has no paths here; the diff paths may only raise that (a low rule must not lower it).
    const diff = (await o.git(['diff', '--name-only', '-z', '--no-renames', `${o.base}...${o.tip}`])).split('\0').filter(Boolean);
    tier = raiseOnly(tier, classifyRisk(o.config, { changedPaths: diff, labels }));
  }
  return raiseOnly(tier, o.meta);
}

/** As review_commits: the PR review commits that are readable here and whose CODE SIG equals the tip's. */
export async function reviewCommits(git: Git, reviews: Review[], tipSig: string | null, changeId: string): Promise<Set<string>> {
  const out = new Set<string>();
  if (tipSig === null) return out;
  const ids = new Set(reviews.map((r) => r.commitId).filter((c): c is string => typeof c === 'string' && /^[0-9a-f]{40}$/.test(c)));
  for (const c of ids) {
    try {
      if ((await codeSig(git, c, changeId)) === tipSig) out.add(c);
    } catch {
      /* unreadable commit: does not count */
    }
  }
  return out;
}

const MAX_SPEC_PLAN = 5242880;

/** As spec_plan_ok: spec.md / plan.md on tip, when present, are regular files (100644/100755 blobs) of at most 5 MiB. */
async function specPlanOk(git: Git, tip: string, changeId: string): Promise<void> {
  for (const n of ['spec.md', 'plan.md']) {
    const meta = (await git(['ls-tree', tip, '--', `zforge-evidence/${changeId}/${n}`])).trim();
    if (meta === '') continue;
    const [mode, type, blob] = meta.split('\t')[0]!.split(' ');
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) throw new Error(`${n} on ${tip} is not a regular file`);
    if (Number((await git(['cat-file', '-s', blob!])).trim()) > MAX_SPEC_PLAN) throw new Error(`${n} on ${tip} is larger than 5 MiB`);
  }
}

/** The evidence is read from the work tree but its times from commits: the work tree must be tip, unmodified. */
async function atTip(git: Git, tip: string, changeId: string): Promise<void> {
  const head = (await git(['rev-parse', 'HEAD'])).trim();
  const want = (await git(['rev-parse', `${tip}^{commit}`])).trim();
  if (head !== want) throw new Error(`the work tree is not at ${tip} (HEAD is ${head})`);
  if ((await git(['status', '--porcelain', '--', `zforge-evidence/${changeId}`])).trim() !== '') {
    throw new Error(`zforge-evidence/${changeId} has uncommitted changes`);
  }
}

/**
 * The stage CI would run next for this change at `tip`: the effective tier, the trusted facts (as compute_facts, with
 * the code verification, spec/plan and verification times from git) and the authorised gate approvals of the PR
 * (none without a PR), fed to nextStage. `evidenceDir` is the zforge-evidence folder of the work tree `git` runs in,
 * which must be checked out at `tip` with no uncommitted evidence changes (throws otherwise, and when spec.md or
 * plan.md on tip is not a regular file of at most 5 MiB, as the workflow stops).
 */
export async function localStage(o: {
  git: Git;
  gh: GithubClient;
  tip: string;
  base: string;
  changeId: string;
  pr: number | null;
  config: ZforgeConfig;
  evidenceDir: string;
}): Promise<{ stage: Stage; tier: Tier; facts: RunFacts }> {
  const folder: EvidenceFolder = { root: join(o.evidenceDir, o.changeId), changeId: o.changeId };
  await atTip(o.git, o.tip, o.changeId);
  await specPlanOk(o.git, o.tip, o.changeId);
  const tier = await effectiveTier({ ...o, meta: metaTier(() => readFileSync(join(folder.root, 'meta.json'), 'utf8')) });
  const code = await verifiedAt(o.git, o.tip, o.changeId, o.base);
  // As the workflow's facts --code: an AI review record counts only for the tip's code (null: never reviewed).
  const tipSig = await codeSig(o.git, o.tip, o.changeId).catch((e: unknown) => {
    if (e instanceof UndecodablePaths) return null;
    throw e;
  });
  // As evidence_times: the time of the latest record of the ticket on this change's own commits (I1); a spec approval
  // must be later.
  const ticketChangedAt = (await pathTime(o.git, o.tip, o.changeId, 'ticket.md', o.base)) ?? undefined;
  const facts = await deriveFacts({
    ticketChangedAt,
    folder,
    tier,
    config: o.config,
    codeVerified: code.verified,
    specUpdatedAt: (await pathTime(o.git, o.tip, o.changeId, 'spec.md', o.base)) ?? undefined,
    planUpdatedAt: (await pathTime(o.git, o.tip, o.changeId, 'plan.md', o.base)) ?? undefined,
    codeVerifiedAt: code.at ?? undefined,
    code: tipSig ?? undefined,
    review: o.pr === null ? undefined : await (async () => {
      const reviews = await o.gh.reviews(o.pr!);
      return { gh: o.gh, pr: o.pr!, reviews, currentCommits: await reviewCommits(o.git, reviews, tipSig, o.changeId) };
    })(),
  });
  // A local run never gates on the client's CI (no ci input here would read as unknown, so always await-ci): CI does.
  delete facts.ci;
  const approvals = o.pr === null ? [] : await authorisedApprovals(approvalsFromEvents(await o.gh.labelEvents(o.pr)), (l) => o.gh.permission(l), [], specPlanApprovers(o.config));
  const stage = nextStage(requiredGates(o.config, tier), approvals, [WORKFLOW_BOT], facts, tier, o.config.deploy.approval);
  return { stage, tier, facts };
}
