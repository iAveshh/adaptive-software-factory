/**
 * A person's `/dismiss stop <reason>`: the only way past a STOP without changing what it is about. The same checks as a
 * `/dismiss` of an AI review finding: a person with write access, not a bot, the comment not edited, written after the STOP.
 */
// First: entered at findings.js, the cycle findings.js -> pr-body.js -> records.js fails at load.
import '../review/records.js';
import { isBotLogin, APPROVER_ROLES, type ReviewClient } from '../github/client.js';
import { isZforge, type Identity } from '../github/identity.js';
import { clean } from '../review/findings.js';
import { DISMISS_REASON_CAP, parseDismiss } from '../review/dismiss.js';
import type { CheckpointRecord } from './checkpoints.js';

export const STOP_ID = 'stop';

export interface Overrule { login: string; comment: number }

/** Marks every STOP in `stops` that a later comment overrules; returns the comments used. */
export async function overruleStops(gh: Pick<ReviewClient, 'issueComments' | 'permissionStrict'>, pr: number, stops: CheckpointRecord[], who: Identity, secrets: string[]): Promise<Overrule[]> {
  const comments = (await gh.issueComments(pr)).filter((c) => !(c.bot === true || isZforge(c, who) || isBotLogin(c.login)));
  const used: Overrule[] = [];
  for (const c of comments) {
    const parsed = parseDismiss(c.body);
    if (parsed === null || !parsed.ok || parsed.id !== STOP_ID || c.id === undefined) continue;
    if (c.updatedAt === undefined || Date.parse(c.updatedAt) !== Date.parse(c.at)) continue;
    const open = stops.filter((s) => s.overruled === undefined && Date.parse(c.at) > Date.parse(s.at));
    const reason = clean(parsed.reason, DISMISS_REASON_CAP, secrets);
    if (open.length === 0 || reason === '') continue;
    const role = await gh.permissionStrict(c.login);
    if (role === null || !APPROVER_ROLES.has(role)) continue;
    for (const s of open) s.overruled = { login: c.login, at: new Date(c.at).toISOString(), reason, comment: c.id };
    used.push({ login: c.login, comment: c.id });
  }
  return used;
}
