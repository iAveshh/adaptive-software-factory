import type { Approval } from '../gates/gates.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrubSecrets } from '../evidence/scrub.js';

export type CommandRunner = (cmd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

export interface LabelEvent {
  label: string;
  actor: string;
  action: 'labeled' | 'unlabeled';
  /** ISO timestamp from the API; used to order events when present. */
  createdAt?: string;
  /** API event id; tie-breaker when createdAt is equal. */
  id?: number;
}

export interface GithubClient {
  labelEvents(pr: number): Promise<LabelEvent[]>;
  changedPaths(pr: number): Promise<string[]>;
  labels(pr: number): Promise<string[]>;
  /** Labels of the ISSUE the change came from (gh issue view). */
  issueLabels(issue: number): Promise<string[]>;
  /** The login's repository role (admin, maintain, write, triage, read, none), or null when it cannot be determined. */
  permission(login: string): Promise<string | null>;
  /** Pull request reviews, oldest first, each with the commit it was made on (REST commit_id). */
  reviews(pr: number): Promise<Review[]>;
  comment(pr: number, body: string): Promise<void>;
  /** created_at of every workflow revocation comment (REVOKE_MARKER, by github-actions[bot]) on the PR. */
  revocations(pr: number): Promise<string[]>;
  /** Login and created_at of every comment on the PR whose body starts with `/factory` (as the workflow trigger). */
  factoryComments(pr: number): Promise<{ login: string; at: string }[]>;
  /** True only when the environment has a required-reviewers protection rule that names at least one reviewer. */
  environmentHasReviewers(name: string): Promise<boolean>;
}

/** An issue (conversation) comment of a pull request, with a valid created_at; login '' when the account is gone. */
export interface IssueComment {
  /** The comment's id (REST); absent when the API gave none. */
  id?: number;
  login: string;
  at: string;
  body: string;
}

/** A pull request review comment (REST `/pulls/{n}/comments`); `inReplyTo` is the root comment of its thread. */
export interface ReviewComment {
  id: number;
  /** The review the comment belongs to (REST pull_request_review_id). */
  reviewId?: number;
  inReplyTo?: number;
  login: string;
  at: string;
  body: string;
  path: string;
  line?: number;
}

/** A review thread (GraphQL), with the REST id of its first comment. */
export interface ReviewThread {
  id: string;
  isResolved: boolean;
  rootCommentId: number;
}

/** A review the factory submits: always a COMMENT, never APPROVE or REQUEST_CHANGES. */
export interface ReviewSubmission {
  commitId: string;
  event: 'COMMENT';
  body: string;
  comments: { path: string; line: number; side: 'RIGHT'; body: string }[];
}

/** What posting the AI review needs (`factory review post`). */
/**
 * What the AI review's trusted post needs. Every method that posts resolves to the id GitHub gave the new review or
 * comment: the factory records those ids (ai-review-posted.json) and trusts only its own posts.
 */
export interface ReviewClient {
  permission(login: string): Promise<string | null>;
  /** Posts an issue comment on the pull request; resolves to its id. */
  postComment(pr: number, body: string): Promise<number>;
  issueComments(pr: number): Promise<IssueComment[]>;
  /** Replaces the body of an issue comment (by id; the repository is the client's). */
  updateComment(commentId: number, body: string): Promise<void>;
  /** The pull request's head commit. */
  headSha(pr: number): Promise<string>;
  /** Id, login and body of every review on the pull request. */
  reviewBodies(pr: number): Promise<{ id: number; login: string; body: string }[]>;
  /** Resolves to the new review's id (its inline comments carry it as reviewId). */
  createReview(pr: number, review: ReviewSubmission): Promise<number>;
  /** A file-level review comment (no line) on `path` at `commitId`; resolves to its id. */
  createFileComment(pr: number, c: { commitId: string; path: string; body: string }): Promise<number>;
  listReviewComments(pr: number): Promise<ReviewComment[]>;
  listReviewThreads(pr: number): Promise<ReviewThread[]>;
  resolveThread(threadId: string): Promise<void>;
  /** Resolves to the reply's id. */
  replyToReviewComment(pr: number, commentId: number, body: string): Promise<number>;
}

/** The id of the object a REST POST answered with; throws on any other answer. */
function postedId(out: string): number {
  let id: unknown;
  try {
    id = (JSON.parse(out) as { id?: unknown } | null)?.id;
  } catch {
    id = undefined;
  }
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new Error('GitHub answered the post without an id');
  return id;
}

/** What a local run (`factory run`) needs on top: labels, the ticket text and the pull request of the branch. */
export interface LocalGithubClient extends GithubClient {
  /** Adds a label to an issue or a pull request. */
  addLabel(n: number, label: string): Promise<void>;
  issueText(n: number): Promise<{ title: string; body: string; author: string }>;
  /** Opens a pull request; resolves to its number. */
  openPr(o: { head: string; base: string; title: string; body: string }): Promise<number>;
  /** Sets the title and body of a pull request. */
  editPr(n: number, o: { title: string; body: string }): Promise<void>;
  /** The open pull request whose head is `branch`, or null. */
  prForBranch(branch: string): Promise<number | null>;
}

/** Marker of the workflow's durable approval revocation comment (see docs/workflow.md, layer 5). */
export const REVOKE_MARKER = '<!-- factory:revoke-approvals -->';
/** The login of the workflow's own comments and pushes. */
export const WORKFLOW_BOT = 'github-actions[bot]';

export interface Review {
  login: string;
  state: string;
  submittedAt?: string;
  /** The commit the review was submitted on (REST commit_id); absent when the API gave none. */
  commitId?: string;
}

/*
 * gh calls used (tests assert these exact args):
 *   labelEvents:  gh api repos/<repo>/issues/<n>/events --paginate --slurp   (slurp => array of pages)
 *   changedPaths: gh pr diff <n> --repo <repo> --name-only
 *   labels:       gh pr view <n> --repo <repo> --json labels
 *   issueLabels:  gh issue view <n> --repo <repo> --json labels
 *   permission:   gh api repos/<repo>/collaborators/<login>/permission
 *   reviews:      gh api repos/<repo>/pulls/<n>/reviews --paginate --slurp   (REST: commit_id per review)
 *   comment:      gh pr comment <n> --repo <repo> --body <body>
 *   postComment:  gh api -X POST repos/<repo>/issues/<n>/comments --input <private temp file>
 *   issueComments, revocations, factoryComments: gh api repos/<repo>/issues/<n>/comments --paginate --slurp
 *   headSha:      gh pr view <n> --repo <repo> --json headRefOid
 *   reviewBodies: gh api repos/<repo>/pulls/<n>/reviews --paginate --slurp
 *   createReview: gh api -X POST repos/<repo>/pulls/<n>/reviews --input <private temp file>
 *   createFileComment: gh api -X POST repos/<repo>/pulls/<n>/comments --input <private temp file>   (subject_type: file)
 *   listReviewComments: gh api repos/<repo>/pulls/<n>/comments --paginate --slurp
 *   listReviewThreads: gh api graphql --paginate --slurp -f query=<q> -f owner=<o> -f name=<r> -F number=<n>
 *   resolveThread: gh api graphql -f query=<resolveReviewThread mutation> -f id=<thread id>
 *   replyToReviewComment: gh api -X POST repos/<repo>/pulls/<n>/comments/<id>/replies --input <private temp file>
 *   environmentHasReviewers: gh api repos/<repo>/environments/<name>   (name percent-encoded)
 *   addLabel:     gh issue edit <n> --repo <repo> --add-label <label>   (works for pull requests too)
 *   issueText:    gh issue view <n> --repo <repo> --json title,body,author
 *   openPr:       gh pr create --repo <repo> --head <h> --base <b> --title <t> --body-file <private temp file>
 *   editPr:       gh pr edit <n> --repo <repo> --title <t> --body-file <private temp file>
 *   prForBranch:  gh pr list --repo <repo> --head <branch> --state open --json number
 */
export class GhCliClient implements LocalGithubClient, ReviewClient {
  constructor(
    private readonly run: CommandRunner,
    private readonly repo: string,
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) throw new Error(`invalid repo "${repo}", expected owner/name`);
  }

  private async gh(args: string[]): Promise<string> {
    const { stdout, exitCode } = await this.run('gh', args);
    if (exitCode !== 0) {
      // Redact the comment body so it is not echoed into error messages.
      const shown = args.map((a, i) => (args[i - 1] === '--body' ? '<redacted>' : a));
      throw new Error(`command failed (exit ${exitCode}): gh ${shown.join(' ')}\n${scrubSecrets(stdout).slice(0, 500)}`);
    }
    return stdout;
  }

  async labelEvents(pr: number): Promise<LabelEvent[]> {
    const out = await this.gh(['api', `repos/${this.repo}/issues/${pr}/events`, '--paginate', '--slurp']);
    const pages = JSON.parse(out) as unknown[];
    return labelEventsFromRest(pages.flat() as RestLabelEvent[]);
  }

  async changedPaths(pr: number): Promise<string[]> {
    const out = await this.gh(['pr', 'diff', String(pr), '--repo', this.repo, '--name-only']);
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  }

  async labels(pr: number): Promise<string[]> {
    const out = await this.gh(['pr', 'view', String(pr), '--repo', this.repo, '--json', 'labels']);
    return (JSON.parse(out) as { labels: { name: string }[] }).labels.map((l) => l.name);
  }

  async issueLabels(issue: number): Promise<string[]> {
    const out = await this.gh(['issue', 'view', String(issue), '--repo', this.repo, '--json', 'labels']);
    return (JSON.parse(out) as { labels: { name: string }[] }).labels.map((l) => l.name);
  }

  /** Fail closed: any error, an unexpected login or an unparseable answer yields null (never an approver). */
  async permission(login: string): Promise<string | null> {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(login)) return null;
    try {
      const out = await this.gh(['api', `repos/${this.repo}/collaborators/${login}/permission`]);
      const o = JSON.parse(out) as { permission?: unknown; role_name?: unknown } | null;
      const role = typeof o?.role_name === 'string' && o.role_name !== '' ? o.role_name : o?.permission;
      return typeof role === 'string' ? role.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  private async restReviews(pr: number): Promise<RestReview[]> {
    const out = await this.gh(['api', `repos/${this.repo}/pulls/${pr}/reviews`, '--paginate', '--slurp']);
    return (JSON.parse(out) as unknown[]).flat() as RestReview[];
  }

  async reviews(pr: number): Promise<Review[]> {
    return reviewsFromRest(await this.restReviews(pr));
  }

  async reviewBodies(pr: number): Promise<{ id: number; login: string; body: string }[]> {
    return (await this.restReviews(pr))
      .filter((r) => typeof r.id === 'number')
      .map((r) => ({ id: r.id as number, login: r.user?.login ?? '', body: typeof r.body === 'string' ? r.body : '' }));
  }

  async headSha(pr: number): Promise<string> {
    const o = JSON.parse(await this.gh(['pr', 'view', String(pr), '--repo', this.repo, '--json', 'headRefOid'])) as { headRefOid?: unknown } | null;
    const sha = o?.headRefOid;
    if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error(`no head commit for pull request ${pr}`);
    return sha;
  }

  /** Runs `gh api -X POST <path> --input <f>` with `body` as JSON in a private (0600) file in a new private directory. */
  private async ghPost(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST'): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'factory-api-'));
    try {
      const f = join(dir, 'input.json');
      writeFileSync(f, JSON.stringify(body), { mode: 0o600, flag: 'wx' });
      return await this.gh(['api', '-X', method, path, '--input', f]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async createReview(pr: number, r: ReviewSubmission): Promise<number> {
    // The factory never approves or requests changes, whatever the caller passes.
    if (r.event !== 'COMMENT') throw new Error(`refusing to submit a ${String(r.event)} review: the factory only comments`);
    if (!/^[0-9a-f]{40}$/.test(r.commitId)) throw new Error('createReview: commitId must be a full commit sha');
    return postedId(await this.ghPost(`repos/${this.repo}/pulls/${pr}/reviews`, { commit_id: r.commitId, event: 'COMMENT', body: r.body, comments: r.comments }));
  }

  async createFileComment(pr: number, c: { commitId: string; path: string; body: string }): Promise<number> {
    if (!/^[0-9a-f]{40}$/.test(c.commitId)) throw new Error('createFileComment: commitId must be a full commit sha');
    return postedId(await this.ghPost(`repos/${this.repo}/pulls/${pr}/comments`, { commit_id: c.commitId, path: c.path, body: c.body, subject_type: 'file' }));
  }

  async postComment(pr: number, body: string): Promise<number> {
    return postedId(await this.ghPost(`repos/${this.repo}/issues/${pr}/comments`, { body }));
  }

  async updateComment(commentId: number, body: string): Promise<void> {
    if (!Number.isSafeInteger(commentId) || commentId <= 0) throw new Error('invalid comment id');
    await this.ghPost(`repos/${this.repo}/issues/comments/${commentId}`, { body }, 'PATCH');
  }

  async listReviewComments(pr: number): Promise<ReviewComment[]> {
    const out = await this.gh(['api', `repos/${this.repo}/pulls/${pr}/comments`, '--paginate', '--slurp']);
    const raw = (JSON.parse(out) as unknown[]).flat() as Array<{
      id?: unknown; pull_request_review_id?: unknown; in_reply_to_id?: unknown; user?: { login?: string } | null; created_at?: unknown; body?: unknown; path?: unknown; line?: unknown;
    }>;
    const out2: ReviewComment[] = [];
    for (const c of raw) {
      if (typeof c.id !== 'number' || typeof c.created_at !== 'string' || typeof c.body !== 'string') continue;
      const v: ReviewComment = { id: c.id, login: c.user?.login ?? '', at: c.created_at, body: c.body, path: typeof c.path === 'string' ? c.path : '' };
      if (typeof c.pull_request_review_id === 'number') v.reviewId = c.pull_request_review_id;
      if (typeof c.in_reply_to_id === 'number') v.inReplyTo = c.in_reply_to_id;
      if (typeof c.line === 'number') v.line = c.line;
      out2.push(v);
    }
    return out2;
  }

  /** UNVERIFIED(cc-graphql-slurp): that `--slurp` returns the GraphQL pages as an array, as it does for REST. */
  async listReviewThreads(pr: number): Promise<ReviewThread[]> {
    const [owner, name] = this.repo.split('/') as [string, string];
    const q = 'query($owner: String!, $name: String!, $number: Int!, $endCursor: String) { repository(owner: $owner, name: $name) { '
      + 'pullRequest(number: $number) { reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor } '
      + 'nodes { id isResolved comments(first: 1) { nodes { databaseId } } } } } } }';
    const out = await this.gh(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${q}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${pr}`]);
    type Page = { data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: unknown } } } } };
    const threads: ReviewThread[] = [];
    for (const page of JSON.parse(out) as Page[]) {
      const nodes = page?.data?.repository?.pullRequest?.reviewThreads?.nodes;
      if (!Array.isArray(nodes)) throw new Error('unexpected review threads answer');
      for (const t of nodes as Array<{ id?: unknown; isResolved?: unknown; comments?: { nodes?: Array<{ databaseId?: unknown }> } } | null>) {
        const root = t?.comments?.nodes?.[0]?.databaseId;
        if (typeof t?.id === 'string' && typeof root === 'number') threads.push({ id: t.id, isResolved: t.isResolved === true, rootCommentId: root });
      }
    }
    return threads;
  }

  async resolveThread(threadId: string): Promise<void> {
    if (!/^[A-Za-z0-9_=-]{1,200}$/.test(threadId)) throw new Error('invalid review thread id');
    const m = 'mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }';
    await this.gh(['api', 'graphql', '-f', `query=${m}`, '-f', `id=${threadId}`]);
  }

  async replyToReviewComment(pr: number, commentId: number, body: string): Promise<number> {
    if (!Number.isInteger(commentId) || commentId <= 0) throw new Error('invalid review comment id');
    return postedId(await this.ghPost(`repos/${this.repo}/pulls/${pr}/comments/${commentId}/replies`, { body }));
  }

  async comment(pr: number, body: string): Promise<void> {
    await this.gh(['pr', 'comment', String(pr), '--repo', this.repo, '--body', body]);
  }

  async addLabel(n: number, label: string): Promise<void> {
    await this.gh(['issue', 'edit', String(n), '--repo', this.repo, '--add-label', label]);
  }

  async issueText(n: number): Promise<{ title: string; body: string; author: string }> {
    const o = JSON.parse(await this.gh(['issue', 'view', String(n), '--repo', this.repo, '--json', 'title,body,author'])) as {
      title?: unknown; body?: unknown; author?: { login?: unknown } | null;
    } | null;
    return {
      title: typeof o?.title === 'string' ? o.title : '',
      body: typeof o?.body === 'string' ? o.body : '',
      author: typeof o?.author?.login === 'string' ? o.author.login : 'unknown',
    };
  }

  /**
   * Runs gh with `--body-file <f>` appended: the body goes through a private (0600) file in a new private directory,
   * removed afterwards, never as one argument (a long body would exceed the system's per-argument limit).
   */
  private async ghWithBody(args: string[], body: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'factory-pr-'));
    try {
      const f = join(dir, 'body.md');
      writeFileSync(f, body, { mode: 0o600, flag: 'wx' });
      return await this.gh([...args, '--body-file', f]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async openPr(o: { head: string; base: string; title: string; body: string }): Promise<number> {
    const out = await this.ghWithBody(['pr', 'create', '--repo', this.repo, '--head', o.head, '--base', o.base, '--title', o.title], o.body);
    const m = /\/pull\/([0-9]+)\s*$/.exec(out.trim());
    if (!m) throw new Error(`gh pr create printed no pull request URL: ${scrubSecrets(out).slice(0, 200)}`);
    return Number(m[1]);
  }

  async editPr(n: number, o: { title: string; body: string }): Promise<void> {
    await this.ghWithBody(['pr', 'edit', String(n), '--repo', this.repo, '--title', o.title], o.body);
  }

  async prForBranch(branch: string): Promise<number | null> {
    const list = JSON.parse(await this.gh(['pr', 'list', '--repo', this.repo, '--head', branch, '--state', 'open', '--json', 'number'])) as { number?: unknown }[];
    const n = Array.isArray(list) ? list[0]?.number : undefined;
    return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
  }

  /**
   * Every issue comment with a string body and a valid created_at. Fails (throws) when the comments cannot be read:
   * the caller must fail closed, never assume "none".
   */
  async issueComments(pr: number): Promise<IssueComment[]> {
    const out = await this.gh(['api', `repos/${this.repo}/issues/${pr}/comments`, '--paginate', '--slurp']);
    const raw = (JSON.parse(out) as unknown[]).flat() as Array<{ id?: unknown; body?: string; user?: { login?: string } | null; created_at?: string }>;
    return raw
      .filter((c) => typeof c.body === 'string' && typeof c.created_at === 'string' && !Number.isNaN(Date.parse(c.created_at)))
      .map((c) => ({ ...(typeof c.id === 'number' ? { id: c.id } : {}), login: c.user?.login ?? '', at: c.created_at as string, body: c.body as string }));
  }

  async revocations(pr: number): Promise<string[]> {
    return (await this.issueComments(pr)).filter((c) => c.login === WORKFLOW_BOT && c.body.includes(REVOKE_MARKER)).map((c) => c.at);
  }

  async factoryComments(pr: number): Promise<{ login: string; at: string }[]> {
    return (await this.issueComments(pr)).filter((c) => c.body.startsWith('/factory')).map((c) => ({ login: c.login, at: c.at }));
  }

  /**
   * Fails (throws) when the environment cannot be read (it does not exist, no permission, bad answer): the caller must
   * fail closed. UNVERIFIED(cc-env-rules): the `protection_rules[]` shape, and that the job token can read it.
   */
  async environmentHasReviewers(name: string): Promise<boolean> {
    const out = await this.gh(['api', `repos/${this.repo}/environments/${encodeURIComponent(name)}`]);
    const rules = (JSON.parse(out) as { protection_rules?: unknown } | null)?.protection_rules;
    if (!Array.isArray(rules)) return false;
    return (rules as ({ type?: unknown; reviewers?: unknown } | null)[]).some(
      (r) => r?.type === 'required_reviewers' && Array.isArray(r.reviewers) && r.reviewers.length > 0,
    );
  }
}

/** A REST issue event (`/issues/{n}/events`), the fields label events use. */
export type RestLabelEvent = { event?: string; label?: { name?: string }; actor?: { login?: string } | null; created_at?: string; id?: number };

/** The label events among REST issue events. */
export function labelEventsFromRest(raw: RestLabelEvent[]): LabelEvent[] {
  const events: LabelEvent[] = [];
  for (const e of raw) {
    if ((e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name) {
      // A missing actor (deleted/ghost account) becomes '' and never counts as an approval.
      const ev: LabelEvent = { label: e.label.name, actor: e.actor?.login ?? '', action: e.event };
      if (e.created_at) ev.createdAt = e.created_at;
      if (typeof e.id === 'number') ev.id = e.id;
      events.push(ev);
    }
  }
  return events;
}

/** A REST pull request review (`/pulls/{n}/reviews`), the fields a Review uses. */
export type RestReview = { id?: number; user?: { login?: string } | null; state?: string; submitted_at?: string; commit_id?: string | null; body?: string | null };

export function reviewsFromRest(raw: RestReview[]): Review[] {
  return raw.map((r) => {
    const v: Review = { login: r.user?.login ?? '', state: String(r.state ?? '') };
    if (r.submitted_at) v.submittedAt = r.submitted_at;
    if (typeof r.commit_id === 'string' && /^[0-9a-f]{40}$/.test(r.commit_id)) v.commitId = r.commit_id;
    return v;
  });
}

const GATE_LABELS: Record<string, Approval['gate']> = {
  'factory:spec-approved': 'spec',
  'factory:plan-approved': 'plan',
  'factory:deploy-approved': 'deploy',
};

// A label counts only if its last event is 'labeled'. The actor is preserved so
// nextStage() can discard approvals made by bot accounts (human-only approvals).
export function approvalsFromEvents(events: LabelEvent[]): Approval[] {
  // Total order: events with no createdAt sort before dated ones and keep input order
  // among themselves; dated events sort by (createdAt, id ?? 0, input index).
  const ordered = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ca = a.e.createdAt;
      const cb = b.e.createdAt;
      if (!ca && !cb) return a.i - b.i;
      if (!ca) return -1;
      if (!cb) return 1;
      // Compare as instants (+00:00 and Z are the same time); string compare only if neither parses.
      const ta = Date.parse(ca);
      const tb = Date.parse(cb);
      if (Number.isNaN(ta) && Number.isNaN(tb)) {
        if (ca !== cb) return ca < cb ? -1 : 1;
      } else if (ta !== tb) {
        return Number.isNaN(ta) ? -1 : Number.isNaN(tb) ? 1 : ta - tb;
      }
      const ia = a.e.id ?? 0;
      const ib = b.e.id ?? 0;
      if (ia !== ib) return ia - ib;
      return a.i - b.i;
    })
    .map((x) => x.e);
  const last = new Map<string, LabelEvent>();
  for (const e of ordered) if (e.label in GATE_LABELS) last.set(e.label, e);
  const approvals: Approval[] = [];
  for (const [label, e] of last) {
    // Fail closed: an approval with no known actor is never returned.
    if (e.action === 'labeled' && e.actor) {
      const a: Approval = { gate: GATE_LABELS[label]!, actor: e.actor };
      if (e.createdAt) a.at = e.createdAt;
      approvals.push(a);
    }
  }
  return approvals;
}

/** Repository roles that may approve a gate: write, maintain or admin. */
export const APPROVER_ROLES = new Set(['write', 'maintain', 'admin']);

/** True for any GitHub App / bot account login (`name[bot]`), case-insensitive. */
export function isBotLogin(login: string): boolean {
  return /\[bot\]$/i.test(login);
}

/**
 * Drops approvals by bots (any `[bot]` login or a name in `extraBots`) and by actors whose repository role is not
 * write, maintain or admin. One permission lookup per login; a failed lookup means not an approver (fail closed).
 */
export async function authorisedApprovals(
  approvals: Approval[],
  permission: (login: string) => Promise<string | null>,
  extraBots: string[] = [],
): Promise<Approval[]> {
  const isApprover = approverCheck(permission, extraBots);
  const out: Approval[] = [];
  for (const a of approvals) if (await isApprover(a.actor)) out.push(a);
  return out;
}

/**
 * Approver authority (A6), as for approval labels: a login counts only when it is not a bot (any `[bot]` login or a
 * name in `extraBots`) and its repository role is write, maintain or admin. One permission lookup per login; a failed
 * lookup means not an approver (fail closed).
 */
export function approverCheck(permission: (login: string) => Promise<string | null>, extraBots: string[] = []): (login: string) => Promise<boolean> {
  const extra = new Set(extraBots.map((b) => b.toLowerCase()));
  const cache = new Map<string, Promise<boolean>>();
  return (login) => {
    const key = login.toLowerCase();
    if (login === '' || isBotLogin(login) || extra.has(key)) return Promise.resolve(false);
    if (!cache.has(key)) cache.set(key, permission(login).catch(() => null).then((role) => role !== null && APPROVER_ROLES.has(role)));
    return cache.get(key)!;
  };
}

/**
 * True when a configured human reviewer approved: per login (non-bot, in `reviewers`, case-insensitive) the LAST
 * decisive review state counts (APPROVED, CHANGES_REQUESTED or DISMISSED; COMMENTED/PENDING ignored). Approved iff
 * at least one configured reviewer's last state is APPROVED and none is CHANGES_REQUESTED.
 *
 * `currentCommits` (the workflow passes it): the commits whose CODE SIG equals the current tip's. An APPROVED review
 * counts only when its commitId is in that set; a stale approval (other code, missing or unfetchable commit) neither
 * approves nor clears that reviewer's earlier changes-requested (it is ignored). Undefined: commits are not checked.
 */
export function reviewApproved(reviews: Review[], reviewers: string[], currentCommits?: ReadonlySet<string>): boolean {
  const allowed = new Set(reviewers.map((r) => r.toLowerCase()));
  const last = new Map<string, string>();
  const ordered = reviews
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ta = a.r.submittedAt ? Date.parse(a.r.submittedAt) : NaN;
      const tb = b.r.submittedAt ? Date.parse(b.r.submittedAt) : NaN;
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
      return a.i - b.i;
    })
    .map((x) => x.r);
  for (const r of ordered) {
    const login = r.login.toLowerCase();
    if (r.login === '' || isBotLogin(r.login) || !allowed.has(login)) continue;
    const st = r.state.toUpperCase();
    // A stale approval (other code, no or unknown commit) is ignored: it neither approves nor clears the same
    // reviewer's earlier changes-requested.
    if (st === 'APPROVED' && currentCommits !== undefined && !(r.commitId !== undefined && currentCommits.has(r.commitId))) continue;
    if (st === 'APPROVED' || st === 'CHANGES_REQUESTED' || st === 'DISMISSED') last.set(login, st);
  }
  const states = [...last.values()];
  return states.includes('APPROVED') && !states.includes('CHANGES_REQUESTED');
}
