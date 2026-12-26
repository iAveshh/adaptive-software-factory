/** The places that kill a process group, run as if on win32: taskkill is faked and kills the real (Linux) group. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runOne } from '../src/cli/run-tests.js';
import { CommandDeployAdapter } from '../src/deploy/command.js';
import { spawnStreaming } from '../src/local/run.js';
import { runCheck, startApp, stopApp, type AppSpawn, type FetchFn } from '../src/review/e2e.js';
import { winTools, type WinTools } from '../src/stack/win-processes.js';

const platform = process.platform;
let dir: string;
let taskkill: MockInstance<WinTools['taskkill']>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'win-sites-'));
  const real = process.kill.bind(process);
  taskkill = vi.spyOn(winTools, 'taskkill').mockImplementation((pid) => {
    try {
      real(-pid, 'SIGKILL');
      return true;
    } catch {
      return false;
    }
  });
  Object.defineProperty(process, 'platform', { value: 'win32' });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('on win32', () => {
  it('runCheck: a timeout kills the tree once; a finished command is not killed', async () => {
    expect((await runCheck('true', dir, process.env)).exitCode).toBe(0);
    expect(taskkill).not.toHaveBeenCalled();
    const r = await runCheck('sleep 30', dir, process.env, 200);
    expect(r).toMatchObject({ exitCode: -1 });
    expect(taskkill).toHaveBeenCalledTimes(1);
  });

  it('runOne (run-tests): a timeout kills the tree', async () => {
    const r = await runOne('sleep 30', { PATH: process.env['PATH']! }, [], 200);
    expect(r.timedOut).toBe(true);
    expect(taskkill).toHaveBeenCalledTimes(1);
  });

  it('deploy: a timeout kills the tree', async () => {
    const r = await new CommandDeployAdapter({ adapter: 'command', command: 'sleep 30', timeoutSeconds: 0.2 } as never).deploy({ environment: 'staging', cwd: dir });
    expect(r.timedOut).toBe(true);
    expect(taskkill).toHaveBeenCalledTimes(1);
  });

  it('spawnStreaming: a timeout is one taskkill', async () => {
    const r = await spawnStreaming('sleep', ['30'], { cwd: dir, env: process.env, timeoutMs: 200, onLine: () => {} });
    expect(r.timedOut).toBe(true);
    expect(taskkill).toHaveBeenCalledTimes(1);
  });

  it('spawnStreaming: Ctrl-C kills the tree and the run ends', async () => {
    const before = process.listeners('SIGINT');
    const done = spawnStreaming('sleep', ['30'], { cwd: dir, env: process.env, timeoutMs: 20_000, onLine: () => {} });
    const ours = process.listeners('SIGINT').filter((l) => !before.includes(l));
    expect(ours).toHaveLength(1);
    ours[0]!('SIGINT');
    const r = await done;
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(130);
    expect(taskkill).toHaveBeenCalledTimes(1);
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('spawnStreaming: after Ctrl-C the exit code is 130, even when the harness ends with 0', async () => {
    taskkill.mockImplementation((pid) => process.kill(pid, 'SIGTERM'));
    const before = process.listeners('SIGINT');
    let ready = false;
    const done = spawnStreaming('sh', ['-c', 'trap "exit 0" TERM; echo ready; sleep 1 >/dev/null & wait'], { cwd: dir, env: process.env, timeoutMs: 20_000, onLine: () => { ready = true; } });
    await vi.waitFor(() => expect(ready).toBe(true));
    process.listeners('SIGINT').filter((l) => !before.includes(l))[0]!('SIGINT');
    expect((await done).exitCode).toBe(130);
  });

  it('stopApp: passes the folder, port and start time to the Windows stop', () => {
    taskkill.mockReturnValue(true);
    const snapshot = vi.spyOn(winTools, 'snapshot').mockReturnValue([{ pid: 100, ppid: 1, name: 'sh.exe', created: 40, commandLine: 'sh', executablePath: '' }, { pid: 777, ppid: 1, name: 'node.exe', created: 50, commandLine: 'node /t/zforge-run-x-1/a.js', executablePath: '' }]);
    vi.spyOn(winTools, 'listeners').mockReturnValue([]);
    vi.spyOn(winTools, 'pause').mockImplementation(() => {});
    const w = stopApp(100, 5000, { cwd: '/t/zforge-run-x-1', ready: 'http://localhost:9/', startedAt: 10 });
    expect(w).toContain('node.exe 777');
    expect(taskkill).toHaveBeenCalledWith(100, false);
    expect(taskkill).toHaveBeenCalledWith(777, false);
    expect(snapshot).toHaveBeenCalled();
  });

  it('startApp: tells the caller whether the started process has exited', async () => {
    let exit = (): void => {};
    const spawnImpl: AppSpawn = () => ({ pid: 100, on: (e: string, cb: (x: Error) => void) => { if (e === 'exit') exit = cb as () => void; }, unref: () => {} });
    let asked = 0;
    const fetchImpl: FetchFn = async () => { if (asked++ === 0) throw new Error('free'); return { status: 200 }; };
    const r = await startApp({ cmd: 'x', ready: 'http://localhost:9/', timeoutMs: 1000, cwd: dir, env: process.env, fetchImpl, spawnImpl, pollMs: 20 });
    if (!r.ok) throw new Error('not started');
    expect(r.exited!()).toBe(false);
    exit();
    expect(r.exited!()).toBe(true);
  });

  it('startApp: a failed start whose process has exited does not taskkill its pid', async () => {
    taskkill.mockReturnValue(true);
    vi.spyOn(winTools, 'listeners').mockReturnValue([]);
    vi.spyOn(winTools, 'snapshot').mockReturnValue([]);
    const fetchImpl: FetchFn = async () => { throw new Error('refused'); };
    const spawnImpl: AppSpawn = () => ({ pid: 100, on: (e: string, cb: (x: Error) => void) => { if (e === 'exit') queueMicrotask(cb as () => void); }, unref: () => {} });
    const r = await startApp({ cmd: 'x', ready: 'http://localhost:9/', timeoutMs: 1000, cwd: dir, env: process.env, fetchImpl, spawnImpl, pollMs: 20 });
    expect(r.ok).toBe(false);
    expect(taskkill).not.toHaveBeenCalled();
  });

  it('startApp: a start that fails stops the app with its folder and port, and prints what is left', async () => {
    taskkill.mockReturnValue(true);
    const cwd = join(dir, 'zforge-run-x-1');
    const listeners = vi.spyOn(winTools, 'listeners').mockReturnValue([]);
    vi.spyOn(winTools, 'pause').mockImplementation(() => {});
    vi.spyOn(winTools, 'snapshot').mockImplementation(() => [{ pid: 100, ppid: 1, name: 'sh.exe', created: Date.now() + 500, commandLine: 'sh', executablePath: '' }, { pid: 777, ppid: 1, name: 'node.exe', created: Date.now() + 1000, commandLine: `node ${cwd}/a.js`, executablePath: '' }]);
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchImpl: FetchFn = async () => { throw new Error('refused'); };
    const spawnImpl: AppSpawn = () => ({ pid: 100, on: () => {}, unref: () => {} });
    const r = await startApp({ cmd: 'x', ready: 'http://localhost:9/', timeoutMs: 100, cwd, env: process.env, fetchImpl, spawnImpl, pollMs: 20 });
    expect(r.ok).toBe(false);
    expect(taskkill).toHaveBeenCalledWith(100, false);
    expect(listeners).toHaveBeenCalledWith(9);
    expect(err.mock.calls.map((c) => String(c[0])).join('')).toContain('node.exe 777');
  });
});

/**
 * A real orphan: a `sleep` that holds the output pipe and that the (faked) taskkill does not reach, as a process whose
 * parent is gone on Windows. The result must still come, and nothing of the child may keep this process running.
 */
