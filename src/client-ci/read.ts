/**
 * The client's own CI, read by trusted code (docs/superpowers/specs/2026-12-20-client-ci-in-the-loop-design.md).
 *
 * What GitHub does here is taken from GitHub's docs and has NOT been seen on the trial repository yet (rows C1 to C14
 * of docs/superpowers/plans/2026-12-20-quality-batch-b.md). In particular: that `skipped` and `neutral` count as passed
 * for a required check (row C10), what a run that waits for approval looks like in the API (here: a run with status
 * `waiting` or conclusion `action_required`; it is `missing`), that a job's id is its check run's id, and that the
 * token of the read job (`checks: read`, `actions: read`) can call these endpoints (row C14).
 *
 * The rule that matters most: an error never becomes `passed`. Every call throws on an API error and so does
 * `readClientCi`; the command then exits 1 and writes no file.
 *
 * Everything the client's CI wrote (job names, titles, summaries, annotations) is data from untrusted code. It is
 * scrubbed and capped here, before it goes into any file, and it never goes on a command line.
 */
import { defang, sliceSafe, unmention } from '../cli/pr-body.js';
import { scrubSecrets } from '../evidence/scrub.js';

export type CheckResult = 'passed' | 'failed' | 'pending' | 'missing';

export interface RunInfo {
  id: number;
  /** `.github/workflows/<file>`, possibly with an `@<ref>` suffix. */
  workflowPath: string;
  event: string;
  status: string;
  conclusion: string | null;
  /** `owner/name` of the head repository; '' when it is gone. */
  headRepo: string;
  url: string | null;
}

export interface JobInfo {
  /** The job's id, which is its check run's id. */
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
  startedAt: string | null;
}

export interface CheckOutput {
  title: string;
  summary: string;
  annotations: { path: string; line: number; message: string }[];
}

/** The three calls the read needs; `GhCliClient` has them. Each follows every page and throws on an API error. */
export interface ClientCiApi {
  workflowRuns(sha: string): Promise<RunInfo[]>;
  runJobs(runId: number): Promise<JobInfo[]>;
  annotations(checkRunId: number): Promise<CheckOutput>;
}

export interface CheckRead {
  workflow: string;
  job: string;
  result: CheckResult;
  commit: string | null;
  url: string | null;
  startedAt: string | null;
  title: string;
  summary: string;
  annotations: { path: string; line: number; message: string }[];
  /** The same check on the default branch's tip, by the same rules. */
  onDefault: CheckResult;
  defaultCommit: string;
}

/** Caps for text the client's CI wrote (the same sizes as the human findings: 2,000 characters, 50 annotations). */
export const CI_CAPS = { title: 200, summary: 2000, message: 2000, path: 300, annotations: 50, url: 500 } as const;

/**
 * Untrusted text made safe to keep and show: secrets scrubbed, control characters, line separators and bidi overrides
 * out, no mention, no raw HTML, no closing keyword or issue link, no workflow command at a line start, capped. One line
 * unless `multiline` (then line breaks stay, and runs of blank lines are cut to one).
 */
