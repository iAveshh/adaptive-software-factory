import { approvalsFromEvents, isBotLogin, labelEventsFromRest, REVOKE_MARKER, type RestLabelEvent, type RestReview, WORKFLOW_BOT } from '../github/client.js';
import type { ChangeView, PullSummary, RawComment, RawCommit, RawRun } from './change.js';
import { costOf, fromRepo, later, MARKERS, newestMarked, notFound } from './change.js';
import type { ReadClient } from './github.js';
import { GithubReadError } from './github.js';
import { factsFromCommits, parseCommits } from './trailers.js';

export interface ClosedChange {
  pr: number;
  mergedAt: string | null;
  ticketAt: string;
  costUsd: number | null;
  waits: { from: string; to: string }[];
  agentRuns: { from: string; to: string }[];
}

export interface Health {
  windowDays: 14;
  merged: number;
  mergedPrior: number;
  medianTicketToMergeMs: number | null;
  /** Of the tracked time (waits on people plus agent runs) of changes with both, the share spent waiting on people: not a share of lead time. */
  waitingShare: number | null;
  costTotal: number;
  costPerChange: number | null;
  costMissing: number;
  splitLeftOut: number;
  enoughHistory: boolean;
  attention: ChangeView[];
}

const DAY = 24 * 3600_000;
const WINDOW = 14 * DAY;
const MIN_MERGED = 3;
const PAGE = 100;

const t = (s: string | null | undefined): number => (s ? Date.parse(s) : NaN);
type RawRunTimes = RawRun & { run_started_at?: string };
type Span = { from: string; to: string };

/** Each start paired with the first end after it; starts that share an end count once (the earliest). */
function pair(starts: string[], ends: string[]): Span[] {
  const ordered = (xs: string[]) => xs.filter((x) => !Number.isNaN(t(x))).sort((a, b) => t(a) - t(b));
  const e = ordered(ends);
  const out = new Map<string, Span>();
  for (const from of ordered(starts)) {
    const to = e.find((x) => t(x) > t(from));
    if (to !== undefined && !out.has(to)) out.set(to, { from, to });
  }
  return [...out.values()];
}

const allMarked = (comments: RawComment[], marker: string): string[] =>
  comments.filter((m) => m.body?.includes(marker)).map((m) => m.created_at);

