/**
 * Stopping processes on Windows, where there are no process groups: process.kill(-pid) always fails there, and there is
 * no pgrep or pkill.
 */
import { spawnSync } from 'node:child_process';

export interface WinProcess {
  pid: number;
  ppid: number;
  name: string;
  /** Creation time in ms since 1970; 0 when unknown. */
  created: number;
  commandLine: string;
  /** The full path of the program; '' when unknown. */
  executablePath: string;
}

export interface WinTools {
  selfPid: number;
  parentPid: number;
  /** `taskkill /PID <pid> /F`, with `/T` (the whole tree) unless `tree` is false; false when it failed. */
  taskkill(pid: number, tree?: boolean): boolean;
  /** Every process; throws when it cannot be read. */
  snapshot(): WinProcess[];
  /** The pids that listen on the local port; throws when they cannot be read. */
  listeners(port: number): number[];
  pause(ms: number): void;
}

export type WinExec = (file: string, args: string[], env?: NodeJS.ProcessEnv) => { status: number | null; stdout: string; error?: Error };

const exec: WinExec = (file, args, env) => spawnSync(file, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], ...(env === undefined ? {} : { env }) });

/** A constant: nothing from the run goes into it. No double quotes (Windows argument quoting). */
const SNAPSHOT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
  'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;Name=$_.Name;'
    + 'CreationDate=if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0};CommandLine=$_.CommandLine;ExecutablePath=$_.ExecutablePath} } | ConvertTo-Json -Compress',
].join(';');

export function parseSnapshot(json: string): WinProcess[] {
  const v: unknown = JSON.parse(json.replace(/^\uFEFF/, ''));
  return (Array.isArray(v) ? v : [v]).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      pid: Number(row['ProcessId']), ppid: Number(row['ParentProcessId']), name: String(row['Name'] ?? ''),
      created: Number(row['CreationDate'] ?? 0), commandLine: String(row['CommandLine'] ?? ''), executablePath: String(row['ExecutablePath'] ?? ''),
    };
  });
}

/** `netstat -ano`. A listener is known by its foreign address (port 0): the state word is translated by Windows. */
export function parseNetstat(text: string, port: number): number[] {
  const local = new Set(['0.0.0.0', '127.0.0.1', '[::]', '[::1]'].map((h) => `${h}:${port}`));
  const pids = new Set<number>();
  for (const line of text.split('\n')) {
    const [proto, from, to, , pid, more] = line.trim().split(/\s+/);
    if (proto === 'TCP' && more === undefined && local.has(from ?? '') && (to === '0.0.0.0:0' || to === '[::]:0')) pids.add(Number(pid));
  }
  return [...pids];
}

