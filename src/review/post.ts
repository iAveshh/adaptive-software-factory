import { createHash } from 'node:crypto';
import { sliceSafe, unmention } from '../cli/pr-body.js';
import { approverCheck, WORKFLOW_BOT, type IssueComment, type ReviewClient, type ReviewComment, type ReviewThread } from '../github/client.js';
import type { CriterionVerdict } from './criteria.js';
import { clean, counts, fingerprint, oneLine, PR_DESCRIPTION, visibleCode, type Finding, type Severity } from './findings.js';
import { TRUSTED_FINDING_IDS } from './prompt-facts.js';
import { answeredIds, emptyPosted, reviewerOwed, type Decisions, type PostedIds, type Replies, type ReviewRecord } from './records.js';

/*
 * Finding text in a ReviewRecord is already cleaned (scrubbed, defanged with every `<` escaped, capped) by
 * validateFindings, and builder replies by `review replies`: none of it can forge the hidden markers below. A
 * suggestion is only made visible and scrubbed (it is literal text inside its fence); one that holds an HTML comment,
 * or that cleaning changed, is never fenced but posted as cleaned, quoted text (findingText). Markers only count on the factory's own posts: their ids are recorded
 * (PostedIds), because the CI builder holds the job token and can post or edit as the same bot login.
 */

const TAG: Record<Severity, string> = { high: '**HIGH**', medium: '**MEDIUM**', low: '**LOW**', decision: '**◆ DECISION NEEDED**' };

/** Hidden marker of a posted finding (inline comment or review body entry): it maps a thread back to its finding id. */
export const findingMarker = (id: string): string => `<!-- factory:finding ${id} -->`;
/** Hidden marker of a round's review body: a round is posted once. */
export const roundMarker = (round: number): string => `<!-- factory:ai-review-round ${round} -->`;
/** Hidden marker of the approved comment of a round. */
export const approvedMarker = (round: number): string => `<!-- factory:ai-review-approved ${round} -->`;
const REPLY_MARKER_PREFIX = '<!-- factory:reply ';
/** Hidden marker of the note posted in a dismissed finding's thread: the note is posted once. */
export const dismissedMarker = (id: string): string => `<!-- factory:dismissed ${id} -->`;
/** Hidden marker of a posted builder reply, by finding id and the reply's time. */
export const replyMarker = (id: string, at: string): string => `${REPLY_MARKER_PREFIX}${id} ${at} -->`;

/** GitHub refuses a review or comment body over 65,536 characters; the factory stays well under it. */
export const BODY_CAP = 60_000;

const all = (rec: ReviewRecord): Finding[] => [...rec.findings, ...rec.bodyOnly];

/** A file path shown in posted text: paths come from the change (agent-chosen names), so no mention and `<` escaped. */
const shownPath = (p: string): string => unmention(p).replace(/</g, '&lt;');