/** One closed factory pull request: when its ticket opened, what it cost, how long it waited on people and how long the agent worked. */
async function readOne(c: ReadClient, repo: string, pr: PullSummary): Promise<ClosedChange> {
  const base = `/repos/${repo}`;
  const n = pr.number;
  const id = pr.head.ref.replace(/^factory\//, '');
  const issue = /^issue-(\d+)$/.exec(id)?.[1];
  const costPath = `${base}/contents/factory-evidence/${encodeURIComponent(id)}/cost.json?ref=${encodeURIComponent(pr.head.sha)}`;
  const [rawCommits, rawEvents, rawReviews, comments, runs, issueData, cost] = await Promise.all([
    c.getAll<RawCommit>(`${base}/pulls/${n}/commits`),
    c.getAll<RestLabelEvent>(`${base}/issues/${n}/events`),
    c.getAll<RestReview>(`${base}/pulls/${n}/reviews`),
    c.getAll<RawComment>(`${base}/issues/${n}/comments`),
    c.get<{ workflow_runs?: RawRunTimes[] }>(`${base}/actions/workflows/factory.yml/runs?branch=${encodeURIComponent(pr.head.ref)}&per_page=${PAGE}`),
    issue === undefined ? null : c.get<{ created_at?: string }>(`${base}/issues/${issue}`).catch(notFound),
    c
      .get<{ content?: string; encoding?: string }>(costPath)
      .then(({ data }) => (data?.encoding === 'base64' && typeof data.content === 'string' ? (JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')) as unknown) : undefined))
      .catch((e) => {
        if ((e instanceof GithubReadError && e.status === 404) || e instanceof SyntaxError) return undefined;
        throw e;
      }),
  ]);

  const facts = factsFromCommits(parseCommits(rawCommits), undefined);
  // As change.ts: a revocation makes every earlier approval stale, so the wait restarts there.
  const revoked = newestMarked(comments, REVOKE_MARKER, WORKFLOW_BOT);
  if (revoked !== null) {
    facts.specUpdatedAt = later(facts.specUpdatedAt, revoked);
    facts.planUpdatedAt = later(facts.planUpdatedAt, revoked);
  }
  const labelEvents = labelEventsFromRest(rawEvents);
  const humanLabeled = (label: string): string[] =>
    labelEvents.filter((e) => e.label === label && e.action === 'labeled' && e.actor !== '' && !isBotLogin(e.actor) && e.createdAt).map((e) => e.createdAt!);
  const approvedReviews = rawReviews.filter((r) => r.state === 'APPROVED' && r.user?.login && !isBotLogin(r.user.login) && r.submitted_at).map((r) => r.submitted_at!);

  const waits = [
    ...pair(facts.specUpdatedAt ? [facts.specUpdatedAt] : [], humanLabeled('factory:spec-approved')),
    ...pair(facts.planUpdatedAt ? [facts.planUpdatedAt] : [], humanLabeled('factory:plan-approved')),
    ...pair(allMarked(comments, MARKERS['await-review']!), approvedReviews),
    ...pair(allMarked(comments, MARKERS['await-deploy-approval']!), humanLabeled('factory:deploy-approved')),
  ].sort((a, b) => t(a.from) - t(b.from));

  const agentRuns = (runs.data.workflow_runs ?? [])
    .filter((r) => r.status === 'completed' && !isBotLogin(r.triggering_actor?.login ?? r.actor?.login ?? ''))
    .filter((r) => !Number.isNaN(t(r.run_started_at)) && t(r.updated_at) >= t(r.run_started_at))
    .map((r) => ({ from: r.run_started_at!, to: r.updated_at }))
    .sort((a, b) => t(a.from) - t(b.from));

  return {
    pr: n,
    mergedAt: pr.merged_at,
    ticketAt: issueData?.data?.created_at ?? pr.created_at,
    costUsd: costOf(cost),
    waits,
    agentRuns,
  };
}

/** Closed `factory/*` pull requests of the repository itself (not forks) updated since `since`, newest update first, read for the figures. */
export async function readClosed(c: ReadClient, repo: string, since: string): Promise<ClosedChange[]> {
  const prs: PullSummary[] = [];
  for (let page = 1; ; page++) {
    const { data } = await c.get<PullSummary[]>(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`);
    if (!Array.isArray(data)) throw new GithubReadError(0, 'GitHub list read of closed pull requests did not return an array');
    prs.push(...data.filter((p) => t(p.updated_at) >= t(since)));
    // Sorted by update time: a page that reaches before `since`, or a short one, is the last.
    if (data.length < PAGE || data.some((p) => t(p.updated_at) < t(since))) break;
  }
  const factory = prs.filter((p) => p.head.ref.startsWith('factory/') && fromRepo(p, repo));
  const out: ClosedChange[] = [];
  for (const p of factory) out.push(await readOne(c, repo, p));
  return out;
}

const sum = (spans: Span[]): number => spans.reduce((s, x) => s + Math.max(0, t(x.to) - t(x.from)), 0);
const cents = (x: number): number => Math.round(x * 1e6) / 1e6;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The health figures for the last 14 days, from the closed changes and the open ones. */
export function computeHealth(closed: ClosedChange[], open: ChangeView[], now: number): Health {
  const mergedAt = (c: ClosedChange): number => (c.mergedAt === null ? NaN : t(c.mergedAt));
  const inWindow = closed.filter((c) => mergedAt(c) > now - WINDOW && mergedAt(c) <= now);
  const prior = closed.filter((c) => mergedAt(c) > now - 2 * WINDOW && mergedAt(c) <= now - WINDOW);
  const enoughHistory = inWindow.length >= MIN_MERGED;

  const split = inWindow.filter((c) => c.waits.length > 0 && c.agentRuns.length > 0);
  const waits = split.reduce((s, c) => s + sum(c.waits), 0);
  const runs = split.reduce((s, c) => s + sum(c.agentRuns), 0);
  const costs = inWindow.map((c) => c.costUsd).filter((x): x is number => x !== null);
  const costTotal = cents(costs.reduce((s, x) => s + x, 0));

  const waitingFirst = (a: ChangeView, b: ChangeView): number => t(a.waitingSince) - t(b.waitingSince) || 0;
  const attention = [
    ...open.filter((c) => c.status === 'waiting').sort((a, b) => (Number.isNaN(t(a.waitingSince)) ? 1 : Number.isNaN(t(b.waitingSince)) ? -1 : waitingFirst(a, b))),
    ...open.filter((c) => c.status === 'failed').sort((a, b) => t(b.updatedAt) - t(a.updatedAt)),
  ];

  return {
    windowDays: 14,
    merged: inWindow.length,
    mergedPrior: prior.length,
    medianTicketToMergeMs: enoughHistory ? median(inWindow.map((c) => mergedAt(c) - t(c.ticketAt)).filter((x) => !Number.isNaN(x))) : null,
    waitingShare: enoughHistory && split.length > 0 && waits + runs > 0 ? waits / (waits + runs) : null,
    costTotal,
    costPerChange: costs.length > 0 ? costTotal / costs.length : null,
    costMissing: inWindow.length - costs.length,
    splitLeftOut: inWindow.length - split.length,
    enoughHistory,
    attention,
  };
}
