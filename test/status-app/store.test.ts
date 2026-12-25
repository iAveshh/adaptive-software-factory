import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeView, PullSummary, ReviewText } from '../../src/status-app/change.js';
import { GithubReadError, type ReadClient } from '../../src/status-app/github.js';
import { ConfigError } from '../../src/config/load.js';
import { createStore, withLocal } from '../../src/status-app/store.js';
import type { ClosedChange } from '../../src/status-app/health.js';
import type { ProgressRecord } from '../../src/local/progress.js';
import type { TimelineEntry } from '../../src/status-app/timeline.js';

const T0 = Date.parse('2026-12-14T12:00:00Z');
const cfg = { reviewers: ['iAveshh'], deploy: { approval: 'environment' }, gates: {} } as never;

function setup() {
  const progress: ProgressRecord[] = [];
  const st = {
    calls: 0,
    prs: [] as PullSummary[],
    runs: [] as { head_branch: string; updated_at: string }[],
    fail: null as Error | null,
    head: 'sha1',
    failChange: 0,
    failWith: null as Error | null,
    progressFail: null as Error | null,
    /** PRs GitHub shows with an agent stage pending (a local run can only lay over those). */
    agent: [15, 16, 17] as number[],
    /** Each PR's AI review text, as readChange gives it apart from the view. */
    text: {} as Record<number, ReviewText>,
    closed: [] as ClosedChange[],
    /** The zforge login each readChange was given. */
    zforgeLogins: [] as (string | undefined)[],
  };
  const pr = (n: number, updated = '2026-12-14T11:00:00Z'): PullSummary => ({
    number: n, title: `t${n}`, html_url: '', head: { ref: `zforge/issue-${n}`, sha: 'x', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } },
    updated_at: updated, created_at: updated, merged_at: null, state: 'open',
  });
  st.prs = [pr(15), pr(16), pr(17)];
  const client: ReadClient = {
    async get<T>(path: string) {
      st.calls++;
      if (st.fail) throw st.fail;
      let data: unknown = {};
      if (path === '/user') data = { login: 'me' };
      else if (path === '/repos/o/r') data = { default_branch: 'main' };
      else if (path.includes('/branches/')) data = { commit: { sha: st.head } };
      else if (path.includes('/runs')) data = { workflow_runs: st.runs };
      return { status: 200 as const, data: data as T, changed: true };
    },
    async getAll<T>() {
      st.calls++;
      if (st.fail) throw st.fail;
      return st.prs as unknown as T[];
    },
    rateLimited: () => null,
  };
  const counts = { change: 0, closed: 0, config: 0 };
  const deps = {
    readChange: async (_c: ReadClient, _r: string, p: PullSummary, _cfg: unknown, o?: { zforgeLogin?: string }) => {
      st.zforgeLogins.push(o?.zforgeLogin);
      if (st.failChange === p.number) throw st.failWith ?? new Error('boom');
      counts.change++;
      const agent = st.agent.includes(p.number);
      const view = { pr: p.number, id: `issue-${p.number}`, status: agent ? 'agent' : 'waiting', waitingSince: null, updatedAt: p.updated_at, branch: p.head.ref, timeline: [], current: { kind: agent ? 'waiting-local' : 'waiting', since: null } } as unknown as ChangeView;
      return { view, reviewText: st.text[p.number] ?? null };
    },
    readClosed: async () => { counts.closed++; return { changes: st.closed, leftOut: 0 }; },
    readConfig: async () => { counts.config++; return cfg; },
    readProgress: () => { if (st.progressFail) throw st.progressFail; return progress; },
  };
  const delays: number[] = [];
  const setTimer = ((fn: () => void, ms: number) => { delays.push(ms); return setTimeout(fn, ms); }) as typeof setTimeout;
  const s = createStore({ client, repo: 'o/r', deps, setTimer });
  return { st, pr, counts, delays, s, progress };
}

