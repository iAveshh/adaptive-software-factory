/**
 * A Jira Cloud ticket as the trusted steps read it (docs/superpowers/specs/2026-12-19-jira-tickets-design.md): the same
 * agent ticket file, snapshot and signature as a GitHub issue, so the changed-ticket rules, the record commit and the
 * stale approval work unchanged. The description is ADF, turned into plain text by adfToText.
 *
 * Trust: ticket text, comments and Jira display names are untrusted data. Logins come only from the trusted `jira.people`
 * map (account id to GitHub login) and are permission-checked on GitHub. Factory comments built here carry no ticket text.
 */
import type { FactoryConfig } from '../config/schema.js';
import { approverCheck, type IssueComment, type IssueInfo } from '../github/client.js';
import { COMMENTS_MAX, FACTORY_LABEL, LOGIN_RE, PEOPLE_MAX, snapshotOf, type TicketParts, type TicketSnapshot } from '../github/ticket.js';
import { adfToText } from './adf.js';
import { TICKET_SECTIONS } from '../ticket-sections.js';
import { JiraError, type JiraClient, type JiraClientOptions, type JiraIssue, type JiraUser } from './client.js';
import type { RelIssue } from '../github/relations.js';

/** The two sections a Jira ticket must have before the agent runs (the GitHub form's required fields). */
export const JIRA_REQUIRED_SECTIONS: readonly string[] = TICKET_SECTIONS.filter((s) => s.required).map((s) => s.name);

/** A stop before the agent: `text` is the factory comment for the Jira ticket (no ticket text in it). */
export interface JiraStop { kind: 'unmarked' | 'sections'; text: string }

export interface JiraTicket {
  /** The ticket as Jira gave it (for the relations: its links); null for an unmarked ticket. */
  issue: JiraIssue | null;
  /** The parent: signed when in this project and readable; sameRepo false when in another project or hidden. */
  parent: RelIssue | null;
  /** The parent's key when it was read and signed (its child tickets are the parts). */
  parentKey: string | null;
  parts: TicketParts;
  snapshot: TicketSnapshot;
  /** Logins (from jira.people) of the assignee and the reporter, permission-checked. */
  requesters: string[];
  stop: JiraStop | null;
}

/** The ticket's number part (ABC-12 gives 12): the snapshot's `number`, with the key beside it. */
export const jiraNumber = (key: string): number => Number(key.slice(key.lastIndexOf('-') + 1));

