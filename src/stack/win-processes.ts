/**
 * Stopping processes on Windows, where there are no process groups: process.kill(-pid) always fails there, and there is
 * no pgrep or pkill.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

export interface WinProcess {
  pid: number;
  ppid: number;
  name: string;
  /** Creation time in ms since 1970; 0 when unknown. */
  created: number;
  commandLine: string;
}

export interface WinTools {
  selfPid: number;
  parentPid: number;
  /** `taskkill /PID <pid> /T /F`; false when it failed. */
  taskkill(pid: number): boolean;
  /** Every process; throws when it cannot be read. */
  snapshot(): WinProcess[];
  /** The pids that listen on the local port; throws when they cannot be read. */
  listeners(port: number): number[];
  pause(ms: number): void;
}

export type WinExec = (file: string, args: string[]) => { status: number | null; stdout: string; error?: Error };

const exec: WinExec = (file, args) => spawnSync(file, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });

/** A constant: nothing from the run goes into it. No double quotes (Windows argument quoting). */
const SNAPSHOT_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
  'Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ProcessId=$_.ProcessId;ParentProcessId=$_.ParentProcessId;Name=$_.Name;'
    + 'CreationDate=if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0};CommandLine=$_.CommandLine} } | ConvertTo-Json -Compress',
].join(';');

export function parseSnapshot(json: string): WinProcess[] {
  const v: unknown = JSON.parse(json.replace(/^\uFEFF/, ''));
  return (Array.isArray(v) ? v : [v]).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      pid: Number(row['ProcessId']), ppid: Number(row['ParentProcessId']), name: String(row['Name'] ?? ''),
      created: Number(row['CreationDate'] ?? 0), commandLine: String(row['CommandLine'] ?? ''),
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
  const read = (file: string, args: string[]): string => {
    const r = run(file, args);
    if (r.error !== undefined || r.status !== 0) throw new Error(`${file} failed (${r.error?.message ?? `exit ${r.status}`})`);
    return r.stdout;
  };
  return {
    selfPid: process.pid,
    parentPid: process.ppid,
    taskkill: (pid) => run(`${system}\\taskkill.exe`, ['/PID', String(pid), '/T', '/F']).status === 0,
    snapshot: () => parseSnapshot(read(`${system}\\WindowsPowerShell\\v1.0\\powershell.exe`, ['-NoProfile', '-NonInteractive', '-Command', SNAPSHOT_SCRIPT])),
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

export interface AppContext {
  /** The folder the app was started in. Command lines are matched only when it is a `factory run` folder. */
  cwd?: string;
  /** The app's ready URL (already checked to be local). */
  ready?: string;
  /** Date.now() from just before the app was started: nothing older is ever killed by the search. */
  startedAt?: number;
}

const ROUNDS = 4;
const ROUND_PAUSE_MS = 500;

/** Lower case, one `/` for any run of slashes: how command lines and folders are compared. */
const normal = (s: string): string => s.replace(/[\\/]+/g, '/').toLowerCase();

/** The ways a run folder can stand in a command line: as given, with its long names, and as Git Bash writes it. */
function folderForms(folder: string): string[] {
  const paths = [folder];
  try {
    paths.push(realpathSync.native(folder)); // the long form of an 8.3 TEMP path
  } catch {
    /* gone */
  }
  const forms = paths.map((p) => normal(p).replace(/\/$/, ''));
  return [...new Set([...forms, ...forms.map((f) => f.replace(/^([a-z]):\//, '/$1/'))])];
}

/** `form` is in `line` as a whole folder name: `x-1` is not found in `x-12`. */
function names(line: string, form: string): boolean {
  for (let i = line.indexOf(form); i !== -1; i = line.indexOf(form, i + 1)) {
    const next = line[i + form.length];
    if (next === undefined || /[/"'\s;,:)|&<>]/.test(next)) return true;
  }
  return false;
}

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
 * Stops the app `factory` started: the tree of the started pid, then, because Git Bash can leave the real app in a tree
 * whose parent is already gone, every process made since the start that names the run folder in its command line or
 * listens on the ready port. Parents are never followed. Returns null, or one line (pids and names only, command lines
 * can hold secrets) about what may still be running. Never throws.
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
    if (killable(startedPid)) tools.taskkill(startedPid);
    const { cwd, startedAt } = ctx;
    if (startedAt === undefined) return null;
    const forms = cwd !== undefined && /(^|[\\/])factory-run-[^\\/]+[\\/]*$/.test(cwd) ? folderForms(cwd) : [];
    if (forms.length === 0 && port === undefined) return null;
    for (let round = 0; ; round++) {
      let procs: WinProcess[];
      try {
        procs = tools.snapshot();
      } catch {
        return `warning: could not list the processes (PowerShell), so ${where} may still be running; check it and stop it yourself.`;
      }
      let listening = new Set<number>();
      try {
        if (port !== undefined) listening = new Set(tools.listeners(port));
      } catch {
        /* the folder rule still applies */
      }
      const own = ownChain(procs, tools);
      const found = procs.filter((p) => killable(p.pid) && !own.has(p.pid) && p.created >= startedAt
        && (listening.has(p.pid) || forms.some((f) => names(normal(p.commandLine), f))));
      if (found.length === 0) return null;
      if (round === ROUNDS) {
        const left = found.map((p) => `${p.name.replace(/[^\w .-]/g, '')} ${p.pid}`).join(', ');
        return `warning: ${where} may still be running (${left}); stop it yourself.`;
      }
      for (const p of found) tools.taskkill(p.pid);
      tools.pause(ROUND_PAUSE_MS);
    }
  } catch {
    return `warning: ${where} may still be running (stopping it failed); check it and stop it yourself.`;
  }
}
