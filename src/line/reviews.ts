/**
 * What the reviewers say about a change the merge line is about to take on: read from GitHub each time, never from the
 * line's state. Rejects when it cannot be told.
 */
import { issueNumberOf } from '../change-id.js';
import type { ZforgeConfig } from '../config/schema.js';
import { humanReviewerRequired } from '../gates/gates.js';
import type { RunGit } from '../git/branch-update.js';
import { APPROVER_ROLES, isBotLogin, latestDecisive, reviewApproved, type GithubClient, type ReviewClient } from '../github/client.js';
import { LOGIN_RE } from '../github/ticket.js';
import { codeSig, effectiveTier, metaTier, reviewCommits, type Git } from '../local/trusted-facts.js';

export type ReviewClientOfLine = Pick<GithubClient, 'reviews' | 'changedPaths' | 'labels' | 'labelEvents' | 'issueLabels'> & Pick<ReviewClient, 'permissionStrict'>;

/** `changes`: who requests changes and may approve. `approval`: a named reviewer's approval is needed and there is none. */
export type Objection = { why: 'changes'; logins: string[] } | { why: 'approval' };

/** `tip`: the change's branch, fetched. */
export async function objection(
  d: { gh: ReviewClientOfLine; git: RunGit },
  o: { pr: number; change: string; tip: string; config: ZforgeConfig },
): Promise<Objection | null> {
  const reviews = await d.gh.reviews(o.pr);
  const logins: string[] = [];
  for (const r of latestDecisive(reviews, (x) => x.submittedAt).values()) {
    if (r.state.toUpperCase() !== 'CHANGES_REQUESTED' || !LOGIN_RE.test(r.login) || isBotLogin(r.login)) continue;
    const role = await d.gh.permissionStrict(r.login);
    if (role !== null && APPROVER_ROLES.has(role)) logins.push(r.login);
  }
  if (logins.length > 0) return { why: 'changes', logins: logins.sort() };

  const git: Git = async (args) => {
    const r = await d.git(args);
    if (r.code !== 0) throw new Error(`git ${args[0] ?? ''} failed (exit ${r.code})`);
    return r.stdout;
  };
  const meta = await d.git(['cat-file', 'blob', `${o.tip}:zforge-evidence/${o.change}/meta.json`]);
  const tier = await effectiveTier({ git, gh: d.gh, tip: o.tip, base: '' /* only read without a pull request */,changeId: o.change, pr: o.pr, config: o.config, meta: metaTier(() => meta.stdout) });
  if (!humanReviewerRequired(tier)) return null;
  // The stage machine's own rule: an approval counts for this code only.
  const current = await reviewCommits(git, reviews, await codeSig(git, o.tip, o.change), o.change);
  return reviewApproved(reviews, o.config.reviewers, current) ? null : { why: 'approval' };
}
