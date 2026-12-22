/**
 * The Windows stop logic, with fake process lists, on whatever platform runs the tests. Nothing here was run against a
 * real taskkill, PowerShell or netstat.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { killTree, makeWinTools, parseNetstat, parseSnapshot, stopWindowsApp, winTools, type WinProcess, type WinTools } from '../src/stack/win-processes.js';

const RUN = 'C:\\Users\\Ann Lee\\AppData\\Local\\Temp\\factory-run-issue-1-abc';
const READY = 'http://localhost:8787/health';
const START = 1_000_000;

const proc = (pid: number, ppid: number, commandLine: string, created = START + 10, name = 'node.exe', executablePath = ''): WinProcess => ({ pid, ppid, name, created, commandLine, executablePath });

/** A fake machine: taskkill removes the process, with its descendants when `tree`; `stubborn` pids survive. */
function fake(initial: WinProcess[], o: { listeners?: number[]; stubborn?: number[]; self?: number; ppid?: number } = {}) {
  let procs = [...initial];
  const killed: number[] = [];
  const trees: number[] = [];
  const ports: number[] = [];
  let snapshots = 0;
  const tools: WinTools = {
    selfPid: o.self ?? 500,
    parentPid: o.ppid ?? 400,
    pause: () => {},
    snapshot: () => {
      snapshots++;
      return [...procs];
    },
    listeners: (port) => {
      ports.push(port);
      return (o.listeners ?? []).filter((p) => procs.some((x) => x.pid === p));
    },
    taskkill: (pid, tree = true) => {
      killed.push(pid);
      if (tree) trees.push(pid);
      if (o.stubborn?.includes(pid)) return false;
      const gone = new Set([pid]);
      if (tree) for (let i = 0; i < procs.length; i++) for (const p of procs) if (gone.has(p.ppid)) gone.add(p.pid);
      procs = procs.filter((p) => !gone.has(p.pid));
      return true;
    },
  };
  return { tools, killed, trees, ports, snapshots: () => snapshots };
}

const ctx = { cwd: RUN, ready: READY, startedAt: START };

