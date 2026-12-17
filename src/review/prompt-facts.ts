import type { ReviewRecord } from './records.js';

/** Ids of findings the factory computes itself: the reviewer cannot act on them, so the prompt does not list them. */
export const TRUSTED_FINDING_IDS: readonly string[] = ['e2e-none-ran', 'e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed', 'reviewer-changed-files'];

/**
 * The "Review facts" the reviewer's run prompt carries, computed from trusted data only (the config, whether the app
 * started this round, the previous review record). Only ids and severities of previous findings are named, never their
 * titles or text, which the reviewer (an agent) wrote. The one text for CI and for a local run; no quote, dollar sign,
 * backtick or backslash (the workflow renders prompts inside double quotes). '' when there is nothing to say.
 */
export function reviewFactsText(o: {
  e2e: { start?: string | undefined; ready?: string | undefined; use: readonly string[] } | undefined; appStarted: boolean; previous: ReviewRecord | null;
}): string {
  const parts: string[] = [];
  // Only when the factory starts an app (e2e.start): without a start command it never ran one.
  if (o.e2e?.ready !== undefined && o.e2e.start !== undefined) {
    if (o.appStarted) {
      parts.push(`The app is running at ${new URL(o.e2e.ready).origin}; e2e use: ${o.e2e.use.length === 0 ? 'none' : o.e2e.use.join(', ')}. Exercise every acceptance criterion against it with node .factory/factory.mjs review http/screenshot before writing findings; a review that sends no request is not green.`);
    } else {
      parts.push('The app did not start this round; do not exercise it.');
    }
  }
  if (o.previous !== null) {
    const open = [...o.previous.findings, ...o.previous.bodyOnly]
      .filter((f) => f.status === 'open' && !TRUSTED_FINDING_IDS.includes(f.id) && /^[A-Za-z0-9_.-]{1,64}$/.test(f.id));
    if (open.length > 0) {
      parts.push(`Previous round ${o.previous.round} left these findings open: ${open.map((f) => `${f.id} (${f.severity})`).join(', ')}; give each a status (fixed/open/accepted) in findings.json.`);
    }
  }
  return parts.length === 0 ? '' : `Review facts: ${parts.join(' ')}`;
}
