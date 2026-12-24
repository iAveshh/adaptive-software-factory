import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lineStepCmd, lineWantedCmd } from '../src/cli/line.js';
import { bareGit } from '../src/git/branch-update.js';
import type { BranchPull, BranchPush, IssueComment, MergeMethod } from '../src/github/client.js';
import { PROTECTED_PATHS } from '../src/install/install.js';
import type { LineState } from '../src/line/state.js';
import { lineStep, type LineClient, type RunEnd } from '../src/line/step.js';
import { gitLineStore, type LineStore } from '../src/line/store.js';

const BOT = 'github-actions[bot]';
let dir: string;
let origin: string;
let work: string;
let clock: number;

const env = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
const run = (args: string[], cwd = work): string => execFileSync('git', args, { cwd, env: env(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tipOf = (branch: string): string => run(['rev-parse', `refs/heads/${branch}`], origin);
const stamp = (): string => new Date(clock += 60_000).toISOString().replace(/\.\d+Z$/, 'Z');

class Hub implements LineClient {
  pulls = new Map<string, { number: number; open: boolean; merged: boolean; base: string; head?: string }>();
  comments = new Map<number, IssueComment[]>();
  pushes = new Map<string, BranchPush[]>();
  methods: Record<MergeMethod, boolean> = { merge: true, squash: true, rebase: true };
  merges: { pr: number; sha: string; method: MergeMethod }[] = [];
  refuse: string | null = null;
  down = false;
  activityDown = false;
  /** Runs before the merge is made (somebody else merging in the same second). */
  beforeMerge: (() => void) | null = null;
  private ids = 100;

  async branchPull(branch: string): Promise<BranchPull | null> {
    const p = this.pulls.get(branch);
    return p === undefined ? null : { number: p.number, open: p.open, merged: p.merged, base: p.base, head: p.head ?? tipOf(branch) };
  }
  async issueComments(pr: number): Promise<IssueComment[]> {
    if (this.down) throw new Error('down');
    return [...(this.comments.get(pr) ?? [])];
  }
  async comment(pr: number, body: string): Promise<void> {
    this.say(pr, BOT, body);
  }
  say(pr: number, login: string, body: string): number {
    const at = stamp();
    const id = this.ids++;
    this.comments.set(pr, [...(this.comments.get(pr) ?? []), { id, login, at, updatedAt: at, body, ...(login === BOT ? { bot: true } : {}) }]);
    return id;
  }
  async permissionStrict(login: string): Promise<string | null> {
    return login === 'alice' ? 'write' : null;
  }
  async branchActivity(branch: string): Promise<BranchPush[]> {
    if (this.activityDown) throw new Error('403');
    return [...(this.pushes.get(branch) ?? [])].reverse();
  }
  moved(branch: string, before: string, actor: string = BOT): void {
    this.pushes.set(branch, [...(this.pushes.get(branch) ?? []), { actor, at: stamp(), before, after: tipOf(branch) }]);
  }
  async mergeMethods(): Promise<Record<MergeMethod, boolean>> {
    return this.methods;
  }
  async mergePull(pr: number, o: { sha: string; method: MergeMethod }): Promise<{ merged: true; sha: string } | { merged: false; reason: string }> {
    this.merges.push({ pr, ...o });
    this.beforeMerge?.();
    if (this.refuse !== null) return { merged: false, reason: this.refuse };
    const [branch, pull] = [...this.pulls].find(([, p]) => p.number === pr)!;
    run(['fetch', '-q', 'origin']);
    run(['switch', '-q', '--detach', 'origin/main']);
    if (o.method === 'squash') {
      run(['merge', '-q', '--squash', o.sha]);
      run(['commit', '-q', '-m', 'squash']);
    } else run(['merge', '-q', '--no-ff', '--no-edit', o.sha]);
    run(['push', '-q', 'origin', 'HEAD:main']);
    Object.assign(pull, { open: false, merged: true, head: tipOf(branch) });
    return { merged: true, sha: tipOf('main') };
  }
  /** The bodies zforge posted on a pull request. */
  told(pr: number): string[] {
    return (this.comments.get(pr) ?? []).filter((c) => c.login === BOT).map((c) => c.body);
  }
}

class Store implements LineStore {
  state: LineState = { turn: null, entries: {} };
  version = 0;
  /** How many saves lose their lease before one works. */
  lose = 0;
  async load() {
    return { state: structuredClone(this.state), at: String(this.version) };
  }
  async save(s: LineState, at: string | null) {
    if (this.lose > 0) {
      this.lose--;
      return false;
    }
    if (at !== String(this.version)) return false;
    this.state = structuredClone(s);
    this.version++;
    return true;
  }
}

let hub: Hub;
let store: Store;
let dispatched: [string, string][];
let dispatchWorks: boolean;
let tokens: number;
let fresh: string;

function commit(files: Record<string, string>, message = 'c'): string {
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(work, p)), { recursive: true });
    writeFileSync(join(work, p), t);
  }
  run(['add', '-A']);
  run(['commit', '-q', '--allow-empty', '-m', message]);
  return run(['rev-parse', 'HEAD']);
}
/** A finished change: its branch from the present main, pushed by the bot, with a pull request. */
function change(id: string, pr: number, files: Record<string, string>): string {
  run(['fetch', '-q', 'origin']);
  run(['switch', '-q', '-C', `zforge/${id}`, 'origin/main']);
  const tip = commit(files);
  run(['push', '-q', 'origin', `zforge/${id}`]);
  hub.pulls.set(`zforge/${id}`, { number: pr, open: true, merged: false, base: 'main' });
  hub.moved(`zforge/${id}`, '0'.repeat(40));
  return tip;
}
/** A push to main by a person. */
function onMain(files: Record<string, string>): string {
  run(['fetch', '-q', 'origin']);
  run(['switch', '-q', '--detach', 'origin/main']);
  const c = commit(files);
  run(['push', '-q', 'origin', 'HEAD:main']);
  return c;
}
/** A commit on a change's branch, recorded as pushed by `actor`. */
function onChange(id: string, files: Record<string, string>, actor = BOT): string {
  run(['fetch', '-q', 'origin']);
  run(['switch', '-q', '-C', `zforge/${id}`, `origin/zforge/${id}`]);
  const before = run(['rev-parse', 'HEAD']);
  const c = commit(files);
  run(['push', '-q', 'origin', `zforge/${id}`]);
  hub.moved(`zforge/${id}`, before, actor);
  return c;
}
/** A run of the change that ended at `done`, successfully. */
const ended = (id: string, o: Partial<RunEnd> = {}): RunEnd => ({ change: id, token: '', outcome: 'success', stage: 'done', tip: tipOf(`zforge/${id}`), base: tipOf('main'), restarted: false, command: false, ...o });
function step(r: RunEnd | null): Promise<string[]> {
  return lineStep(
    { gh: hub, git: bareGit(fresh), store, dispatch: async (c, t) => (dispatched.push([c, t]), dispatchWorks), token: () => String(++tokens).padStart(32, '0'), now: () => new Date(clock) },
    { run: r, defaultBranch: 'main', protectedPaths: PROTECTED_PATHS },
  );
}
const ask = (pr: number, body = '/zforge merge'): number => hub.say(pr, 'alice', body);
const TOKEN1 = '1'.padStart(32, '0');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'line-step-'));
  origin = join(dir, 'origin.git');
  work = join(dir, 'work');
  fresh = join(dir, 'fresh.git');
  clock = Date.parse('2026-12-24T10:00:00Z');
  hub = new Hub();
  store = new Store();
  dispatched = [];
  dispatchWorks = true;
  tokens = 0;
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: env() });
  execFileSync('git', ['config', 'uploadpack.allowAnySHA1InWant', 'true'], { cwd: origin, env: env() });
  execFileSync('git', ['clone', '-q', origin, work], { env: env(), stdio: 'ignore' });
  run(['switch', '-q', '-c', 'main']);
  commit({ 'page.txt': 'one\n', 'other.txt': 'o\n' });
  run(['push', '-q', 'origin', 'main']);
  execFileSync('git', ['init', '-q', '--bare', fresh], { env: env() });
  run(['remote', 'add', 'origin', origin], fresh);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A is finished and current, B was asked for and waits; both asked. */
