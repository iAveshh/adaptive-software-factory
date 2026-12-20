import { describe, expect, it } from 'vitest';
import { JIRA_REFUSED, JiraError, jiraBase, jiraClient, textToAdf } from '../src/jira/client.js';
import { fakeJira, jiraIssueBody } from './helpers/fake-jira.js';

const TOKEN = 'tok-SECRET-123';
const mk = (routes: Parameters<typeof fakeJira>[0], extra: { cloudId?: string } = {}) => {
  const fj = fakeJira(routes);
  const slept: number[] = [];
  const c = jiraClient({ ...(extra.cloudId ? { cloudId: extra.cloudId } : { site: 'acme.atlassian.net' }), email: 'f@acme.example', token: TOKEN, projectKey: 'ABC', fetch: fj.fetch, sleep: async (ms) => void slept.push(ms) });
  return { c, calls: fj.calls, slept };
};
const err = async (p: Promise<unknown>): Promise<JiraError> => {
  try { await p; } catch (e) { return e as JiraError; }
  throw new Error('did not throw');
};

describe('jira client', () => {
  it('signs in with Basic on the site form and the scoped form', async () => {
    const a = mk({ 'GET /issue/ABC-1': { status: 200, body: jiraIssueBody({ key: 'ABC-1' }) } });
    await a.c.issue('ABC-1');
    expect(a.calls[0]!.url).toMatch(/^https:\/\/acme\.atlassian\.net\/rest\/api\/3\/issue\/ABC-1\?fields=/);
    expect(a.calls[0]!.headers['Authorization']).toBe(`Basic ${Buffer.from(`f@acme.example:${TOKEN}`).toString('base64')}`);
    const id = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';
    const b = mk({ 'GET /issue/ABC-1': { status: 200, body: jiraIssueBody({ key: 'ABC-1' }) } }, { cloudId: id });
    await b.c.issue('ABC-1');
    expect(b.calls[0]!.url.startsWith(`https://api.atlassian.com/ex/jira/${id}/rest/api/3/issue/ABC-1`)).toBe(true);
  });

  it('refuses any other host before a request', () => {
    for (const site of ['evil.example', 'acme.atlassian.net.evil.example', 'https://acme.atlassian.net']) expect(() => jiraBase({ site })).toThrow(JiraError);
    expect(() => jiraBase({})).toThrow(JiraError);
  });

  it('reads an issue with its parent, links, people and status', async () => {
    const { c } = mk({ 'GET /issue/ABC-2': { status: 200, body: jiraIssueBody({ key: 'ABC-2', parent: 'ABC-1', assignee: 'acc-1', reporter: 'acc-2', links: [{ type: 'Blocks', key: 'ABC-3', category: 'done' }], description: { type: 'doc', content: [] } }) } });
    const i = await c.issue('ABC-2');
    expect(i).toMatchObject({ key: 'ABC-2', projectKey: 'ABC', parent: { key: 'ABC-1' }, labels: ['factory'], statusCategory: 'new', assignee: { accountId: 'acc-1' }, reporter: { accountId: 'acc-2' } });
    expect(i.inward).toEqual([{ type: 'Blocks', key: 'ABC-3', statusCategory: 'done' }]);
  });

  it('refuses a key of another project before any request', async () => {
    const { c, calls } = mk({});
    for (const k of ['XYZ-1', 'ABC-0', 'ABC-1/../../myself', 'abc-1']) expect((await err(c.issue(k))).kind).toBe('bad-key');
    expect(calls).toHaveLength(0);
  });

  it('a moved ticket (other key or project) is refused', async () => {
    expect((await err(mk({ 'GET /issue/ABC-1': { status: 200, body: jiraIssueBody({ key: 'XYZ-9' }) } }).c.issue('ABC-1'))).kind).toBe('moved');
    expect((await err(mk({ 'GET /issue/ABC-1': { status: 302, headers: { location: 'https://evil.example' } } }).c.issue('ABC-1'))).kind).toBe('moved');
  });

  it('tries three times on 5xx and lost connections, then says unreachable', async () => {
    const ok = mk({ 'GET /myself': [{ status: 502 }, { throws: 'socket hang up' }, { status: 200, body: { accountId: 'me', displayName: 'Factory' } }] });
    expect(await ok.c.myself()).toEqual({ accountId: 'me', displayName: 'Factory' });
    expect(ok.calls).toHaveLength(3);
    const bad = mk({ 'GET /myself': { status: 503 } });
    const e = await err(bad.c.myself());
    expect(e.kind).toBe('unreachable');
    expect(bad.calls).toHaveLength(3);
  });

  it('a 429 waits as told, capped', async () => {
    const r = mk({ 'GET /myself': [{ status: 429, headers: { 'Retry-After': '7' } }, { status: 429, headers: { 'Retry-After': '9999' } }, { status: 200, body: { accountId: 'me' } }] });
    await r.c.myself();
    expect(r.slept).toEqual([7000, 60_000]);
  });

  it('401 and 403 say the token is refused or expired; 404 is not found', async () => {
    for (const status of [401, 403]) {
      const e = await err(mk({ 'GET /myself': { status } }).c.myself());
      expect(e.kind).toBe('refused');
      expect(e.message).toBe(JIRA_REFUSED);
    }
    const nf = await err(mk({}).c.issue('ABC-1'));
    expect(nf.kind).toBe('not-found');
    expect(nf.message).toContain('did not accept the sign-in');
  });

  it('never puts the token in an error message', async () => {
    const e = await err(mk({ 'GET /myself': { throws: `connect failed for ${TOKEN}` } }).c.myself());
    expect(e.message).not.toContain(TOKEN);
    expect(e.message).toContain('***');
  });

  it('allComments pages the newest comments first, 100 at a time, up to the cap', async () => {
    const page = (from: number, n: number) => ({ status: 200, body: { total: 250, comments: Array.from({ length: n }, (_, i) => ({ id: String(from + i), author: null, body: null, created: 't' })) } });
    const r = mk({ 'GET /issue/ABC-1/comment': [page(0, 100), page(100, 100), page(200, 50)] });
    const all = await r.c.allComments('ABC-1');
    expect(all).toHaveLength(250);
    expect(r.calls.map((c) => new URL(c.url).search)).toEqual(['?startAt=0&maxResults=100&orderBy=-created', '?startAt=100&maxResults=100&orderBy=-created', '?startAt=200&maxResults=100&orderBy=-created']);
    const capped = mk({ 'GET /issue/ABC-1/comment': [page(0, 100), page(100, 100), page(200, 50)] });
    expect(await capped.c.allComments('ABC-1', 150)).toHaveLength(150);
    expect(capped.calls).toHaveLength(2);
  });

  it('children: this project only, in key order, at most 100', async () => {
    const r = mk({ 'GET /search/jql': { status: 200, body: { issues: [{ key: 'ABC-2', fields: { summary: 's', status: { statusCategory: { key: 'done' } }, project: { key: 'ABC' } } }, { key: 'XYZ-1', fields: { summary: 'x' } }] } } });
    expect(await r.c.children('ABC-1')).toEqual([{ key: 'ABC-2', summary: 's', statusCategory: 'done' }]);
    const q = new URL(r.calls[0]!.url).searchParams;
    expect(q.get('jql')).toBe('project = "ABC" AND parent = ABC-1 ORDER BY key ASC');
    expect(q.get('maxResults')).toBe('100');
  });

  it('comments, children, a comment and a remote link', async () => {
    const r = mk({
      'GET /issue/ABC-1/comment': { status: 200, body: { comments: [{ id: '10', author: { accountId: 'acc-1', displayName: 'A' }, body: { type: 'doc' }, created: 't' }] } },
      'GET /search/jql': { status: 200, body: { issues: [{ key: 'ABC-2', fields: { summary: 'part', status: { statusCategory: { key: 'done' } } } }, { key: 'XYZ-5', fields: {} }] } },
      'POST /issue/ABC-1/comment': { status: 201, body: { id: '11' } },
      'POST /issue/ABC-1/remotelink': { status: 201, body: { id: 1 } },
    });
    expect(await r.c.comments('ABC-1')).toEqual([{ id: '10', author: { accountId: 'acc-1', displayName: 'A' }, body: { type: 'doc' }, created: 't' }]);
    expect(await r.c.children('ABC-1')).toEqual([{ key: 'ABC-2', summary: 'part', statusCategory: 'done' }]);
    await r.c.addComment('ABC-1', 'Factory: started.\n\nRun: https://x.example');
    expect(r.calls[2]!.body).toEqual({ body: textToAdf('Factory: started.\n\nRun: https://x.example') });
    await r.c.addRemoteLink('ABC-1', 'https://github.com/o/r/pull/3', 'PR 3');
    expect(r.calls[3]!.body).toEqual({ globalId: 'https://github.com/o/r/pull/3', object: { url: 'https://github.com/o/r/pull/3', title: 'PR 3' } });
    expect((await err(r.c.addRemoteLink('ABC-1', 'javascript:alert(1)', 'x'))).kind).toBe('bad-key');
  });
});