describe('on win32, with an orphan that holds the output', () => {
  let pidFile: string;
  beforeEach(() => {
    pidFile = join(dir, 'orphan.pid');
    const real = process.kill.bind(process);
    // The one process only.
    taskkill.mockImplementation((pid) => {
      try {
        real(pid, 'SIGKILL');
        return true;
      } catch {
        return false;
      }
    });
  });
  afterEach(() => {
    if (!existsSync(pidFile)) return;
    try {
      process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); // the sleep this test started
    } catch {
      /* gone */
    }
  });

  const running = (): string => `sleep 30 & echo $! > ${pidFile}; wait`;
  const exited = (): string => `sleep 30 & echo $! > ${pidFile}`;
  const CASES = [['still running', running], ['already exited', exited]] as const;
  const pipes = (): number => process.getActiveResourcesInfo().filter((r) => r === 'PipeWrap' || r === 'ProcessWrap').length;
  const released = async (before: number): Promise<void> => {
    await vi.waitFor(() => expect(pipes()).toBeLessThanOrEqual(before), { timeout: 2000 });
  };

  it.each(CASES)('spawnStreaming: a timeout ends with the child %s', async (_what, script) => {
    const before = pipes();
    const r = await spawnStreaming('sh', ['-c', script()], { cwd: dir, env: process.env, timeoutMs: 300, onLine: () => {} });
    expect(r.timedOut).toBe(true);
    await released(before);
  }, 10_000);

  it.each(CASES)('spawnStreaming: Ctrl-C ends with the child %s', async (_what, script) => {
    const before = pipes();
    const listeners = process.listeners('SIGINT');
    const done = spawnStreaming('sh', ['-c', script()], { cwd: dir, env: process.env, timeoutMs: 60_000, onLine: () => {} });
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true));
    await new Promise((r) => setTimeout(r, 200));
    process.listeners('SIGINT').filter((l) => !listeners.includes(l))[0]!('SIGINT');
    const r = await done;
    expect(r.timedOut).toBe(false);
    expect(r.exitCode).toBe(130);
    await released(before);
    expect(process.listeners('SIGINT')).toEqual(listeners);
  }, 10_000);

  it.each(CASES)('runCheck lets go of the pipes, child %s', async (_what, script) => {
    const before = pipes();
    expect(await runCheck(script(), dir, process.env, 300)).toMatchObject({ exitCode: -1 });
    await released(before);
  }, 10_000);

  // A child that has exited has finished, not timed out, whatever still holds its output.
  it.each(CASES)('runOne lets go of the pipes, child %s', async (what, script) => {
    const before = pipes();
    expect((await runOne(script(), { PATH: process.env['PATH']! }, [], 300)).timedOut).toBe(what === 'still running');
    await released(before);
  }, 10_000);

  it.each(CASES)('deploy lets go of the pipes, child %s', async (what, script) => {
    const before = pipes();
    const r = await new CommandDeployAdapter({ adapter: 'command', command: script(), timeoutSeconds: 0.3 } as never).deploy({ environment: 'staging', cwd: dir });
    expect(r.timedOut).toBe(what === 'still running');
    await released(before);
  }, 10_000);
});
