import { ConfigError, parseConfig } from '../config/load.js';
import type { FactoryConfig, Tier } from '../config/schema.js';
import { nextStage, requiredGates } from '../gates/gates.js';
import {
  approvalsFromEvents,
  isBotLogin,
  labelEventsFromRest,
  REVOKE_MARKER,
  reviewApproved,
  reviewsFromRest,
  type RestLabelEvent,
  type RestReview,
  WORKFLOW_BOT,
} from '../github/client.js';
import { GithubReadError, type ReadClient } from './github.js';
import { buildTimeline, type Current, MARKERS, type RawComment, type RawRun, type Row, type Status, type TimelineEntry, type ViewStage } from './timeline.js';
import { currentCodeCommits, factsFromCommits, parseCommits } from './trailers.js';

export { MARKERS, type Status } from './timeline.js';

/** What a card shows for one factory pull request. */
export interface ChangeView {
  pr: number;
  id: string;
  title: string;
  url: string;
  issue: number | null;
  issueAuthor: string | null;
  stage: ViewStage;
  status: Status;
  waitingSince: string | null;
  tests: 'passed' | 'failed' | 'unknown';
  verdict: string;
  costUsd: number | null;
  deployed: boolean | null;
  tier: Tier;
  branch: string;
  updatedAt: string;
  timeline: TimelineEntry[];
  current: Current;
  /** The ticket opener, or the pull request's author. */
  owner: string | null;
  /** When the newest workflow run a person started began; null (or absent) when there is none. */
  lastRunAt?: string | null;
}

/** The fields of a REST pull request list item that a change needs. */
export interface PullSummary {
  number: number;
  title: string;
  html_url: string;
  head: { ref: string; sha: string; repo?: { full_name?: string } | null };
  updated_at: string;
  created_at: string;
  merged_at: string | null;
  state: string;
  labels?: { name?: string }[];
  user?: { login?: string } | null;
}

export type RawCommit = { sha: string; commit: { message: string; committer: { date: string } } };
export type { Login, RawComment, RawRun } from './timeline.js';

/** Runs looked at to find the latest one a person started (each factory bot push adds an empty run). */
const RUNS_PAGE = 20;

const WAITING_STAGES: ReadonlySet<string> = new Set(['await-spec-approval', 'await-plan-approval', 'await-review', 'await-deploy-approval']);
const TIERS: readonly string[] = ['low', 'medium', 'high'];

/** A JSON evidence file at `ref`: undefined when it is missing (404) or not valid JSON. */
export async function evidence(c: ReadClient, repo: string, id: string, name: string, ref: string): Promise<unknown> {
  try {
    const { data } = await c.get<{ content?: string; encoding?: string }>(
      `/repos/${repo}/contents/factory-evidence/${encodeURIComponent(id)}/${name}?ref=${encodeURIComponent(ref)}`,
    );
    if (typeof data?.content !== 'string' || data.encoding !== 'base64') return undefined;
    return JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
  } catch (e) {
    if (e instanceof GithubReadError && e.status === 404) return undefined;
    if (e instanceof SyntaxError) return undefined;
    throw e;
  }
}

/** The pull request's branch lives in `repo` itself: fork pull requests (and those of deleted forks) are not factory changes. */
export const fromRepo = (pr: PullSummary, repo: string): boolean =>
  typeof pr.head.repo?.full_name === 'string' && pr.head.repo.full_name.toLowerCase() === repo.toLowerCase();

/** `cost.json`'s cost: null when it is missing, not a number, or says it was not reported. */
export function costOf(cost: unknown): number | null {
  const c = cost as { costUsd?: unknown; reported?: unknown } | undefined | null;
  if (c?.reported === false) return null;
  return typeof c?.costUsd === 'number' ? c.costUsd : null;
}

/** A read refused with 403 or 404 (no permission for that endpoint, or gone) gives `fallback`; any other failure is thrown. */
const refused = <T>(fallback: T) => (e: unknown): T => {
  if (e instanceof GithubReadError && (e.status === 403 || e.status === 404)) return fallback;
  throw e;
};

/** A 404 (deleted or transferred issue) reads as nothing; any other failure is thrown. */
export const notFound = (e: unknown): null => {
  if (e instanceof GithubReadError && e.status === 404) return null;
  throw e;
};