export function cleanCiText(s: string, cap: number, multiline: boolean): string {
  // Invisible and bidi characters go FIRST: a token with one inside would otherwise escape the scrub and be joined back.
  let t = scrubSecrets(
    s
      .normalize('NFKC')
      .replace(/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\u2060\ufeff]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u2028\u2029]/g, '\n')
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' '),
  );
  t = multiline ? t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n') : t.replace(/\s+/g, ' ');
  t = unmention(defang(t)).replace(/`/g, "'");
  t = t.replace(/^(\s*)::/gm, '$1: :');
  // Once more at the end: nothing the steps above did may have put a token back together.
  return scrubSecrets(sliceSafe(t.trim(), cap));
}

const SAFE_URL = /^https:\/\/([A-Za-z0-9.-]+)\/[^\s\u0000-\u001f\u007f]*$/;
/** A link kept only when it is https and on `host` (github.com, or the GitHub Enterprise host of this server). */
export function safeUrl(u: string | null, host = 'github.com'): string | null {
  if (u === null || u.length > CI_CAPS.url) return null;
  const m = SAFE_URL.exec(u);
  return m !== null && m[1]!.toLowerCase() === host.toLowerCase() ? u : null;
}

/**
 * A job's own answer. `success`, `neutral` and `skipped` are passed (GitHub's docs say a required check with `skipped`
 * or `neutral` counts as passed; not yet seen: row C10). A job still going is pending. Any answer not named here is
 * `missing`, so it can never pass.
 */
export function jobResult(status: string, conclusion: string | null): CheckResult {
  if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(status)) return 'pending';
  if (status !== 'completed') return 'missing';
  switch (conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return 'passed';
    case 'failure':
    case 'timed_out':
    case 'cancelled':
    case 'action_required':
      return 'failed';
    default:
      return 'missing';
  }
}

/** A run that waits for a person's approval has no answer yet (its jobs, if any, are not results). */
const waitsForApproval = (r: RunInfo): boolean => r.status === 'waiting' || r.conclusion === 'action_required';

const RANK: Record<CheckResult, number> = { failed: 3, pending: 2, passed: 1, missing: 0 };

interface Answer {
  result: CheckResult;
  commit: string | null;
  job: JobInfo | null;
}
const NONE: Answer = { result: 'missing', commit: null, job: null };

export interface ReadOptions {
  checks: { workflow: string; job: string }[];
  /** The change's own commits, newest first, each with its CODE SIG. */
  commits: { sha: string; codeSig: string }[];
  defaultTip: string;
  /** `owner/name` of this repository. */
  repo: string;
  gh: ClientCiApi;
  /** The GitHub host links must be on (default github.com). */
  host?: string;
}

/**
 * One result per named check, for the verified code (the commits that share the tip's CODE SIG) and, apart, for the
 * default branch's tip. Per name it stops at the first commit that has an answer. Rejects on any API error.
 */
export async function readClientCi(o: ReadOptions): Promise<CheckRead[]> {
  const repo = o.repo.toLowerCase();
  const runsAt = new Map<string, Promise<RunInfo[]>>();
  const jobsOf = new Map<number, Promise<JobInfo[]>>();
  const runs = (sha: string): Promise<RunInfo[]> => {
    if (!runsAt.has(sha)) runsAt.set(sha, o.gh.workflowRuns(sha));
    return runsAt.get(sha)!;
  };
  const jobs = (id: number): Promise<JobInfo[]> => {
    if (!jobsOf.has(id)) jobsOf.set(id, o.gh.runJobs(id));
    return jobsOf.get(id)!;
  };

  async function answerAt(sha: string, c: { workflow: string; job: string }): Promise<Answer> {
    const wanted = `.github/workflows/${c.workflow}`;
    let best: Answer = NONE;
    for (const r of await runs(sha)) {
      if (r.workflowPath.split('@')[0] !== wanted) continue;
      if (r.event !== 'pull_request' && r.event !== 'push') continue;
      if (r.headRepo.toLowerCase() !== repo) continue;
      if (waitsForApproval(r)) continue;
      for (const j of await jobs(r.id)) {
        if (j.name !== c.job) continue;
        const result = jobResult(j.status, j.conclusion);
        if (result === 'missing') continue;
        if (RANK[result] > RANK[best.result] || (RANK[result] === RANK[best.result] && (j.startedAt ?? '') > (best.job?.startedAt ?? ''))) best = { result, commit: sha, job: j };
      }
    }
    return best;
  }

  async function answer(shas: string[], c: { workflow: string; job: string }): Promise<Answer> {
    for (const sha of shas) {
      const a = await answerAt(sha, c);
      if (a.result !== 'missing') return a;
    }
    return NONE;
  }

  // Only the tip's own CODE SIG counts: stop at the first commit that has another.
  const sig = o.commits[0]?.codeSig;
  const shas: string[] = [];
  for (const k of o.commits) {
    if (k.codeSig !== sig) break;
    shas.push(k.sha);
  }

  const out: CheckRead[] = [];
  for (const c of o.checks) {
    const own = await answer(shas, c);
    const def = await answer([o.defaultTip], c);
    let title = '';
    let summary = '';
    let annotations: CheckRead['annotations'] = [];
    if (own.result === 'failed' && own.job !== null) {
      const x = await o.gh.annotations(own.job.id);
      title = cleanCiText(x.title, CI_CAPS.title, false);
      summary = cleanCiText(x.summary, CI_CAPS.summary, true);
      annotations = x.annotations.slice(0, CI_CAPS.annotations).map((a) => ({
        path: cleanCiText(a.path, CI_CAPS.path, false),
        line: Number.isInteger(a.line) && a.line > 0 ? a.line : 1,
        message: cleanCiText(a.message, CI_CAPS.message, true),
      }));
    }
    out.push({
      workflow: c.workflow,
      job: c.job,
      result: own.result,
      commit: own.commit,
      url: safeUrl(own.job?.url ?? null, o.host),
      startedAt: own.job?.startedAt ?? null,
      title,
      summary,
      annotations,
      onDefault: def.result,
      defaultCommit: o.defaultTip,
    });
  }
  return out;
}

/**
 * `validate-config --remote`: a warning for each named check that has no result on the default branch's tip (a name that
 * is misspelled, a workflow with a `paths` filter, or a file the default branch does not have yet). It waits for ever
 * on a change otherwise. Rejects on an API error (the caller turns that into "could not check").
 */
export async function missingOnDefaultWarnings(o: { checks: { workflow: string; job: string }[]; defaultTip: string; repo: string; gh: ClientCiApi }): Promise<string[]> {
  const reads = await readClientCi({ checks: o.checks, commits: [{ sha: o.defaultTip, codeSig: '-' }], defaultTip: o.defaultTip, repo: o.repo, gh: o.gh });
  return reads
    .filter((r) => r.onDefault === 'missing')
    .map((r) => `clientCi: ${r.workflow} job "${r.job}" has no result on the default branch's tip (${o.defaultTip.slice(0, 7)}); a change that names it waits for ever unless the name is wrong here or the check is overridden`);
}
