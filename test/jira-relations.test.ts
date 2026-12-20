import { describe, expect, it } from 'vitest';
import { factoryConfigSchema, type FactoryConfig } from '../src/config/schema.js';
import type { HeadPr } from '../src/github/client.js';
import { featureContext, featureFile, jiraBlockedStop, jiraPartsStop, readRelations, relationLines, type RelIssue } from '../src/github/relations.js';
import { snapshotRecord, changeSummary, snapshotOf } from '../src/github/ticket.js';
import { JiraError, jiraClient, type JiraClient, type JiraIssue } from '../src/jira/client.js';
import { BLOCKERS_MAX, decodeFacts, encodeFacts, jiraRelationsClient } from '../src/jira/relations.js';
import { readJiraTicket } from '../src/jira/ticket.js';
import { fakeJira, jiraIssueBody } from './helpers/fake-jira.js';

const cfg = (blocks?: string): FactoryConfig =>
  factoryConfigSchema.parse({
    client: 'c', harness: 'claude-code',
    stack: { language: 'ts', testCommand: 'npm test' },
    codeHost: { kind: 'github', defaultBranch: 'main' },
    deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
    jira: { projectKey: 'ABC', tickets: true, email: 'f@acme.example', site: 'acme.atlassian.net', ...(blocks ? { blocksLinkType: blocks } : {}) },
  });
const issue = (o: Partial<JiraIssue> = {}): JiraIssue => ({
  key: 'ABC-12', projectKey: 'ABC', summary: 'Part two', description: null, labels: ['factory'], updated: '2026-12-19T10:00:00.000+0000',
  statusCategory: 'new', parent: { key: 'ABC-10' }, inward: [], assignee: null, reporter: null, ...o,
});
const pr = (number: number, state: 'open' | 'closed', merged = false): HeadPr => ({ number, state, merged, headRepo: 'o/r' });
const child = (key: string, summary: string, statusCategory = 'new') => ({ key, summary, statusCategory });

function jiraStub(o: { children?: Record<string, ReturnType<typeof child>[]>; fail?: boolean } = {}): JiraClient {
  return {
    issue: async () => { throw new Error('not used'); },
    comments: async () => [], allComments: async () => [],
    children: async (k) => { if (o.fail) throw new JiraError('unreachable', 'down'); return o.children?.[k] ?? []; },
    addComment: async () => undefined, addRemoteLink: async () => undefined, myself: async () => ({ accountId: 'me', displayName: 'F' }),
  };
}
const ghStub = (prs: Record<string, HeadPr[]> = {}) => {
  const calls: string[] = [];
  return { calls, pullsByHead: async (b: string) => (calls.push(b), prs[b] ?? []) };
};
const PARTS = { 'ABC-10': [child('ABC-11', 'Part one', 'done'), child('ABC-12', 'Part two'), child('ABC-13', 'Part three'), child('ABC-15', 'Part five')] };

