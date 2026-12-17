import { unmention } from '../cli/pr-body.js';
import { approverCheck, WORKFLOW_BOT, type IssueComment, type ReviewClient, type ReviewComment, type ReviewThread } from '../github/client.js';
import { counts, PR_DESCRIPTION, type Finding, type Severity } from './findings.js';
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
const REPLY_MARKER_PREFIX = '<!-- factory:reply ';
/** Hidden marker of a posted builder reply, by finding id and the reply's time. */
export const replyMarker = (id: string, at: string): string => `${REPLY_MARKER_PREFIX}${id} ${at} -->`;

const all = (rec: ReviewRecord): Finding[] => [...rec.findings, ...rec.bodyOnly];

/** A file path shown in posted text: paths come from the change (agent-chosen names), so no mention and `<` escaped. */
const shownPath = (p: string): string => unmention(p).replace(/</g, '&lt;');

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
 * e2e result and every finding without a postable line. `inline: false` (GitHub refused an inline line) puts those
 * inline comments in the body too, each with its file:line and marker.
 */
export function reviewPayload(rec: ReviewRecord, headSha: string, posted: ReadonlySet<string> = new Set(), inline = true): {
  event: 'COMMENT'; body: string; comments: { path: string; line: number; side: 'RIGHT'; body: string }[];
} {
  const c = counts(all(rec));
  const total = rec.e2e.passed + rec.e2e.failed;
  const lines = [
    `AI review · round ${rec.round} · ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.decision} decision · e2e ${rec.e2e.passed}/${total}`,
    `Reviewed commit ${headSha.slice(0, 12)}.`,
  ];
  const toPost = rec.findings.filter((f) => f.line !== undefined && f.status === 'open' && !posted.has(f.id));
  for (const f of inline ? rec.bodyOnly : [...rec.bodyOnly, ...toPost]) {
    const where = f.line === undefined ? shownPath(f.file) : `${shownPath(f.file)}:${f.line}`;
    const state = f.status === 'open' ? '' : ` (${f.status})`;
    lines.push(`---\n\n${where}${state}\n\n${findingText(f)}`);
  }
  lines.push(roundMarker(rec.round));
  const comments = inline ? toPost.map((f) => ({ path: f.file, line: f.line!, side: 'RIGHT' as const, body: findingText(f) })) : [];
  return { event: 'COMMENT', body: lines.join('\n\n'), comments };
}

/** The comment posted once when a round is green. */
export function approvedComment(rec: ReviewRecord): string {
  const answered = all(rec).filter((f) => f.severity === 'low' && f.status === 'accepted').length;
  return `AI review: approved after ${rec.round} rounds (no open high or medium; ${answered} low answered)`;
}

/** The factory's own posts: only the workflow posts (local runs never do), so only its login counts. */
async function isFactory(login: string): Promise<boolean> {
  return login === WORKFLOW_BOT;
}

/**
 * GitHub refused the review as unprocessable (HTTP 422), e.g. a line it does not accept for an inline comment. Read only
 * from the response markers (`"status": "422"`, `Unprocessable Entity`, `HTTP 422`), never from any number in the
 * message (pull request 422, for one).
 */
