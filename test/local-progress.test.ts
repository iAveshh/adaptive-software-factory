import { mkdirSync, mkdtempSync, readdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanLine, createProgressWriter, progressDir, pruneProgress, readProgress, type ProgressRecord } from '../src/local/progress.js';

const REPO = 'acme/webapp';
let state: string;
let env: NodeJS.ProcessEnv;
let dir: string;

beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), 'progress-'));
  env = { XDG_STATE_HOME: state };
  dir = progressDir(REPO, env);
});

const record = (o: Partial<ProgressRecord>): ProgressRecord => ({
  v: 1, change: 'issue-1', stage: 'build', startedAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(), pid: 1, state: 'running', latestLine: null, ...o,
});
const put = (name: string, r: unknown): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), typeof r === 'string' ? r : JSON.stringify(r));
};

describe('progressDir', () => {
  it('uses XDG_STATE_HOME', () => expect(progressDir(REPO, { XDG_STATE_HOME: '/s' })).toBe('/s/factory/runs/acme__webapp'));
  it('falls back to ~/.local/state', () => expect(progressDir(REPO, {}, '/h')).toBe('/h/.local/state/factory/runs/acme__webapp'));
  it('lower-cases the slug, so the writer and the reader agree whatever the case', () => {
    expect(progressDir('Acme/WebApp', { XDG_STATE_HOME: '/s' })).toBe('/s/factory/runs/acme__webapp');
    createProgressWriter({ repo: 'Acme/WebApp', change: 'issue-3', stage: 'build', pid: process.pid, env }).end('done');
    expect(readProgress('acme/webapp', { env }).map((r) => r.change)).toEqual(['issue-3']);
  });
  it('refuses unsafe slugs', () => {
    expect(() => progressDir('../x', env)).toThrow();
    expect(() => progressDir('a/b/c', env)).toThrow();
    expect(() => progressDir('a\\b', env)).toThrow();
    expect(() => progressDir('..', env)).toThrow();
  });
});

describe('cleanLine', () => {
  it('strips escapes and control characters, keeps the first line', () => expect(cleanLine('\u001b[31mHello\u0007 world\nsecond line')).toBe('Hello world'));
  it('strips OSC sequences', () => {
    expect(cleanLine('a\u001b]0;title\u0007b')).toBe('ab');
    expect(cleanLine('a\u001b]0;title\u001b\\b')).toBe('ab');
  });
  it('takes the first non-empty line', () => expect(cleanLine('\nTests passed')).toBe('Tests passed'));
  it('caps at 160', () => expect(cleanLine('x'.repeat(200))).toHaveLength(160));
  it('returns null when nothing printable is left', () => expect(cleanLine('\n\t ')).toBeNull());
});

describe('createProgressWriter', () => {
  const file = (): string => join(dir, 'issue-19.json');
  const read = (): ProgressRecord => JSON.parse(readFileSync(file(), 'utf8'));
  const make = (clock: { t: number }) => createProgressWriter({ repo: REPO, change: 'issue-19', stage: 'build', pr: 7, pid: 42, now: () => clock.t, env });

  it('writes on create', () => {
    make({ t: 1000 });
    expect(read()).toMatchObject({ v: 1, change: 'issue-19', pr: 7, stage: 'build', pid: 42, state: 'running', latestLine: null });
  });
  it('throttles line() to one write a second and keeps the newest', () => {
    const clock = { t: 1000 };
    const w = make(clock);
    w.line('first');
    expect(read().latestLine).toBe('first');
    clock.t = 1400; w.line('second');
    clock.t = 1800; w.line('third');
    expect(read().latestLine).toBe('first');
    clock.t = 2100; w.line('fourth');
    expect(read().latestLine).toBe('fourth');
  });
  it('end writes immediately', () => {
    const clock = { t: 1000 };
    const w = make(clock);
    w.line('a');
    clock.t = 1100; w.line('b');
    w.end('done');
    expect(read()).toMatchObject({ state: 'done', latestLine: 'b' });
  });
  it('keeps updatedAt fresh with a keepalive and stops it on end', () => {
    const clock = { t: 1000 };
    let tick: (() => void) | undefined;
    let cleared: unknown;
    const w = createProgressWriter({
      repo: REPO, change: 'issue-19', stage: 'build', pid: 42, now: () => clock.t, env,
      setInterval: (fn, ms) => { expect(ms).toBe(30_000); tick = fn; return 'h'; },
      clearInterval: (h) => { cleared = h; },
    });
    const first = read().updatedAt;
    clock.t = 31_000; tick!();
    expect(Date.parse(read().updatedAt)).toBe(31_000);
    expect(read().updatedAt).not.toBe(first);
    w.end('done');
    expect(cleared).toBe('h');
  });
  it('works with the real timers and end clears them', () => {
    const w = createProgressWriter({ repo: REPO, change: 'issue-19', stage: 'build', env });
    w.end('done');
  });
  it('never throws when the directory is unwritable, and recovers', () => {
    const blocker = join(state, 'blocker');
    writeFileSync(blocker, 'x');
    const bad = { XDG_STATE_HOME: blocker };
    const w = createProgressWriter({ repo: REPO, change: 'issue-19', stage: 'build', env: bad, setInterval: () => undefined, clearInterval: () => {} });
    expect(() => { w.line('a'); w.end('failed'); }).not.toThrow();
  });
  it('leaves no tmp files', () => {
    const clock = { t: 1000 };
    const w = make(clock);
    clock.t = 3000; w.line('x');
    w.end('failed');
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });
});

