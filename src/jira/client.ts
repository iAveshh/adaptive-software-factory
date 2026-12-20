/**
 * The Jira Cloud REST client of the trusted steps (docs/superpowers/specs/2026-12-19-jira-tickets-design.md). Works the
 * same on every Jira Cloud plan: Basic sign-in with an e-mail and an API token, either on `<site>.atlassian.net`
 * (classic token) or on `api.atlassian.com/ex/jira/<cloudId>` (scoped token). The token goes to no other host, and only
 * keys of the configured project are ever requested, so an account that can see more (Free has no project
 * permissions) still reads one project.
 */
import { JIRA_SITE_RE } from '../config/schema.js';

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'manual'; signal?: AbortSignal }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type JiraErrorKind = 'refused' | 'not-found' | 'moved' | 'unreachable' | 'bad-key' | 'bad-response';

export class JiraError extends Error {
  constructor(readonly kind: JiraErrorKind, message: string) {
    super(message);
    this.name = 'JiraError';
  }
}

/** What the factory says when Jira refuses the token. */
export const JIRA_REFUSED = 'Jira token refused or expired (HTTP 401 or 403): renew JIRA_API_TOKEN, and check the e-mail (jira.email or the JIRA_EMAIL secret)';

export interface JiraUser { accountId: string; displayName: string }
export interface JiraIssue {
  key: string;
  projectKey: string;
  summary: string;
  /** The description as Jira sent it (ADF), for adfToText. */
  description: unknown;
  labels: string[];
  updated: string;
  statusCategory: string;
  parent: { key: string } | null;
  /** Inward links of any type: `type` is the link type's name, `key` the ticket on the other end. */
  inward: { type: string; key: string; statusCategory: string }[];
  assignee: JiraUser | null;
  reporter: JiraUser | null;
}
export interface JiraComment { id: string; author: JiraUser | null; body: unknown; created: string }
export interface JiraChild { key: string; summary: string; statusCategory: string }

export interface JiraClient {
  issue(key: string): Promise<JiraIssue>;
  comments(key: string): Promise<JiraComment[]>;
  /** The newest comments, newest first, paged 100 at a time, at most `cap` (for de-duplicating the factory's notices). */
  allComments(key: string, cap?: number): Promise<JiraComment[]>;
  children(key: string): Promise<JiraChild[]>;
  addComment(key: string, text: string): Promise<void>;
  addRemoteLink(key: string, url: string, title: string): Promise<void>;
  myself(): Promise<JiraUser>;
}

export const ISSUE_FIELDS = 'summary,description,labels,parent,issuelinks,assignee,reporter,updated,project,status';
export const JIRA_TRIES = 3;
export const RETRY_AFTER_MAX_MS = 60_000;
const TIMEOUT_MS = 20_000;
const COMMENTS_MAX = 50;
const CHILDREN_MAX = 100;