describe('store', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
  afterEach(() => vi.useRealTimers());

  it('does not poll GitHub without an active view', async () => {
    const { st } = setup();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(st.calls).toBe(0);
  });

  it('polls every 15 s while a view keeps asking, and stops 60 s after the last ask', async () => {
    const { s } = setup();
    await s.poll(null);
    const before = s.snapshot()!.updatedAt;
    expect(before).toBe(T0);
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      seen.push(s.snapshot()!.updatedAt);
    }
    const ticks = new Set(seen).size;
    // refresh at 0, 15, 30, 45; nothing after 60 s
    expect(ticks).toBe(3);
    expect(Math.max(...seen)).toBe(T0 + 45_000);
  });

  it('re-reads only changed pull requests', async () => {
    const { s, st, pr, counts } = setup();
    await s.poll(null);
    expect(counts.change).toBe(3);
    st.prs = [pr(15), pr(16, '2026-12-14T12:00:05Z'), pr(17)];
    await s.refresh();
    expect(counts.change).toBe(4);
  });

  it('re-reads a pull request whose workflow run is newer', async () => {
    const { s, st, counts } = setup();
    await s.refresh();
    st.runs = [{ head_branch: 'zforge/issue-15', updated_at: '2026-12-14T12:00:00Z' }];
    await s.refresh();
    expect(counts.change).toBe(4);
    await s.refresh();
    expect(counts.change).toBe(4);
  });

  it('returns only differences since the cursor, and removed PRs', async () => {
    const { s, st } = setup();
    const first = await s.poll(null);
    st.prs = st.prs.filter((p) => p.number !== 16);
    await s.refresh();
    const r = await s.poll(first.cursor);
    expect(r).toMatchObject({ changed: [], removed: [16] });
    expect(r.cursor).toBeGreaterThan(first.cursor);
    expect(r.health).toBeDefined();
    const again = await s.poll(r.cursor);
    expect(again).toMatchObject({ changed: [], removed: [] });
    expect(again.health).toBeUndefined();
  });

  it('re-reads closed changes on first refresh and when a PR leaves, not every tick', async () => {
    const { s, st, counts } = setup();
    await s.refresh();
    await s.refresh();
    await s.refresh();
    expect(counts.closed).toBe(1);
    st.prs = st.prs.slice(1);
    await s.refresh();
    expect(counts.closed).toBe(2);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await s.refresh();
    expect(counts.closed).toBe(3);
  });

  const done = (pr: number, costUsd = 1): ClosedChange => ({
    pr, title: `m${pr}`, url: `https://github.com/o/r/pull/${pr}`, owner: 'me', failedRun: false, stageMs: {},
    mergedAt: new Date(T0 - 3600_000).toISOString(), ticketAt: new Date(T0 - 7200_000).toISOString(), costUsd, waits: [], agentRuns: [],
  });

  it('sends the merged changes on a null cursor, again only when they changed, and on request', async () => {
    const { s, st, pr } = setup();
    st.closed = [done(1)];
    const first = await s.poll(null);
    expect(first.merged?.map((m) => m.pr)).toEqual([1]);
    const next = await s.poll(first.cursor);
    expect('merged' in next).toBe(false);
    expect((await s.poll(next.cursor, { merged: true })).merged?.map((m) => m.pr)).toEqual([1]);
    // A changed open pull request alone does not resend them.
    st.prs = [pr(15, '2026-12-14T12:00:05Z'), pr(16), pr(17)];
    await s.refresh();
    const open = await s.poll(next.cursor);
    expect(open.changed.map((v) => v.pr)).toEqual([15]);
    expect('merged' in open).toBe(false);
    // A closed read with another merge.
    st.closed = [done(1), done(2)];
    st.prs = st.prs.slice(1);
    await s.refresh();
    expect((await s.poll(open.cursor)).merged?.map((m) => m.pr).sort()).toEqual([1, 2]);
  });

  it('sends no merged list before the closed changes were read', async () => {
    const { s, st } = setup();
    st.fail = new GithubReadError(0, 'network');
    expect('merged' in (await s.poll(null, { merged: true }))).toBe(false);
    s.stop();
  });

  it('backs off 30, 60, 120, 240, 300 s when rate limited, then resumes', async () => {
    const { s, st, delays } = setup();
    await s.poll(null);
    delays.length = 0;
    st.fail = new GithubReadError(403, 'GitHub rate limit reached reading /x');
    const hold = setInterval(() => void s.poll(null), 10_000);
    await vi.advanceTimersByTimeAsync(30_000 + 60_000 + 120_000 + 240_000 + 300_000 + 300_000 + 15_000);
    clearInterval(hold);
    const backoffs = delays.filter((d) => d !== 15_000);
    expect(backoffs.slice(0, 6)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
    expect(s.snapshot()).toMatchObject({ paused: true });
    st.fail = null;
    await s.refresh();
    expect(s.snapshot()).toMatchObject({ paused: false, error: null });
    st.fail = new GithubReadError(0, 'network');
    delays.length = 0;
    await s.poll(null);
    await vi.advanceTimersByTimeAsync(0);
    s.stop();
  });

  it('shows a one-line error for an unreadable repository and never the response body', async () => {
    const { s, st } = setup();
    st.fail = new GithubReadError(404, 'GitHub read of /repos/o/r failed with status 404');
    const snap = await s.refresh();
    expect(snap.error).toBe('Cannot read o/r: check the token has read access (HTTP 404)');
    expect(snap.paused).toBe(false);
    st.fail = new GithubReadError(0, 'fetch failed');
    expect((await s.refresh()).paused).toBe(true);
  });

  it('reads the login and the default-branch config once', async () => {
    const { s, counts, st } = setup();
    await s.refresh();
    await s.refresh();
    expect(s.snapshot()).toMatchObject({ login: 'me', reviewers: ['iAveshh'] });
    expect(counts.config).toBe(1);
    st.head = 'sha2';
    await s.refresh();
    expect(counts.config).toBe(2);
  });

  it('a restarted view gets everything with a null cursor', async () => {
    const { s } = setup();
    await s.poll(null);
    expect((await s.poll(null)).changed.length).toBe(3);
  });

  it('reports a config error without pausing, and other bugs as a backed-off status error', async () => {
    const bad = createStore({
      client: { get: async () => ({ status: 200 as const, data: { login: 'me', default_branch: 'main', commit: { sha: 'a' } } as never, changed: true }), getAll: async () => [], rateLimited: () => null } as ReadClient,
      repo: 'o/r',
      deps: { readConfig: async () => { throw new ConfigError('bad\nyaml: line 3'); } },
    });
    const snap = await bad.refresh();
    expect(snap.error).toBe('Cannot read zforge.yaml on main of o/r: bad yaml: line 3');
    expect(snap.paused).toBe(false);
    const boom = createStore({
      client: { get: async () => ({ status: 200 as const, data: { login: 'me', default_branch: 'main', commit: { sha: 'a' } } as never, changed: true }), getAll: async () => [{ number: 1, head: { ref: 'zforge/x', repo: { full_name: 'o/r' } }, base: { repo: { full_name: 'o/r' } }, updated_at: 'z' }] as never, rateLimited: () => null } as ReadClient,
      repo: 'o/r',
      deps: { readConfig: async () => cfg, readClosed: async () => ({ changes: [], leftOut: 0 }), readChange: async () => { throw new Error('kaboom\nmore'); } },
    });
    const snap2 = await boom.refresh();
    // A change that cannot be read is named; the rest still load.
    expect(snap2.error).toBe('Could not read #1: kaboom more');
    expect(snap2.paused).toBe(false);
  });

  it('reads the closed changes without the reviewer list, also with approvals.reviewersOnly on', async () => {
    for (const on of [false, true]) {
      const seen: unknown[] = [];
      const store = createStore({
        client: { get: async () => ({ status: 200 as const, data: { login: 'me', default_branch: 'main', commit: { sha: 'a' } } as never, changed: true }), getAll: async () => [] as never, rateLimited: () => null } as ReadClient,
        repo: 'o/r',
        deps: { readConfig: async () => ({ reviewers: ['kim'], approvals: { reviewersOnly: on }, deploy: { approval: 'environment' }, gates: {} }) as never, readClosed: async (_c, _r, _s, o) => (seen.push(o), { changes: [], leftOut: 0 }) },
      });
      await store.refresh();
      expect(seen).toEqual([{ who: {}, aiReview: false }]);
    }
  });

  it('does not hit GitHub on polls while a backoff is pending after a failed first load', async () => {
    const { s, st } = setup();
    st.fail = new GithubReadError(0, 'network');
    await s.poll(null);
    const calls = st.calls;
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(5_000);
      await s.poll(null);
    }
    expect(st.calls).toBe(calls);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(st.calls).toBeGreaterThan(calls);
    s.stop();
  });

  it('keeps health stale across a failed tick and refreshes it on the next success', async () => {
    const { s, st, pr } = setup();
    await s.refresh();
    const p0 = await s.poll(null);
    // PR 15 reads fine, then the read of PR 16 fails mid-pass
    st.prs = [pr(15, '2026-12-14T12:30:00Z'), pr(16, '2026-12-14T12:30:00Z'), pr(17)];
    st.failChange = 16;
    await s.refresh();
    // next pass has nothing new to read: PR 16 is back at the value already seen
    st.failChange = 0;
    st.prs = [pr(15, '2026-12-14T12:30:00Z'), pr(16), pr(17)];
    await s.refresh();
    const r = await s.poll(p0.cursor);
    expect(r.changed.map((c) => c.pr)).toEqual([15]);
    expect(r.health).toBeDefined();
    s.stop();
  });

  it('clears a stale error when a later failure is a network error', async () => {
    const { s, st } = setup();
    st.fail = new GithubReadError(404, 'x');
    expect((await s.refresh()).error).not.toBeNull();
    st.fail = new GithubReadError(0, 'fetch failed');
    expect(await s.refresh()).toMatchObject({ paused: true, error: null });
  });

  it('one unreadable change does not block the others: its last view stays, health is computed, the error names it', async () => {
    const { s, st, pr, counts } = setup();
    await s.refresh();
    st.prs = [pr(15, '2026-12-14T12:30:00Z'), pr(16, '2026-12-14T12:30:00Z'), pr(17, '2026-12-14T12:30:00Z')];
    st.failChange = 16;
    st.failWith = new GithubReadError(403, 'GitHub read of /x failed with status 403');
    const snap = await s.refresh();
    expect(snap.open.map((c) => c.pr).sort()).toEqual([15, 16, 17]);
    expect(counts.change).toBe(3 + 2);
    expect(snap.health).toBeDefined();
    expect(snap.error).toBe('Could not read #16: HTTP 403');
    expect(snap.paused).toBe(false);
    // A change never read before is left out until it can be read.
    st.prs = [...st.prs, pr(18)];
    st.failChange = 18;
    st.failWith = new Error('boom');
    const snap2 = await s.refresh();
    expect(snap2.open.map((c) => c.pr).sort()).toEqual([15, 16, 17]);
    expect(snap2.error).toBe('Could not read #18: boom');
    st.failChange = 0;
    const snap3 = await s.refresh();
    expect(snap3.open.map((c) => c.pr).sort()).toEqual([15, 16, 17, 18]);
    expect(snap3.error).toBeNull();
  });

  it('a cursor from before a restart (newer than any version) gets the full answer', async () => {
    const { s } = setup();
    const r = await s.poll(1000);
    expect(r.changed.length).toBe(3);
    expect(r.health).toBeDefined();
    s.stop();
  });

  it('only fetch failures count as network errors; other TypeErrors are status app errors', async () => {
    const { s, st } = setup();
    st.fail = new TypeError("Cannot read properties of undefined (reading 'x')");
    expect(await s.refresh()).toMatchObject({ paused: false, error: "Status app error: Cannot read properties of undefined (reading 'x')" });
    st.fail = new TypeError('fetch failed');
    expect(await s.refresh()).toMatchObject({ paused: true, error: null });
    st.fail = Object.assign(new TypeError('terminated'), { cause: new Error('socket hang up') });
    expect(await s.refresh()).toMatchObject({ paused: true, error: null });
  });

  it('leaves out pull requests from forks and from deleted forks', async () => {
    const { s, st, pr } = setup();
    const fork = { ...pr(20), head: { ...pr(20).head, repo: { full_name: 'someone/r' } } };
    const gone = { ...pr(21), head: { ...pr(21).head, repo: null } };
    const upper = { ...pr(22), head: { ...pr(22).head, repo: { full_name: 'O/R' } } };
    // The head carries the app's name for the repository, the base another: the head decides nothing on its own.
    const elsewhere = { ...pr(23), base: { repo: { full_name: 'o/other' } } };
    const noBase = { ...pr(24), base: undefined };
    const noBaseRepo = { ...pr(25), base: { repo: null } };
    const neither = { ...pr(26), head: { ...pr(26).head, repo: null }, base: { repo: null } };
    st.prs = [pr(15), fork, gone, upper, elsewhere, noBase, noBaseRepo, neither] as PullSummary[];
    const snap = await s.refresh();
    expect(snap.open.map((c) => c.pr).sort()).toEqual([15, 22]);
  });

  it('a repository without zforge.yaml says so, not that the token lacks access', async () => {
    const client: ReadClient = {
      async get<T>(path: string) {
        if (path.includes('/contents/zforge.yaml')) throw new GithubReadError(404, 'GitHub read of /x failed with status 404');
        const data = path === '/user' ? { login: 'me' } : path === '/repos/o/r' ? { default_branch: 'main' } : { commit: { sha: 'a' } };
        return { status: 200 as const, data: data as T, changed: true };
      },
      getAll: async () => [],
      rateLimited: () => null,
    };
    const snap = await createStore({ client, repo: 'o/r' }).refresh();
    expect(snap.error).toBe('zforge.yaml not found on main of o/r: is zforge installed?');
    expect(snap.paused).toBe(false);
  });

  it('stop() leaves no timer, and stop then poll during a tick arms only one timer', async () => {
    const { s, st } = setup();
    await s.poll(null);
    s.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    const calls = st.calls;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(st.calls).toBe(calls);
    await s.poll(null);
    await vi.advanceTimersByTimeAsync(15_000);
    s.stop();
    // tick in flight across stop+poll
    await s.poll(null);
    vi.advanceTimersByTime(15_000); // fires the tick synchronously; its refresh is now in flight
    s.stop();
    await s.poll(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    s.stop();
  });

  it('a running local record turns the change into agent-local; its line goes only to lines', async () => {
    const { s, progress } = setup();
    progress.push(rec({ change: 'issue-16', latestLine: 'Writing the plan' }));
    const r = await s.poll(null);
    expect(r.changed.find((c) => c.pr === 16)?.current).toEqual({ kind: 'agent-local', since: '2026-12-14T11:58:00.000Z' });
    expect(r.lines).toEqual({ 16: 'Writing the plan' });
    expect(JSON.stringify(r.changed)).not.toContain('Writing the plan');
    expect(JSON.stringify(s.snapshot())).not.toContain('Writing the plan');
    s.stop();
  });

  it('a stale record never reaches the overlay: readProgress already dropped it', async () => {
    const { s } = setup();
    // The stubbed readProgress returns nothing, as the real one does for a stale or dead run.
    const r = await s.poll(null);
    expect(r.changed.every((c) => c.current.kind === 'waiting-local')).toBe(true);
    expect(r.lines).toEqual({});
    s.stop();
  });

  it('a record for a change that is not open adds no row and no error', async () => {
    const { s, progress } = setup();
    progress.push(rec({ change: 'issue-99', pr: 99, latestLine: 'orphan' }));
    const r = await s.poll(null);
    expect(r.changed.map((c) => c.pr).sort()).toEqual([15, 16, 17]);
    expect(r.lines).toEqual({});
    expect(r.error).toBeNull();
    s.stop();
  });

  it('review text goes only to reviewText, with its change; new text alone bumps the cursor; a removed change takes it away', async () => {
    const { s, st, pr } = setup();
    const text = (body: string): ReviewText => ({ findings: { h1: { id: 'h1', title: 't', body } }, comments: [] });
    st.text = { 15: text('one') };
    const a = await s.poll(null);
    expect(st.zforgeLogins.every((l) => l === 'me')).toBe(true);
    expect(a.reviewText).toEqual({ 15: text('one') });
    expect(JSON.stringify(a.changed)).not.toContain('one');
    expect(JSON.stringify(s.snapshot())).not.toContain('one');
    st.text = { 15: text('two') };
    st.prs = [pr(15, '2026-12-14T12:00:05Z'), pr(16), pr(17)];
    await s.refresh();
    const b = await s.poll(a.cursor);
    expect(b.cursor).toBeGreaterThan(a.cursor);
    expect(b.changed.map((c) => c.pr)).toEqual([15]);
    expect(b.reviewText).toEqual({ 15: text('two') });
    expect((await s.poll(b.cursor)).reviewText).toEqual({});
    st.prs = [pr(16), pr(17)];
    await s.refresh();
    const c = await s.poll(b.cursor);
    expect(c.removed).toEqual([15]);
    expect((await s.poll(null)).reviewText).toEqual({});
    s.stop();
  });

  it('a progress line that changes between polls bumps the cursor and returns the change', async () => {
    const { s, progress } = setup();
    progress.push(rec({ change: 'issue-15', latestLine: 'first' }));
    const a = await s.poll(null);
    const same = await s.poll(a.cursor);
    expect(same.cursor).toBe(a.cursor);
    expect(same.changed).toEqual([]);
    progress[0] = rec({ change: 'issue-15', latestLine: 'second', updatedAt: '2026-12-14T11:59:30Z' });
    const b = await s.poll(a.cursor);
    expect(b.cursor).toBeGreaterThan(a.cursor);
    expect(b.changed.map((c) => c.pr)).toEqual([15]);
    expect(b.lines).toEqual({ 15: 'second' });
    s.stop();
  });

  it('a progress reader that throws leaves the poll intact', async () => {
    const { s, st } = setup();
    st.progressFail = new Error('disk on fire');
    const r = await s.poll(null);
    expect(r.changed.map((c) => c.pr).sort()).toEqual([15, 16, 17]);
    expect(r).toMatchObject({ lines: {}, error: null, paused: false });
    s.stop();
  });

  it('a running record whose times do not parse gives no overlay and no line', async () => {
    const { s, progress } = setup();
    progress.push(rec({ change: 'issue-15', startedAt: 'garbage', latestLine: 'hi' }));
    const r = await s.poll(null);
    expect(r.changed.find((c) => c.pr === 15)?.current.kind).toBe('waiting-local');
    expect(r.lines).toEqual({});
    s.stop();
  });

  it('a running record on a change that waits on a person gives no overlay and no line', async () => {
    const { s, st, progress } = setup();
    st.agent = [];
    progress.push(rec({ change: 'issue-15', latestLine: 'hi' }));
    const r = await s.poll(null);
    expect(r.changed.find((c) => c.pr === 15)).toMatchObject({ status: 'waiting', current: { kind: 'waiting' } });
    expect(r.lines).toEqual({});
    s.stop();
  });

  it('reads the progress folder on every poll, not only on the 15 s tick', async () => {
    const { s, progress } = setup();
    const a = await s.poll(null);
    await vi.advanceTimersByTimeAsync(5_000);
    progress.push(rec({ change: 'issue-17', latestLine: 'go' }));
    const b = await s.poll(a.cursor);
    expect(b.changed.map((c) => c.pr)).toEqual([17]);
    expect(b.lines).toEqual({ 17: 'go' });
    s.stop();
  });
});

