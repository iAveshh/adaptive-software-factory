/**
 * The project's GitHub App as zforge speaks and commits by it (github.app). `enabled: false`: it does neither; what the
 * App posted earlier is still zforge's (identity.ts).
 */
import type { ZforgeConfig } from '../config/schema.js';
import { BOT_EMAIL, BOT_NAME } from '../bot.js';

export type App = NonNullable<NonNullable<ZforgeConfig['github']>['app']>;

export const appInUse = (c: Pick<ZforgeConfig, 'github'>): App | undefined => (c.github?.app?.enabled === true ? c.github.app : undefined);

/** GitHub's address for a bot's commits, which shows the App's logo. */
export const authorOf = (app: App): { name: string; email: string } => ({ name: `${app.slug}[bot]`, email: `${app.botId}+${app.slug}[bot]@users.noreply.github.com` });

/** The author and committer of zforge's commits: with an App only the author is the App's. */
export function commitIdentity(c: Pick<ZforgeConfig, 'github'> | undefined): { committer: { name: string; email: string }; author: { name: string; email: string } } {
  const committer = { name: BOT_NAME, email: BOT_EMAIL };
  const app = c === undefined ? undefined : appInUse(c);
  return { committer, author: app === undefined ? committer : authorOf(app) };
}