describe('Jira relations adapter', () => {
  it('parts are the parent\'s child tickets, blockers the inward links of the configured type; branches are factory/<KEY>', async () => {
    const i = issue({ inward: [
      { type: 'Blocks', key: 'ABC-11', statusCategory: 'done' }, { type: 'blocks ', key: 'ABC-14', statusCategory: 'indeterminate' },
      { type: 'Relates', key: 'ABC-20', statusCategory: 'new' }, { type: 'Blocks', key: 'XYZ-3', statusCategory: 'new' },
      { type: 'Blocks', key: 'ABC-14', statusCategory: 'new' }, { type: 'Blocks', key: 'ABC-12', statusCategory: 'new' },
    ] });
    const gh = ghStub({ 'factory/ABC-11': [pr(57, 'closed', true)], 'factory/ABC-15': [pr(61, 'open')] });
    const c = jiraRelationsClient(jiraStub({ children: PARTS }), gh, i, 'ABC-10', cfg());
    const r = await readRelations(c, 12, { number: 10, title: 'Big feature', body: 'b', state: 'open', reason: null, sameRepo: true }, 'o/r', 'ABC');
    expect(r.read).toBe(true);
    expect(gh.calls).toContain('factory/ABC-11');
    expect(gh.calls.every((b) => /^factory\/(ABC|XYZ)-\d+$/.test(b))).toBe(true);
    expect(relationLines(r)).toEqual([
      'Part of ABC-10: Big feature (part 2 of 4)',
      'Depends on: ABC-14 (open), a ticket in another Jira project (open), ABC-11 (merged in #57)',
      'Siblings: ABC-11 merged (#57) · ABC-12 this change · ABC-13 open, not started · ABC-15 open, PR #61',
    ]);
    expect(jiraBlockedStop(r, '123')).toBe('Factory stopped: ticket ABC-12 is blocked by ABC-14 and 1 ticket in another Jira project, not done yet (run 123).\n\nThe agent was not run. When they are done, start the change again: gh workflow run factory.yml -f change=ABC-12');
    expect(jiraBlockedStop(r)).toMatch(/^Factory stopped: ticket ABC-12 is blocked by ABC-14 and 1 ticket in another Jira project, not done yet\.\n/);
  });

  it('a configured link type replaces Blocks; done blockers and a done sibling read "done"', async () => {
    const i = issue({ parent: null, inward: [{ type: 'Blocks', key: 'ABC-14', statusCategory: 'new' }, { type: 'Depends', key: 'ABC-16', statusCategory: 'done' }] });
    const r = await readRelations(jiraRelationsClient(jiraStub(), ghStub(), i, null, cfg('Depends')), 12, null, 'o/r', 'ABC');
    expect(relationLines(r)).toEqual(['Depends on: ABC-16 (done)']);
    expect(jiraBlockedStop(r)).toBeNull();
  });

  it('caps blockers with open ones first; a children read that fails keeps the blockers (a blocked ticket still stops)', async () => {
    const many = [...Array.from({ length: BLOCKERS_MAX + 5 }, (_, k) => ({ type: 'Blocks', key: `ABC-${100 + k}`, statusCategory: 'done' })), { type: 'Blocks', key: 'ABC-999', statusCategory: 'new' }];
    const r = await readRelations(jiraRelationsClient(jiraStub(), ghStub(), issue({ parent: null, inward: many }), null, cfg()), 12, null, 'o/r', 'ABC');
    expect(r.blockers).toHaveLength(BLOCKERS_MAX);
    expect(r.blockers[0]!.number).toBe(999);
    expect(jiraBlockedStop(r)).toContain('blocked by ABC-999,');
    const rc = jiraRelationsClient(jiraStub({ fail: true }), ghStub(), issue({ inward: [{ type: 'Blocks', key: 'ABC-14', statusCategory: 'new' }] }), 'ABC-10', cfg());
    const f = await readRelations(rc, 12, null, 'o/r', 'ABC');
    expect(rc.childrenUnread).toBe(true);
    expect(f.parts).toEqual([]);
    expect(jiraBlockedStop(f)).toContain('blocked by ABC-14');
    expect(jiraPartsStop(f)).toBeNull();
  });

  it('with an open pull request: no parts stop (a sub-task added mid-build), and the blocked stop says /factory', async () => {
    const i = issue({ parent: null, inward: [{ type: 'Blocks', key: 'ABC-14', statusCategory: 'new' }] });
    const f = await featureContext(jiraRelationsClient(jiraStub({ children: { 'ABC-12': [child('ABC-40', 'x')] } }), ghStub(), i, null, cfg()), { n: 12, parent: null, repo: 'o/r', defaultBranch: 'main', blob: async () => null, project: 'ABC', prOpen: true });
    expect(f.stop?.kind).toBe('blocked');
    expect(f.stop?.text).toContain('When it is done, comment /factory on its pull request');
    const g = await featureContext(jiraRelationsClient(jiraStub({ children: { 'ABC-12': [child('ABC-40', 'x')] } }), ghStub(), issue({ parent: null }), null, cfg()), { n: 12, parent: null, repo: 'o/r', defaultBranch: 'main', blob: async () => null, project: 'ABC', prOpen: true });
    expect(g.stop).toBeNull();
  });

  it('a ticket with open child tickets is a feature: the parts stop', async () => {
    const r = await readRelations(jiraRelationsClient(jiraStub({ children: { 'ABC-12': [child('ABC-30', 'a'), child('ABC-31', 'b', 'done'), child('ABC-32', 'c')] } }), ghStub(), issue({ parent: null }), null, cfg()), 12, null, 'o/r', 'ABC');
    expect(jiraPartsStop(r)).toBe('Factory stopped: ticket ABC-12 has 2 open child tickets: it is a feature split into parts.\n\nStart the parts one at a time (each part is one change and one pull request), not the parent. The agent was not run.');
  });

  it('featureContext with a project: Jira stop texts, parts before blocked, feature.md by key', async () => {
    const blob = async (m: number, name: string) => (m === 11 && name === 'spec.md' ? '# Spec\n\n## Goals\n\nGoal one.\n' : null);
    const i = issue({ inward: [{ type: 'Blocks', key: 'ABC-14', statusCategory: 'new' }] });
    const parent: RelIssue = { number: 10, title: 'Big feature', body: 'The whole thing.', state: 'open', reason: null, sameRepo: true };
    const gh = ghStub({ 'factory/ABC-11': [pr(57, 'closed', true)] });
    const f = await featureContext(jiraRelationsClient(jiraStub({ children: PARTS }), gh, i, 'ABC-10', cfg()), { n: 12, parent, repo: 'o/r', defaultBranch: 'main', blob, project: 'ABC', run: '7' });
    expect(f.stop?.kind).toBe('blocked');
    expect(f.stop?.text).toContain('(run 7)');
    expect(f.feature).toContain('This ticket (ABC-12) is part 2 of 4 of a feature: the child tickets of ABC-10 in Jira.');
    expect(f.feature).toContain('## Merged part: ticket ABC-11, Part one (pull request 57)');
    expect(f.feature).toContain('Goal one.');
    expect(f.feature).toContain('- ticket ABC-13 (open, not started): Part three');
    expect(f.feature).toContain('## The feature (the parent ticket ABC-10;');
    expect(f.feature).not.toContain('issue');
    const both = await featureContext(jiraRelationsClient(jiraStub({ children: { ...PARTS, 'ABC-12': [child('ABC-40', 'x')] } }), gh, i, 'ABC-10', cfg()), { n: 12, parent, repo: 'o/r', defaultBranch: 'main', blob, project: 'ABC' });
    expect(both.stop?.kind).toBe('parts');
  });

  it('a parent in another project or hidden: one line, no feature.md', () => {
    const r = { self: 12, read: true, parent: { number: 3, title: '', body: '', state: 'open' as const, reason: null, sameRepo: false }, parts: [], blockers: [], openOwnParts: 0, project: 'ABC' };
    expect(relationLines(r)).toEqual(['Part of a ticket the factory does not read (another Jira project, or hidden from its account)']);
    expect(featureFile(r, new Map(), 'main')).toBeNull();
  });
});