describe('a renamed repository', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
  afterEach(() => vi.useRealTimers());

  /** GitHub after a rename: every read by an earlier name is redirected; heads, bases and links carry the name now. */
  function world(first: unknown = 'o/new') {
    const st = { fullName: first, paths: [] as string[], open: [15, 16], closed: [9], head: 'o/new' };
    const changeReads: string[] = [];
    const closedReads: string[] = [];
    const progress: Record<string, ProgressRecord[]> = {};
    const progressReads: string[] = [];
    const client: ReadClient = {
      async get<T>(path: string) {
        st.paths.push(path);
        const data = path === '/user' ? { login: 'me' }
          : /^\/repos\/[^/]+\/[^/]+$/.test(path) ? { default_branch: 'main', full_name: st.fullName }
          : path.includes('/branches/') ? { commit: { sha: 'a' } } : {};
        return { status: 200 as const, data: data as T, changed: true };
      },
      async getAll<T>(path: string) {
        st.paths.push(path);
        return st.open.map((n) => ({ number: n, head: { ref: `zforge/issue-${n}`, repo: { full_name: st.head } }, base: { repo: { full_name: st.head } }, updated_at: 'u' })) as unknown as T[];
      },
      rateLimited: () => null,
    };
    const s = createStore({
      client,
      repo: 'o/old',
      deps: {
        readConfig: async () => cfg,
        readChange: async (_c, r, p) => {
          changeReads.push(`${r}#${p.number}`);
          const view = { pr: p.number, id: `issue-${p.number}`, status: 'agent', url: `https://github.com/${st.head}/pull/${p.number}`, timeline: [], current: { kind: 'waiting-local', since: null } } as unknown as ChangeView;
          return { view, reviewText: null };
        },
        readClosed: async (_c, r) => {
          closedReads.push(r);
          return {
            changes: st.closed.map((pr) => ({ pr, title: `m${pr}`, url: '', owner: 'me', failedRun: false, stageMs: {}, mergedAt: new Date(T0 - 3600_000).toISOString(), ticketAt: new Date(T0 - 7200_000).toISOString(), costUsd: 1, waits: [], agentRuns: [] })),
            leftOut: 0,
          };
        },
        readProgress: (r) => (progressReads.push(r), progress[r.toLowerCase()] ?? []),
      },
    });
    return { s, st, changeReads, closedReads, progress, progressReads };
  }

  it('started under the old name: open and merged changes show, and every read and the snapshot use the new name', async () => {
    const { s, st, changeReads, closedReads } = world();
    const r = await s.poll(null);
    expect(r.changed.map((c) => c.pr)).toEqual([15, 16]);
    expect(r.merged?.map((m) => m.pr)).toEqual([9]);
    expect(s.snapshot()).toMatchObject({ repo: 'o/new', error: null });
    expect(st.paths.filter((p) => p.startsWith('/repos/o/old'))).toEqual(['/repos/o/old']);
    expect(changeReads).toEqual(['o/new#15', 'o/new#16']);
    expect(closedReads).toEqual(['o/new']);
    s.stop();
  });

  it('follows a rename between two reads once the closed changes are due, keeping each change once', async () => {
    const { s, st, changeReads, closedReads } = world('o/old');
    st.head = 'o/old';
    const a = await s.poll(null);
    s.stop();
    expect(s.snapshot()).toMatchObject({ repo: 'o/old' });
    st.fullName = st.head = 'o/new';
    vi.setSystemTime(T0 + 10 * 60_000);
    await s.refresh();
    const b = await s.poll(a.cursor);
    expect(s.snapshot()).toMatchObject({ repo: 'o/new', error: null });
    expect(s.snapshot()!.open.map((c) => c.pr)).toEqual([15, 16]);
    expect(b.removed).toEqual([]);
    // Read again under the new name, so their links carry it.
    expect(changeReads.slice(2)).toEqual(['o/new#15', 'o/new#16']);
    expect(b.changed.map((c) => c.url)).toEqual(['https://github.com/o/new/pull/15', 'https://github.com/o/new/pull/16']);
    expect(closedReads).toEqual(['o/old', 'o/new']);
    expect(b.health).toBeDefined();
    s.stop();
  });

  it('a rename between the repository read and the pull list on first load hides no change', async () => {
    const { s, st, changeReads } = world('o/old');
    st.head = 'o/new';
    const r = await s.poll(null);
    expect(r.changed.map((c) => c.pr)).toEqual([15, 16]);
    expect(changeReads).toEqual(['o/old#15', 'o/old#16']);
    s.stop();
  });

  it('a rename between two passes removes no change, shows one opened just after, and takes the name when due', async () => {
    const { s, st } = world('o/old');
    st.head = 'o/old';
    const a = await s.poll(null);
    s.stop();
    st.fullName = st.head = 'o/new';
    st.open = [15, 16, 17];
    const reads = () => st.paths.filter((p) => /^\/repos\/[^/]+\/[^/]+$/.test(p)).length;
    await s.refresh();
    const b = await s.poll(a.cursor);
    expect(b.removed).toEqual([]);
    expect(s.snapshot()!.open.map((c) => c.pr)).toEqual([15, 16, 17]);
    expect(reads()).toBe(1);
    expect(b.repo).toBe('o/old');
    vi.setSystemTime(T0 + 10 * 60_000);
    await s.refresh();
    expect(reads()).toBe(2);
    expect((await s.poll(b.cursor)).repo).toBe('o/new');
    s.stop();
  });

  it('reads the name again in the pass in which a change leaves', async () => {
    const { s, st, closedReads } = world('o/old');
    st.head = 'o/old';
    await s.refresh();
    st.fullName = st.head = 'o/new';
    st.open = [15];
    await s.refresh();
    expect(s.snapshot()).toMatchObject({ repo: 'o/new' });
    expect(s.snapshot()!.open.map((c) => c.pr)).toEqual([15]);
    expect(closedReads).toEqual(['o/old', 'o/new']);
    s.stop();
  });

  it('a failed re-read of the repository is reported as at the first load, and the changes read stay', async () => {
    const { s, st } = world();
    await s.refresh();
    Object.defineProperty(st, 'fullName', { get: () => { throw new GithubReadError(404, 'x'); } });
    vi.setSystemTime(T0 + 10 * 60_000);
    const snap = await s.refresh();
    expect(snap.error).toBe('Cannot read o/new: check the token has read access (HTTP 404)');
    expect(snap.open.map((c) => c.pr)).toEqual([15, 16]);
  });

  it('finds progress under the old name and the new one, the newest record of a change only', async () => {
    const { s, progress } = world();
    progress['o/old'] = [rec({ change: 'issue-15', latestLine: 'old name' }), rec({ change: 'issue-16', latestLine: 'stale', updatedAt: '2026-12-14T11:58:30Z' })];
    progress['o/new'] = [rec({ change: 'issue-16', latestLine: 'newer' })];
    const r = await s.poll(null);
    expect(r.lines).toEqual({ 15: 'old name', 16: 'newer' });
    s.stop();
  });

  it('reads the progress of a name that differs only in case once', async () => {
    const { s, st, progressReads } = world('O/Old');
    st.head = 'o/old';
    await s.refresh();
    expect(progressReads).toEqual(['O/Old']);
    expect(s.snapshot()).toMatchObject({ repo: 'O/Old' });
  });

  it.each([undefined, null, 7, '', 'new', 'o/new/x', 'o/..', 'o/new?x=1'])('keeps the given name when full_name is %j', async (fullName) => {
    const { s, st } = world(null);
    st.fullName = fullName;
    st.head = 'o/old';
    const snap = await s.refresh();
    expect(snap).toMatchObject({ repo: 'o/old', error: null });
    expect(snap.open.map((c) => c.pr)).toEqual([15, 16]);
  });
});