function two(): { a: number; b: number } {
  change('issue-1', 1, { 'a.txt': 'a\n' });
  change('issue-2', 2, { 'b.txt': 'b\n' });
  const a = ask(1);
  const b = ask(2);
  store.state.entries = { 'issue-2': { request: b, state: 'queued' } };
  return { a, b };
}
/** issue-1 alone, asked, its turn running. */
function turn(): number {
  change('issue-1', 1, { 'a.txt': 'a\n' });
  const id = ask(1);
  store.state = { turn: { change: 'issue-1', request: id, since: new Date(clock).toISOString(), token: TOKEN1 }, entries: { 'issue-1': { request: id, state: 'queued' } } };
  tokens = 1;
  return id;
}

describe('lineStep', () => {
  it('merges the current finished change and gives the next one its turn', async () => {
    two();
    const tip = tipOf('zforge/issue-1');
    await step(ended('issue-1', { command: true }));
    expect(hub.merges).toEqual([{ pr: 1, sha: tip, method: 'merge' }]);
    expect(dispatched).toEqual([['issue-2', TOKEN1]]);
    expect(store.state.turn).toMatchObject({ change: 'issue-2', token: TOKEN1 });
    expect(Object.keys(store.state.entries)).toEqual(['issue-2']);
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain('Zforge: merging zforge/issue-1 into main');
    expect(hub.told(2)).toEqual([]);
  });

  it('the comment before the merge names what was merged in, the solved files and the deployed commit', async () => {
    change('issue-1', 1, { 'page.txt': 'mine\n', 'zforge-evidence/issue-1/deploy.json': JSON.stringify({ success: true, commit: 'd'.repeat(40) }) });
    ask(1);
    const theirs = onMain({ 'page.txt': 'theirs\n' });
    run(['switch', '-q', '-C', 'zforge/issue-1', 'origin/zforge/issue-1']);
    const before = tipOf('zforge/issue-1');
    expect(() => run(['merge', '-q', '--no-edit', theirs])).toThrow();
    commit({ 'page.txt': 'mine and theirs\n' });
    run(['push', '-q', 'origin', 'zforge/issue-1']);
    hub.moved('zforge/issue-1', before);
    await step(ended('issue-1'));
    expect(hub.merges).toHaveLength(1);
    const body = hub.told(1)[0]!;
    expect(body).toContain(theirs.slice(0, 12));
    expect(body).toContain('```text\npage.txt\n```');
    expect(body).toContain('d'.repeat(12));
  });

  it('a run of the turn change with another token does not end the turn; a restarted run keeps it', async () => {
    turn();
    onMain({ 'm.txt': 'm\n' });
    for (const r of [ended('issue-1', { token: 'f'.repeat(32) }), ended('issue-1', { token: TOKEN1, stage: 'ai-review', restarted: true })]) {
      await step(r);
      expect(store.state.turn).toMatchObject({ change: 'issue-1', token: TOKEN1 });
      expect(dispatched).toEqual([]);
      expect(store.state.entries['issue-1']!.state).toBe('queued');
    }
    expect(hub.merges).toEqual([]);
    expect(hub.told(1)).toEqual([]);
  });

  it.each([['failure', 'done'], ['cancelled', 'done'], ['success', 'await-decision']] as const)('a turn that ends with %s at %s is held, and the next starts', async (outcome, stage) => {
    const a = turn();
    change('issue-2', 2, { 'b.txt': 'b\n' });
    const b = ask(2);
    store.state.entries['issue-2'] = { request: b, state: 'queued' };
    onMain({ 'm.txt': 'm\n' });
    await step(ended('issue-1', { token: TOKEN1, outcome, stage }));
    expect(store.state.entries['issue-1']).toEqual({ request: a, state: 'held' });
    expect(dispatched).toEqual([['issue-2', '2'.padStart(32, '0')]]);
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain('gave up its turn');
    // Not picked again while held.
    await step(ended('issue-2', { token: '2'.padStart(32, '0'), outcome: 'failure' }));
    expect(dispatched).toHaveLength(1);
    // Finished again: its old place, before a younger request.
    await step(null);
    expect(store.state.entries['issue-1']!.state).toBe('held');
    change('issue-3', 3, { 'c.txt': 'c\n' });
    const c = ask(3);
    store.state.entries['issue-3'] = { request: c, state: 'queued' };
    onChange('issue-1', { 'a.txt': 'a2\n' });
    await step(ended('issue-1'));
    expect(store.state.entries['issue-1']).toEqual({ request: a, state: 'queued' });
    expect(dispatched.at(-1)![0]).toBe('issue-1');
  });

  it('the default branch moved: not merged, still queued, and it gets the next turn', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    const r = ended('issue-1');
    onMain({ 'm.txt': 'm\n' });
    await step(r);
    expect(hub.merges).toEqual([]);
    expect(store.state.entries['issue-1']!.state).toBe('queued');
    expect(dispatched).toEqual([['issue-1', TOKEN1]]);
  });

  it('the head is not the tip the run reported: not merged', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    const r = ended('issue-1');
    onChange('issue-1', { 'zforge-evidence/issue-1/x.md': 'x\n' });
    await step(r);
    expect(hub.merges).toEqual([]);
    expect(store.state.entries['issue-1']!.state).toBe('queued');
  });

  it('a turn that did not take the default branch in is held, not run again and again', async () => {
    turn();
    onMain({ 'm.txt': 'm\n' });
    await step(ended('issue-1', { token: TOKEN1 }));
    expect(hub.merges).toEqual([]);
    expect(store.state.entries['issue-1']!.state).toBe('held');
    expect(dispatched).toEqual([]);
    expect(store.state.turn).toBeNull();
  });

  it('files changed outside the conflicts: held, the files fenced, a new /zforge merge asked for', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    onChange('issue-1', { 'other.txt': 'slipped in\n' });
    await step(ended('issue-1'));
    expect(hub.merges).toEqual([]);
    expect(store.state.entries['issue-1']!.state).toBe('held');
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain('```text\nother.txt\n```');
    expect(hub.told(1)[0]).toContain('comment `/zforge merge` again');
    // A new request covers it.
    ask(1);
    await step(ended('issue-1'));
    expect(hub.merges).toHaveLength(1);
  });

  it('GitHub refuses the merge: held, with its reason made inert', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    hub.refuse = 'Waiting on review from @bob';
    await step(ended('issue-1'));
    expect(store.state.entries['issue-1']!.state).toBe('held');
    const body = hub.told(1).at(-1)!;
    expect(body).toContain('Waiting on review from @\u200bbob');
    expect(body).not.toContain('@bob');
    expect(dispatched).toEqual([]);
  });

  it('a refusal because the default branch moved keeps the change queued', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    hub.refuse = 'Base branch was modified. Review and try the merge again.';
    hub.beforeMerge = () => void onMain({ 'm.txt': 'm\n' });
    await step(ended('issue-1'));
    expect(store.state.entries['issue-1']!.state).toBe('queued');
    expect(dispatched).toHaveLength(1);
  });

  it('the pull request of the turn is closed: the turn is free and the next starts', async () => {
    turn();
    change('issue-2', 2, { 'b.txt': 'b\n' });
    store.state.entries['issue-2'] = { request: ask(2), state: 'queued' };
    hub.pulls.get('zforge/issue-1')!.open = false;
    await step(null);
    expect(Object.keys(store.state.entries)).toEqual(['issue-2']);
    expect(dispatched.map((d) => d[0])).toEqual(['issue-2']);
    expect(hub.told(1)).toEqual([]);
  });

  it('merge off while it has the turn: not merged, the entry goes, one answer', async () => {
    turn();
    const off = ask(1, '/zforge merge off');
    await step(ended('issue-1', { command: true }));
    expect(store.state.entries).toEqual({});
    await step(ended('issue-1', { token: TOKEN1 }));
    expect(store.state.turn).toBeNull();
    expect(hub.merges).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain(`<!-- zforge:line-off ${off} -->`);
  });

  it('a person pushed after the comment: taken out and told once', async () => {
    turn();
    onChange('issue-1', { 'a.txt': 'mine now\n' }, 'alice');
    await step(ended('issue-1', { token: TOKEN1 }));
    await step(ended('issue-1'));
    expect(hub.merges).toEqual([]);
    expect(store.state.entries).toEqual({});
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain('pushed to zforge/issue-1 after');
  });

  it('a merge command on a change that is not finished: one comment with the stage, no entry, and it never counts later', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    const r = ended('issue-1', { command: true, stage: 'await-plan-approval' });
    await step(r);
    await step(r);
    expect(store.state.entries).toEqual({});
    expect(hub.told(1)).toHaveLength(1);
    expect(hub.told(1)[0]).toContain('not finished yet (stage await-plan-approval)');
    await step(ended('issue-1'));
    expect(store.state.entries).toEqual({});
    expect(hub.merges).toEqual([]);
    ask(1);
    await step(ended('issue-1', { command: true }));
    expect(hub.merges).toHaveLength(1);
  });

  it('the place is told once per command', async () => {
    turn();
    change('issue-2', 2, { 'b.txt': 'b\n' });
    const b = ask(2);
    const r = ended('issue-2', { command: true });
    onMain({ 'm.txt': 'm\n' });
    await step(r);
    await step(r);
    expect(store.state.entries['issue-2']).toEqual({ request: b, state: 'queued' });
    expect(hub.told(2)).toEqual([expect.stringContaining('place 2 of 2')]);
    expect(dispatched).toEqual([]);
  });

  it('a dispatch that fails frees the turn and keeps the entry queued', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    store.state.entries = { 'issue-1': { request: ask(1), state: 'queued' } };
    dispatchWorks = false;
    await step(null);
    expect(dispatched).toHaveLength(1);
    expect(store.state.turn).toBeNull();
    expect(store.state.entries['issue-1']!.state).toBe('queued');
  });

  it('a turn older than 6 hours is freed', async () => {
    turn();
    clock += 6 * 3600_000 + 1000;
    await step(null);
    expect(store.state.turn).toMatchObject({ token: '2'.padStart(32, '0') });
    expect(dispatched).toEqual([['issue-1', '2'.padStart(32, '0')]]);
  });

  it.each([
    [{ merge: true, squash: true, rebase: true }, 'merge'],
    [{ merge: false, squash: true, rebase: true }, 'squash'],
    [{ merge: false, squash: false, rebase: true }, 'rebase'],
  ] as const)('merge method with %o: %s', async (methods, method) => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    hub.methods = methods;
    await step(ended('issue-1'));
    expect(hub.merges[0]!.method).toBe(method);
    expect(hub.told(1)).toHaveLength(1);
  });

  it.each(['merge', 'squash'] as const)('somebody merged in the same second (%s): one comment says so', async (method) => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    ask(1);
    hub.methods = { merge: method === 'merge', squash: true, rebase: true };
    hub.beforeMerge = () => void onMain({ 'm.txt': 'm\n' });
    await step(ended('issue-1'));
    expect(hub.told(1)).toHaveLength(2);
    expect(hub.told(1)[1]).toContain('in the same moment');
    expect(store.state.entries).toEqual({});
  });

  it('what cannot be read merges nothing and drops nothing', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    const id = ask(1);
    store.state.entries = { 'issue-1': { request: id, state: 'queued' } };
    hub.down = true;
    await step(ended('issue-1'));
    expect(hub.merges).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(store.state.entries['issue-1']).toEqual({ request: id, state: 'queued' });
  });

  it('an unreadable activity list: not merged, the entry stays, and the comment says why', async () => {
    change('issue-1', 1, { 'a.txt': 'a\n' });
    const id = ask(1);
    store.state.entries = { 'issue-1': { request: id, state: 'queued' } };
    hub.activityDown = true;
    await step(ended('issue-1'));
    await step(ended('issue-1'));
    expect(hub.merges).toEqual([]);
    expect(dispatched).toEqual([]);
    expect(store.state.entries['issue-1']).toEqual({ request: id, state: 'queued' });
    expect(hub.told(1)).toEqual([expect.stringContaining('who pushed, and when')]);
  });

  it('a lost lease redoes the step, at most 3 times, and merges nothing before the state is saved', async () => {
    two();
    store.lose = 1;
    await step(ended('issue-1'));
    expect(hub.merges).toHaveLength(1);
    expect(dispatched).toHaveLength(1);
    change('issue-3', 3, { 'c.txt': 'c\n' });
    ask(3);
    store.lose = 3;
    await expect(step(ended('issue-3'))).rejects.toThrow(/refs\/zforge\/line/);
    expect(hub.merges).toHaveLength(1);
  });
});