export const later = (a: string | undefined, b: string): string => (a !== undefined && Date.parse(a) >= Date.parse(b) ? a : b);

/** The newest of the comments that contain `marker`, optionally only those by `author`. */
export const newestMarked = (comments: RawComment[], marker: string, author?: string): string | null =>
  comments
    .filter((m) => m.body?.includes(marker) && (author === undefined || m.user?.login === author) && !Number.isNaN(Date.parse(m.created_at)))
    .map((m) => m.created_at)
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .pop() ?? null;

const VERDICT = /^(APPROVE|CONCERNS|BLOCK\w*|REJECT\w*)/i;

function verdictOf(checkpoints: unknown): string {
  if (!Array.isArray(checkpoints)) return 'see review';
  const entry = [...checkpoints].reverse().find((e) => e?.id === 'pre-deploy' || e?.id === 'pre-done');
  const summary = typeof entry?.summary === 'string' ? entry.summary.trim().replace(/^Reviewer verdict\s+/i, '') : '';
  return VERDICT.exec(summary)?.[1].toUpperCase() ?? 'see review';
}

function testsOf(result: unknown): ChangeView['tests'] {
  const code = (result as { exitCode?: unknown } | undefined)?.exitCode;
  return typeof code !== 'number' ? 'unknown' : code === 0 ? 'passed' : 'failed';
}

/** factory.yaml from the default branch. */
export async function readConfig(c: ReadClient, repo: string, defaultBranch: string): Promise<FactoryConfig> {
  const { data } = await c.get<{ content?: unknown } | null>(`/repos/${repo}/contents/factory.yaml?ref=${encodeURIComponent(defaultBranch)}`);
  if (typeof data?.content !== 'string') throw new ConfigError(`Cannot read config ${repo}:factory.yaml: GitHub returned no file content`);
  return parseConfig(Buffer.from(data.content, 'base64').toString('utf8'), `${repo}:factory.yaml`);
}