export interface JiraClientOptions {
  site?: string | undefined;
  cloudId?: string | undefined;
  email: string;
  token: string;
  projectKey: string;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

/** The REST base URL; throws for anything that is not Jira Cloud. */
export function jiraBase(o: Pick<JiraClientOptions, 'site' | 'cloudId'>): string {
  if (o.site !== undefined && o.cloudId === undefined && JIRA_SITE_RE.test(o.site)) return `https://${o.site}/rest/api/3`;
  if (o.cloudId !== undefined && o.site === undefined && /^[0-9a-f-]{36}$/.test(o.cloudId)) return `https://api.atlassian.com/ex/jira/${o.cloudId}/rest/api/3`;
  throw new JiraError('bad-key', 'set exactly one of jira.site (<site>.atlassian.net) and jira.cloudId');
}

/** Plain text as an ADF document: one paragraph per blank-line block, line breaks kept, nothing clickable added. */
export function textToAdf(text: string): unknown {
  const paras = text.replace(/\r\n?/g, '\n').split(/\n{2,}/).filter((p) => p.trim() !== '');
  return {
    type: 'doc',
    version: 1,
    content: paras.map((p) => ({
      type: 'paragraph',
      content: p.split('\n').flatMap((line, i) => [...(i > 0 ? [{ type: 'hardBreak' }] : []), ...(line === '' ? [] : [{ type: 'text', text: line }])]),
    })),
  };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const user = (v: unknown): JiraUser | null => {
  const o = obj(v);
  return typeof o['accountId'] === 'string' ? { accountId: o['accountId'], displayName: s(o['displayName']) } : null;
};
const category = (status: unknown): string => s(obj(obj(status)['statusCategory'])['key']);

/** Jira Cloud answers 404, not 401, when it treats a sign-in as anonymous (seen 2026-12-20, trial run 50594877712: an e-mail of another account). */
export const JIRA_404_HINT = ' (it does not exist, the factory account cannot see it, or Jira did not accept the sign-in: the e-mail must be the one of the account that made the token)';

export function jiraClient(o: JiraClientOptions): JiraClient {
  const base = jiraBase(o);
  const f: FetchLike = o.fetch ?? ((url, init) => fetch(url, init as RequestInit));
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const auth = `Basic ${Buffer.from(`${o.email}:${o.token}`).toString('base64')}`;
  const keyRe = new RegExp(`^${o.projectKey}-[1-9][0-9]{0,9}$`);
  const checkKey = (key: string): string => {
    if (!keyRe.test(key)) throw new JiraError('bad-key', `${key.slice(0, 40)} is not a ticket of the configured Jira project ${o.projectKey}`);
    return key;
  };
  const scrub = (m: string): string => (o.token === '' ? m : m.split(o.token).join('***'));

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    let last = 'no answer';
    for (let attempt = 1; attempt <= JIRA_TRIES; attempt++) {
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        res = await f(`${base}${path}`, {
          method,
          headers: { Authorization: auth, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        last = scrub(e instanceof Error ? e.message : String(e)).slice(0, 200);
        if (attempt < JIRA_TRIES) await sleep(1000 * attempt);
        continue;
      }
      if (res.status === 401 || res.status === 403) throw new JiraError('refused', JIRA_REFUSED);
      if (res.status === 404) throw new JiraError('not-found', `Jira answered 404 for ${path.split('?')[0]}${JIRA_404_HINT}`);
      if (res.status >= 300 && res.status < 400) throw new JiraError('moved', `Jira redirected ${path.split('?')[0]} (HTTP ${res.status}); the factory does not follow redirects`);
      if (res.status === 429 || res.status >= 500) {
        last = `HTTP ${res.status}`;
        if (attempt < JIRA_TRIES) {
          const ra = Number(res.headers.get('retry-after'));
          await sleep(res.status === 429 && Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, RETRY_AFTER_MAX_MS) : 1000 * attempt);
        }
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw new JiraError('bad-response', `Jira answered HTTP ${res.status} for ${path.split('?')[0]}`);
      const text = await res.text();
      if (text === '') return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new JiraError('bad-response', `Jira's answer for ${path.split('?')[0]} is not JSON`);
      }
    }
    throw new JiraError('unreachable', `Jira could not be reached after ${JIRA_TRIES} tries (${last})`);
  }

  return {
    async issue(key) {
      const r = obj(await call('GET', `/issue/${checkKey(key)}?fields=${ISSUE_FIELDS}`));
      const fl = obj(r['fields']);
      const got = s(r['key']);
      const project = s(obj(fl['project'])['key']);
      // A ticket moved to another key or project answers under its new key: it is not the ticket that was started.
      if (got !== key || project !== o.projectKey) throw new JiraError('moved', `Jira ticket ${key} now answers as ${got.slice(0, 40) || 'another ticket'}; start the change again from its new key`);
      const parentKey = s(obj(fl['parent'])['key']);
      const links = Array.isArray(fl['issuelinks']) ? (fl['issuelinks'] as unknown[]).map(obj) : [];
      return {
        key: got,
        projectKey: project,
        summary: s(fl['summary']),
        description: fl['description'] ?? null,
        labels: Array.isArray(fl['labels']) ? (fl['labels'] as unknown[]).filter((l): l is string => typeof l === 'string') : [],
        updated: s(fl['updated']),
        statusCategory: category(fl['status']),
        parent: parentKey === '' ? null : { key: parentKey },
        inward: links.filter((l) => l['inwardIssue'] !== undefined).map((l) => {
          const other = obj(l['inwardIssue']);
          return { type: s(obj(l['type'])['name']), key: s(other['key']), statusCategory: category(obj(other['fields'])['status']) };
        }),
        assignee: user(fl['assignee']),
        reporter: user(fl['reporter']),
      };
    },
    async comments(key) {
      const r = obj(await call('GET', `/issue/${checkKey(key)}/comment?maxResults=${COMMENTS_MAX}&orderBy=-created`));
      const list = Array.isArray(r['comments']) ? (r['comments'] as unknown[]).map(obj) : [];
      return list.map((c) => ({ id: s(c['id']), author: user(c['author']), body: c['body'] ?? null, created: s(c['created']) }));
    },
    async allComments(key, cap = 500) {
      const k = checkKey(key);
      const out: JiraComment[] = [];
      for (let start = 0; start < cap; start += 100) {
        const r = obj(await call('GET', `/issue/${k}/comment?startAt=${start}&maxResults=100&orderBy=-created`));
        const list = Array.isArray(r['comments']) ? (r['comments'] as unknown[]).map(obj) : [];
        out.push(...list.map((c) => ({ id: s(c['id']), author: user(c['author']), body: c['body'] ?? null, created: s(c['created']) })));
        const total = typeof r['total'] === 'number' ? r['total'] : 0;
        if (list.length === 0 || start + list.length >= total) break;
      }
      return out.slice(0, cap);
    },
    async children(key) {
      // The project too: a child ticket in another project is never a part (as GitHub reads this repository only).
      const jql = encodeURIComponent(`project = "${o.projectKey}" AND parent = ${checkKey(key)} ORDER BY key ASC`);
      const r = obj(await call('GET', `/search/jql?jql=${jql}&fields=summary,status,project&maxResults=${CHILDREN_MAX}`));
      const list = Array.isArray(r['issues']) ? (r['issues'] as unknown[]).map(obj) : [];
      return list
        .filter((i) => keyRe.test(s(i['key'])))
        .map((i) => ({ key: s(i['key']), summary: s(obj(i['fields'])['summary']), statusCategory: category(obj(i['fields'])['status']) }));
    },
    async addComment(key, text) {
      await call('POST', `/issue/${checkKey(key)}/comment`, { body: textToAdf(text) });
    },
    async addRemoteLink(key, url, title) {
      if (!/^https:\/\/[^\s]+$/.test(url)) throw new JiraError('bad-key', 'a remote link must be an https URL');
      await call('POST', `/issue/${checkKey(key)}/remotelink`, { globalId: url, object: { url, title: title.slice(0, 255) } });
    },
    async myself() {
      const u = user(await call('GET', '/myself'));
      if (u === null) throw new JiraError('bad-response', "Jira's answer for /myself has no account id");
      return u;
    },
  };
}