describe('gitLineStore', () => {
  it('keeps line.json in refs/zforge/line and saves only over what it read', async () => {
    const store = gitLineStore(bareGit(fresh, { name: 'zforge-bot', email: 'f@x' }), () => {});
    const first = await store.load();
    expect(first).toEqual({ state: { turn: null, entries: {} }, at: null });
    const s: LineState = { turn: null, entries: { 'issue-1': { request: 5, state: 'queued' } } };
    expect(await store.save(s, first.at)).toBe(true);
    const second = await store.load();
    expect(second.state).toEqual(s);
    expect(run(['ls-tree', '--name-only', 'refs/zforge/line'], origin)).toBe('line.json');
    expect(await store.save({ turn: null, entries: {} }, second.at)).toBe(true);
    expect(await store.save(s, second.at)).toBe(false);
    expect(await store.save(s, null)).toBe(false);
  });

  it('a file that cannot be parsed counts as empty, with a warning', async () => {
    writeFileSync(join(dir, 'bad'), '{');
    const blob = run(['hash-object', '-w', join(dir, 'bad')]);
    const tree = execFileSync('git', ['mktree'], { cwd: work, env: env(), input: `100644 blob ${blob}\tline.json\n`, encoding: 'utf8' }).trim();
    run(['push', '-q', 'origin', `${run(['commit-tree', tree, '-m', 'x'])}:refs/zforge/line`]);
    const warned: string[] = [];
    const loaded = await gitLineStore(bareGit(fresh), (m) => warned.push(m)).load();
    expect(loaded.state).toEqual({ turn: null, entries: {} });
    expect(loaded.at).toMatch(/^[0-9a-f]{40}$/);
    expect(warned).toHaveLength(1);
  });

  it('an origin that cannot be read rejects', async () => {
    run(['remote', 'set-url', 'origin', join(dir, 'gone.git')], fresh);
    await expect(gitLineStore(bareGit(fresh), () => {}).load()).rejects.toThrow();
  });
});

