import { approvalsFromEvents, isBotLogin, labelEventsFromRest, type RestLabelEvent, type RestReview } from '../github/client.js';
import type { Identity } from '../github/identity.js';
import type { ChangeView, PullSummary, RawComment, RawCommit, RawRun } from './change.js';
import { costOf, costRecordOf, evidence as evidenceFile, fromRepo, later, MARKERS, newestMarked, newestRevocation, notFound, spendOf, usageLimitOf } from './change.js';
import type { CostRecord } from '../evidence/cost.js';
import { dollarsOf, totalOf, type Spend } from '../evidence/spend.js';
import type { ReadClient } from './github.js';
import { GithubReadError, isRateLimitError } from './github.js';
import { checksLocalCommit, pair, type Row, ROWS, rowOfRun, type Span } from './timeline.js';
import { parseReviewRecord, REVIEW_RECORD } from '../review/records.js';
import { extraRunsOf, factsFromCommits, parseCommits } from './trailers.js';

/** The approvals a change can wait at, in gate order. */
export const APPROVAL_KINDS = ['spec', 'plan', 'review', 'deploy'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export interface ClosedChange {
  pr: number;
  title: string;
  /** The pull request's page. */
  url: string;
  /** The ticket's author, else the pull request's. */
  owner: string | null;
  /** Some completed run a person started ended in failure. */
  failedRun: boolean;
  /** Agent run durations (ms) by the timeline row each run worked on. */
  stageMs: Partial<Record<Row, number[]>>;
  mergedAt: string | null;
  ticketAt: string;
  costUsd: number | null;
  /** The change's cost.json; null (or absent) without a readable one. */
  cost?: CostRecord | null;
  waits: { kind: ApprovalKind; from: string; to: string }[];
  agentRuns: { from: string; to: string }[];
  /** The AI review's last round at the head; null (or absent) when there is no review record. */
  reviewRounds?: number | null;
  /** Agent runs beyond one per stage (extraRunsOf); null (or absent) when they cannot be counted. */
  extraRuns?: number | null;
}

/** A merged pull request with what it spent, for the view only: it never reaches a model-visible answer. */
export interface MergedChange {
  pr: number;
  title: string;
  url: string;
  owner: string | null;
  mergedAt: string;
  costUsd: number | null;
  spend: Spend | null;
  /** Ticket to merge. */
  leadMs: number;
  /** The time spent at each approval, summed; an approval it did not wait at has no entry. */
  waits: Partial<Record<ApprovalKind, number>>;
  failedRun: boolean;
  /** Null when the runs cannot be counted. */
  extraRuns: number | null;
  /** Null without a review record. */
  reviewRounds: number | null;
}

export interface Health {
  windowDays: 14;
  merged: number;
  mergedPrior: number;
  medianTicketToMergeMs: number | null;
  /** Of the tracked time (waits on people plus agent runs) of changes with both, the share spent waiting on people: not a share of lead time. */
  waitingShare: number | null;
  /** Of the merged changes, the share that never had a failed run. */
  cleanShare: number | null;
  /**
   * Of the merged changes with an AI review record, the mean of their last rounds; null with fewer than 3 such changes.
   * Absent with the AI reviewer off (the figures are then exactly as without it).
   */
  avgReviewRounds?: number | null;
  /**
   * Of the merged changes that waited at an approval, the median of the time each spent there (the sum, when it waited
   * there more than once), in gate order. An approval without data has no entry; empty with fewer than 3 merged changes.
   */
  approvalWaits: { kind: ApprovalKind; medianMs: number; changes: number }[];
  /** The extra agent runs of the merged changes whose runs could be counted, and how many those are; null with none, or fewer than 3 merged. */
  extraRuns: { total: number; changes: number } | null;
  /**
   * 14 daily points, oldest first; the last is today's value. A point is null where its trailing window holds fewer than
   * 3 merged changes. `reviewRounds` only with the AI reviewer on.
   */
  trends: Record<'merged' | 'leadMs' | 'waitingShare' | 'cleanShare' | 'spend', (number | null)[]> & { reviewRounds?: (number | null)[] };
  /** The figures for the window ending 14 days ago. */
  prior: { leadMs: number | null; waitingShare: number | null; cleanShare: number | null };
  /** Merged in the last 7 days, newest first, at most 8. */
  recent: { pr: number; title: string; leadMs: number }[];
  /** How many merged in the last 7 days, of which `recent` holds the newest. */
  recentTotal: number;
  /** Median agent duration per row; 3 minutes when fewer than 3 samples. The review row only with the AI reviewer on. */
  medianStageMs: Record<Exclude<Row, 'review'>, number> & { review?: number };
  costTotal: number;
  /** The window's merged changes with a cost above 0, highest first, at most 5; `partial`: a run of it gave no figure. */
  topSpend: { pr: number; title: string; costUsd: number; partial?: true }[];
  /** Tokens and spend for each agent over the merged changes of the window; absent when nothing was reported. */
  spend?: Spend;
  costPerChange: number | null;
  costMissing: number;
  /** Merged changes without a full figure (no readable cost, or a run without one): the totals are then "at least". */
  costPartial: number;
  splitLeftOut: number;
  /** Closed zforge changes left out of every figure because they could not be read (refused, gone or malformed). */
  closedLeftOut: number;
  enoughHistory: boolean;
}

const DAY = 24 * 3600_000;
const WINDOW = 14 * DAY;
const MIN_MERGED = 3;
const PAGE = 100;
/** How many closed changes are read at the same time. */
const AT_ONCE = 6;
const DEFAULT_STAGE_MS = 180_000;
const POINTS = 14;
const RECENT_DAYS = 7;
const RECENT_MAX = 8;
const MERGED_DAYS = 28;
const TOP_SPEND = 5;

const t = (s: string | null | undefined): number => (s ? Date.parse(s) : NaN);
const allMarked = (comments: RawComment[], marker: string): string[] =>
  comments.filter((m) => m.body?.includes(marker)).map((m) => m.created_at);

/** One closed zforge pull request: when its ticket opened, what it cost, how long it waited on people and how long the agent worked. */
async function readOne(c: ReadClient, repo: string, pr: PullSummary, aiReview: boolean, who: Identity): Promise<ClosedChange> {
  const base = `/repos/${repo}`;
  const n = pr.number;
  const id = pr.head.ref.replace(/^zforge\//, '');
  const issue = /^issue-(\d+)$/.exec(id)?.[1];
  const costPath = `${base}/contents/zforge-evidence/${encodeURIComponent(id)}/cost.json?ref=${encodeURIComponent(pr.head.sha)}`;
  const [rawCommits, rawEvents, rawReviews, comments, runs, issueData, cost, review] = await Promise.all([
    c.getAll<RawCommit>(`${base}/pulls/${n}/commits`),
    c.getAll<RestLabelEvent>(`${base}/issues/${n}/events`),
    c.getAll<RestReview>(`${base}/pulls/${n}/reviews`),
    c.getAll<RawComment>(`${base}/issues/${n}/comments`),
    c.get<{ workflow_runs?: RawRun[] }>(`${base}/actions/workflows/zforge.yml/runs?branch=${encodeURIComponent(pr.head.ref)}&per_page=${PAGE}`),
    issue === undefined ? null : c.get<{ created_at?: string; user?: { login?: string } | null }>(`${base}/issues/${issue}`).catch(notFound),
    c
      .get<{ content?: string; encoding?: string }>(costPath)
      .then(({ data }) => (data?.encoding === 'base64' && typeof data.content === 'string' ? (JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')) as unknown) : undefined))
      .catch((e) => {
        if ((e instanceof GithubReadError && e.status === 404) || e instanceof SyntaxError) return undefined;
        throw e;
      }),
    aiReview ? evidenceFile(c, repo, id, REVIEW_RECORD, pr.head.sha) : undefined,
  ]);

  checkShape(`${base}/pulls/${n}`, rawCommits, [rawEvents, rawReviews, comments], runs.data);
  const facts = factsFromCommits(parseCommits(rawCommits), undefined);
  // As change.ts: a revocation makes every earlier approval stale, so the wait restarts there.
  const revoked = newestRevocation(comments);
  if (revoked !== null) {
    facts.specUpdatedAt = later(facts.specUpdatedAt, revoked);
    facts.planUpdatedAt = later(facts.planUpdatedAt, revoked);
  }
  const labelEvents = labelEventsFromRest(rawEvents);
  // Today's reviewer list (approvals.reviewersOnly) is not applied: it would shift the figures of changes closed earlier.
  const humanLabeled = (label: string): string[] =>
    labelEvents
      .filter((e) => e.label === label && e.action === 'labeled' && e.actor !== '' && !isBotLogin(e.actor) && e.createdAt)
      .map((e) => e.createdAt!);
  const approvedReviews = rawReviews.filter((r) => r.state === 'APPROVED' && r.user?.login && !isBotLogin(r.user.login) && r.submitted_at).map((r) => r.submitted_at!);

  const waitsAt = (kind: ApprovalKind, starts: string[], ends: string[]): ClosedChange['waits'] => pair(starts, ends).map((s) => ({ kind, ...s }));
  const waits = [
    ...waitsAt('spec', facts.specUpdatedAt ? [facts.specUpdatedAt] : [], humanLabeled('zforge:spec-approved')),
    ...waitsAt('plan', facts.planUpdatedAt ? [facts.planUpdatedAt] : [], humanLabeled('zforge:plan-approved')),
    ...waitsAt('review', allMarked(comments, MARKERS['await-review']!), approvedReviews),
    ...waitsAt('deploy', allMarked(comments, MARKERS['await-deploy-approval']!), humanLabeled('zforge:deploy-approved')),
  ].sort((a, b) => t(a.from) - t(b.from));

  const personRuns = (runs.data.workflow_runs ?? []).filter((r) => r.status === 'completed' && !isBotLogin(r.triggering_actor?.login ?? r.actor?.login ?? ''));
  const evidence = parseCommits(rawCommits);
  // Agent time only: a run that just checked a local run's commit is left out of both the split and the medians. A run
  // placed on no row stays in the split: without a row there is no evidence file to tell a check from agent work.
  const agentRuns: { from: string; to: string }[] = [];
  const stageMs: Partial<Record<Row, number[]>> = {};
  for (const r of personRuns) {
    if (Number.isNaN(t(r.run_started_at)) || t(r.updated_at) < t(r.run_started_at)) continue;
    const span = { from: r.run_started_at!, to: r.updated_at };
    const row = rowOfRun(span, evidence);
    if (row !== null && checksLocalCommit(span, row, evidence)) continue;
    agentRuns.push(span);
    if (row !== null) (stageMs[row] ??= []).push(t(span.to) - t(span.from));
  }
  agentRuns.sort((a, b) => t(a.from) - t(b.from));

  return {
    pr: n,
    title: pr.title,
    url: pr.html_url,
    owner: issueData?.data?.user?.login ?? pr.user?.login ?? null,
    // A run that paused at a usage limit did not fail: the account stopped it, not the change.
    failedRun: personRuns.some((r) => r.conclusion === 'failure' && usageLimitOf(comments, who, r) === null),
    stageMs,
    mergedAt: pr.merged_at,
    ticketAt: issueData?.data?.created_at ?? pr.created_at,
    costUsd: costOf(cost),
    cost: costRecordOf(cost),
    waits,
    agentRuns,
    extraRuns: extraRunsOf(evidence, id),
    ...(aiReview ? { reviewRounds: parseReviewRecord(review)?.round ?? null } : {}),
  };
}

/**
 * A closed change that cannot be read and is left out: GitHub refused it (403) or it is gone (404), or the answer was
 * malformed. A rate limit, a network failure or any other error is not: the whole read fails and the store backs off.
 */
function unreadable(c: ReadClient, e: unknown): boolean {
  if (e instanceof GithubReadError) return e.status === 0 || ((e.status === 403 || e.status === 404) && !isRateLimitError(c, e));
  return e instanceof SyntaxError;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** Throws GithubReadError(0) unless the answers have the shape readOne reads; a later TypeError is then a bug, not bad data. */
function checkShape(path: string, rawCommits: unknown[], lists: unknown[][], runs: unknown): void {
  const bad = (what: string) => new GithubReadError(0, `GitHub read of ${path} returned malformed ${what}`);
  for (const x of rawCommits) {
    const commit = isObject(x) ? x.commit : undefined;
    if (!isObject(x) || typeof x.sha !== 'string' || !isObject(commit) || typeof commit.message !== 'string') throw bad('commits');
    if (!isObject(commit.committer) || typeof commit.committer.date !== 'string') throw bad('commits');
  }
  if (lists.some((l) => !Array.isArray(l) || l.some((x) => !isObject(x)))) throw bad('lists');
  const workflowRuns = isObject(runs) ? runs.workflow_runs : undefined;
  if (!isObject(runs) || (workflowRuns !== undefined && (!Array.isArray(workflowRuns) || workflowRuns.some((r) => !isObject(r))))) throw bad('runs');
}

/**
 * Closed `zforge/*` pull requests of the repository itself (not forks) updated since `since`, newest update first, read
 * for the figures; with `aiReview` each one's review record too. One that cannot be read is left out and counted in
 * `leftOut`, so it does not block the rest.
 */
export async function readClosed(c: ReadClient, repo: string, since: string, o: { who: Identity; aiReview?: boolean }): Promise<{ changes: ClosedChange[]; leftOut: number }> {
  const prs: PullSummary[] = [];
  for (let page = 1; ; page++) {
    const { data } = await c.get<PullSummary[]>(`/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`);
    if (!Array.isArray(data)) throw new GithubReadError(0, 'GitHub list read of closed pull requests did not return an array');
    prs.push(...data.filter((p) => t(p.updated_at) >= t(since)));
    // Sorted by update time: a page that reaches before `since`, or a short one, is the last.
    if (data.length < PAGE || data.some((p) => t(p.updated_at) < t(since))) break;
  }
  const zforge = prs.filter((p) => p.head.ref.startsWith('zforge/') && fromRepo(p));
  // A few at a time, each in its place in the list. The first error that is not "unreadable" stops further reads being
  // started; no reader rejects, so those under way end before it is thrown.
  const read: (ClosedChange | undefined)[] = new Array(zforge.length);
  let next = 0;
  let leftOut = 0;
  let failed: { error: unknown } | undefined;
  const reader = async (): Promise<void> => {
    while (failed === undefined && next < zforge.length) {
      const i = next++;
      try {
        read[i] = await readOne(c, repo, zforge[i]!, o.aiReview === true, o.who);
      } catch (e) {
        if (unreadable(c, e)) leftOut++;
        else failed ??= { error: e };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, zforge.length) }, reader));
  if (failed !== undefined) throw failed.error;
  const changes = read.filter((x): x is ClosedChange => x !== undefined);
  return { changes, leftOut };
}

/** A merged change's dollars, by the rule the card's drill-down uses. */
const figureOf = (c: ClosedChange): number | null => dollarsOf({ spend: spendOf(c.cost ?? null), costUsd: c.costUsd });
const partial = (c: ClosedChange): boolean => figureOf(c) === null || (c.cost?.runs ?? []).some((r) => r.costUsd === null);

/** The agents' totals over these changes' records, read as one; `missing` changes without a full figure mark the total. */
function spendOver(inWindow: ClosedChange[], missing: number): Spend | null {
  const records = inWindow.flatMap((c) => (c.cost == null ? [] : [c.cost]));
  const spend = spendOf(records.length === 0 ? null : {
    // Each record's own total first: one that is below its runs must not hide another's earlier runs.
    costUsd: records.reduce((s, r) => s + totalOf(r), 0),
    runs: records.flatMap((r) => r.runs ?? []),
    ...(records.every((r) => r.reported === false) ? { reported: false as const } : {}),
  });
  if (spend === null || missing === 0) return spend;
  // As sumSpends marks it: the missing part is missing from the tokens too.
  const total = { ...spend.total };
  for (const k of ['newInput', 'cached', 'output', 'costUsd'] as const) total[k] = { ...total[k], unknown: true };
  return { ...spend, noFigure: Math.max(spend.noFigure, missing), total };
}

const sum = (spans: Span[]): number => spans.reduce((s, x) => s + Math.max(0, t(x.to) - t(x.from)), 0);
const cents = (x: number): number => Math.round(x * 1e6) / 1e6;

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

interface Figures {
  merged: number;
  leadMs: number | null;
  waitingShare: number | null;
  cleanShare: number | null;
  reviewRounds: number | null;
}

const mergedTime = (c: ClosedChange): number => (c.mergedAt === null ? NaN : t(c.mergedAt));
const mergedIn = (closed: ClosedChange[], end: number): ClosedChange[] => closed.filter((c) => mergedTime(c) > end - WINDOW && mergedTime(c) <= end);

const newestMerged = (a: ClosedChange, b: ClosedChange): number => mergedTime(b) - mergedTime(a) || b.pr - a.pr;

/** The changes merged in the last 28 days, newest first. */
export function mergedChanges(closed: ClosedChange[], now: number): MergedChange[] {
  return closed
    .filter((c) => mergedTime(c) > now - MERGED_DAYS * DAY && mergedTime(c) <= now)
    .sort(newestMerged)
    .map((c) => ({
      pr: c.pr, title: c.title, url: c.url, owner: c.owner, mergedAt: c.mergedAt!, costUsd: c.costUsd, spend: spendOf(c.cost ?? null),
      leadMs: mergedTime(c) - t(c.ticketAt),
      waits: waitsByKind(c),
      failedRun: c.failedRun,
      extraRuns: c.extraRuns ?? null,
      reviewRounds: c.reviewRounds ?? null,
    }));
}

function waitsByKind(c: ClosedChange): MergedChange['waits'] {
  return Object.fromEntries(APPROVAL_KINDS.flatMap((kind) => {
    const spans = c.waits.filter((w) => w.kind === kind);
    return spans.length === 0 ? [] : [[kind, sum(spans)]];
  }));
}

function topSpend(inWindow: ClosedChange[]): Health['topSpend'] {
  return inWindow
    .flatMap((c) => (c.costUsd !== null && c.costUsd > 0 ? [{ pr: c.pr, title: c.title, costUsd: c.costUsd, ...(partial(c) ? { partial: true as const } : {}) }] : []))
    .sort((a, b) => b.costUsd - a.costUsd || b.pr - a.pr)
    .slice(0, TOP_SPEND);
}

/** The mean last round of the changes with a review record; null with fewer than 3 of them. */
function meanRounds(inWindow: ClosedChange[]): number | null {
  const rounds = inWindow.map((c) => c.reviewRounds).filter((r): r is number => typeof r === 'number');
  return rounds.length >= MIN_MERGED ? rounds.reduce((s, r) => s + r, 0) / rounds.length : null;
}

function approvalWaits(inWindow: ClosedChange[]): Health['approvalWaits'] {
  return APPROVAL_KINDS.flatMap((kind) => {
    const perChange = inWindow.map((c) => c.waits.filter((w) => w.kind === kind)).filter((ws) => ws.length > 0).map(sum);
    const medianMs = median(perChange);
    return medianMs === null ? [] : [{ kind, medianMs, changes: perChange.length }];
  });
}

function extraRuns(inWindow: ClosedChange[]): Health['extraRuns'] {
  const counted = inWindow.map((c) => c.extraRuns).filter((x): x is number => typeof x === 'number');
  return counted.length === 0 ? null : { total: counted.reduce((s, x) => s + x, 0), changes: counted.length };
}

/** The figures over the 14 days ending at `end`; all but the count are null when fewer than 3 changes merged. */
function figures(inWindow: ClosedChange[]): Figures {
  const enough = inWindow.length >= MIN_MERGED;
  const split = inWindow.filter((c) => c.waits.length > 0 && c.agentRuns.length > 0);
  const waits = split.reduce((s, c) => s + sum(c.waits), 0);
  const runs = split.reduce((s, c) => s + sum(c.agentRuns), 0);
  return {
    merged: inWindow.length,
    leadMs: enough ? median(inWindow.map((c) => mergedTime(c) - t(c.ticketAt)).filter((x) => !Number.isNaN(x))) : null,
    waitingShare: enough && split.length > 0 && waits + runs > 0 ? waits / (waits + runs) : null,
    cleanShare: enough ? inWindow.filter((c) => !c.failedRun).length / inWindow.length : null,
    reviewRounds: meanRounds(inWindow),
  };
}

/** The health figures for the last 14 days, from the closed changes and the open ones; `aiReview` adds the review figures. */
export function computeHealth(closed: ClosedChange[], open: ChangeView[], now: number, closedLeftOut = 0, o: { aiReview?: boolean } = {}): Health {
  const ai = o.aiReview === true;
  const inWindow = mergedIn(closed, now);
  const prior = mergedIn(closed, now - WINDOW);
  const enoughHistory = inWindow.length >= MIN_MERGED;
  const today = figures(inWindow);
  const costPartial = inWindow.filter(partial).length;
  const agents = spendOver(inWindow, costPartial);
  const before = figures(prior);

  const split = inWindow.filter((c) => c.waits.length > 0 && c.agentRuns.length > 0);
  const costs = inWindow.map(figureOf).filter((x): x is number => x !== null);
  const costTotal = cents(costs.reduce((s, x) => s + x, 0));

  const days = Array.from({ length: POINTS }, (_, i) => now - (POINTS - 1 - i) * DAY);
  const points = days.map((end) => figures(mergedIn(closed, end)));
  const gap = (f: (p: Figures) => number | null): (number | null)[] => points.map((p) => (enoughHistory ? f(p) : null));
  // Null, not 0, where the changes merged by then gave no figure at all.
  const spend = days.map((end) => {
    const by = inWindow.filter((c) => mergedTime(c) <= end);
    const known = by.map(figureOf).filter((x): x is number => x !== null);
    return enoughHistory && (by.length === 0 || known.length > 0) ? cents(known.reduce((s, x) => s + x, 0)) : null;
  });

  // In the order of mergedChanges, so the card's full list starts with these.
  const lastDays = closed.filter((c) => mergedTime(c) > now - RECENT_DAYS * DAY && mergedTime(c) <= now).sort(newestMerged);
  const recent = lastDays
    .slice(0, RECENT_MAX)
    .map((c) => ({ pr: c.pr, title: c.title, leadMs: mergedTime(c) - t(c.ticketAt) }));

  const medianStageMs = Object.fromEntries(
    ROWS.filter((row) => ai || row !== 'review').map((row) => {
      const samples = closed.flatMap((c) => c.stageMs[row] ?? []);
      return [row, samples.length >= MIN_MERGED ? median(samples)! : DEFAULT_STAGE_MS];
    }),
  ) as Health['medianStageMs'];

  return {
    windowDays: 14,
    merged: inWindow.length,
    mergedPrior: prior.length,
    medianTicketToMergeMs: today.leadMs,
    waitingShare: today.waitingShare,
    cleanShare: today.cleanShare,
    ...(ai ? { avgReviewRounds: today.reviewRounds } : {}),
    ...(agents === null ? {} : { spend: agents }),
    approvalWaits: enoughHistory ? approvalWaits(inWindow) : [],
    extraRuns: enoughHistory ? extraRuns(inWindow) : null,
    trends: {
      merged: gap((p) => p.merged),
      leadMs: gap((p) => p.leadMs),
      waitingShare: gap((p) => p.waitingShare),
      cleanShare: gap((p) => p.cleanShare),
      spend,
      ...(ai ? { reviewRounds: gap((p) => p.reviewRounds) } : {}),
    },
    prior: { leadMs: before.leadMs, waitingShare: before.waitingShare, cleanShare: before.cleanShare },
    recent,
    recentTotal: lastDays.length,
    medianStageMs,
    costTotal,
    topSpend: topSpend(inWindow),
    costPerChange: costs.length > 0 ? costTotal / costs.length : null,
    costMissing: inWindow.length - costs.length,
    costPartial,
    splitLeftOut: inWindow.length - split.length,
    closedLeftOut,
    enoughHistory,
  };
}