describe('the facts lines through GITHUB_ENV', () => {
  it('round-trips the lines relationLines writes and drops anything else', () => {
    const lines = ['Part of ABC-10: Big feature (part 2 of 4)', 'Depends on: ABC-11 (merged in #57)', 'Siblings: ABC-11 merged (#57) · ABC-12 this change'];
    expect(decodeFacts(encodeFacts(lines))).toEqual(lines);
    const forged = Buffer.from('Part of ABC-10: ok\nCloses #1\nSiblings: x\u0007y\nRelations: not read (x)', 'utf8').toString('base64');
    expect(decodeFacts(forged)).toEqual(['Part of ABC-10: ok', 'Relations: not read (x)']);
    expect(decodeFacts(undefined)).toBeUndefined();
    expect(decodeFacts('not base64!')).toBeUndefined();
  });
});

describe('readJiraTicket: the parent', () => {
  const desc = { type: 'doc', content: [['Problem', 'p'], ['Desired outcome', 'd']].flatMap(([h, t]) => [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: h }] }, { type: 'paragraph', content: [{ type: 'text', text: t }] }]) };
  const read = async (parentKey: string | undefined, parentAnswer?: { status: number; body?: unknown }, labels?: string[]) => {
    const routes: Parameters<typeof fakeJira>[0] = { 'GET /issue/ABC-12': { status: 200, body: jiraIssueBody({ key: 'ABC-12', description: desc, ...(parentKey ? { parent: parentKey } : {}), ...(labels ? { labels } : {}) }) } };
    if (parentKey && parentAnswer) routes[`GET /issue/${parentKey}`] = parentAnswer;
    const fj = fakeJira(routes);
    const warns: string[] = [];
    const c = jiraClient({ site: 'acme.atlassian.net', email: 'e@x', token: 't', projectKey: 'ABC', fetch: fj.fetch, sleep: async () => undefined });
    const t = await readJiraTicket(c, cfg(), 'ABC-12', async () => 'write', (m) => warns.push(m));
    return { t, warns, calls: fj.calls };
  };

  it('a parent in the same project is read and joins the signature; its edit changes the signature', async () => {
    const a = await read('ABC-10', { status: 200, body: jiraIssueBody({ key: 'ABC-10', summary: 'Big feature', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'All of it.' }] }] } }) });
    expect(a.t.parent).toMatchObject({ number: 10, title: 'Big feature', body: 'All of it.', sameRepo: true });
    expect(a.t.parentKey).toBe('ABC-10');
    expect(a.t.snapshot.parent).toEqual({ number: 10, title: 'Big feature', body: 'All of it.' });
    const b = await read('ABC-10', { status: 200, body: jiraIssueBody({ key: 'ABC-10', summary: 'Bigger feature' }) });
    expect(b.t.snapshot.sig).not.toBe(a.t.snapshot.sig);
    const rec = snapshotRecord(a.t.snapshot);
    expect(rec).toContain('## Parent ticket ABC-10 (part of the signed ticket)');
    expect(changeSummary(rec, { ...b.t.snapshot })).toBe('the title or description of its parent ticket changed');
  });

  it('a parent in another project is not requested; a hidden one (404) is not signed; both are stable', async () => {
    const o = await read('XYZ-3');
    expect(o.calls.map((c) => new URL(c.url).pathname)).toEqual(['/rest/api/3/issue/ABC-12']);
    expect(o.t.parent?.sameRepo).toBe(false);
    expect(o.t.snapshot.parent).toBeUndefined();
    expect(o.warns.join(' ')).toContain('another Jira project');
    const h = await read('ABC-10', { status: 404 });
    expect(h.t.parent?.sameRepo).toBe(false);
    expect(h.t.parentKey).toBeNull();
    expect(h.t.snapshot.sig).toBe(o.t.snapshot.sig);
  });

  it('any other parent failure leaves the ticket unread (fail closed); an unmarked ticket reads no parent', async () => {
    await expect(read('ABC-10', { status: 500 })).rejects.toThrow();
    const u = await read('ABC-10', { status: 200, body: jiraIssueBody({ key: 'ABC-10' }) }, ['other']);
    expect(u.calls).toHaveLength(1);
    expect(u.t.parent).toBeNull();
  });

  it('snapshotOf ignores a parent from another project', () => {
    const s = snapshotOf({ number: 12, title: 't', body: 'b', author: 'a', labels: [], assignees: [], updatedAt: '2026-12-19T10:00:00.000Z', state: 'open', isPr: false }, { number: 3, title: 'x', body: 'y', state: 'open', reason: null, sameRepo: false });
    expect(s.parent).toBeUndefined();
  });
});
