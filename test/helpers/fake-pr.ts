import { type IssueComment, type ReviewClient, type ReviewComment, type ReviewSubmission, type ReviewThread } from '../../src/github/client.js';
import { PostedLog } from '../../src/review/post.js';

export const BOT = 'github-actions[bot]';
const SHA = 'c'.repeat(40);

/** An in-memory pull request: posting a review creates one thread per inline comment. */
export class FakePr implements ReviewClient {
  /** What the factory posted on this pull request (ai-review-posted.json). */
  log = new PostedLog();
  reviewsPosted: ReviewSubmission[] = [];
  /** `at` is the review's submitted_at, when a test sets one. */
  reviewList: { id: number; login: string; body: string; at?: string }[] = [];
  comments: ReviewComment[] = [];
  threads: ReviewThread[] = [];
  issue: IssueComment[] = [];
  resolved: string[] = [];
  replies: { commentId: number; body: string }[] = [];
  fileComments: { commitId: string; path: string; body: string; subjectType: 'file' }[] = [];
  roles: Record<string, string> = { alice: 'write', bob: 'read', carol: 'admin' };
  /** Logins whose strict permission lookup fails (HTTP 502). */
  failPermission: string[] = [];
  private issueIds = new WeakMap<IssueComment, number>();
  private issueSeq = 5000;
  private nextId = 100;

  async permission(login: string): Promise<string | null> { return this.roles[login] ?? null; }
  async permissionStrict(login: string): Promise<string | null> {
    if (this.failPermission.includes(login)) throw new Error('HTTP 502');
    return this.permission(login);
  }
  async postComment(_pr: number, body: string): Promise<number> {
    const id = this.nextId++;
    this.issue.push({ id, login: BOT, at: '2026-12-16T12:00:00Z', body });
    return id;
  }
  edits: { id: number; body: string }[] = [];
  failUpdate = false;
  async updateComment(id: number, body: string): Promise<void> {
    if (this.failUpdate) throw new Error('HTTP 500');
    const c = this.issue.find((x) => x.id === id);
    if (c === undefined) throw new Error('no such comment');
    c.body = body;
    this.edits.push({ id, body });
  }
  async issueComments(): Promise<IssueComment[]> {
    return this.issue.map((c) => {
      let id = c.id;
      if (id === undefined) {
        id = this.issueIds.get(c) ?? ++this.issueSeq;
        this.issueIds.set(c, id);
      }
      return { ...c, id, updatedAt: c.updatedAt ?? c.at };
    });
  }
  async headSha(): Promise<string> { return SHA; }
  async reviewBodies(): Promise<{ id: number; login: string; body: string; at?: string }[]> { return this.reviewList; }
  async createReview(_pr: number, r: ReviewSubmission): Promise<number> {
    const id = this.nextId++;
    this.reviewsPosted.push(r);
    this.reviewList.push({ id, login: BOT, body: r.body });
    for (const c of r.comments) this.addRoot(BOT, c.path, c.line, c.body, id);
    return id;
  }
  async createFileComment(_pr: number, c: { commitId: string; path: string; body: string }): Promise<number> {
    this.fileComments.push({ ...c, subjectType: 'file' });
    const root: ReviewComment = { id: this.nextId++, login: BOT, at: '2026-12-16T10:30:00Z', body: c.body, path: c.path };
    this.comments.push(root);
    this.threads.push({ id: `T_${root.id}`, isResolved: false, rootCommentId: root.id });
    return root.id;
  }
  async listReviewComments(): Promise<ReviewComment[]> { return this.comments.map((c) => ({ ...c, updatedAt: c.updatedAt ?? c.at })); }
  async listReviewThreads(): Promise<ReviewThread[]> { return this.threads; }
  async resolveThread(id: string): Promise<void> {
    this.resolved.push(id);
    const t = this.threads.find((x) => x.id === id);
    if (t) t.isResolved = true;
  }
  async replyToReviewComment(_pr: number, commentId: number, body: string): Promise<number> {
    const id = this.nextId++;
    this.replies.push({ commentId, body });
    this.comments.push({ id, inReplyTo: commentId, login: BOT, at: '2026-12-16T12:00:00Z', body, path: '' });
    return id;
  }
  addRoot(login: string, path: string, line: number, body: string, reviewId?: number): ReviewComment {
    const c: ReviewComment = { id: this.nextId++, login, at: '2026-12-16T10:30:00Z', body, path, line, ...(reviewId === undefined ? {} : { reviewId }) };
    this.comments.push(c);
    this.threads.push({ id: `T_${c.id}`, isResolved: false, rootCommentId: c.id });
    return c;
  }
  reply(to: ReviewComment, login: string, body: string, at = '2026-12-16T11:00:00Z'): void {
    this.comments.push({ id: this.nextId++, inReplyTo: to.id, login, at, body, path: to.path });
  }
}


