import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeJira, jiraIssueBody, type FakeAnswer } from './helpers/fake-jira.js';

// The CLI's Jira client talks to the in-process fake Jira (the real one only ever reaches *.atlassian.net).
let routes: Record<string, FakeAnswer | FakeAnswer[]> = {};
let calls: { method: string; url: string }[] = [];
vi.mock('../src/jira/client.js', async (orig) => {
  const real = await orig<typeof import('../src/jira/client.js')>();
  return {
    ...real,
    jiraClient: (o: Parameters<typeof real.jiraClient>[0]) => {
      const f = fakeJira(routes);
      return real.jiraClient({ ...o, fetch: async (u, i) => (calls.push({ method: i.method, url: u }), f.fetch(u, i)), sleep: async () => undefined });
    },
  };
});
const { ticketBuild } = await import('../src/cli/ticket.js');

const dir = mkdtempSync(join(tmpdir(), 'jira-build-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cfgPath = join(dir, 'factory.yaml');
writeFileSync(cfgPath, `${readFileSync('test/fixtures/factory.valid.yaml', 'utf8')}\njira:\n  projectKey: ABC\n  tickets: true\n  email: f@acme.example\n  site: acme.atlassian.net\n  people:\n    acc-r: rob\n`);
const bin = join(dir, 'bin');
mkdirSync(bin);
// gh: every login but "outsider" has write access.
writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$*" in
  *"/collaborators/outsider/permission"*) echo '{"permission":"read"}' ;;
  *"/permission"*) echo '{"permission":"write"}' ;;
  *"/pulls?head="*) echo '[[]]' ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