/** The section headings the description has (`## Problem` and so on, as adfToText writes Jira headings). */
export function missingSections(text: string): string[] {
  const have = new Set([...text.matchAll(/^#{2,3} +(.+?) *$/gm)].map((m) => m[1]!.trim().toLowerCase()));
  return JIRA_REQUIRED_SECTIONS.filter((s) => !have.has(s.toLowerCase()));
}

export function sectionsStop(key: string, missing: string[]): JiraStop {
  return {
    kind: 'sections',
    text: `Factory stopped: ticket ${key} has no ${missing.map((m) => `"${m}"`).join(' and ')} heading in its description. Add the heading${missing.length > 1 ? 's' : ''} (the template the factory installer printed has them) and start the change again. The agent was not run.`,
  };
}

export function unmarkedStop(key: string): JiraStop {
  return { kind: 'unmarked', text: `Factory stopped: ticket ${key} does not have the label ${FACTORY_LABEL}, so the factory does not start it. Add the label and start the change again.` };
}

/** The GitHub login a Jira account maps to in the trusted config, or null. */
export function loginOf(cfg: FactoryConfig, u: JiraUser | null): string | null {
  if (u === null) return null;
  const l = cfg.jira?.people?.[u.accountId];
  return l !== undefined && LOGIN_RE.test(l) ? l : null;
}

async function checkedLogins(cfg: FactoryConfig, users: (JiraUser | null)[], permission: (login: string) => Promise<string | null>): Promise<string[]> {
  const isPerson = approverCheck(permission);
  const out: string[] = [];
  for (const u of users) {
    const l = loginOf(cfg, u);
    if (l === null || out.some((o) => o.toLowerCase() === l.toLowerCase())) continue;
    if (await isPerson(l)) out.push(l);
    if (out.length >= PEOPLE_MAX) break;
  }
  return out;
}

/** The ticket in the shape the GitHub path uses (author: the mapped login, else a fixed phrase, never a display name). */
export function asIssueInfo(cfg: FactoryConfig, i: JiraIssue, text: string): IssueInfo {
  return {
    number: jiraNumber(i.key),
    title: i.summary,
    body: text,
    author: loginOf(cfg, i.reporter) ?? 'a Jira user',
    labels: i.labels,
    assignees: [],
    updatedAt: new Date(Date.parse(i.updated) || 0).toISOString(),
    state: i.statusCategory === 'done' ? 'closed' : 'open',
    isPr: false,
  };
}

/**
 * The full Jira ticket: the agent's file parts, the snapshot (with `key`), the requesters and a stop. Comments reach the
 * agent only from accounts in `jira.people` whose login has write access on GitHub; without a map, none.
 */
export async function readJiraTicket(jira: JiraClient, cfg: FactoryConfig, key: string, permission: (login: string) => Promise<string | null>, warn: (m: string) => void = () => undefined): Promise<JiraTicket> {
  const i = await jira.issue(key);
  // Not marked for the factory: nothing more is read, and nothing is written to the ticket (any dispatcher could name it).
  if (!i.labels.includes(FACTORY_LABEL)) {
    return { issue: null, parent: null, parentKey: null, parts: { issue: null, comments: [], commentsLeft: 0, refs: [] }, snapshot: { ...snapshotOf(asIssueInfo(cfg, i, '')), key }, requesters: [], stop: unmarkedStop(key) };
  }
  // The parent (item 5): in this project it is read and joins the signature. In another project, or hidden from the
  // factory's account (404), it is not read, not signed, and gives no parts; that is stable, so no false "ticket changed".
  // Any other failure leaves the whole ticket unread (it throws): the run stops, fail closed.
  let parent: RelIssue | null = null;
  let parentKey: string | null = null;
  if (i.parent !== null) {
    const pk = i.parent.key;
    const other: RelIssue = { number: jiraNumber(pk) || 1, title: '', body: '', state: 'open', reason: null, sameRepo: false };
    if (pk.slice(0, pk.lastIndexOf('-')) !== i.projectKey) {
      warn(`the parent of ${key} is in another Jira project; it is not read`);
      parent = other;
    } else {
      try {
        const p = await jira.issue(pk);
        parent = { number: jiraNumber(p.key), title: p.summary, body: adfToText(p.description), state: p.statusCategory === 'done' ? 'closed' : 'open', reason: null, sameRepo: true };
        parentKey = p.key;
      } catch (e) {
        if (!(e instanceof JiraError && e.kind === 'not-found')) throw e;
        warn(`the parent of ${key} is hidden from the factory's Jira account; it is not read`);
        parent = other;
      }
    }
  }
  const text = adfToText(i.description);
  const issue = asIssueInfo(cfg, i, text);
  let comments: IssueComment[] = [];
  let left = 0;
  if (Object.keys(cfg.jira?.people ?? {}).length > 0) {
    try {
      const isPerson = approverCheck(permission);
      const all = await jira.comments(key);
      const kept: IssueComment[] = [];
      let eligible = 0;
      for (const c of [...all].sort((a, b) => Date.parse(b.created) - Date.parse(a.created))) {
        const login = loginOf(cfg, c.author);
        if (login === null || !(await isPerson(login))) continue;
        const body = adfToText(c.body);
        if (body.includes('<!-- factory:') || /^\s*Factory(:| stopped| started)/.test(body)) continue;
        eligible++;
        if (kept.length < COMMENTS_MAX) kept.push({ login, body, at: new Date(Date.parse(c.created) || 0).toISOString(), association: 'COLLABORATOR', bot: false });
      }
      // As the GitHub path: only what the cap cut counts as left out.
      left = eligible - kept.length;
      comments = kept.reverse();
    } catch {
      warn(`the comments of ${key} could not be read; the ticket file has none`);
    }
  }
  let requesters: string[] = [];
  try {
    requesters = await checkedLogins(cfg, [i.assignee, i.reporter], permission);
  } catch {
    warn(`the requesters of ${key} could not be checked; nobody is mentioned or assigned`);
  }
  const missing = missingSections(text);
  const stop = missing.length > 0 ? sectionsStop(key, missing) : null;
  const snapshot: TicketSnapshot = { ...snapshotOf(issue, parent), key };
  return { issue: i, parent, parentKey, parts: { issue, comments, commentsLeft: Math.max(0, left), refs: [] }, snapshot, requesters, stop };
}

/**
 * Posts a factory comment on a Jira ticket once: not again when a comment by the same Jira account (the factory's own,
 * from /myself) already starts with the same first line. Returns true when it posted.
 */
export async function postJiraOnce(jira: JiraClient, key: string, text: string): Promise<boolean> {
  const first = text.split('\n')[0]!.trim();
  const me = await jira.myself();
  const existing = await jira.allComments(key);
  if (existing.some((c) => c.author?.accountId === me.accountId && adfToText(c.body).split('\n')[0]!.trim() === first)) return false;
  await jira.addComment(key, text);
  return true;
}

/**
 * Why jiraFromEnv gave null, as a sentence that never holds a secret's value: which part is empty or malformed.
 * The e-mail case names the usual mistakes (spaces, quotes, angle brackets, a missing @ or dot), never the value.
 */
export function jiraEnvProblem(cfg: FactoryConfig, env: NodeJS.ProcessEnv): string {
  const j = cfg.jira;
  if (j === undefined || j.tickets !== true) return 'jira.tickets is not on';
  const parts: string[] = [];
  if ((env['JIRA_API_TOKEN'] ?? '') === '') parts.push('the JIRA_API_TOKEN secret is empty or missing');
  if (j.email === undefined) {
    const e = (env['JIRA_EMAIL'] ?? '').trim();
    if (e === '') parts.push('jira.email is not in factory.yaml and the JIRA_EMAIL secret is empty or missing');
    else if (!JIRA_EMAIL_RE.test(e)) {
      const why: string[] = [];
      if (/\s/.test(e)) why.push('it has spaces');
      if (/["'<>]/.test(e)) why.push('it has quotes or angle brackets');
      const at = e.split('@').length - 1;
      if (at !== 1) why.push(at === 0 ? 'it has no @' : 'it has more than one @');
      else if (!/\.[^\s@]+$/.test(e.slice(e.indexOf('@')))) why.push('it has no dot after the @');
      if (e.length > 320) why.push('it is too long');
      parts.push(`the JIRA_EMAIL secret is not a plain e-mail address${why.length > 0 ? ` (${why.join(', ')})` : ''}; set it to the address alone, such as name@example.com`);
    }
  }
  return parts.length > 0 ? parts.join('; ') : 'the Jira sign-in settings are incomplete';
}

const JIRA_EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{1,63}$/;

/** The Jira client of a trusted step from the trusted config and the token in the environment; null when not set up. */
export function jiraFromEnv(cfg: FactoryConfig, env: NodeJS.ProcessEnv, make: (o: JiraClientOptions) => JiraClient): JiraClient | null {
  const j = cfg.jira;
  const token = env['JIRA_API_TOKEN'] ?? '';
  // The JIRA_EMAIL secret (no jira.email): trimmed, and only an e-mail-shaped value counts (a secret cannot be read back).
  const fromEnv = (env['JIRA_EMAIL'] ?? '').trim();
  const email = j?.email ?? (JIRA_EMAIL_RE.test(fromEnv) ? fromEnv : '');
  if (j === undefined || j.tickets !== true || token === '' || email === '') return null;
  return make({ site: j.site, cloudId: j.cloudId, email, token, projectKey: j.projectKey });
}