/** A fence longer than any run of backticks in `s` (at least three). */
function fence(s: string): string {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** A suggestion can go in a fence when it holds no HTML comment (which could forge a hidden marker in the raw body). */
const fenceable = (s: string): boolean => !/<!--|-->/.test(s);

/** Text cut from a finding to keep a body under BODY_CAP. */
const CUT_TEXT = '(text cut to keep this review under GitHub\'s size limit; the full text is in the review record ai-review.json)';

/** Caps of the evidence texts, as in the record; they are cleaned again when posted (a record file is not trusted twice). */
const FINDING_EVIDENCE_CAP = 1000;
const CRITERION_EVIDENCE_CAP = 600;
/** Longest evidence in a table cell. */
const CELL_CAP = 300;
/** Most rows of the criteria table. */
const MAX_ROWS = 50;

/**
 * The factory's own line under a posted decision that says how to answer it, by where it is posted: a thread (inline or
 * file-level comment: the latest reply there by a person with write access is the answer, a command reply excepted, see `answersFrom`) or an issue
 * comment (answered by `/decide <id> <answer>`). Trusted text; the id is a plain token (ID_RE). A reply that starts
 * with `/dismiss` or `/factory` is a command and is never taken as the answer (`answersFrom`).
 */
export function howToAnswer(id: string, form: 'thread' | 'issue'): string {
  return form === 'thread'
    ? `To answer, reply in this thread with only your answer: the latest reply here by a person with write access is recorded as the answer of \`${id}\`, a question back included.`
    : `Answer with a comment starting \`/decide ${id} \` followed by your answer.`;
}

/** The factory's line under an open finding of the reviewer that a person can dismiss: the exact command, the id included. */
export function howToDismiss(id: string): string {
  return `To close this finding without a fix, a person with write access comments \`/dismiss ${id} <reason>\` on the pull request (a new comment, not a reply here).`;
}

/** A login as GitHub writes it; anything else is shown as `a person`. */
const PLAIN_LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
/** A comment link that is safe to show: plain https, no white space or markup. */
const PLAIN_LINK = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._~\/#-]{1,300}$/;
/** Most findings named in one line of a body. */
const NAMED_MAX = 20;

/** The factory's line over a builder reply that closed a low, posted in the finding's thread. */
export const REPLY_CLOSES = "Builder's reply, which closes this low finding:";
export const LOW_REPLIES_HEAD = 'AI review: the builder answered these low findings with a reason, which closes them.';
export const LOW_REPLIES_MAX = 20;

/** The one issue comment for lows closed by a reply that have no thread. The reply is cleaned again, one line, no double quote. */
export function lowRepliesComment(entries: { f: Finding; reply: { text: string; at: string } }[]): string {
  const lines = entries.flatMap(({ f, reply }) => [
    `- \`${f.id}\` · ${shownPath(f.file)} · ${f.title}`,
    `  Reply: "${oneLine(clean(reply.text, 500, [])).replace(/"/g, '\'')}"`,
    replyMarker(f.id, reply.at),
  ]);
  return [LOW_REPLIES_HEAD, '', ...lines].join('\n');
}

/**
 * The note posted once in the thread of a dismissed finding (`f.dismissed` is set). The reason is a person's text: cleaned
 * again, made one line, and a double quote inside it becomes a single quote, so it cannot close its quote.
 */
export function dismissedNote(f: Finding): string {
  const d = f.dismissed!;
  const who = PLAIN_LOGIN.test(d.login) ? `\`${d.login}\`` : 'a person';
  const where = d.url !== undefined && PLAIN_LINK.test(d.url) ? d.url : `comment ${d.comment}`;
  const reason = oneLine(clean(d.reason, 500, [])).replace(/"/g, '\'');
  return `Dismissed by ${who} in ${where}, so this finding counts as closed. Reason: "${reason}"\n\n${dismissedMarker(f.id)}`;
}

/** The factory's line over a suggestion that cleaning changed (findingText): shown as quoted, cleaned text. */
const SUGGESTION_CHANGED = 'Suggested change, shown as text and not as a committable suggestion: it held hidden or unusual characters, a very long run of white space, a secret or more than the length limit, which the factory removed or cut.';

/**
 * The text of one finding: tag and title, body, its evidence (or `No evidence given.` on an open high or medium of
 * the reviewer without any), a suggestion block when given, and its hidden marker. A suggestion that cannot be
 * fenced safely (an HTML comment), or that cleaning changed (SUGGESTION_CHANGED), is posted as plain quoted text,
 * cleaned like any finding text. `cut`: the body, evidence and
 * suggestion are left out (CUT_TEXT instead). `thread`: the text opens a thread (inline or file-level comment), so a
 * decision gets the trusted "how to answer" line before its marker; the first line (tag and title), which thread
 * matching reads, is unchanged, and a comment posted without the line still matches (its recorded body hash).
 */
export function findingText(f: Finding, cut = false, thread = false): string {
  let s = `${TAG[f.severity]} · ${f.title}\n\n${cut ? CUT_TEXT : f.body}`;
  if (!cut) {
    const evidence = f.evidence === undefined ? '' : clean(f.evidence, FINDING_EVIDENCE_CAP, []);
    if (evidence.trim() !== '') s += `\n\nEvidence: ${evidence}`;
    else if (f.status === 'open' && (f.severity === 'high' || f.severity === 'medium') && !TRUSTED_FINDING_IDS.includes(f.id)) s += '\n\nNo evidence given.';
  }
  if (f.suggestion !== undefined && !cut) {
    // Made visible again (a record file is not trusted twice). A block is offered only for code nobody changed: not
    // when cleaning changed it, now or at record time (suggestionAsText), so a click never commits text that differs
    // from what the reviewer wrote while the diff shows the two as the same.
    const code = visibleCode(f.suggestion);
    const changed = code !== f.suggestion || f.suggestionAsText === true;
    if (!changed && fenceable(code)) {
      const fc = fence(code);
      s += `\n\n${fc}suggestion\n${code}\n${fc}`;
    } else {
      const quoted = clean(code, Number.MAX_SAFE_INTEGER, []).split('\n').map((l) => `> ${l}`).join('\n');
      s += `\n\n${changed ? SUGGESTION_CHANGED : 'Suggested change (not a suggestion block: it holds an HTML comment):'}\n\n${quoted}`;
    }
  }
  if (thread && f.severity === 'decision') s += `\n\n${howToAnswer(f.id, 'thread')}`;
  if (f.status === 'open' && f.severity !== 'decision' && !TRUSTED_FINDING_IDS.includes(f.id)) s += `\n\n${howToDismiss(f.id)}`;
  return `${s}\n\n${findingMarker(f.id)}`;
}

const VERDICT_TEXT: Record<CriterionVerdict['verdict'], string> = { met: 'met', 'not-met': 'not met', unverified: 'unverified' };

/** An evidence cell: one line, cleaned again, cut at CELL_CAP, `|` escaped so the row stays one row; `(none)` when empty. */
function cell(evidence: string): string {
  const one = oneLine(clean(evidence, CRITERION_EVIDENCE_CAP, []));
  if (one === '') return '(none)';
  const short = [...one].length > CELL_CAP ? `${[...one].slice(0, CELL_CAP).join('')}…` : one;
  return short.replace(/\|/g, '\\|');
}

/**
 * The acceptance criteria as a line and a table (`full`), or the line only (`cut`). At most MAX_ROWS rows: those not
 * met first, then the met ones, shown in number order; a last line counts the rows left out.
 */
export function criteriaTable(criteria: CriterionVerdict[]): { full: string; cut: string } {
  const met = criteria.filter((c) => c.verdict === 'met').length;
  const first = `Acceptance criteria: ${met} of ${criteria.length} met`;
  const rank = (c: CriterionVerdict): number => (c.verdict === 'met' ? 1 : 0);
  const taken = criteria.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).slice(0, MAX_ROWS)
    .sort((a, b) => a.i - b.i).map((x) => x.c);
  const rows = taken.map((c) => `| ${c.criterion} | ${VERDICT_TEXT[c.verdict]} | ${cell(c.evidence)} |`);
  const more = criteria.length - taken.length;
  const lines = [first, '', '| # | Verdict | Evidence |', '|---|---|---|', ...rows, ...(more > 0 ? ['', `(${more} more in the review record ai-review.json)`] : [])];
  return { full: lines.join('\n'), cut: first };
}

/** A body with CRLF line endings made LF (as GitHub may give a body back). */
const lf = (body: string): string => body.replace(/\r\n/g, '\n');
/** A body's hash as recorded in PostedIds (line endings normalised). */
export const bodyHash = (body: string): string => createHash('sha256').update(lf(body)).digest('hex');

/**
 * Parts joined under BODY_CAP: the cuttable entries (`full`, `cut`) are cut from the last one back, then entries are
 * left out from the end, until `head + entries + tail` fits; a note says how many were cut or left out.
 */
function capped(head: string[], entries: { full: string; cut: string }[], tail: string[], sep: string): string {
  const join = (es: string[], note: string[]): string => [...head, ...es, ...note, ...tail].join(sep);
  const texts = entries.map((e) => e.full);
  let cut = 0;
  let left = 0;
  const note = (): string[] => (cut + left === 0 ? [] : [`(${cut} text${cut === 1 ? '' : 's'} cut${left > 0 ? `, ${left} entr${left === 1 ? 'y' : 'ies'} left out` : ''} to keep this under GitHub's size limit; the full text is in the review records under factory-evidence/)`]);
  for (let i = texts.length - 1; i >= 0 && join(texts, note()).length > BODY_CAP; i--) {
    if (texts[i] === entries[i]!.cut) continue;
    texts[i] = entries[i]!.cut;
    cut++;
  }
  while (texts.length > 0 && join(texts, note()).length > BODY_CAP) {
    texts.pop();
    left++;
  }
  const out = join(texts, note());
  return out.length > BODY_CAP ? sliceSafe(out, BODY_CAP) : out;
}

/** The line that names the findings a person dismissed (at most NAMED_MAX), or nothing. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
/** The review level and model of the round; the model only when it is a model id. */
function levelLine(rec: ReviewRecord): string[] {
  if (rec.level === undefined) return [];
  return [rec.model !== undefined && MODEL_ID.test(rec.model) ? `Review level: ${rec.level} · model \`${rec.model}\`.` : `Review level: ${rec.level}.`];
}

/** The one line on what the second look did in this round, or null (it did not run, or had no candidate). */
export function secondLookLine(rec: ReviewRecord): string | null {
  const s = rec.secondLook;
  if (s === undefined || s.state === 'skipped') return null;
  if (s.state === 'failed') return 'Second look: it did not run or did not finish; every finding stands as the reviewer wrote it.';
  const sev = severityCounts(all(rec).filter((f) => f.closedBy === 'not-confirmed' && f.closedRound === rec.round));
  const none = s.checked - s.confirmed - s.rejected;
  const n = `${s.checked} new ${s.checked === 1 ? 'finding' : 'findings'}`;
  const nc = `${s.rejected} not confirmed${s.rejected > 0 ? sev : ''}`;
  if (none <= 0) return `Second look: ${n} checked, ${nc}.`;
  return `Second look: ${n} asked, ${s.confirmed} confirmed, ${nc}; ${none} got no verdict and ${none === 1 ? 'stands' : 'stand'}.`;
}

/** ` (1 high, 2 medium)` for the high and medium findings in `list` (a zero part is left out); empty when there are none. */
function severityCounts(list: Finding[]): string {
  const h = list.filter((f) => f.severity === 'high').length;
  const m = list.filter((f) => f.severity === 'medium').length;
  const parts = [...(h > 0 ? [`${h} high`] : []), ...(m > 0 ? [`${m} medium`] : [])];
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

/** The findings the second look closed in this round (at most 20), with the reason; `cut` has no reason lines. */
export function notConfirmedList(rec: ReviewRecord): { full: string; cut: string } | null {
  const gone = all(rec).filter((f) => f.closedBy === 'not-confirmed' && f.closedRound === rec.round);
  if (gone.length === 0) return null;
  const head = 'Not confirmed by the second look, so closed (a person who thinks one is real leaves a review comment and uses `/factory fix`):';
  const more = gone.length > NAMED_MAX ? [`and ${gone.length - NAMED_MAX} more in the review record ai-review.json`] : [];
  const cut: string[] = [];
  const full: string[] = [];
  for (const f of gone.slice(0, NAMED_MAX)) {
    const where = f.line === undefined ? shownPath(f.file) : `${shownPath(f.file)}:${f.line}`;
    const line = `- \`${f.id}\` · ${TAG[f.severity]} · ${where} · ${f.title}`;
    cut.push(line);
    full.push(line, `  Reason: "${oneLine(clean(f.secondLook?.reason ?? '', 500, [])).replace(/"/g, '\'')}"`);
  }
  return { full: [head, '', ...full, ...more].join('\n'), cut: [head, '', ...cut, ...more].join('\n') };
}

function dismissedLine(rec: ReviewRecord): string[] {
  const d = all(rec).filter((f) => f.closedBy === 'dismissed');
  if (d.length === 0) return [];
  const named = d.slice(0, NAMED_MAX).map((f) => `\`${f.id}\` (${f.severity})`);
  return [`Dismissed by a person: ${named.join(', ')}${d.length > NAMED_MAX ? ` and ${d.length - NAMED_MAX} more` : ''}.`];
}

/**
 * The review of the record's round: always a COMMENT. One inline comment per open finding with a line, except those
 * already posted (`posted`: ids with a thread from an earlier round); the body holds the round, the open counts, the
 * e2e result, every open finding without a postable line in full, and the ones closed this round (fixed or accepted;
 * on the first round any closed one) in one line each; closed in an earlier round, they are left out. `inline: false`
 * (GitHub refused an inline line) puts those inline comments in the body too, each with its file:line and marker. The
 * body stays under BODY_CAP: finding texts are cut from the last one back, with a note.
 */
export function reviewPayload(rec: ReviewRecord, headSha: string, posted: ReadonlySet<string> = new Set(), inline = true, decisions: Decisions = {}, note?: string): {
  event: 'COMMENT'; body: string; comments: { path: string; line: number; side: 'RIGHT'; body: string }[];
} {
  const c = counts(all(rec));
  const total = rec.e2e.passed + rec.e2e.failed;
  const head = [
    `AI review · round ${rec.round} · ${c.high} high, ${c.medium} medium, ${c.low} low, ${c.decision} decision · e2e ${rec.e2e.passed}/${total}`,
    `Reviewed commit ${headSha.slice(0, 12)}.`,
    ...levelLine(rec),
    ...(secondLookLine(rec) === null ? [] : [secondLookLine(rec)!]),
    ...dismissedLine(rec),
    ...(note === undefined ? [] : [note]),
  ];
  const answeredBy = answeredDecisions(rec, decisions);
  const toPost = rec.findings.filter((f) => f.line !== undefined && f.status === 'open' && !posted.has(f.id));
  // The previous round's open fingerprints: a finding closed since is listed in this round's body once.
  const prev = rec.history.length >= 2 ? new Set(rec.history[rec.history.length - 2]!.open) : undefined;
  const entries: { full: string; cut: string }[] = [];
  if (rec.criteria !== undefined && rec.criteria.length > 0) entries.push(criteriaTable(rec.criteria));
  const gone = notConfirmedList(rec);
  if (gone !== null) entries.push(gone);
  for (const f of inline ? rec.bodyOnly : [...rec.bodyOnly, ...toPost]) {
    if (f.closedBy === 'not-confirmed') continue;
    const where = f.line === undefined ? shownPath(f.file) : `${shownPath(f.file)}:${f.line}`;
    if (f.status === 'open') {
      entries.push({ full: `---\n\n${where}\n\n${findingText(f)}`, cut: `---\n\n${where}\n\n${findingText(f, true)}` });
    } else if (prev === undefined || prev.has(fingerprint(f)) || f.severity === 'decision') {
      const by = f.severity === 'decision' ? answeredBy.get(f.id) : undefined;
      const dis = f.closedBy === 'dismissed' && f.dismissed !== undefined ? (PLAIN_LOGIN.test(f.dismissed.login) ? `\`${f.dismissed.login}\`` : 'a person') : undefined;
      const line = dis !== undefined ? `---\n\n${where} · **DISMISSED by ${dis}** · ${TAG[f.severity]} · ${f.title}` : by === undefined ? `---\n\n${where} (${f.status}) · ${TAG[f.severity]} · ${f.title}` : `---\n\n${where} · **◆ DECISION ANSWERED by \`${by}\`** · ${f.title}`;
      entries.push({ full: line, cut: line });
    }
  }
  const body = capped(head, entries, [roundMarker(rec.round)], '\n\n');
  const comments = inline ? toPost.map((f) => ({ path: f.file, line: f.line!, side: 'RIGHT' as const, body: findingText(f, false, true) })) : [];
  return { event: 'COMMENT', body, comments };
}

/**
 * The factory's own posts, as recorded in PostedIds, with the recording `save` called after each new post (so a job
 * that fails half way still knows what it posted). Only the workflow posts (local runs never do), so the bot login
 * is required too; but that login alone proves nothing (the CI builder holds the same token), so a post counts only
 * when its id was recorded and, for a comment, its body is still exactly a body the factory posted.
 */
export class PostedLog {
  readonly ids: PostedIds;
  constructor(ids: PostedIds = emptyPosted(), private readonly save: (ids: PostedIds) => void = () => {}) {
    this.ids = { reviews: [...ids.reviews], comments: [...ids.comments], issueComments: [...ids.issueComments], bodies: [...ids.bodies] };
  }
  private body(b: string): void {
    const h = bodyHash(b);
    if (!this.ids.bodies.includes(h)) this.ids.bodies.push(h);
  }
  review(id: number, body: string, comments: string[]): void {
    this.ids.reviews.push(id);
    this.body(body);
    for (const c of comments) this.body(c);
    this.save(this.ids);
  }
  comment(id: number, body: string): void {
    this.ids.comments.push(id);
    this.body(body);
    this.save(this.ids);
  }
  issueComment(id: number, body: string): void {
    this.ids.issueComments.push(id);
    this.body(body);
    this.save(this.ids);
  }
  private same(body: string): boolean {
    return this.ids.bodies.includes(bodyHash(body));
  }
  /** The factory edited one of its own comments to this body: it stays the factory's. */
  edited(body: string): void {
    this.body(body);
    this.save(this.ids);
  }
  /** A review the factory submitted. */
  isReview(r: { id: number; login: string }): boolean {
    return r.login === WORKFLOW_BOT && this.ids.reviews.includes(r.id);
  }
  /** A review comment the factory posted (inline in its review, a file comment or a reply), unedited. */
  isComment(c: ReviewComment): boolean {
    const ours = this.ids.comments.includes(c.id) || (c.reviewId !== undefined && this.ids.reviews.includes(c.reviewId));
    return c.login === WORKFLOW_BOT && ours && this.same(c.body);
  }
  /** An issue comment the factory posted, unedited. */
  isIssueComment(c: IssueComment): boolean {
    return c.login === WORKFLOW_BOT && c.id !== undefined && this.ids.issueComments.includes(c.id) && this.same(c.body);
  }
}

/** The comment posted once when a round is green. */
export function approvedComment(rec: ReviewRecord, decisions: Decisions = {}): string {
  const answered = all(rec).filter((f) => f.severity === 'low' && f.status === 'accepted').length;
  const d = answeredDecisions(rec, decisions).size;
  const dec = d === 0 ? '' : `; ${d} ${d === 1 ? 'decision' : 'decisions'} answered`;
  const k = all(rec).filter((f) => f.closedBy === 'dismissed').length;
  const dis = k === 0 ? '' : `; ${k} dismissed by a person`;
  const nc = all(rec).filter((f) => f.closedBy === 'not-confirmed');
  const notConfirmed = nc.length === 0 ? '' : `; ${nc.length} not confirmed by the second look${severityCounts(nc)}`;
  return `AI review: approved after ${rec.round} ${rec.round === 1 ? 'round' : 'rounds'} (no open high or medium; ${answered} low answered${dec}${notConfirmed}${dis})`;
}

/** The decisions of the round a person answered (answers from the trusted record, bound to the decision's fingerprint), by id. */
function answeredDecisions(rec: ReviewRecord, decisions: Decisions): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of answeredIds(decisions, all(rec))) {
    const login = decisions[id]!.login;
    if (/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)) out.set(id, login);
  }
  return out;
}