const rec = (o: Partial<ProgressRecord>): ProgressRecord => ({
  v: 1, change: 'issue-15', stage: 'build', startedAt: '2026-12-14T11:58:00Z', updatedAt: '2026-12-14T11:59:00Z', pid: 1, state: 'running', latestLine: null, ...o,
});

describe('withLocal', () => {
  const rows = (current: TimelineEntry['row']): TimelineEntry[] => {
    const all: TimelineEntry['row'][] = ['spec', 'plan', 'build', 'verify', 'deploy'];
    const at = all.indexOf(current);
    return all.map((row, i) => ({ row, state: i < at ? 'done' : i === at ? 'current' : 'todo', agent: [], wait: [], approvedBy: null, local: false }));
  };
  const v = (o: Partial<ChangeView> = {}): ChangeView =>
    ({ pr: 15, id: 'issue-15', status: 'agent', stage: 'build', timeline: rows('build'), current: { kind: 'waiting-local', since: '2026-12-14T11:00:00Z' }, ...o }) as ChangeView;

  it('a running record: agent-local since its start, the current row local', () => {
    const out = withLocal(v(), rec({}));
    expect(out.current).toEqual({ kind: 'agent-local', since: '2026-12-14T11:58:00.000Z' });
    expect(out.timeline.find((e) => e.row === 'build')?.local).toBe(true);
    expect(out.timeline.filter((e) => e.local).length).toBe(1);
  });

  it('a running record marks the agent as working only when GitHub says agent or failed; waiting and done stay as they are', () => {
    expect(withLocal(v({ status: 'failed' }), rec({})).status).toBe('agent');
    expect(withLocal(v({ status: 'agent' }), rec({})).status).toBe('agent');
    const waiting = v({ status: 'waiting', current: { kind: 'waiting', since: '2026-12-14T11:00:00Z' } });
    expect(withLocal(waiting, rec({}))).toBe(waiting);
    const done = v({ status: 'done', current: { kind: 'done', since: null } });
    expect(withLocal(done, rec({}))).toBe(done);
  });

  it('times are rewritten from parsed values; a record whose times do not parse is ignored', () => {
    expect(withLocal(v(), rec({ startedAt: '2026-12-14T12:58:00+01:00' })).current.since).toBe('2026-12-14T11:58:00.000Z');
    const base = v();
    expect(withLocal(base, rec({ startedAt: 'SECRET-START' }))).toBe(base);
    expect(withLocal(base, rec({ state: 'done', updatedAt: 'nope' }))).toBe(base);
  });

  it('a stage selects a row only by exact name, and is never copied', () => {
    const out = withLocal(v({ stage: 'verify', timeline: rows('verify') }), rec({ state: 'done', stage: 'draft-spec' }));
    expect(out.timeline.find((e) => e.row === 'spec')!.agent.length).toBe(1);
    // Not an exact name: the current row (verify) gets the span, not build.
    const odd = withLocal(v({ stage: 'verify', timeline: rows('verify') }), rec({ state: 'done', stage: 'build ' }));
    expect(odd.timeline.find((e) => e.row === 'build')!.agent.length).toBe(0);
    expect(odd.timeline.find((e) => e.row === 'verify')!.agent.length).toBe(1);
    expect(JSON.stringify(withLocal(v(), rec({ state: 'done', stage: 'SECRET-STAGE' })))).not.toContain('SECRET-STAGE');
  });

  it('a done record gives its stage row an agent span from start to last update', () => {
    // A run started after the record: CI already checked it, so the current kind stays.
    const out = withLocal(v({ stage: 'verify', timeline: rows('verify'), lastRunAt: '2026-12-14T11:59:30Z' }), rec({ state: 'done', stage: 'build' }));
    const build = out.timeline.find((e) => e.row === 'build')!;
    expect(build.agent).toEqual([{ from: '2026-12-14T11:58:00.000Z', to: '2026-12-14T11:59:00.000Z' }]);
    expect(build.local).toBe(true);
    expect(out.current).toEqual(v().current);
  });

  it('a done record whose stage names no row gives the current row the span', () => {
    const out = withLocal(v(), rec({ state: 'done', stage: 'odd' }));
    expect(out.timeline.find((e) => e.row === 'build')!.agent.length).toBe(1);
  });

  const SOON = Date.parse('2026-12-14T12:00:00Z');
  it('a done record newer than the last CI run turns waiting-local into agent-ci since its last update', () => {
    const fresh = withLocal(v({ stage: 'verify', timeline: rows('verify'), lastRunAt: '2026-12-14T11:30:00Z' }), rec({ state: 'done', stage: 'build', updatedAt: '2026-12-14T12:59:00+01:00' }), SOON);
    expect(fresh.current).toEqual({ kind: 'agent-ci', since: '2026-12-14T11:59:00.000Z' });
    // No CI run at all: the same.
    expect(withLocal(v({ stage: 'verify', timeline: rows('verify'), lastRunAt: null }), rec({ state: 'done', stage: 'build' }), SOON).current.kind).toBe('agent-ci');
    // A record 5 minutes old or more (or a skewed clock): GitHub's view stands.
    expect(withLocal(v({ stage: 'verify', timeline: rows('verify'), lastRunAt: null }), rec({ state: 'done', stage: 'build' }), Date.parse('2026-12-14T12:04:00Z')).current.kind).toBe('waiting-local');
    // A run started after the record's last update: CI has checked it; GitHub's view stands.
    const checked = withLocal(v({ stage: 'verify', timeline: rows('verify'), lastRunAt: '2026-12-14T12:00:00Z' }), rec({ state: 'done', stage: 'build' }), SOON);
    expect(checked.current).toEqual(v().current);
    // Only a waiting-local view changes.
    const waiting = v({ stage: 'await-review', status: 'waiting', timeline: rows('verify'), current: { kind: 'waiting', since: '2026-12-14T11:00:00Z' }, lastRunAt: null });
    expect(withLocal(waiting, rec({ state: 'done', stage: 'build' }), SOON).current).toEqual(waiting.current);
    // A done record whose last update does not parse is ignored entirely.
    const base = v({ lastRunAt: null });
    expect(withLocal(base, rec({ state: 'done', updatedAt: 'SECRET-TIME' }))).toBe(base);
  });

  it('no record, or a failed one, leaves the view unchanged', () => {
    const base = v();
    expect(withLocal(base, undefined)).toBe(base);
    expect(withLocal(base, rec({ state: 'failed' }))).toBe(base);
  });

  it('sends the review text of every open change when asked, whatever changed', async () => {
    const { s, st } = setup();
    const text = (title: string): ReviewText => ({ findings: { d1: { id: 'd1', title, body: '' } }, comments: [] });
    st.text = { 15: text('one'), 17: text('two') };
    const first = await s.poll(null);
    expect((await s.poll(first.cursor)).reviewText).toEqual({});
    const asked = await s.poll(first.cursor, { reviewText: true });
    expect(asked).toMatchObject({ changed: [], reviewText: { 15: text('one'), 17: text('two') } });
    expect((await s.poll(first.cursor)).reviewText).toEqual({});
  });
});
