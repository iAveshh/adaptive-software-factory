/**
 * Who is zforge on GitHub: the workflow's bot (the job token), or the GitHub App of the project (github.app), which
 * only speaks (comments, reviews, the pull request it opens, commits). The App is known by the number of its bot user,
 * which a rename keeps. `who` must come from zforge.yaml of the protected default branch.
 *
 * Records a gate reads (approvals revoked, the stamp of spec, plan and ticket, the merge line's state) are written
 * with the job token only and read with `isGateRecord`: an App's copy of one counts for nothing.
 */
import type { ZforgeConfig } from '../config/schema.js';

/** The login of the workflow's own comments and pushes. */
export const WORKFLOW_BOT = 'github-actions[bot]';

export interface Identity {
  /** The numeric user id of the App's bot (github.app.botId); absent without an App. */
  appId?: number;
}

/** With `enabled: false` too: what the App posted earlier is still zforge's. */
export const identityOf = (c: Pick<ZforgeConfig, 'github'>): Identity => (c.github?.app === undefined ? {} : { appId: c.github.app.botId });

/** zforge wrote it. An author without an id is never the App's. */
export const isZforge = (c: { login: string; authorId?: number | undefined }, who: Identity): boolean =>
  c.login === WORKFLOW_BOT || (who.appId !== undefined && c.authorId === who.appId);

/** The author of a record a gate reads: the workflow's bot only. */
export const isGateRecord = (c: { login: string }): boolean => c.login === WORKFLOW_BOT;

/** A commit's author address is the App's: GitHub's `<id>+<slug>[bot]@users.noreply.github.com`. */
export const isZforgeAuthorEmail = (email: string, who: Identity): boolean =>
  who.appId !== undefined && email.startsWith(`${who.appId}+`) && email.endsWith('[bot]@users.noreply.github.com');