/** The text an approved comment becomes when a later round is not green. */
export const supersededComment = (n: number, m: number): string =>
  `AI review: approval from round ${n} no longer holds: round ${m} has open findings or decisions.\n\n<!-- factory:ai-review-approved-superseded ${n} -->`;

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
 * The threads of the record's findings, by id. A thread belongs to a finding when its root comment is one the factory
 * posted, unedited (PostedLog), carries the finding's marker, and is on the finding's file with its title: an id the
 * reviewer reused for a different finding (another fingerprint) has no thread, and a copy or an edit by anyone else
 * (the CI builder included) is not the factory's. A decision's thread must also open with the decision tag, and a
 * thread opened with the decision tag belongs to a decision only: a medium or low re-sent as a decision gets a thread of
 * its own that shows the question and how to answer it, so a reply written under the old finding is never its answer,
 * and the replies under a decision raised to high are never read as anything. Those old threads are `stale` (postReview
 * resolves them). High, medium and low keep their thread across those three severities.
 */
async function findingThreads(gh: ReviewClient, pr: number, rec: ReviewRecord, log: PostedLog): Promise<{ threads: Map<string, FindingThread[]>; stale: FindingThread[] }> {
  const [comments, threads] = await Promise.all([gh.listReviewComments(pr), gh.listReviewThreads(pr)]);
  const byId = new Map(comments.map((c) => [c.id, c]));
  const out = new Map<string, FindingThread[]>();
  const stale: FindingThread[] = [];
  for (const thread of threads) {
    const root = byId.get(thread.rootCommentId);
    if (root === undefined || !log.isComment(root)) continue;
    const body = lf(root.body);
    const f = all(rec).find((x) => body.includes(findingMarker(x.id)));
    if (f === undefined || root.path !== f.file) continue;
    const firstLine = body.split('\n', 1)[0]!;
    const tag = (Object.keys(TAG) as Severity[]).find((t) => firstLine === `${TAG[t]} · ${f.title}`);
    if (tag === undefined) continue;
    const replies = comments.filter((c) => c.inReplyTo === root.id);
    if ((tag === 'decision') !== (f.severity === 'decision')) {
      stale.push({ thread, root, replies });
      continue;
    }
    const list = out.get(f.id) ?? [];
    list.push({ thread, root, replies });
    out.set(f.id, list);
  }
  return { threads: out, stale };
}

