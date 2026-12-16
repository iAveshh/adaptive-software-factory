import { approverCheck, WORKFLOW_BOT, type ReviewClient, type ReviewComment, type ReviewThread } from '../github/client.js';
import { counts, type Finding, type Severity } from './findings.js';
import type { Replies, ReviewRecord } from './records.js';

/*
 * Finding text in a ReviewRecord is already cleaned (scrubbed, defanged with every `<` escaped, capped) by
 * validateFindings, and builder replies by `review replies`: none of it can forge the hidden markers below.
 */

const TAG: Record<Severity, string> = { high: '**HIGH**', medium: '**MEDIUM**', low: '**LOW**', decision: '**◆ DECISION NEEDED**' };

/** Hidden marker of a posted finding (inline comment or review body entry): it maps a thread back to its finding id. */
export const findingMarker = (id: string): string => `<!-- factory:finding ${id} -->`;
/** Hidden marker of a round's review body: a round is posted once. */
export const roundMarker = (round: number): string => `<!-- factory:ai-review-round ${round} -->`;
/** Hidden marker of the approved comment of a round. */
export const approvedMarker = (round: number): string => `<!-- factory:ai-review-approved ${round} -->`;
/** Hidden marker of a posted builder reply, by finding id and the reply's time. */
export const replyMarker = (id: string, at: string): string => `<!-- factory:reply ${id} ${at} -->`;

const all = (rec: ReviewRecord): Finding[] => [...rec.findings, ...rec.bodyOnly];

