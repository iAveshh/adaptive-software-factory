/** The places that kill a process group, run as if on win32: taskkill is faked and kills the real (Linux) group. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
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
    expect(r.exitCode).not.toBe(0);
    expect(taskkill).toHaveBeenCalledTimes(1);
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('stopApp: passes the folder, port and start time to the Windows stop', () => {
    taskkill.mockReturnValue(true);
    const snapshot = vi.spyOn(winTools, 'snapshot').mockReturnValue([{ pid: 777, ppid: 1, name: 'node.exe', created: 50, commandLine: 'node /t/factory-run-x-1/a.js' }]);
    vi.spyOn(winTools, 'listeners').mockReturnValue([]);
    vi.spyOn(winTools, 'pause').mockImplementation(() => {});
    const w = stopApp(100, 5000, { cwd: '/t/factory-run-x-1', ready: 'http://localhost:9/', startedAt: 10 });
    expect(w).toContain('node.exe 777');
    expect(taskkill.mock.calls[0]).toEqual([100]);
    expect(taskkill).toHaveBeenCalledWith(777);
    expect(snapshot).toHaveBeenCalled();
  });

  it('startApp: a start that fails stops the app with its folder and port, and prints what is left', async () => {
    taskkill.mockReturnValue(true);
    const cwd = join(dir, 'factory-run-x-1');
    const listeners = vi.spyOn(winTools, 'listeners').mockReturnValue([]);
    vi.spyOn(winTools, 'pause').mockImplementation(() => {});
    vi.spyOn(winTools, 'snapshot').mockImplementation(() => [{ pid: 777, ppid: 1, name: 'node.exe', created: Date.now() + 1000, commandLine: `node ${cwd}/a.js` }]);
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchImpl: FetchFn = async () => { throw new Error('refused'); };
    const spawnImpl: AppSpawn = () => ({ pid: 100, on: () => {}, unref: () => {} });
    const r = await startApp({ cmd: 'x', ready: 'http://localhost:9/', timeoutMs: 100, cwd, env: process.env, fetchImpl, spawnImpl, pollMs: 20 });
    expect(r.ok).toBe(false);
    expect(taskkill.mock.calls[0]).toEqual([100]);
    expect(listeners).toHaveBeenCalledWith(9);
    expect(err.mock.calls.map((c) => String(c[0])).join('')).toContain('node.exe 777');
  });
});