const unprocessable = (e: unknown): boolean =>
  /"status"\s*:\s*"?422\b|\bUnprocessable Entity\b|\bHTTP 422\b/i.test(e instanceof Error ? e.message : String(e));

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
async function findingThreads(gh: ReviewClient, pr: number, rec: ReviewRecord, isFactory: (login: string) => Promise<boolean>): Promise<Map<string, FindingThread[]>> {
  const [comments, threads] = await Promise.all([gh.listReviewComments(pr), gh.listReviewThreads(pr)]);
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

/** An open decision with no postable line: on a changed file (file-level comment) or on the PR description (issue comment). */
const lineless = (rec: ReviewRecord): Finding[] => rec.bodyOnly.filter((f) => f.severity === 'decision' && f.status === 'open');

/** The issue comment of a decision that cannot be anchored to a file: its text, where it is, the answer form, its marker. */
function decisionIssueText(f: Finding): string {
  return `${TAG[f.severity]} · ${f.title}\n\n${f.body}\n\nOn: ${shownPath(f.file)}\n\nAnswer with a comment starting \`/decide ${f.id} \` followed by your answer.\n\n${findingMarker(f.id)}`;
}

/** The factory's issue comments of the record's decisions, by id: marker, title line and file all match (id + fingerprint). */
async function decisionIssueComments(comments: IssueComment[], rec: ReviewRecord, isFactory: (login: string) => Promise<boolean>): Promise<Map<string, IssueComment>> {
  const out = new Map<string, IssueComment>();
  for (const f of all(rec)) {
    if (f.severity !== 'decision') continue;
    for (const c of comments) {
      if (!c.body.includes(findingMarker(f.id)) || c.body.split('\n', 1)[0] !== `${TAG[f.severity]} · ${f.title}`
        || !c.body.includes(`\n\nOn: ${shownPath(f.file)}\n\n`) || !(await isFactory(c.login))) continue;
      const had = out.get(f.id);
      if (had === undefined || Date.parse(c.at) < Date.parse(had.at)) out.set(f.id, c);
    }
  }
  return out;
}

/**
 * Per decision of the record, the latest answer by an approver: a reply in its thread, or, for a decision posted as an
 * issue comment, a later issue comment `/decide <id> <answer>`.
 */
async function answersFrom(rec: ReviewRecord, threads: Map<string, FindingThread[]>, comments: IssueComment[],
  posts: Map<string, IssueComment>, isApprover: (login: string) => Promise<boolean>): Promise<Answers> {
  const out = Object.create(null) as Answers;
  for (const f of all(rec)) {
    if (f.severity !== 'decision') continue;
    const candidates: { login: string; at: string; text: string }[] = [];
    for (const t of threads.get(f.id) ?? []) for (const r of t.replies) candidates.push({ login: r.login, at: r.at, text: r.body });
    // A posted builder reply is never an answer (in local runs it is posted by the person running the factory).
    const post = posts.get(f.id);
    if (post !== undefined) {
      const prefix = `/decide ${f.id} `;
      for (const c of comments) {
        if (c.body.startsWith(prefix) && Date.parse(c.at) > Date.parse(post.at)) candidates.push({ login: c.login, at: c.at, text: c.body.slice(prefix.length).trim() });
      }
    }
    let best: { login: string; at: string; text: string } | undefined;
    for (const a of candidates) {
      if (Number.isNaN(Date.parse(a.at)) || a.text.trim() === '' || a.text.includes(REPLY_MARKER_PREFIX) || !(await isApprover(a.login))) continue;
      if (best === undefined || Date.parse(a.at) > Date.parse(best.at)) best = a;
    }
    if (best !== undefined) out[f.id] = best;
  }
  return out;
}

/**
 * The decision answers on the pull request: per decision of the record, the latest answer (a reply in its thread, or
 * `/decide <id> <answer>` for a decision posted as an issue comment) by a non-bot login with write, maintain or admin
 * access (the approval-label check). The text is raw: `review decisions` cleans it.
 */
export async function readDecisionAnswers(gh: ReviewClient, pr: number, rec: ReviewRecord): Promise<Answers> {
  const isApprover = approverCheck((l) => gh.permission(l));
  const [threads, comments] = await Promise.all([findingThreads(gh, pr, rec, isFactory), gh.issueComments(pr)]);
  const posts = await decisionIssueComments(comments, rec, isFactory);
  return answersFrom(rec, threads, comments, posts, isApprover);
}

/**
 * Posts the record's round: the review once per round (round marker in the body); each open decision without a line
 * once, as a file-level comment on its changed file or, on the PR description (or when the file comment is refused),
 * as an issue comment; then resolves the threads of findings now fixed or accepted, posts each builder reply under its
 * thread once (lows of the record only), and the approved comment once when green for the code given (`code`, the
 * CODE SIG of the reviewed tip: without it, or when it is not the record's, no approved comment). `headSha` is the
 * commit to review (default: the PR head). A finding is posted again inline when all its threads are resolved (it
 * was fixed or accepted and is open again). Returns what it did and the decision answers it read.
 */
export async function postReview(gh: ReviewClient, pr: number, rec: ReviewRecord, replies: Replies,
  o: { headSha?: string | undefined; code?: string | undefined } = {}): Promise<{
  posted: boolean; resolved: number; replied: number; approved: boolean; answers: Answers;
}> {
  const isApprover = approverCheck((l) => gh.permission(l));
  const [threads, comments] = await Promise.all([findingThreads(gh, pr, rec, isFactory), gh.issueComments(pr)]);
  const posts = await decisionIssueComments(comments, rec, isFactory);
  // Ids with a visible (unresolved) thread: an open finding whose threads are all resolved is posted again.
  const visible = new Set([...threads].filter(([, ts]) => ts.some((t) => !t.thread.isResolved)).map(([id]) => id));
  let sha = o.headSha;
  const commit = async (): Promise<string> => (sha ??= await gh.headSha(pr));

  let posted = false;
  let fellBack = false;
  const marker = roundMarker(rec.round);
  let seen = false;
  for (const r of await gh.reviewBodies(pr)) if (r.body.includes(marker) && (await isFactory(r.login))) seen = true;
  if (!seen) {
    const c = await commit();
    const p = reviewPayload(rec, c, visible);
    try {
      await gh.createReview(pr, { commitId: c, ...p });
    } catch (e) {
      // One line GitHub will not take would fail every post of the round: once more, every inline comment in the body.
      if (p.comments.length === 0 || !unprocessable(e)) throw e;
      process.stderr.write(`review post: GitHub refused the inline comments (${(e as Error).message.split('\n', 1)[0]}); posting them in the review body\n`);
      await gh.createReview(pr, { commitId: c, ...reviewPayload(rec, c, visible, false) });
      fellBack = true;
    }
    posted = true;
  }

  // A decision with a line that has no thread (its inline comment went into the body after a refusal, now or in an
  // earlier post of this round) is posted the lineless way: an issue comment answered by `/decide <id> <answer>`.
  if (fellBack || seen) {
    for (const f of rec.findings) {
      if (f.severity !== 'decision' || f.status !== 'open' || f.line === undefined || threads.has(f.id) || posts.has(f.id)) continue;
      await gh.comment(pr, decisionIssueText(f));
    }
  }

  for (const f of lineless(rec)) {
    if (visible.has(f.id) || posts.has(f.id)) continue;
    if (f.file !== PR_DESCRIPTION) {
      try {
        await gh.createFileComment(pr, { commitId: await commit(), path: f.file, body: findingText(f) });
        continue;
      } catch (e) {
        // The file cannot carry a comment: the decision goes in an issue comment instead.
        process.stderr.write(`review post: file comment on ${f.file} refused (${(e as Error).message.split('\n', 1)[0]}); posting decision ${f.id} as an issue comment\n`);
      }
    }
    await gh.comment(pr, decisionIssueText(f));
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
  const lows = new Set(all(rec).filter((f) => f.severity === 'low').map((f) => f.id));
  for (const [id, reply] of Object.entries(replies)) {
    const ts = lows.has(id) ? threads.get(id) ?? [] : [];
    // After a reopen the finding has a new, unresolved thread: the reply goes there.
    const t = ts.find((x) => !x.thread.isResolved) ?? ts[0];
    if (t === undefined) continue;
    const m = replyMarker(id, reply.at);
    let done = false;
    for (const x of ts) for (const c of x.replies) if (c.body.includes(m) && (await isFactory(c.login))) done = true;
    if (done) continue;
    await gh.replyToReviewComment(pr, t.root.id, `${reply.text}\n\n${m}`);
    replied++;
  }

  let approved = false;
  if (rec.green && o.code !== undefined && o.code === rec.codeSig) {
    const am = approvedMarker(rec.round);
    let done = false;
    for (const c of comments) if (c.body.includes(am) && (await isFactory(c.login))) done = true;
    if (!done) {
      await gh.comment(pr, `${approvedComment(rec)}\n\n${am}`);
      approved = true;
    }
  }

  const answers = await answersFrom(rec, threads, comments, posts, isApprover);
  return { posted, resolved, replied, approved, answers };
}

/** Hidden marker of the comment posted when the review pauses for lack of progress (await-ai-review-help). */
export const PAUSED_MARKER = '<!-- factory:ai-review-paused -->';
/** Binds a paused comment to the CODE SIG it was posted for: one comment per code. */
const pausedCodeMarker = (code: string): string => `<!-- factory:ai-review-paused-code ${code} -->`;

/**
 * The comment of a paused review: the open findings (record text, already cleaned), the builder's replies to them, and
 * the three ways on. `code` is the tip's CODE SIG.
 */
export function pausedComment(rec: ReviewRecord, replies: Replies, code: string): string {
  const open = all(rec).filter((f) => f.status === 'open');
  const why = rec.fixNoop?.codeSig === code
    ? 'the builder\'s last fix run changed no code and replied to nothing'
    : 'the same findings stayed open without progress';
  const lines = [
    `AI review paused after round ${rec.round}: ${why}, so the factory stopped asking the builder to fix them.`,
    '',
    'Open findings:',
    ...open.map((f) => `- ${TAG[f.severity]} · ${shownPath(f.file)}${f.line === undefined ? '' : `:${f.line}`} · ${f.title}`),
  ];
  const answered = open.filter((f) => replies[f.id] !== undefined);
  if (answered.length > 0) lines.push('', 'Builder replies:', ...answered.map((f) => `- ${f.id}: ${replies[f.id]!.text}`));
  lines.push(
    '',
    'Ways on: (1) push a fix to this branch; (2) comment `/factory` to run another review round; (3) a person with write access adds the label `factory:ai-review-override`, which counts as green for the current code and records who added it.',
    '',
    PAUSED_MARKER,
    pausedCodeMarker(code),
  );
  return lines.join('\n');
}

/** Posts the paused comment once per CODE SIG (only the factory's own comments count). True when it posted. */
export async function postPaused(gh: ReviewClient, pr: number, rec: ReviewRecord, replies: Replies, code: string): Promise<boolean> {
  const m = pausedCodeMarker(code);
  for (const c of await gh.issueComments(pr)) if (c.body.includes(PAUSED_MARKER) && c.body.includes(m) && (await isFactory(c.login))) return false;
  await gh.comment(pr, pausedComment(rec, replies, code));
  return true;
}