/** A fence longer than any run of backticks in `s` (at least three). */
function fence(s: string): string {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** The text of one finding: tag and title, body, a suggestion block when given, and its hidden marker. */
function findingText(f: Finding): string {
  let s = `${TAG[f.severity]} · ${f.title}\n\n${f.body}`;
  if (f.suggestion !== undefined) {
    const fc = fence(f.suggestion);
    s += `\n\n${fc}suggestion\n${f.suggestion}\n${fc}`;
  }
  return `${s}\n\n${findingMarker(f.id)}`;
}

/**
 * The review of the record's round: always a COMMENT. One inline comment per open finding with a line, except those
 * already posted (`posted`: ids with a thread from an earlier round); the body holds the round, the open counts, the
 * e2e result and every finding without a postable line.
 */
export function reviewPayload(rec: ReviewRecord, headSha: string, posted: ReadonlySet<string> = new Set()): {
  event: 'COMMENT'; body: string; comments: { path: string; line: number; side: 'RIGHT'; body: string }[];
} {
  const c = counts(all(rec));
  const total = rec.e2e.passed + rec.e2e.failed;
  const lines = [
    `AI review · round ${rec.round} · ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.decision} decision · e2e ${rec.e2e.passed}/${total}`,
    `Reviewed commit ${headSha.slice(0, 12)}.`,
  ];
  for (const f of rec.bodyOnly) {
    const where = f.line === undefined ? f.file : `${f.file}:${f.line}`;
    const state = f.status === 'open' ? '' : ` (${f.status})`;
    lines.push(`---\n\n${where}${state}\n\n${findingText(f)}`);
  }
  lines.push(roundMarker(rec.round));
  const comments = rec.findings
    .filter((f) => f.line !== undefined && f.status === 'open' && !posted.has(f.id))
    .map((f) => ({ path: f.file, line: f.line!, side: 'RIGHT' as const, body: findingText(f) }));
  return { event: 'COMMENT', body: lines.join('\n\n'), comments };
}

/** The comment posted once when a round is green. */
export function approvedComment(rec: ReviewRecord): string {
  const answered = all(rec).filter((f) => f.severity === 'low' && f.status === 'accepted').length;
  return `AI review: approved after ${rec.round} rounds (no open high or medium; ${answered} low answered)`;
}

/** The factory's own posts: by the workflow, or (local runs) by a person with write access. Never anyone else's. */
function factoryAuthor(gh: ReviewClient): (login: string) => Promise<boolean> {
  const isPerson = approverCheck((l) => gh.permission(l));
  return async (login) => login === WORKFLOW_BOT || (await isPerson(login));
}

interface FindingThread {
  thread: ReviewThread;
  root: ReviewComment;
  replies: ReviewComment[];
}

/**
 * The threads of the record's findings, by id. A thread belongs to a finding when its root comment was posted by the
 * factory, carries the finding's marker, and is on the finding's file with its title: an id the reviewer reused for a
 * different finding (another fingerprint) has no thread.
 */
async function findingThreads(gh: ReviewClient, pr: number, rec: ReviewRecord): Promise<Map<string, FindingThread[]>> {
  const [comments, threads] = await Promise.all([gh.listReviewComments(pr), gh.listReviewThreads(pr)]);
  const isFactory = factoryAuthor(gh);
  const byId = new Map(comments.map((c) => [c.id, c]));
  const out = new Map<string, FindingThread[]>();
  for (const thread of threads) {
    const root = byId.get(thread.rootCommentId);
    if (root === undefined) continue;
    const f = all(rec).find((x) => root.body.includes(findingMarker(x.id)));
    if (f === undefined || root.path !== f.file) continue;
    const firstLine = root.body.split('\n', 1)[0]!;
    if (!Object.values(TAG).some((t) => firstLine === `${t} · ${f.title}`)) continue;
    if (!(await isFactory(root.login))) continue;
    const replies = comments.filter((c) => c.inReplyTo === root.id);
    const list = out.get(f.id) ?? [];
    list.push({ thread, root, replies });
    out.set(f.id, list);
  }
  return out;
}

type Answers = Record<string, { login: string; at: string; text: string }>;

/** Per decision of the record, the latest reply in its thread by an approver. */
async function answersFrom(rec: ReviewRecord, threads: Map<string, FindingThread[]>, isApprover: (login: string) => Promise<boolean>): Promise<Answers> {
  const out = Object.create(null) as Answers;
  for (const f of all(rec)) {
    if (f.severity !== 'decision') continue;
    let best: ReviewComment | undefined;
    for (const t of threads.get(f.id) ?? []) {
      for (const r of t.replies) {
        if (Number.isNaN(Date.parse(r.at)) || !(await isApprover(r.login))) continue;
        if (best === undefined || Date.parse(r.at) > Date.parse(best.at)) best = r;
      }
    }
    if (best !== undefined) out[f.id] = { login: best.login, at: best.at, text: best.body };
  }
  return out;
}

/**
 * The decision answers on the pull request: per decision of the record, the latest reply in its thread by a non-bot
 * login with write, maintain or admin access (the approval-label check). The text is raw: `review decisions` cleans it.
 */
export async function readDecisionAnswers(gh: ReviewClient, pr: number, rec: ReviewRecord): Promise<Answers> {
  return answersFrom(rec, await findingThreads(gh, pr, rec), approverCheck((l) => gh.permission(l)));
}

/**
 * Posts the record's round: the review once per round (round marker in the body), then resolves the threads of
 * findings now fixed or accepted, posts each builder reply under its thread once, and the approved comment once when
 * green. Returns what it did and the decision answers it read.
 */
export async function postReview(gh: ReviewClient, pr: number, rec: ReviewRecord, replies: Replies, headSha?: string): Promise<{
  posted: boolean; resolved: number; replied: number; approved: boolean; answers: Answers;
}> {
  const isFactory = factoryAuthor(gh);
  const threads = await findingThreads(gh, pr, rec);

  let posted = false;
  const marker = roundMarker(rec.round);
  let seen = false;
  for (const r of await gh.reviewBodies(pr)) if (r.body.includes(marker) && (await isFactory(r.login))) seen = true;
  if (!seen) {
    const sha = headSha ?? (await gh.headSha(pr));
    const p = reviewPayload(rec, sha, new Set(threads.keys()));
    await gh.createReview(pr, { commitId: sha, ...p });
    posted = true;
  }

  let resolved = 0;
  for (const f of all(rec)) {
    if (f.status !== 'fixed' && f.status !== 'accepted') continue;
    for (const t of threads.get(f.id) ?? []) {
      if (t.thread.isResolved) continue;
      await gh.resolveThread(t.thread.id);
      resolved++;
    }
  }

  let replied = 0;
  for (const [id, reply] of Object.entries(replies)) {
    const t = threads.get(id)?.[0];
    if (t === undefined) continue;
    const m = replyMarker(id, reply.at);
    let done = false;
    for (const c of t.replies) if (c.body.includes(m) && (await isFactory(c.login))) done = true;
    if (done) continue;
    await gh.replyToReviewComment(pr, t.root.id, `${reply.text}\n\n${m}`);
    replied++;
  }

  let approved = false;
  if (rec.green) {
    const am = approvedMarker(rec.round);
    let done = false;
    for (const c of await gh.issueComments(pr)) if (c.body.includes(am) && (await isFactory(c.login))) done = true;
    if (!done) {
      await gh.comment(pr, `${approvedComment(rec)}\n\n${am}`);
      approved = true;
    }
  }

  const answers = await answersFrom(rec, threads, approverCheck((l) => gh.permission(l)));
  return { posted, resolved, replied, approved, answers };
}