/** One factory pull request as a card shows it: its stage by the factory's own rule, and its evidence. */
export async function readChange(c: ReadClient, repo: string, pr: PullSummary, cfg: FactoryConfig, now: number = Date.now()): Promise<ChangeView> {
  const base = `/repos/${repo}`;
  const n = pr.number;
  const id = pr.head.ref.replace(/^factory\//, '');
  const issueMatch = /^issue-(\d+)$/.exec(id);
  const issue = issueMatch ? Number(issueMatch[1]) : null;
  const file = (name: string) => evidence(c, repo, id, name, pr.head.sha);

  const [rawCommits, rawEvents, rawReviews, comments, runs, meta, testResult, checkpoints, cost, deploy, issueData] = await Promise.all([
    c.getAll<RawCommit>(`${base}/pulls/${n}/commits`),
    c.getAll<RestLabelEvent>(`${base}/issues/${n}/events`),
    c.getAll<RestReview>(`${base}/pulls/${n}/reviews`),
    c.getAll<RawComment>(`${base}/issues/${n}/comments`),
    c
      .get<{ workflow_runs?: RawRun[] }>(`${base}/actions/workflows/factory.yml/runs?branch=${encodeURIComponent(pr.head.ref)}&per_page=${RUNS_PAGE}`)
      .catch(refused({ data: { workflow_runs: [] as RawRun[] } })),
    file('meta.json'),
    file('test-result.json'),
    file('checkpoints.json'),
    file('cost.json'),
    file('deploy.json'),
    issue === null ? null : c.get<{ title?: string; user?: { login?: string } | null }>(`${base}/issues/${issue}`).catch(notFound),
  ]);

  const metaTier = (meta as { tier?: unknown } | undefined)?.tier;
  const tier: Tier = typeof metaTier === 'string' && TIERS.includes(metaTier) ? (metaTier as Tier) : cfg.tiers.default;
  const commits = parseCommits(rawCommits);
  const facts = factsFromCommits(commits, deploy);
  // As the factory: an approval counts only on a commit that carries the head's code (no code pushed after it).
  facts.reviewApproved = reviewApproved(reviewsFromRest(rawReviews), cfg.reviewers, currentCodeCommits(commits));
  // As src/cli/facts.ts: every approval older than the workflow's newest revocation comment is stale.
  const revoked = newestMarked(comments, REVOKE_MARKER, WORKFLOW_BOT);
  if (revoked !== null) {
    facts.specUpdatedAt = later(facts.specUpdatedAt, revoked);
    facts.planUpdatedAt = later(facts.planUpdatedAt, revoked);
    if (facts.deployUpdatedAt !== undefined) facts.deployUpdatedAt = later(facts.deployUpdatedAt, revoked);
  }
  const gates = requiredGates(cfg, tier);
  const labelEvents = labelEventsFromRest(rawEvents);
  let stage: ChangeView['stage'] = nextStage(
    gates,
    approvalsFromEvents(labelEvents),
    [],
    facts,
    tier,
    cfg.deploy.approval,
  );

  let status: Status = WAITING_STAGES.has(stage) ? 'waiting' : stage === 'done' ? 'done' : 'agent';
  let waitingSince: string | null = null;
  // Runs a bot triggered (the empty runs GitHub creates for the factory's own pushes) say nothing about the change.
  const run = runs.data.workflow_runs?.find((r) => !isBotLogin(r.triggering_actor?.login ?? r.actor?.login ?? ''));
  const newestCommit = commits.length > 0 ? commits[commits.length - 1].at : null;
  const closed = pr.state === 'closed' || pr.merged_at !== null;
  if (closed) {
    // A closed or merged change is finished: no run can make it failed or at work.
    status = 'done';
  } else if (run && (run.status === 'in_progress' || run.status === 'queued')) {
    status = 'agent';
  } else if (run && run.status === 'waiting' && (await c.getAll<unknown>(`${base}/actions/runs/${run.id}/pending_deployments`).catch(refused([]))).length > 0) {
    stage = 'pending-deployment';
    status = 'waiting';
    waitingSince = run.updated_at;
  } else if (run && run.status === 'completed' && run.conclusion === 'failure' && (newestCommit === null || Date.parse(run.updated_at) > Date.parse(newestCommit))) {
    status = 'failed';
  }

  // Only a change waiting on a person has a waiting time; a pending deployment keeps the run's.
  if (status !== 'waiting') waitingSince = null;
  else if (stage === 'await-spec-approval') waitingSince = facts.specUpdatedAt ?? null;
  else if (stage === 'await-plan-approval') waitingSince = facts.planUpdatedAt ?? null;
  else if (stage === 'await-review' || stage === 'await-deploy-approval') waitingSince = newestMarked(comments, MARKERS[stage]!);

  const issueInfo = issueData?.data;
  // Every change drafts a spec and a plan, builds and verifies; only a deploy gate makes the deploy stage happen.
  const needed = new Set<Row>(['spec', 'plan', 'build', 'verify']);
  if (gates.includes('deploy')) needed.add('deploy');
  const { timeline, current } = buildTimeline({
    commits,
    runs: runs.data.workflow_runs ?? [],
    labelEvents,
    reviews: rawReviews,
    comments,
    stage,
    status,
    waitingSince,
    reviewers: cfg.reviewers,
    needed,
    local: pr.labels?.some((l) => l.name === 'factory:local') ?? false,
    updatedAt: pr.updated_at,
    now,
  });
  const issueAuthor = issueInfo?.user?.login ?? null;
  return {
    pr: n,
    id,
    title: (issueInfo && typeof issueInfo.title === 'string' ? issueInfo.title : null) ?? pr.title,
    url: pr.html_url,
    issue,
    issueAuthor,
    stage,
    status,
    waitingSince,
    tests: testsOf(testResult),
    verdict: verdictOf(checkpoints),
    costUsd: costOf(cost),
    deployed: deploy === undefined ? null : (deploy as { success?: unknown } | null)?.success === true,
    tier,
    branch: pr.head.ref,
    updatedAt: pr.updated_at,
    timeline,
    current,
    owner: issueAuthor ?? pr.user?.login ?? null,
    lastRunAt: run?.run_started_at && !Number.isNaN(Date.parse(run.run_started_at)) ? run.run_started_at : null,
  };
}