/** A reply that starts with `/dismiss` or `/factory` is a command, never the answer of a decision (S1). */
const COMMAND_REPLY = /^\s*\/(dismiss|factory)\b/;

type Answers = Record<string, { login: string; at: string; text: string }>;

/** An open decision with no postable line: on a changed file (file-level comment) or on the PR description (issue comment). */
const lineless = (rec: ReviewRecord): Finding[] => rec.bodyOnly.filter((f) => f.severity === 'decision' && f.status === 'open');

/** The issue comment of a decision that cannot be anchored to a file: its text, where it is, the answer form, its marker. */
export function decisionIssueText(f: Finding): string {
  return `${TAG[f.severity]} · ${f.title}\n\n${f.body}\n\nOn: ${shownPath(f.file)}\n\n${howToAnswer(f.id, 'issue')}\n\n${findingMarker(f.id)}`;
}

/**
 * The factory's issue comments of the record's decisions, by id: a comment the factory posted, unedited (PostedLog),
 * whose marker, title line and file match (id + fingerprint).
 */
function decisionIssueComments(comments: IssueComment[], rec: ReviewRecord, log: PostedLog): Map<string, IssueComment> {
  const out = new Map<string, IssueComment>();
  for (const f of all(rec)) {
    if (f.severity !== 'decision') continue;
    for (const c of comments) {
      const body = lf(c.body);
      if (!log.isIssueComment(c) || !body.includes(findingMarker(f.id)) || body.split('\n', 1)[0] !== `${TAG[f.severity]} · ${f.title}`
        || !body.includes(`\n\nOn: ${shownPath(f.file)}\n\n`)) continue;
      const had = out.get(f.id);
      if (had === undefined || Date.parse(c.at) < Date.parse(had.at)) out.set(f.id, c);
    }
  }
  return out;
}

