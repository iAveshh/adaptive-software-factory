import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { ChangeView, PullSummary, ReviewText } from '../../src/status-app/change.js';
import { createReadClient, type Fetch } from '../../src/status-app/github.js';
import { createStore } from '../../src/status-app/store.js';
import { createStatusServer, VIEW_URI } from '../../src/status-app/server.js';
import type { ClosedChange } from '../../src/status-app/health.js';
import type { ProgressRecord } from '../../src/local/progress.js';

const REPO = 'iAveshh/x';
const TOKEN = 'tok_secret';
const cfg = { reviewers: ['iAveshh'], deploy: { approval: 'environment' }, gates: {} } as never;

const pull = (n: number): PullSummary => ({
  number: n, title: `Change ${n}`, html_url: `https://github.com/${REPO}/pull/${n}`, head: { ref: `zforge/issue-${n}`, sha: 's', repo: { full_name: REPO } }, base: { repo: { full_name: REPO } },
  updated_at: '2026-12-14T11:00:00Z', created_at: '2026-12-14T10:00:00Z', merged_at: null, state: 'open',
});

const view = (p: PullSummary): ChangeView => ({
  pr: p.number, id: `issue-${p.number}`, title: p.title, url: p.html_url, issue: p.number, issueAuthor: 'me',
  stage: 'await-spec-approval', status: 'waiting', waitingSince: '2026-12-14T10:30:00Z', tests: 'unknown',
  verdict: 'pending', costUsd: 0.5, deployed: null, tier: 'low' as never, branch: p.head.ref, updatedAt: p.updated_at,
  timeline: [], current: { kind: 'waiting', since: '2026-12-14T10:30:00Z' }, owner: 'me',
});
const agentView = (p: PullSummary): ChangeView => ({ ...view(p), stage: 'build', status: 'agent', waitingSince: null, current: { kind: 'waiting-local', since: '2026-12-14T10:30:00Z' } });

type Mode = 'ok' | 'empty' | 'no-access' | 'unauthorized';

/** `agent`: the PRs GitHub shows with an agent stage pending (a local run can only lay over those). */
type Live = { pulls?: PullSummary[]; now?: () => number; setTimer?: typeof setTimeout; progress?: ProgressRecord[]; agent?: number[]; review?: Record<number, { view: Partial<ChangeView>; text: ReviewText }>; closed?: ClosedChange[] };

function setup(mode: Mode, live: Live = {}) {
  const seen: string[] = [];
  const fetch: Fetch = async (url, init) => {
    seen.push(init.headers['Authorization'] ?? '');
    const path = url.replace('https://api.github.com', '');
    const reply = (status: number, body: unknown) => ({ status, headers: { get: () => null }, json: async () => body });
    if (mode === 'unauthorized') return reply(401, { message: `Bad credentials ${TOKEN}` });
    if (path === '/user') return reply(200, { login: 'me' });
    if (path === `/repos/${REPO}`) return reply(200, { default_branch: 'main' });
    if (path.startsWith(`/repos/${REPO}/branches/`)) return reply(200, { commit: { sha: 'h' } });
    if (path.startsWith(`/repos/${REPO}/pulls`)) {
      if (mode === 'no-access') return reply(404, { message: 'Not Found' });
      return reply(200, mode === 'empty' ? [] : (live.pulls ?? [pull(15), pull(16)]));
    }
    return reply(404, {});
  };
  const store = createStore({
    client: createReadClient({ token: TOKEN, fetch }),
    repo: REPO,
    now: live.now,
    setTimer: live.setTimer ?? ((() => 0) as never),
    clearTimer: (() => undefined) as never,
    deps: {
      readChange: async (_c, _r, p) => {
        const base = live.agent?.includes(p.number) ? agentView(p) : view(p);
        const r = live.review?.[p.number];
        return r === undefined ? { view: base, reviewText: null } : { view: { ...base, ...r.view }, reviewText: r.text };
      },
      readClosed: async () => ({ changes: live.closed ?? [], leftOut: 0 }),
      readConfig: async () => cfg,
      readProgress: () => live.progress ?? [],
    },
  });
  return { store, seen };
}