describe('stopWindowsApp', () => {
  it('kills the started tree, then the orphaned tree that names the run folder, until nothing is found', () => {
    // As measured: the parent of the real app (999) is already gone, so no chain leads from the started pid to it.
    const f = fake([
      proc(100, 500, 'sh -c "npm run dev"', START, 'sh.exe'),
      proc(200, 999, 'bash npm run dev', START + 5, 'bash.exe'),
      proc(201, 200, 'node C:\\npm\\npm-cli.js run dev'),
      proc(202, 201, 'cmd /c wrangler dev --port 8787', START + 20, 'cmd.exe'),
      proc(203, 202, `node "${RUN}\\node_modules\\.pnpm\\wrangler\\bin\\wrangler.js" dev --port 8787`),
      proc(204, 203, 'workerd serve', START + 30, 'workerd.exe'),
    ], { listeners: [204] });
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 203, 204]);
    expect(f.trees).toEqual([]); // one pid at a time
    expect(f.ports).toContain(8787);
  });

  it.each([
    ['backslashes', `node ${RUN}\\a.js`],
    ['forward slashes', `node ${RUN.replace(/\\/g, '/')}/a.js`],
    ['the msys form', 'node "/c/Users/Ann Lee/AppData/Local/Temp/factory-run-issue-1-abc/a.js"'],
    ['another case', `node ${RUN.toUpperCase()}`],
    ['the folder alone, quoted', `code "${RUN}"`],
    ['doubled backslashes', `node -e x ${RUN.replace(/\\/g, '\\\\')}\\\\a.js`],
    ['a /tmp path', 'bash /tmp/factory-run-issue-1-abc/run.sh'],
    ['a /c path to another prefix', 'node /c/Temp/factory-run-issue-1-abc/a.js'],
    ['an 8.3 prefix', 'node C:\\Users\\ANNLEE~1\\AppData\\Local\\Temp\\factory-run-issue-1-abc\\a.js'],
    ['a file URL', 'node --import file:///C:/Users/Ann%20Lee/AppData/Local/Temp/factory-run-issue-1-abc/x.mjs'],
    ['a URL with a query', 'node x file:///C:/T/factory-run-issue-1-abc?v=1'],
  ])('matches the run folder written with %s', (_what, line) => {
    const f = fake([proc(200, 999, line)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toContain(200);
  });

  it('matches the folder by the executable path too', () => {
    const f = fake([proc(100, 500, 'sh', START, 'sh.exe'), proc(200, 999, 'workerd serve', START + 10, 'workerd.exe', `${RUN}\\node_modules\\workerd.exe`)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 200]);
  });

  it('walks the descendants of a match from the list, never a child older than its parent', () => {
    const f = fake([
      proc(100, 500, 'sh', START, 'sh.exe'),
      proc(200, 999, `node ${RUN}\\a.js`, START + 10),
      proc(201, 200, 'esbuild', START + 20),
      proc(202, 201, 'workerd', START + 20),
      proc(203, 200, 'older: a reused pid', START + 9),
      proc(204, 200, 'unknown age', 0),
    ]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 200, 201, 202]);
    expect(f.trees).toEqual([]);
  });

  it('does not kill the started pid when that process has exited (the pid may be reused)', () => {
    const f = fake([proc(100, 999, 'somebody else', START - 5)]);
    expect(stopWindowsApp(100, { ...ctx, exited: () => true }, f.tools)).toBeNull();
    expect(f.killed).toEqual([]);
  });

  const OTHER = 'C:\\Temp\\factory-run-issue-2-zzz';
  it.each([
    ['its command line', [proc(201, 999, `node ${OTHER}\\a.js`)]],
    ['its executable path', [proc(201, 999, 'workerd', START + 10, 'node.exe', `${OTHER}\\workerd.exe`)]],
    ['an ancestor', [proc(150, 999, `bash ${OTHER}/dev.sh`, START + 2, 'bash.exe'), proc(160, 150, 'npm', START + 3), proc(201, 160, 'workerd', START + 4)]],
  ])('leaves a listener that names another run folder in %s, and warns', (_what, procs) => {
    const f = fake(procs, { listeners: [201] });
    const w = stopWindowsApp(100, ctx, f.tools)!;
    expect(f.killed).toEqual([]);
    expect(w).toContain('8787');
    expect(w).toContain('node.exe 201');
    expect(w).not.toContain('factory-run-issue-2');
  });

  it('warns when the port cannot be checked, after the folder rule has run', () => {
    const f = fake([proc(200, 999, RUN)]);
    f.tools.listeners = () => {
      throw new Error('no netstat');
    };
    expect(stopWindowsApp(100, ctx, f.tools)).toMatch(/could not check port 8787/);
    expect(f.killed).toEqual([200]);
  });

  it('matches the whole folder name only', () => {
    const f = fake([proc(200, 999, `node ${RUN}2\\a.js`), proc(201, 999, `node ${RUN}-old\\a.js`), proc(202, 999, `node ${RUN}.bak`)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([]);
  });

  it('leaves a process created before the app start, by folder or by port', () => {
    const f = fake([proc(200, 999, `tail ${RUN}\\app.log`, START - 1), proc(201, 999, 'other server', START - 1)], { listeners: [201] });
    expect(stopWindowsApp(100, ctx, f.tools)).toContain('node.exe 201'); // a listener left is never success
    expect(f.killed).toEqual([]);
  });

  it('never kills itself or an ancestor, and never climbs to a parent', () => {
    const f = fake([
      proc(300, 1, `explorer ${RUN}`, START + 1),
      proc(400, 300, `bash ${RUN}`, START + 2),
      proc(500, 400, `node factory.mjs ${RUN}`, START + 3),
      proc(600, 1, 'terminal', START - 5),
      proc(601, 600, `node ${RUN}\\a.js`),
    ], { listeners: [500] });
    expect(stopWindowsApp(100, ctx, f.tools)).toContain('node.exe 500'); // left, so reported
    expect(f.killed).toEqual([601]);
  });

  it('does not take a later process that reuses a dead ancestor pid for an ancestor', () => {
    const f = fake([proc(500, 400, 'node factory', START - 100), proc(400, 300, 'bash', START - 200), proc(300, 1, `node ${RUN}\\a.js`, START + 5)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toContain(300);
  });

  it('never kills pid 0 or 4, a non-integer pid, itself or its parent', () => {
    const f = fake([proc(0, 0, RUN), proc(4, 0, RUN), proc(12.5, 1, RUN), proc(Number.NaN, 1, RUN)], { listeners: [4, 0] });
    for (const started of [4, 500, 400]) expect(stopWindowsApp(started, ctx, f.tools)).toContain('8787');
    expect(f.killed).toEqual([]);
  });

  it('without a start time only the started tree is stopped, pid by pid', () => {
    const f = fake([proc(100, 500, 'sh', 5), proc(101, 100, 'node', 6), proc(200, 999, RUN)]);
    expect(stopWindowsApp(100, {}, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 101]);
    expect(f.trees).toEqual([]);
  });

  it('finds the started tree by creation time, so a child of a dead process with a reused pid is left', () => {
    // 700 belongs to somebody else: its parent is gone and Windows gave that pid to the started app's child (101).
    const f = fake([proc(100, 500, 'sh', START), proc(101, 100, 'node', START + 20), proc(700, 101, 'editor', START + 5)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 101]);
    expect(f.trees).toEqual([]);
  });

  it('tries a child that survived again, though its parent is gone', () => {
    const f = fake([proc(100, 500, 'sh', START), proc(101, 100, 'node'), proc(102, 101, 'workerd', START + 20)], { stubborn: [102] });
    expect(stopWindowsApp(100, ctx, f.tools)).toContain('node.exe 102');
    expect(f.killed.filter((p) => p === 102).length).toBeGreaterThan(1);
  });

  it('stops a child started between the list and the kill of its parent', () => {
    const f = fake([proc(100, 500, 'sh', START)]);
    const first = f.tools.snapshot;
    let n = 0;
    f.tools.snapshot = () => (n++ === 1 ? [proc(101, 100, 'late', START + 20)] : first());
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 101]);
  });

  it('tries a child of an orphaned root that survived again', () => {
    const f = fake([proc(200, 999, `node ${RUN}\\a.js`), proc(201, 200, 'workerd', START + 20)], { stubborn: [201] });
    expect(stopWindowsApp(100, ctx, f.tools)).toContain('node.exe 201');
    expect(f.killed.filter((p) => p === 201).length).toBeGreaterThan(1);
  });

  it('stops a child of an orphaned root started between the list and the kill', () => {
    const f = fake([proc(200, 999, `node ${RUN}\\a.js`)]);
    const first = f.tools.snapshot;
    let n = 0;
    f.tools.snapshot = () => (n++ === 1 ? [proc(201, 200, 'late', START + 20)] : first());
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([200, 201]);
  });

  /** The second list is `later`; all other lists are the fake machine's. */
  const secondList = (f: ReturnType<typeof fake>, later: () => WinProcess[]): void => {
    const first = f.tools.snapshot;
    let n = 0;
    f.tools.snapshot = () => (n++ === 1 ? later() : first());
  };

  it('leaves a process whose dead parent pid was last used by ours before this child was made', () => {
    const f = fake([proc(100, 500, 'sh', START)]);
    // Made long after the kill of 100 returned: its parent was a later process with that pid.
    secondList(f, () => [proc(101, 100, 'editor', Date.now() + 60_000)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100]);
  });

  it('takes the limit from when a parent that survived its kill was first seen gone', () => {
    const f = fake([proc(100, 500, 'sh', START)], { stubborn: [100] });
    let late = 0;
    secondList(f, () => {
      late = Date.now();
      while (Date.now() === late);
      // Made after the first kill, but while the parent was still alive.
      return [proc(101, 100, 'late', late)];
    });
    stopWindowsApp(100, ctx, f.tools);
    expect(f.killed).toContain(101);
  });

  it('finds a child of ours when another process already has the dead parent pid, and leaves that one and its children', () => {
    const f = fake([proc(100, 500, 'sh', START)]);
    secondList(f, () => [proc(100, 999, 'somebody', START + 100), proc(101, 100, 'late', START + 20), proc(102, 100, 'theirs', START + 200)]);
    expect(stopWindowsApp(100, ctx, f.tools)).toBeNull();
    expect(f.killed).toEqual([100, 101]);
  });

  it.each([
    ['with nothing to search', {}],
    ['with a folder and port', ctx],
  ])('never returns null while the started process is alive, %s', (_what, c) => {
    const f = fake([proc(100, 500, 'sh', START, 'sh.exe')], { stubborn: [100] });
    expect(stopWindowsApp(100, c, f.tools)).toContain('sh.exe 100');
  });

  it('warns when the started pid is an ancestor, and never kills it', () => {
    const f = fake([proc(400, 300, 'bash', START, 'bash.exe'), proc(500, 400, 'node')]);
    expect(stopWindowsApp(400, {}, f.tools)).toContain('bash.exe 400');
    expect(f.killed).toEqual([]);
  });

  it.each([
    ['nothing to search', {}],
    ['a folder and port', ctx],
  ])('falls back to taskkill /T on the started pid when the list cannot be read, with %s', (_what, c) => {
    for (const ok of [true, false]) {
      const f = fake([proc(100, 500, 'sh')], { stubborn: ok ? [] : [100] });
      f.tools.snapshot = () => {
        throw new Error('no PowerShell');
      };
      const w = stopWindowsApp(100, c, f.tools);
      expect(f.trees).toEqual([100]);
      if (!ok) expect(w).toMatch(/taskkill.*100|100.*taskkill/);
      else if ('cwd' in c) expect(w).toMatch(/could not list/);
      else expect(w).toBeNull();
    }
  });

  it('with the started process exited and nothing to search, reads no list', () => {
    const f = fake([proc(100, 999, 'somebody else')]);
    expect(stopWindowsApp(100, { exited: () => true }, f.tools)).toBeNull();
    expect(f.snapshots()).toBe(0);
    expect(f.killed).toEqual([]);
  });

  it('matches by command line only for a run folder, not for a checkout', () => {
    const f = fake([proc(200, 999, 'code C:\\work\\repo'), proc(201, 999, 'srv')], { listeners: [201] });
    expect(stopWindowsApp(100, { cwd: 'C:\\work\\repo', ready: READY, startedAt: START }, f.tools)).toBeNull();
    expect(f.killed).toEqual([201]);
  });

  it('uses port 80 when the ready URL names none', () => {
    const f = fake([]);
    stopWindowsApp(100, { ready: 'http://127.0.0.1/', startedAt: START }, f.tools);
    expect(f.ports).toEqual([80]);
  });

  it('gives up after a few rounds with one warning that has pids and names, never a command line', () => {
    const f = fake([proc(200, 999, `node ${RUN}\\a.js --token=SEEDED-SECRET`)], { stubborn: [200] });
    const w = stopWindowsApp(100, ctx, f.tools)!;
    expect(w).toContain('8787');
    expect(w).toContain('node.exe 200');
    expect(w).not.toContain('SEEDED-SECRET');
    expect(w).not.toContain('\n');
    expect(f.killed.filter((p) => p === 200).length).toBeGreaterThan(1);
    expect(f.killed.filter((p) => p === 200).length).toBeLessThanOrEqual(5);
  });

  it('reports a missing PowerShell and does not throw', () => {
    const f = fake([]);
    f.tools.snapshot = () => {
      throw new Error('spawn powershell ENOENT');
    };
    expect(stopWindowsApp(100, ctx, f.tools)).toMatch(/could not list the processes.*8787/);
  });

  it('never throws when taskkill does', () => {
    const f = fake([proc(200, 999, RUN)]);
    f.tools.taskkill = () => {
      throw new Error('boom');
    };
    expect(() => stopWindowsApp(100, ctx, f.tools)).not.toThrow();
  });
});

describe('parsing', () => {
  it('reads the process list, one object or many', () => {
    const row = { ProcessId: 7, ParentProcessId: 1, Name: 'a.exe', CreationDate: 123, CommandLine: null, ExecutablePath: 'C:\\a.exe' };
    const want = { pid: 7, ppid: 1, name: 'a.exe', created: 123, commandLine: '', executablePath: 'C:\\a.exe' };
    expect(parseSnapshot(`\uFEFF${JSON.stringify(row)}\r\n`)).toEqual([want]);
    expect(parseSnapshot(JSON.stringify([row, row]))).toEqual([want, want]);
    expect(() => parseSnapshot('')).toThrow();
  });

  it('takes the listeners of one port from netstat -ano, in any language', () => {
    const text = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:8787           0.0.0.0:0              LISTENING       11',
      '  TCP    [::1]:8787             [::]:0                 ABHOEREN        12',
      '  TCP    127.0.0.1:8787         0.0.0.0:0              LISTENING       11',
      '  TCP    127.0.0.1:18787        0.0.0.0:0              LISTENING       13',
      '  TCP    127.0.0.1:50000        127.0.0.1:8787         ESTABLISHED     14',
      '  TCP    192.168.1.5:8787       0.0.0.0:0              LISTENING       15',
      '  UDP    0.0.0.0:8787           *:*                                    16',
    ].join('\r\n');
    expect(parseNetstat(text, 8787)).toEqual([11, 12]);
  });

  it('gives powershell.exe an environment without PSModulePath, in any case', () => {
    const envs: (NodeJS.ProcessEnv | undefined)[] = [];
    const tools = makeWinTools((_file, _args, env) => {
      envs.push(env);
      return { status: 0, stdout: '[]' };
    }, { SystemRoot: 'D:\\Win', PSModulePath: 'x', psmodulepath: 'y', PSMODULEPATH: 'z', Path: 'p' });
    tools.snapshot();
    expect(envs).toEqual([{ SystemRoot: 'D:\\Win', Path: 'p' }]);
  });

  it('runs the system tools by full path, with fixed arguments', () => {
    const calls: [string, string[]][] = [];
    const tools = makeWinTools((file, args) => {
      calls.push([file, args]);
      return { status: 0, stdout: '[]' };
    }, { SystemRoot: 'D:\\Win' });
    tools.taskkill(42);
    tools.snapshot();
    tools.listeners(8787);
    expect(calls[0]).toEqual(['D:\\Win\\System32\\taskkill.exe', ['/PID', '42', '/T', '/F']]);
    expect(calls[1]![0]).toBe('D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(calls[1]![1].slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    expect(calls[1]![1][3]).toContain('Get-CimInstance Win32_Process');
    expect(calls[1]![1][3]).toContain('ExecutablePath=$_.ExecutablePath');
    expect(calls[1]![1][3]).not.toContain('"');
    expect(calls[2]).toEqual(['D:\\Win\\System32\\netstat.exe', ['-ano']]);
    const failing = makeWinTools(() => ({ status: null, stdout: '', error: new Error('ENOENT') }), {});
    tools.taskkill(43, false);
    expect(calls[3]).toEqual(['D:\\Win\\System32\\taskkill.exe', ['/PID', '43', '/F']]);
    expect(failing.taskkill(42)).toBe(false);
    expect(() => failing.snapshot()).toThrow();
    expect(() => failing.listeners(1)).toThrow();
  });
});

describe('killTree', () => {
  afterEach(() => vi.restoreAllMocks());
  const child = (o: Partial<{ exitCode: number | null; signalCode: NodeJS.Signals | null }> = {}) => ({ pid: 4321, exitCode: null, signalCode: null, kill: vi.fn(), ...o });

  it('signals the process group off Windows, as before', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const taskkill = vi.spyOn(winTools, 'taskkill');
    for (const p of ['linux', 'darwin'] as const) killTree(child({ exitCode: 0 }), 'SIGTERM', p);
    expect(kill.mock.calls).toEqual([[-4321, 'SIGTERM'], [-4321, 'SIGTERM']]);
    expect(taskkill).not.toHaveBeenCalled();
    kill.mockImplementation(() => {
      throw new Error('ESRCH');
    });
    expect(() => killTree(child(), 'SIGKILL', 'linux')).toThrow('ESRCH');
  });

  it('kills the tree with taskkill on Windows', () => {
    const kill = vi.spyOn(process, 'kill');
    const taskkill = vi.spyOn(winTools, 'taskkill').mockReturnValue(true);
    const c = child();
    killTree(c, 'SIGTERM', 'win32');
    expect(taskkill.mock.calls).toEqual([[4321]]);
    expect(kill).not.toHaveBeenCalled();
    expect(c.kill).not.toHaveBeenCalled();
  });

  it('on Windows, leaves an exited child alone (its pid can be reused) and falls back to child.kill', () => {
    const taskkill = vi.spyOn(winTools, 'taskkill').mockReturnValue(false);
    killTree(child({ exitCode: 0 }), 'SIGKILL', 'win32');
    killTree(child({ signalCode: 'SIGKILL' }), 'SIGKILL', 'win32');
    expect(taskkill).not.toHaveBeenCalled();
    const c = child();
    killTree(c, 'SIGKILL', 'win32');
    expect(c.kill).toHaveBeenCalledWith('SIGKILL');
  });
});