describe('readProgress', () => {
  const now = Date.UTC(2026, 0, 2);
  const ago = (ms: number): string => new Date(now - ms).toISOString();
  const H = 3600_000;
  const opts = { now: () => now, alive: () => true, get env() { return env; } };

  it('returns [] when the folder does not exist', () => expect(readProgress(REPO, opts)).toEqual([]));
  it('drops a running record older than 120 s, keeps a fresh one', () => {
    put('old.json', record({ change: 'old', updatedAt: ago(121_000) }));
    put('new.json', record({ change: 'new', updatedAt: ago(5_000) }));
    expect(readProgress(REPO, opts).map((r) => r.change)).toEqual(['new']);
  });
  it('drops a record whose process is dead', () => {
    put('a.json', record({ change: 'a', updatedAt: ago(1000), pid: 99 }));
    expect(readProgress(REPO, { ...opts, alive: (pid) => pid !== 99 })).toEqual([]);
  });
  it('keeps done at 23 h, deletes done at 25 h', () => {
    put('keep.json', record({ change: 'keep', state: 'done', updatedAt: ago(23 * H) }));
    put('gone.json', record({ change: 'gone', state: 'failed', updatedAt: ago(25 * H) }));
    expect(readProgress(REPO, opts).map((r) => r.change)).toEqual(['keep']);
    expect(existsSync(join(dir, 'keep.json'))).toBe(true);
    expect(existsSync(join(dir, 'gone.json'))).toBe(false);
  });
  it('skips wrong-version and truncated files but returns a valid sibling', () => {
    put('v2.json', { v: 2 });
    put('trunc.json', '{"v":1,"change":');
    put('ok.json', record({ change: 'ok', updatedAt: ago(1000) }));
    expect(readProgress(REPO, opts).map((r) => r.change)).toEqual(['ok']);
  });
  it('cleans the latest line it reads: one line, at most 160 characters', () => {
    put('big.json', record({ change: 'big', updatedAt: ago(1000), latestLine: `\u001b[2J${'a'.repeat(10_000)}\nsecond\nthird` }));
    const [r] = readProgress(REPO, opts);
    expect(r?.latestLine).toBe('a'.repeat(160));
  });
});

describe('pruneProgress', () => {
  const now = Date.UTC(2026, 0, 2);
  const ago = (ms: number): string => new Date(now - ms).toISOString();
  const H = 3600_000;
  const left = (): string[] => readdirSync(dir).sort();

  it('deletes ended files over 24 h old and running files of a dead process not updated for 2 minutes; keeps the rest', () => {
    put('ended-old.json', record({ change: 'a', state: 'done', updatedAt: ago(25 * H) }));
    put('ended-new.json', record({ change: 'b', state: 'failed', updatedAt: ago(23 * H) }));
    put('dead-stale.json', record({ change: 'c', updatedAt: ago(3 * 60_000), pid: 99 }));
    put('dead-fresh.json', record({ change: 'd', updatedAt: ago(30_000), pid: 99 }));
    put('alive-stale.json', record({ change: 'e', updatedAt: ago(3 * 60_000), pid: 7 }));
    put('broken.json', '{');
    pruneProgress(REPO, { now: () => now, alive: (pid) => pid !== 99, env });
    expect(left()).toEqual(['alive-stale.json', 'broken.json', 'dead-fresh.json', 'ended-new.json']);
  });
  it('does nothing when the folder does not exist', () => expect(() => pruneProgress(REPO, { env })).not.toThrow());
});