`);
chmodSync(join(bin, 'gh'), 0o755);

const desc = (...hs: string[]) => ({ type: 'doc', content: hs.flatMap((h) => [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: h }] }, { type: 'paragraph', content: [{ type: 'text', text: 'x' }] }]) });
const GOOD = desc('Problem', 'Desired outcome');

async function build(extra: string[] = [], env: Record<string, string | undefined> = { JIRA_API_TOKEN: 'tok' }) {
  const d = mkdtempSync(join(dir, 'run-'));
  const f = (n: string) => join(d, n);
  const saved = { PATH: process.env['PATH'], JIRA_API_TOKEN: process.env['JIRA_API_TOKEN'] };
  process.env['PATH'] = `${bin}:${saved.PATH}`;
  if (env['JIRA_API_TOKEN'] === undefined) delete process.env['JIRA_API_TOKEN'];
  else process.env['JIRA_API_TOKEN'] = env['JIRA_API_TOKEN'];
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  try {
    const code = await ticketBuild(['--repo', 'o/r', '--change', 'ABC-12', '--config', cfgPath, '--evidence-dir', f('ev'), '--out', f('t.md'), '--snapshot-out', f('s.json'), '--env-out', f('env'), ...extra]);
    const read = (n: string) => { try { return readFileSync(f(n), 'utf8'); } catch { return null; } };
    return { code, ticket: read('t.md')!, env: read('env'), snapshot: read('s.json'), stderr: err.mock.calls.map((c) => String(c[0])).join(''), d };
  } finally {
    err.mockRestore();
    out.mockRestore();
    process.env['PATH'] = saved.PATH;
    if (saved.JIRA_API_TOKEN === undefined) delete process.env['JIRA_API_TOKEN'];
    else process.env['JIRA_API_TOKEN'] = saved.JIRA_API_TOKEN;
  }
}
const ok = (over: Parameters<typeof jiraIssueBody>[0] extends infer T ? Partial<T> : never = {}) => ({
  'GET /issue/ABC-12': { status: 200, body: jiraIssueBody({ key: 'ABC-12', description: GOOD, reporter: 'acc-r', ...over }) },
  'GET /issue/ABC-12/comment': { status: 200, body: { comments: [] } },
  'GET /myself': { status: 200, body: { accountId: 'factory-acc' } },
  'POST /issue/ABC-12/comment': { status: 201, body: {} },
});

describe('factory ticket build for a Jira change', () => {
  beforeEach(() => { calls = []; });

  it('writes the ticket file, the signed snapshot and the env lines; the actor leads the requesters and is recorded', async () => {
    routes = ok();
    const r = await build(['--actor', 'amy']);
    expect(r.code).toBe(0);
    expect(r.ticket).toContain('Title: Show sizes in TB');
    const snap = JSON.parse(r.snapshot!);
    expect(snap).toMatchObject({ key: 'ABC-12', startedBy: 'amy' });
    expect(r.env).toBe(`FACTORY_TICKET_SIG=${snap.sig}\nFACTORY_TICKET_AT=2026-12-19T10:00:00Z\nFACTORY_REQUESTERS=amy rob\n`);
  });

  it('a later run takes the starter from ticket.md; an actor without write access is not a requester', async () => {
    routes = ok();
    const first = await build(['--actor', 'amy']);
    const { snapshotRecord } = await import('../src/github/ticket.js');
    mkdirSync(join(first.d, 'ev', 'ABC-12'), { recursive: true });
    const again = mkdtempSync(join(dir, 'later-'));
    mkdirSync(join(again, 'ABC-12'), { recursive: true });
    writeFileSync(join(again, 'ABC-12', 'ticket.md'), snapshotRecord(JSON.parse(first.snapshot!)));
    const r = await build(['--evidence-dir', again]);
    expect(r.env).toContain('FACTORY_REQUESTERS=amy rob\n');
    const o = await build(['--actor', 'outsider']);
    expect(o.env).toContain('FACTORY_REQUESTERS=rob\n');
    expect(JSON.parse(o.snapshot!).startedBy).toBeUndefined();
  });

  it('a Jira start (--started-run) says so on the ticket once per run; a stopped ticket gets no start notice', async () => {
    routes = ok();
    await build(['--started-run', '777']);
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    routes = { ...ok(), 'GET /issue/ABC-12/comment': { status: 200, body: { comments: [{ id: '1', author: { accountId: 'factory-acc' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Factory started work on ABC-12 (run 777).' }] }] }, created: '2026-12-19T10:00:00.000+0000' }], total: 1 } } };
    calls = [];
    await build(['--started-run', '777']);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    calls = [];
    await build(['--started-run', 'x1']);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    routes = ok({ labels: ['other'] });
    calls = [];
    await build(['--started-run', '778']);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('blocked: the stop lines, one Jira comment naming the blockers, no start notice', async () => {
    const links = [{ type: 'Blocks', key: 'ABC-11', category: 'indeterminate' }];
    routes = { ...ok({ links }), 'GET /search/jql': { status: 200, body: { issues: [] } } };
    const r = await build(['--feature-out', join(dir, 'feature-b.md'), '--started-run', '55']);
    expect(r.env).toContain('FACTORY_TICKET_STOP=ticket\nFACTORY_JIRA_REASON=blocked\n');
    expect(r.env).toMatch(/FACTORY_JIRA_RELATIONS=[A-Za-z0-9+/=]+\n/);
    const rel = /FACTORY_JIRA_RELATIONS=(\S+)/.exec(r.env!)![1]!;
    expect(Buffer.from(rel, 'base64').toString('utf8')).toBe('Depends on: ABC-11 (open)');
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(r.stderr).toContain('Factory stopped: ticket ABC-12 is blocked by ABC-11, not done yet (run 55).');
  });

  it('a children read that fails keeps the blockers: still blocked, and the facts say the child tickets were not read', async () => {
    routes = { ...ok({ links: [{ type: 'Blocks', key: 'ABC-11', category: 'new' }] }), 'GET /search/jql': { status: 500 } };
    const r = await build(['--feature-out', join(dir, 'feature-c.md')]);
    expect(r.env).toContain('FACTORY_JIRA_REASON=blocked\n');
    const rel = Buffer.from(/FACTORY_JIRA_RELATIONS=(\S+)/.exec(r.env!)![1]!, 'base64').toString('utf8');
    expect(rel).toContain('Relations: not read (the child tickets could not be read from Jira; the blockers were)');
    expect(r.stderr).toContain('the child tickets of ABC-12 could not be read');
  });

  it('parts: a ticket with open child tickets stops with the parts reason; done children do not stop it', async () => {
    routes = { ...ok(), 'GET /search/jql': { status: 200, body: { issues: [{ key: 'ABC-30', fields: { summary: 'a', status: { statusCategory: { key: 'new' } }, project: { key: 'ABC' } } }] } } };
    const r = await build(['--feature-out', join(dir, 'feature-p.md')]);
    expect(r.env).toContain('FACTORY_JIRA_REASON=parts\n');
    routes = { ...ok(), 'GET /search/jql': { status: 200, body: { issues: [{ key: 'ABC-30', fields: { summary: 'a', status: { statusCategory: { key: 'done' } }, project: { key: 'ABC' } } }] } } };
    const d = await build(['--feature-out', join(dir, 'feature-d.md')]);
    expect(d.env).not.toContain('FACTORY_TICKET_STOP');
  });

  it('missing sections: the stop line and one Jira comment', async () => {
    routes = ok({ description: desc('Problem') });
    const r = await build();
    expect(r.env).toContain('FACTORY_TICKET_STOP=ticket\nFACTORY_JIRA_REASON=sections\n');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('not marked: the stop line, nothing written to Jira, no ticket text, no signature', async () => {
    routes = ok({ labels: ['other'] });
    const r = await build();
    expect(r.env).toBe('FACTORY_TICKET_STOP=ticket\nFACTORY_JIRA_REASON=unmarked\n');
    expect(calls.map((c) => c.method)).toEqual(['GET']);
    expect(r.ticket).not.toContain('Show sizes in TB');
  });

  it('no token, or Jira refusing it: the stop line only', async () => {
    routes = ok();
    expect((await build([], {})).env).toBe('FACTORY_TICKET_STOP=ticket\nFACTORY_JIRA_REASON=token\n');
    routes = { 'GET /issue/ABC-12': { status: 401 } };
    const r = await build();
    expect(r.env).toBe('FACTORY_TICKET_STOP=ticket\nFACTORY_JIRA_REASON=unread\n');
    expect(r.stderr).toContain('Jira token refused or expired');
    expect(r.stderr).not.toContain('tok\n');
  });
});
