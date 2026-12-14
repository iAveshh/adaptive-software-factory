import { parseConfig } from '../config/load.js';
import type { FactoryConfig, Tier } from '../config/schema.js';
import { nextStage, requiredGates, type Stage } from '../gates/gates.js';
import { approvalsFromEvents, labelEventsFromRest, reviewApproved, reviewsFromRest, type RestLabelEvent, type RestReview } from '../github/client.js';
import { GithubReadError, type ReadClient } from './github.js';
import { factsFromCommits, parseCommits } from './trailers.js';

export type Status = 'agent' | 'waiting' | 'failed' | 'done';

/** What a card shows for one factory pull request. */
export interface ChangeView {
  pr: number;
  id: string;
  title: string;
  url: string;
  issue: number | null;
  issueAuthor: string | null;
  stage: Stage | 'pending-deployment';
  status: Status;
  waitingSince: string | null;
  tests: 'passed' | 'failed' | 'unknown';
  verdict: string;
  costUsd: number | null;
  deployed: boolean | null;
  tier: Tier;
  branch: string;
  updatedAt: string;
}

/** The fields of a REST pull request list item that a change needs. */
export interface PullSummary {
  number: number;
  title: string;
  html_url: string;
  head: { ref: string; sha: string };
  updated_at: string;
  created_at: string;
  merged_at: string | null;
  state: string;
}

type RawCommit = { sha: string; commit: { message: string; committer: { date: string } } };
type RawRun = { id: number; status: string; conclusion: string | null; updated_at: string };
type RawComment = { body?: string; created_at: string };

const WAITING_STAGES: ReadonlySet<string> = new Set(['await-spec-approval', 'await-plan-approval', 'await-review', 'await-deploy-approval']);
const TIERS: readonly string[] = ['low', 'medium', 'high'];
const MARKERS: Partial<Record<Stage, string>> = {
  'await-review': '<!-- factory:await-review',
  'await-deploy-approval': '<!-- factory:await-deploy-approval',
};

/** A JSON evidence file at `ref`: undefined when it is missing (404) or not valid JSON. */
async function evidence(c: ReadClient, repo: string, id: string, name: string, ref: string): Promise<unknown> {
  try {
    const { data } = await c.get<{ content?: string; encoding?: string }>(
      `/repos/${repo}/contents/factory-evidence/${id}/${name}?ref=${ref}`,
    );
    if (typeof data?.content !== 'string' || data.encoding !== 'base64') return undefined;
    return JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
  } catch (e) {
    if (e instanceof GithubReadError && e.status === 404) return undefined;
    if (e instanceof SyntaxError) return undefined;
    throw e;
  }
}

/** A 404 (deleted or transferred issue) reads as nothing; any other failure is thrown. */
const notFound = (e: unknown): null => {
  if (e instanceof GithubReadError && e.status === 404) return null;
  throw e;
};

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
  const { data } = await c.get<{ content: string }>(`/repos/${repo}/contents/factory.yaml?ref=${encodeURIComponent(defaultBranch)}`);
  return parseConfig(Buffer.from(data.content, 'base64').toString('utf8'), `${repo}:factory.yaml`);
}

/** One factory pull request as a card shows it: its stage by the factory's own rule, and its evidence. */
export async function readChange(c: ReadClient, repo: string, pr: PullSummary, cfg: FactoryConfig): Promise<ChangeView> {
  const base = `/repos/${repo}`;
  const n = pr.number;
  const id = pr.head.ref.replace(/^factory\//, '');
  const issueMatch = /^issue-(\d+)$/.exec(id);
  const issue = issueMatch ? Number(issueMatch[1]) : null;
  const file = (name: string) => evidence(c, repo, id, name, pr.head.sha);

  const [rawCommits, rawEvents, rawReviews, runs, meta, testResult, checkpoints, cost, deploy, issueData] = await Promise.all([
    c.getAll<RawCommit>(`${base}/pulls/${n}/commits`),
    c.getAll<RestLabelEvent>(`${base}/issues/${n}/events`),
    c.getAll<RestReview>(`${base}/pulls/${n}/reviews`),
    c.get<{ workflow_runs?: RawRun[] }>(`${base}/actions/workflows/factory.yml/runs?branch=${encodeURIComponent(pr.head.ref)}&per_page=1`),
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
  facts.reviewApproved = reviewApproved(reviewsFromRest(rawReviews), cfg.reviewers);
  let stage: ChangeView['stage'] = nextStage(
    requiredGates(cfg, tier),
    approvalsFromEvents(labelEventsFromRest(rawEvents)),
    [],
    facts,
    tier,
    cfg.deploy.approval,
  );

  let status: Status = WAITING_STAGES.has(stage) ? 'waiting' : stage === 'done' ? 'done' : 'agent';
  let waitingSince: string | null = null;
  const run = runs.data.workflow_runs?.[0];
  const newestCommit = commits.length > 0 ? commits[commits.length - 1].at : null;
  if (run && (run.status === 'in_progress' || run.status === 'queued')) {
    status = 'agent';
  } else if (run && run.status === 'waiting' && (await c.getAll<unknown>(`${base}/actions/runs/${run.id}/pending_deployments`)).length > 0) {
    stage = 'pending-deployment';
    status = 'waiting';
    waitingSince = run.updated_at;
  } else if (run && run.status === 'completed' && run.conclusion === 'failure' && (newestCommit === null || Date.parse(run.updated_at) > Date.parse(newestCommit))) {
    status = 'failed';
  }

  if (stage === 'await-spec-approval') waitingSince = facts.specUpdatedAt ?? null;
  else if (stage === 'await-plan-approval') waitingSince = facts.planUpdatedAt ?? null;
  else if (stage === 'await-review' || stage === 'await-deploy-approval') {
    const marker = MARKERS[stage]!;
    const comments = await c.getAll<RawComment>(`${base}/issues/${n}/comments`);
    const marked = comments.filter((m) => m.body?.includes(marker)).map((m) => m.created_at);
    waitingSince = marked.sort((a, b) => Date.parse(a) - Date.parse(b)).pop() ?? null;
  }

  const costUsd = (cost as { costUsd?: unknown } | undefined)?.costUsd;
  const issueInfo = issueData?.data;
  return {
    pr: n,
    id,
    title: (issueInfo && typeof issueInfo.title === 'string' ? issueInfo.title : null) ?? pr.title,
    url: pr.html_url,
    issue,
    issueAuthor: issueInfo?.user?.login ?? null,
    stage,
    status,
    waitingSince,
    tests: testsOf(testResult),
    verdict: verdictOf(checkpoints),
    costUsd: typeof costUsd === 'number' ? costUsd : null,
    deployed: deploy === undefined ? null : (deploy as { success?: unknown } | null)?.success === true,
    tier,
    branch: pr.head.ref,
    updatedAt: pr.updated_at,
  };
}