/** The answer text of `/decide <id>` followed by any white space (a line break too) and the answer; null otherwise. */
export function decideAnswer(body: string, id: string): string | null {
  const prefix = `/decide ${id}`;
  if (!body.startsWith(prefix) || !/^\s/.test(body.slice(prefix.length))) return null;
  return body.slice(prefix.length).trim();
}

/**
 * Per decision of the record, the latest answer by an approver: a reply in its thread, or, for a decision posted as an
 * issue comment, a later issue comment `/decide <id> <answer>` (any white space after the id).
 */
async function answersFrom(rec: ReviewRecord, threads: Map<string, FindingThread[]>, comments: IssueComment[],
  posts: Map<string, IssueComment>, isApprover: (login: string) => Promise<boolean>): Promise<Answers> {
  const out = Object.create(null) as Answers;
  for (const f of all(rec)) {
    if (f.severity !== 'decision') continue;
    const candidates: { login: string; at: string; text: string }[] = [];
    for (const t of threads.get(f.id) ?? []) for (const r of t.replies) if (!COMMAND_REPLY.test(r.body)) candidates.push({ login: r.login, at: r.at, text: r.body });
    // A posted builder reply is never an answer (in local runs it is posted by the person running the factory).
    const post = posts.get(f.id);
    if (post !== undefined) {
      for (const c of comments) {
        const text = decideAnswer(c.body, f.id);
        if (text !== null && Date.parse(c.at) > Date.parse(post.at)) candidates.push({ login: c.login, at: c.at, text });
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
 * access (the approval-label check). Only threads and comments the factory posted (`posted`) count. The text is raw:
 * `review decisions` cleans it.
 */
export async function readDecisionAnswers(gh: ReviewClient, pr: number, rec: ReviewRecord, posted: PostedIds = emptyPosted()): Promise<Answers> {
  const isApprover = approverCheck((l) => gh.permission(l));
  const log = new PostedLog(posted);
  const [{ threads }, comments] = await Promise.all([findingThreads(gh, pr, rec, log), gh.issueComments(pr)]);
  return answersFrom(rec, threads, comments, decisionIssueComments(comments, rec, log), isApprover);
}

/**
 * Posts the record's round: the review once per round (round marker in a review the factory posted); each open
 * decision without a line once, as a file-level comment on its changed file or, on the PR description (or when the
 * file comment is refused), as an issue comment; then resolves the threads of findings now fixed or accepted, posts
 * each builder reply under its thread once (lows of the record only), and the approved comment once when green for the
 * code given (`code`, the CODE SIG of the reviewed tip: without it, or when it is not the record's, no approved
 * comment). Threads of a finding under its old kind (a decision it became, or a decision raised to high) are resolved.
 * A builder reply that closed a low is posted once in its thread under `REPLY_CLOSES`; for a low without a thread, one issue
 * comment lists the replies (`lowRepliesComment`, at most `LOW_REPLIES_MAX`, once per reply marker).
 * `headSha` is the commit to review (default: the PR head). A finding is posted again inline when all its
 * threads are resolved (it was fixed or accepted and is open again). `note`: a trusted line for the review and the
 * approved comment (checks that did not run). Every post is recorded in `log` at once. Returns
 * what it did and the decision answers it read.
 */
export async function postReview(gh: ReviewClient, pr: number, rec: ReviewRecord, replies: Replies,
  o: { headSha?: string | undefined; code?: string | undefined; log?: PostedLog; decisions?: Decisions; note?: string } = {}): Promise<{
  posted: boolean; resolved: number; replied: number; approved: boolean; answers: Answers;
}> {
  const log = o.log ?? new PostedLog();
  const isApprover = approverCheck((l) => gh.permission(l));
  const [{ threads, stale }, comments] = await Promise.all([findingThreads(gh, pr, rec, log), gh.issueComments(pr)]);
  const posts = decisionIssueComments(comments, rec, log);
  // Ids with a visible (unresolved) thread: an open finding whose threads are all resolved is posted again.
  const visible = new Set([...threads].filter(([, ts]) => ts.some((t) => !t.thread.isResolved)).map(([id]) => id));
  let sha = o.headSha;
  const commit = async (): Promise<string> => (sha ??= await gh.headSha(pr));
  const issueComment = async (body: string): Promise<void> => log.issueComment(await gh.postComment(pr, body), body);

  let posted = false;
  let fellBack = false;
  const marker = roundMarker(rec.round);
  const seen = (await gh.reviewBodies(pr)).some((r) => r.body.includes(marker) && log.isReview(r));
  if (!seen) {
    const c = await commit();
    const p = reviewPayload(rec, c, visible, true, o.decisions, o.note);
    try {
      log.review(await gh.createReview(pr, { commitId: c, ...p }), p.body, p.comments.map((x) => x.body));
    } catch (e) {
      // One line GitHub will not take would fail every post of the round: once more, every inline comment in the body.
      if (p.comments.length === 0 || !unprocessable(e)) throw e;
      process.stderr.write(`review post: GitHub refused the inline comments (${(e as Error).message.split('\n', 1)[0]}); posting them in the review body\n`);
      const q = reviewPayload(rec, c, visible, false, o.decisions, o.note);
      log.review(await gh.createReview(pr, { commitId: c, ...q }), q.body, []);
      fellBack = true;
    }
    posted = true;
  }

  // A decision with a line that has no thread (its inline comment went into the body after a refusal, now or in an
  // earlier post of this round) is posted the lineless way: an issue comment answered by `/decide <id> <answer>`.
  if (fellBack || seen) {
    for (const f of rec.findings) {
      if (f.severity !== 'decision' || f.status !== 'open' || f.line === undefined || threads.has(f.id) || posts.has(f.id)) continue;
      await issueComment(decisionIssueText(f));
    }
  }

  for (const f of lineless(rec)) {
    if (visible.has(f.id) || posts.has(f.id)) continue;
    if (f.file !== PR_DESCRIPTION) {
      const body = findingText(f, false, true);
      let id: number | undefined;
      try {
        id = await gh.createFileComment(pr, { commitId: await commit(), path: f.file, body });
      } catch (e) {
        // The file cannot carry a comment: the decision goes in an issue comment instead.
        process.stderr.write(`review post: file comment on ${f.file} refused (${(e as Error).message.split('\n', 1)[0]}); posting decision ${f.id} as an issue comment\n`);
      }
      if (id !== undefined) {
        log.comment(id, body);
        continue;
      }
    }
    await issueComment(decisionIssueText(f));
  }

  // A finding a person dismissed gets one note in its thread, before the thread is resolved below.
  for (const f of all(rec)) {
    if (f.closedBy !== 'dismissed' || f.dismissed === undefined) continue;
    const ts = threads.get(f.id) ?? [];
    const t = ts.find((x) => !x.thread.isResolved) ?? ts[0];
    if (t === undefined) continue;
    const m = dismissedMarker(f.id);
    if (ts.some((x) => x.replies.some((c) => c.body.includes(m) && log.isComment(c)))) continue;
    const body = dismissedNote(f);
    log.comment(await gh.replyToReviewComment(pr, t.root.id, body), body);
  }

  let resolved = 0;
  // A thread of the finding under its old kind (decision or not) is no longer where it is discussed: resolved.
  for (const t of stale) {
    if (t.thread.isResolved) continue;
    try {
      await gh.resolveThread(t.thread.id);
      resolved++;
    } catch (e) {
      // Only tidying: a later run resolves it again.
      process.stderr.write(`review post: could not resolve a thread of ${t.root.path} (${(e as Error).message.split('\n', 1)[0]})\n`);
    }
  }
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
    if (ts.some((x) => x.replies.some((c) => c.body.includes(m) && log.isComment(c)))) continue;
    const body = `${REPLY_CLOSES}\n\n${reply.text}\n\n${m}`;
    log.comment(await gh.replyToReviewComment(pr, t.root.id, body), body);
    replied++;
  }
  // A low closed by a reply that has no thread: its reply was never shown. One issue comment lists them, once per reply.
  const listed: { f: Finding; reply: { text: string; at: string } }[] = [];
  for (const f of all(rec)) {
    if (listed.length >= LOW_REPLIES_MAX) break;
    const reply = Object.hasOwn(replies, f.id) ? replies[f.id] : undefined;
    if (f.severity !== 'low' || f.closedBy !== 'reply' || reply === undefined || (threads.get(f.id) ?? []).length > 0) continue;
    const m = replyMarker(f.id, reply.at);
    if (comments.some((c) => c.body.includes(m) && log.isIssueComment(c))) continue;
    listed.push({ f, reply });
  }
  if (listed.length > 0) await issueComment(lowRepliesComment(listed));

  let approved = false;
  if (rec.green && o.code !== undefined && o.code === rec.codeSig) {
    const am = approvedMarker(rec.round);
    if (!comments.some((c) => c.body.includes(am) && log.isIssueComment(c))) {
      await issueComment(`${approvedComment(rec, o.decisions)}${o.note === undefined ? '' : `\n\n${o.note}`}\n\n${am}`);
      approved = true;
    }
  } else if (!rec.green) {
    // An approval of an earlier round no longer holds: each of the factory's own approved comments (bot login, id
    // recorded, body unedited) is edited, so readers do not see a stale approval. A failed edit is logged only.
    for (const c of comments) {
      const m = /<!-- factory:ai-review-approved (\d+) -->/.exec(c.body);
      if (m === null || c.id === undefined || !log.isIssueComment(c)) continue;
      const n = Number(m[1]);
      if (!(n < rec.round)) continue;
      const body = supersededComment(n, rec.round);
      try {
        await gh.updateComment(c.id, body);
        log.edited(body);
      } catch (e) {
        process.stderr.write(`review post: could not mark the approval of round ${n} as superseded (${(e as Error).message.split('\n', 1)[0]})\n`);
      }
    }
  }

  const answers = await answersFrom(rec, threads, comments, posts, isApprover);
  return { posted, resolved, replied, approved, answers };
}

/** Hidden marker of the comment posted when the review pauses for lack of progress (await-ai-review-help). */
export const PAUSED_MARKER = '<!-- factory:ai-review-paused -->';
/** Longest quoted reason per criterion in the paused comment. */
const PAUSED_REASON_CAP = 200;
/** Most criteria the paused comment names and quotes; the rest are counted. */
const PAUSED_QUOTED = 5;
/** Binds a paused comment to the CODE SIG it was posted for: one comment per code. */
const pausedCodeMarker = (code: string): string => `<!-- factory:ai-review-paused-code ${code} -->`;

/**
 * The comment of a paused review: the open findings (record text, already cleaned), the builder's replies to them, and
 * the three ways on. `code` is the tip's CODE SIG. It stays under BODY_CAP: replies are cut from the last one back,
 * then finding lines left out, with a note.
 */
export function pausedComment(rec: ReviewRecord, replies: Replies, code: string): string {
  const open = all(rec).filter((f) => f.status === 'open');
  const noop = rec.fixNoop?.codeSig === code;
  // Only the reviewer's own omissions open: the stage never asks the builder, and /factory runs the reviewer again.
  const owed = reviewerOwed(rec);
  const why = noop ? 'the builder\'s last fix run changed no code and replied to nothing' : 'the same findings stayed open without progress';
  // Criteria the reviewer said it could not check (an explicit unverified with evidence): quoted, and a person decides.
  const couldNot = open.some((f) => f.id === 'criteria-unverified') ? (rec.criteria ?? []).filter((c) => c.verdict === 'unverified' && c.evidence !== '') : [];
  const incomplete = open.some((f) => f.id === 'findings-dropped') || (rec.criteria ?? []).some((c) => c.verdict === 'unverified' && c.evidence === '');
  // The factory's sentence names at most PAUSED_QUOTED criteria; the reasons follow on their own lines, each in double
  // quotes with any double quote inside turned single, so a reason can neither close its quote nor read as the factory.
  const shown = couldNot.slice(0, PAUSED_QUOTED);
  const more = couldNot.length - shown.length;
  const nums = `${shown.map((c) => c.criterion).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  const reasons = couldNot.length === 0 || !owed || noop ? [] : [
    '',
    'The reviewer\'s reasons, in its own words:',
    ...shown.map((c) => `- Criterion ${c.criterion}: "${oneLine(clean(c.evidence, PAUSED_REASON_CAP, [])).replace(/"/g, '\'')}"`),
    ...(more > 0 ? [`- and ${more} more (see the table in the review)`] : []),
  ];
  const first = owed && !noop
    ? couldNot.length > 0
      ? `AI review paused after round ${rec.round}: the reviewer could not check acceptance ${couldNot.length === 1 ? 'criterion' : 'criteria'} ${nums}${incomplete ? ' and its other output was incomplete' : ''}, which the builder cannot fix; a person decides.`
      : `AI review paused after round ${rec.round}: the reviewer's own output was incomplete, which the builder cannot fix.`
    : `AI review paused after round ${rec.round}: ${why}, so the factory stopped asking the builder to fix them.`;
  const head = [first, ...reasons, '', 'Open findings:'];
  const entries: { full: string; cut: string }[] = open.map((f) => {
    const line = `- ${TAG[f.severity]} · ${shownPath(f.file)}${f.line === undefined ? '' : `:${f.line}`} · ${f.title}`;
    return { full: line, cut: line };
  });
  const answered = open.filter((f) => replies[f.id] !== undefined);
  if (answered.length > 0) {
    entries.push({ full: '\nBuilder replies:', cut: '\nBuilder replies:' });
    for (const f of answered) entries.push({ full: `- ${f.id}: ${replies[f.id]!.text}`, cut: `- ${f.id}: (cut)` });
  }
  const tail = [
    '',
    `Ways on: (1) push a fix to this branch; (2) comment \`/factory\` to ${owed ? 'run the reviewer again' : 'have the builder try the open findings once more'}; (3) a person with write access adds the label \`factory:ai-review-override\`, which counts as green for the current code only (the pull request's history shows who added it); (4) a person with write access closes one finding with \`/dismiss <id> <reason>\` (the id is under each finding in the review).`,
    '',
    PAUSED_MARKER,
    pausedCodeMarker(code),
  ];
  return capped(head, entries, tail, '\n');
}

/** Posts the paused comment once per CODE SIG (only the factory's own, unedited comments count). True when it posted. */
/**
 * `mention`: the requester's logins (item 2), each matched against the login pattern here again; at most 5 are mentioned
 * after the factory's text (the only @mentions in the comment).
 */
export async function postPaused(gh: ReviewClient, pr: number, rec: ReviewRecord, replies: Replies, code: string, log: PostedLog = new PostedLog(), mention: string[] = []): Promise<boolean> {
  const m = pausedCodeMarker(code);
  if ((await gh.issueComments(pr)).some((c) => c.body.includes(PAUSED_MARKER) && c.body.includes(m) && log.isIssueComment(c))) return false;
  const who = mention.filter((l) => /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(l)).slice(0, 5);
  const body = `${pausedComment(rec, replies, code)}${who.length > 0 ? `\n\ncc ${who.map((l) => `@${l}`).join(' ')}` : ''}`;
  log.issueComment(await gh.postComment(pr, body), body);
  return true;
}