describe('zforge line', () => {
  const cfg = (extra = ''): string => {
    const p = join(dir, 'zforge.yaml');
    writeFileSync(p, `${readFileSync('test/fixtures/zforge.valid.yaml', 'utf8')}${extra}`);
    return p;
  };
  /** gh as the two commands call it. */
  const gh = async (_c: string, args: string[]) => {
    const path = args[1]!;
    if (path.includes('/issues/1/comments')) return { stdout: JSON.stringify([hub.comments.get(1) ?? []].map((p) => p.map((c) => ({ id: c.id, body: c.body, user: { login: c.login }, created_at: c.at, updated_at: c.at })))), exitCode: 0 };
    if (path.includes('/activity?')) return { stdout: JSON.stringify([(await hub.branchActivity('zforge/issue-1')).map((p) => ({ before: p.before, after: p.after, timestamp: p.at, actor: { login: p.actor } }))]), exitCode: 0 };
    if (path.includes('/permission')) return { stdout: JSON.stringify({ permission: 'write' }), exitCode: 0 };
    return { stdout: '', exitCode: 1 };
  };
  const out: string[] = [];
  const wanted = async (token: string, extra = ''): Promise<string> => {
    out.length = 0;
    const argv = ['--repo', 'o/r', '--pr', '1', '--change', 'issue-1', '--token', token, '--git-dir', fresh, '--config', cfg(extra)];
    expect(await lineWantedCmd(argv, gh, (s) => out.push(s))).toBe(0);
    return out.join('').trim();
  };

  it('wanted: turn only for the change and token that have it, queue for a request that counts', async () => {
    const id = turn();
    const s = gitLineStore(bareGit(fresh, { name: 'zforge-bot', email: 'f@x' }), () => {});
    await s.save(store.state, null);
    expect(await wanted(TOKEN1)).toBe(`turn ${id}`);
    expect(await wanted('f'.repeat(32))).toBe(`queue ${id}`);
    expect(await wanted('')).toBe(`queue ${id}`);
    ask(1, '/zforge merge off');
    expect(await wanted(TOKEN1)).toBe('no off');
    expect(await wanted(TOKEN1, '\nmergeLine:\n  enabled: false\n')).toBe('no disabled');
  });

  it('step: does nothing with the line off, and refuses bad arguments', async () => {
    const protectedFile = join(dir, 'protected');
    writeFileSync(protectedFile, `${PROTECTED_PATHS.join('\0')}\0`);
    const base = ['--repo', 'o/r', '--default-branch', 'main', '--git-dir', fresh, '--protected-file', protectedFile];
    expect(await lineStepCmd([...base, '--config', cfg('\nmergeLine:\n  enabled: false\n')], gh, (s) => out.push(s))).toBe(0);
    await expect(lineStepCmd([...base, '--config', cfg(), '--change', 'issue-1', '--outcome', 'done'], gh)).rejects.toThrow(/--outcome/);
    await expect(lineStepCmd([...base, '--config', cfg(), '--change', 'issue-1', '--outcome', 'success', '--tip', 'main'], gh)).rejects.toThrow(/--tip/);
    await expect(lineStepCmd([...base, '--config', cfg(), '--change', '../x', '--outcome', 'success'], gh)).rejects.toThrow(/--change/);
  });
});