/** The real tools, run by full path so that nothing in the working directory can stand in for them. */
export function makeWinTools(run: WinExec = exec, env: NodeJS.ProcessEnv = process.env): WinTools {
  const system = `${env['SystemRoot'] ?? 'C:\\Windows'}\\System32`;
  const read = (file: string, args: string[], childEnv?: NodeJS.ProcessEnv): string => {
    const r = run(file, args, childEnv);
    if (r.error !== undefined || r.status !== 0) throw new Error(`${file} failed (${r.error?.message ?? `exit ${r.status}`})`);
    return r.stdout;
  };
  // A PSModulePath from PowerShell 7 (the shell zforge was started in) can stop Windows PowerShell loading Get-CimInstance.
  const psEnv = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
  return {
    selfPid: process.pid,
    parentPid: process.ppid,
    taskkill: (pid, tree = true) => run(`${system}\\taskkill.exe`, ['/PID', String(pid), ...(tree ? ['/T'] : []), '/F']).status === 0,
    snapshot: () => parseSnapshot(read(`${system}\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', SNAPSHOT_SCRIPT], psEnv())),
    listeners: (port) => parseNetstat(read(`${system}\\netstat.exe`, ['-ano']), port),
    pause: (ms) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  };
}

/** The tools in use; tests replace its members. */
export const winTools: WinTools = makeWinTools();

export interface KillableChild {
  pid?: number | undefined;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
  kill(signal: NodeJS.Signals): unknown;
}

/**
 * Kills what a `detached` child started. Off Windows: `signal` to its process group (throws as process.kill does). On
 * Windows: `taskkill /T /F` on its tree, whatever the signal. A child that has exited is left alone there: taskkill
 * cannot reach its children any more, and Windows may give its pid to another process.
 *
 * Accepted risk: `/T` follows parent pids without looking at creation times, so it can also kill a process whose own
 * parent died and left its pid to one of this tree. stopWindowsApp avoids that with a process list; here the list is not
 * read, because it takes a PowerShell start (seconds, at worst 30) inside a timeout or Ctrl-C handler.
 */
export function killTree(child: KillableChild, signal: NodeJS.Signals, platform: NodeJS.Platform = process.platform): void {
  if (!child.pid) return;
  if (platform !== 'win32') {
    process.kill(-child.pid, signal);
    return;
  }
  if ((child.exitCode ?? null) !== null || (child.signalCode ?? null) !== null) return;
  if (!winTools.taskkill(child.pid)) child.kill('SIGKILL');
}

/**
 * Lets go of a child whose result is forced on Windows: a process that taskkill did not reach can hold the child's
 * output pipes open, which would keep this command from ending. Elsewhere nothing happens.
 */
export function releaseChild(child: { stdout?: { destroy(): unknown } | null; stderr?: { destroy(): unknown } | null; unref(): void }): void {
  if (process.platform !== 'win32') return;
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

/** How long a command's output may stay open after it has exited: a process it left running can hold it for ever. */
export const OUTPUT_GRACE_MS = 5000;

export interface AppContext {
  /** The folder the app was started in. Processes are matched by folder only when it is a `zforge run` folder. */
  cwd?: string;
  /** The app's ready URL (already checked to be local). */
  ready?: string;
  /** Date.now() from just before the app was started: nothing older is ever killed by the search. */
  startedAt?: number;
  /** Whether the started process has exited: its pid is then not killed, Windows may have given it to another. */
  exited?: () => boolean;
}

const ROUNDS = 4;
const ROUND_PAUSE_MS = 500;

/** Lower case, one `/` for any run of slashes: how command lines and folders are compared. */
const normal = (s: string): string => s.replace(/[\\/]+/g, '/').toLowerCase();

/**
 * The `zforge run` folder names a process names, in its command line or its program path: whole path segments, whatever
 * is before them (a long or 8.3 path, /c/..., /tmp/..., a file URL). The name ends in a random part, so it is unique.
 */
function runFolders(p: WinProcess): string[] {
  return [p.commandLine, p.executablePath].flatMap((s) => [...normal(s).matchAll(/\/(zforge-run-[^/"'\s;,:()|&<>?#\]]+)/g)].map((m) => m[1]!));
}

/** The process or one of its ancestors names a run folder other than `own`. */
function otherRun(p: WinProcess, byPid: Map<number, WinProcess>, own: string | undefined): boolean {
  const seen = new Set<number>();
  for (let q: WinProcess | undefined = p; q !== undefined && !seen.has(q.pid);) {
    seen.add(q.pid);
    if (runFolders(q).some((f) => f !== own)) return true;
    const parent: WinProcess | undefined = byPid.get(q.ppid);
    q = parent !== undefined && parent.created <= q.created ? parent : undefined;
  }
  return false;
}

/** `roots` and their descendants in the list. A "child" older than its parent has the pid of a reused parent. */
function withDescendants(roots: WinProcess[], procs: WinProcess[]): WinProcess[] {
  const found = new Map(roots.map((p) => [p.pid, p]));
  // A Map is iterated in the order of insertion, so the processes added here are walked too.
  for (const parent of found.values()) {
    for (const p of procs) if (p.ppid === parent.pid && p.created >= parent.created && !found.has(p.pid)) found.set(p.pid, p);
  }
  return [...found.values()];
}

/** Pids and names only: command lines can hold secrets. */
const listed = (pids: number[], byPid: Map<number, WinProcess>): string =>
  pids.map((pid) => `${byPid.get(pid)?.name.replace(/[^\w .-]/g, '') ?? 'pid'} ${pid}`).join(', ');

/** This process and its ancestors. A "parent" younger than its child is a reused pid, not an ancestor. */
function ownChain(procs: WinProcess[], tools: WinTools): Set<number> {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const own = new Set([tools.selfPid, tools.parentPid]);
  const seen = new Set<number>();
  let p = byPid.get(tools.selfPid);
  while (p !== undefined && !seen.has(p.pid)) {
    seen.add(p.pid);
    own.add(p.pid);
    const parent = byPid.get(p.ppid);
    if (parent !== undefined && parent.created > p.created && p.created > 0) break;
    p = parent;
  }
  return own;
}

/**
 * Stops the app `zforge` started: the started process and its descendants (unless it has exited), and, because Git Bash
 * can leave the real app in a tree whose parent is already gone, every process made since the start that names the run
 * folder or listens on the ready port, and their descendants. The trees are found in the process list by creation time
 * and killed one pid at a time; `taskkill /T` is used on the started pid only when the list cannot be read. A process
 * that only holds the port and belongs to another run folder is left. Parents are never killed. Returns null only when
 * nothing that was looked for is left, else one line (pids and names only) about what may still be running. Never throws.
 */
export function stopWindowsApp(startedPid: number, ctx: AppContext, tools: WinTools = winTools): string | null {
  const killable = (pid: number): boolean => Number.isSafeInteger(pid) && pid > 4 && pid !== tools.selfPid && pid !== tools.parentPid;
  let port: number | undefined;
  try {
    if (ctx.ready !== undefined) port = Number(new URL(ctx.ready).port || 80);
  } catch {
    /* no port to look at */
  }
  const where = port === undefined ? 'the app' : `the app on port ${port}`;
  try {
    // exited() cannot change while this function runs, so whether the process is still there is read from the list.
    const started = ctx.exited?.() === true ? undefined : startedPid;
    const { cwd, startedAt } = ctx;
    const last = cwd === undefined ? '' : normal(cwd).replace(/\/$/, '').split('/').pop()!;
    const folder = last.startsWith('zforge-run-') ? last : undefined;
    const search = startedAt !== undefined && (folder !== undefined || port !== undefined);
    if (started === undefined && !search) return null;
    /** Every process found so far, by pid and creation time; `end` is when it was gone, at the latest. */
    const seen = new Map<string, { pid: number; created: number; end: number }>();
    const key = (p: WinProcess): string => `${p.pid}:${p.created}`;
    for (let round = 0; ; round++) {
      let procs: WinProcess[];
      try {
        procs = tools.snapshot();
      } catch {
        if (round === 0 && started !== undefined && !(killable(started) && tools.taskkill(started))) {
          return `warning: could not list the processes (PowerShell) and taskkill did not stop pid ${started}, so ${where} may still be running; check it and stop it yourself.`;
        }
        return search || round > 0 ? `warning: could not list the processes (PowerShell), so ${where} may still be running; check it and stop it yourself.` : null;
      }
      let listening: number[] = [];
      let portUnknown = false;
      try {
        if (search && port !== undefined) listening = tools.listeners(port);
      } catch {
        portUnknown = true; // the folder rule still applies
      }
      const byPid = new Map(procs.map((p) => [p.pid, p]));
      const own = ownChain(procs, tools);
      const now = Date.now();
      for (const s of seen.values()) s.end = byPid.get(s.pid)?.created === s.created ? Infinity : Math.min(s.end, now);
      const mayBe = (p: WinProcess): boolean => killable(p.pid) && !own.has(p.pid);
      const may = (p: WinProcess): boolean => mayBe(p) && (startedAt === undefined || p.created >= startedAt);
      const candidates = procs.filter(may);
      // In the first round the started pid is still ours (its handle is open); later the creation time must match too.
      // A child made before its parent was gone is found by the dead parent's pid. A process that has that pid now is
      // another one (another creation time), and its own children are younger than it.
      const orphaned = (p: WinProcess): boolean => {
        const holder = byPid.get(p.ppid);
        return [...seen.values()].some((s) => s.pid === p.ppid && p.created >= s.created && p.created <= s.end
          && holder?.created !== s.created && p.created < (holder?.created ?? Infinity));
      };
      const ours = withDescendants(procs.filter((p) => mayBe(p) && ((round === 0 && p.pid === started) || seen.has(key(p)) || orphaned(p))), candidates);
      const matches = !search ? [] : candidates.filter((p) => (folder !== undefined && runFolders(p).includes(folder))
        || (listening.includes(p.pid) && !otherRun(p, byPid, folder)));
      const found = withDescendants([...ours, ...matches], candidates);
      if (found.length === 0) {
        // The port was free before the app was started: whatever still holds it was not stopped.
        if (listening.length > 0) return `warning: something still listens on port ${port} (${listed(listening, byPid)}) and was not stopped; check it and stop it yourself.`;
        if (started !== undefined && byPid.has(started)) return `warning: ${where} may still be running (${listed([started], byPid)} was not stopped); stop it yourself.`;
        return portUnknown ? `warning: could not check port ${port} (netstat), so ${where} may still be running; check it and stop it yourself.` : null;
      }
      for (const p of found) if (!seen.has(key(p))) seen.set(key(p), { pid: p.pid, created: p.created, end: Infinity });
      if (round === ROUNDS) return `warning: ${where} may still be running (${listed(found.map((p) => p.pid), byPid)}); stop it yourself.`;
      for (const p of found) if (tools.taskkill(p.pid, false)) seen.get(key(p))!.end = Date.now();
      tools.pause(ROUND_PAUSE_MS);
    }
  } catch {
    return `warning: ${where} may still be running (stopping it failed); check it and stop it yourself.`;
  }
}