const stores: ReturnType<typeof createStore>[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.stop();
});

async function connect(mode: Mode, live: Live = {}) {
  const { store, seen } = setup(mode, live);
  stores.push(store);
  const server = createStatusServer({ store, viewHtml: '<!doctype html><p>view</p>' });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await server.connect(st);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(ct);
  return { client, seen };
}

type Result = { content: { type: string; text?: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as unknown as Result;
const text = (r: Result) => r.content[0]?.text ?? '';

describe('status MCP server', () => {
  it('lists five tools; zforge_poll is app-only', async () => {
    const { client } = await connect('ok');
    const { tools } = await client.listTools();
    const vis = Object.fromEntries(tools.map((t) => [t.name, (t._meta?.ui as { visibility?: string[] } | undefined)?.visibility]));
    expect(vis).toEqual({
      zforge_overview: ['model', 'app'],
      zforge_in_flight: ['model', 'app'],
      zforge_waiting: ['model', 'app'],
      zforge_change: ['model', 'app'],
      zforge_poll: ['app'],
    });
  });

  it('every tool returns text and points at the view', async () => {
    const { client } = await connect('ok');
    const { tools } = await client.listTools();
    for (const t of tools) expect((t._meta?.ui as { resourceUri?: string }).resourceUri, t.name).toBe(VIEW_URI);
    const results = {
      zforge_overview: await call(client, 'zforge_overview'),
      zforge_in_flight: await call(client, 'zforge_in_flight'),
      zforge_waiting: await call(client, 'zforge_waiting'),
      zforge_change: await call(client, 'zforge_change', { pr: 15 }),
      zforge_poll: await call(client, 'zforge_poll', { cursor: null }),
    };
    for (const [name, r] of Object.entries(results)) {
      expect(r.content[0]?.type, name).toBe('text');
      expect(text(r).length, name).toBeGreaterThan(0);
    }
    expect(results.zforge_overview.structuredContent?.['screen']).toBe('board');
    expect(results.zforge_in_flight.structuredContent).toMatchObject({ screen: 'in-flight', snapshot: { repo: REPO, login: 'me', reviewers: ['iAveshh'], paused: false, error: null } });
    // The view tells a reviewer's changes from the latest views, so the chips screens carry the reviewers too.
    expect(results.zforge_waiting.structuredContent).toMatchObject({ snapshot: { reviewers: ['iAveshh'] } });
    expect((results.zforge_in_flight.structuredContent?.['list'] as { v: ChangeView; mine: boolean }[]).map((x) => [x.v.pr, x.mine])).toEqual([[15, true], [16, true]]);
    expect(typeof results.zforge_in_flight.structuredContent?.['cursor']).toBe('number');
    expect(text(results.zforge_in_flight).split('\n')).toHaveLength(2);
    expect(results.zforge_waiting.structuredContent?.['screen']).toBe('waiting');
    expect(results.zforge_change.structuredContent?.['screen']).toBe('change');
    expect((results.zforge_change.structuredContent?.['change'] as ChangeView).pr).toBe(15);
    expect(text(results.zforge_change)).toContain('#15 Change 15');
    expect((results.zforge_poll.structuredContent?.['changed'] as unknown[]).length).toBe(2);
    expect(typeof results.zforge_poll.structuredContent?.['cursor']).toBe('number');
    expect(text(results.zforge_poll)).toBe('2 changed, 0 removed');
  });

  it('merged changes reach only zforge_poll, which takes a request for them', async () => {
    const mergedAt = new Date(Date.now() - 3600_000).toISOString();
    const closed: ClosedChange[] = [{
      pr: 9, title: 'Merged nine', url: `https://github.com/${REPO}/pull/9`, owner: 'me', failedRun: false, stageMs: {},
      mergedAt, ticketAt: mergedAt, costUsd: 1.4, waits: [], agentRuns: [],
    }];
    const { client } = await connect('ok', { closed });
    for (const name of ['zforge_overview', 'zforge_in_flight', 'zforge_waiting']) {
      expect(JSON.stringify(await call(client, name)), name).not.toContain('mergedAt');
    }
    expect(text(await call(client, 'zforge_overview'))).toContain('- #9 Merged nine: $1.40');
    const first = await call(client, 'zforge_poll', { cursor: null });
    expect(first.structuredContent?.['merged']).toMatchObject([{ pr: 9, mergedAt }]);
    const cursor = first.structuredContent?.['cursor'] as number;
    expect((await call(client, 'zforge_poll', { cursor })).structuredContent).not.toHaveProperty('merged');
    expect((await call(client, 'zforge_poll', { cursor, merged: true })).structuredContent?.['merged']).toMatchObject([{ pr: 9 }]);
  });

  it('zforge_change finds a change by id, and answers plainly for an unknown one', async () => {
    const { client } = await connect('ok');
    const byId = await call(client, 'zforge_change', { id: 'issue-16' });
    expect((byId.structuredContent?.['change'] as ChangeView).pr).toBe(16);
    const unknownPr = await call(client, 'zforge_change', { pr: 99 });
    expect(text(unknownPr)).toBe('No open zforge change #99');
    expect(unknownPr.isError ?? false).toBe(false);
    const unknownId = await call(client, 'zforge_change', { id: 'issue-99' });
    expect(text(unknownId)).toBe('No open zforge change issue-99');
  });

  it('zforge_change answers from fresh data, as overview and waiting do', async () => {
    let at = Date.parse('2026-12-14T12:00:00Z');
    const timers: (() => void)[] = [];
    const pulls = [pull(15), pull(16)];
    const { client } = await connect('ok', {
      pulls,
      now: () => at,
      setTimer: ((fn: () => void) => { timers.push(fn); return 0; }) as never,
    });
    expect(text(await call(client, 'zforge_change', { pr: 15 }))).toContain('#15 Change 15');
    // Later, with no view open: the live loop has stopped and the change has moved on.
    at += 120_000;
    for (const fn of timers.splice(0)) fn();
    await new Promise((r) => setTimeout(r, 0));
    pulls[0] = { ...pull(15), title: 'Change 15 renamed', updated_at: '2026-12-14T12:01:00Z' };
    expect(text(await call(client, 'zforge_change', { pr: 15 }))).toContain('#15 Change 15 renamed');
  });

  it('the agent\'s latest line never reaches model-visible output; only zforge_poll carries it', async () => {
    const SECRET = 'SECRET-LINE-7f3a';
    const progress: ProgressRecord[] = [{
      v: 1, change: 'issue-15', pr: 15, stage: 'build', startedAt: '2026-12-14T11:58:00Z', updatedAt: '2026-12-14T11:59:00Z', pid: 1, state: 'running', latestLine: SECRET,
    }];
    const { client } = await connect('ok', { progress, agent: [15] });
    const visible = {
      zforge_overview: await call(client, 'zforge_overview'),
      zforge_in_flight: await call(client, 'zforge_in_flight'),
      zforge_waiting: await call(client, 'zforge_waiting'),
      zforge_change: await call(client, 'zforge_change', { pr: 15 }),
    };
    for (const [name, r] of Object.entries(visible)) {
      expect(r.structuredContent, name).toBeDefined();
      expect(JSON.stringify(r.content), name).not.toContain(SECRET);
      expect(JSON.stringify(r.structuredContent), name).not.toContain(SECRET);
    }
    // The overlay itself did reach the model-visible card (the line did not).
    expect((visible.zforge_change.structuredContent?.['change'] as ChangeView).current.kind).toBe('agent-local');
    const poll = await call(client, 'zforge_poll', { cursor: null });
    expect(JSON.stringify(poll.content)).not.toContain(SECRET);
    expect(poll.structuredContent?.['lines']).toEqual({ 15: SECRET });
  });

  it('finding and comment text never reach model-visible output; only zforge_poll carries it', async () => {
    const FINDING = 'SECRET-FINDING-1b2';
    const COMMENT = 'SECRET-COMMENT-3c4';
    const ID = 'SECRET-ID-8e7';
    const FILE = 'SECRET-FILE-2a1';
    const url = `https://github.com/${REPO}/pull/15#discussion_r1`;
    const review: ChangeView['review'] = {
      round: 2, green: false, counts: { high: 1, medium: 0, low: 0, decision: 1 }, e2e: { passed: 2, failed: 0 },
      items: [{ key: '0', severity: 'high', file: 'src/a.ts', line: 4, state: 'open', round: 1, url }, { key: '1', severity: 'decision', file: '(file)', state: 'waiting', round: 2 }],
    };
    const text15: ReviewText = {
      findings: { 0: { id: ID, title: FINDING, body: 'b' }, 1: { id: 'd1', title: 'd', body: FILE } },
      comments: [{ id: 1, author: 'kim', at: '2026-12-14T11:00:00Z', body: COMMENT, kind: 'person', url, findingKey: '0' }],
    };
    const view15 = { stage: 'await-decision' as const, current: { kind: 'waiting-decision' as const, since: '2026-12-14T10:30:00Z' }, review };
    const { client } = await connect('ok', { review: { 15: { view: view15, text: text15 } } });
    const results = {
      zforge_overview: await call(client, 'zforge_overview'),
      zforge_in_flight: await call(client, 'zforge_in_flight'),
      zforge_waiting: await call(client, 'zforge_waiting'),
      zforge_change: await call(client, 'zforge_change', { pr: 15 }),
    };
    for (const [name, r] of Object.entries(results)) {
      expect(r.structuredContent, name).toBeDefined();
      for (const secret of [FINDING, COMMENT, ID, FILE]) {
        expect(JSON.stringify(r.content), name).not.toContain(secret);
        expect(JSON.stringify(r.structuredContent), name).not.toContain(secret);
      }
    }
    // The counts may reach the model.
    expect((results.zforge_change.structuredContent?.['change'] as ChangeView).review).toEqual(review);
    expect(text(results.zforge_change)).toContain('AI review round 2: 1 high, 0 medium, 0 low, 1 decisions waiting');
    const poll = await call(client, 'zforge_poll', { cursor: null });
    expect(JSON.stringify(poll.content)).not.toContain(FINDING);
    expect(JSON.stringify(poll.content)).not.toContain(COMMENT);
    expect(JSON.stringify(poll.content)).not.toContain(ID);
    expect(poll.structuredContent?.['reviewText']).toEqual({ 15: text15 });
    // A poll that changes nothing sends no text again.
    const again = await call(client, 'zforge_poll', { cursor: poll.structuredContent?.['cursor'] as number });
    expect(again.structuredContent?.['reviewText']).toEqual({});
  });

  it('no text from a progress record reaches model-visible output: times are re-written, stage only selects a row', async () => {
    const base: ProgressRecord = { v: 1, change: 'issue-15', pr: 15, stage: 'build', startedAt: '2026-12-14T11:58:00Z', updatedAt: '2026-12-14T11:59:00Z', pid: 1, state: 'running', latestLine: null };
    const cases: [string, ProgressRecord][] = [
      ['SECRET-START-9c1', { ...base, startedAt: 'SECRET-START-9c1' }],
      ['SECRET-START-9c1', { ...base, state: 'done', startedAt: 'SECRET-START-9c1' }],
      ['SECRET-STAGE-4d2', { ...base, stage: 'SECRET-STAGE-4d2' }],
      ['SECRET-STAGE-4d2', { ...base, state: 'done', stage: 'SECRET-STAGE-4d2' }],
    ];
    for (const [secret, record] of cases) {
      const { client } = await connect('ok', { progress: [record], agent: [15] });
      const results = [
        await call(client, 'zforge_overview'),
        await call(client, 'zforge_in_flight'),
        await call(client, 'zforge_waiting'),
        await call(client, 'zforge_change', { pr: 15 }),
      ];
      for (const r of results) {
        expect(r.structuredContent).toBeDefined();
        expect(JSON.stringify(r.content), secret).not.toContain(secret);
        expect(JSON.stringify(r.structuredContent), secret).not.toContain(secret);
      }
    }
  });

  it('the view resource declares no network domains', async () => {
    const { client } = await connect('ok');
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual([VIEW_URI]);
    const read = await client.readResource({ uri: VIEW_URI });
    const res = read.contents[0] as { mimeType?: string; text?: string; _meta?: { ui?: { csp?: { connectDomains?: string[]; resourceDomains?: string[] } } } };
    expect(res.mimeType).toBe(RESOURCE_MIME_TYPE);
    expect(res.text).toBe('<!doctype html><p>view</p>');
    expect(res._meta?.ui?.csp?.connectDomains ?? []).toEqual([]);
    expect(res._meta?.ui?.csp?.resourceDomains ?? []).toEqual([]);
  });

  it('no tool result or error contains the token', async () => {
    const all: unknown[] = [];
    for (const mode of ['ok', 'unauthorized', 'no-access'] as const) {
      const { client, seen } = await connect(mode);
      expect(seen.length).toBe(0);
      all.push(await call(client, 'zforge_overview'));
      all.push(await call(client, 'zforge_in_flight'));
      all.push(await call(client, 'zforge_waiting'));
      all.push(await call(client, 'zforge_change', { pr: 15 }));
      all.push(await call(client, 'zforge_poll', { cursor: null }));
      expect(seen).toContain(`Bearer ${TOKEN}`);
    }
    expect(JSON.stringify(all)).not.toContain(TOKEN);
  });

  it('empty repository: overview and waiting answer with empty states', async () => {
    const { client } = await connect('empty');
    expect(text(await call(client, 'zforge_overview'))).toBe('iAveshh/x: no zforge changes yet.');
    expect(text(await call(client, 'zforge_waiting'))).toBe('Nothing is waiting on a person.');
    expect(text(await call(client, 'zforge_in_flight'))).toBe('No open zforge changes.');
  });

  it('no access: a one-line explanation, not a stack trace', async () => {
    const { client } = await connect('no-access');
    for (const r of [await call(client, 'zforge_overview'), await call(client, 'zforge_in_flight'), await call(client, 'zforge_waiting'), await call(client, 'zforge_change', { pr: 15 })]) {
      expect(text(r)).toMatch(/^Cannot read iAveshh\/x: check the token has read access/);
      expect(text(r)).not.toContain('\n');
    }
  });

  it('zforge_poll sends the review text of unchanged changes when asked; no model-visible result has it', async () => {
    const SECRET = 'SECRET-FINDING-91c2';
    const text: ReviewText = { findings: { d1: { id: 'd1', title: SECRET, body: SECRET } }, comments: [{ id: 1, author: 'a', at: '2026-12-14T11:00:00Z', body: SECRET, kind: 'person', url: 'u' }] };
    const { client } = await connect('ok', { review: { 15: { view: { aiReview: true }, text } } });
    const overview = await call(client, 'zforge_overview');
    const visible = [overview, await call(client, 'zforge_in_flight'), await call(client, 'zforge_waiting'), await call(client, 'zforge_change', { pr: 15 })];
    for (const r of visible) expect(JSON.stringify(r)).not.toContain(SECRET);
    const cursor = overview.structuredContent?.['cursor'] as number;
    expect((await call(client, 'zforge_poll', { cursor })).structuredContent?.['reviewText']).toEqual({});
    const asked = await call(client, 'zforge_poll', { cursor, reviewText: true });
    expect(asked.structuredContent?.['reviewText']).toEqual({ 15: text });
    expect(JSON.stringify(asked.content)).not.toContain(SECRET);
  });
});
