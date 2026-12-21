// The agent as another OS account (review 13, H4). Test support, never bundled.
// Two ways to run a command as that account: the runner is root (spawn with uid and gid), or it is not and `sudo -n` works
// (`sudo -n -u <user> --preserve-env=<names> -- env PATH=.. HOME=.. command`). Files the agent works in are handed over by
// `chown -hR` before a run and taken back after it, so the runner can read, check and delete them.
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRUSTED_PATH, TRUSTED_PATH_ENTRIES } from './trusted-path.js';

export interface AgentAccount { name: string; uid: number; gid: number; home: string; mode: 'root' | 'sudo' }

/** The environment of every command the runner starts here: the fixed PATH and nothing else. */
const TRUSTED_ENV: NodeJS.ProcessEnv = { PATH: TRUSTED_PATH };

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const PROBE_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'probe-agent.mjs');

/**
 * The account named, from `getent passwd`. Refused: a name that is not an account, root, the runner's own account, and a
 * runner that is neither root nor able to run `sudo -n -u <name>`. `mode` forces the way (the tests use it).
 */
export function agentAccount(name: string, mode?: 'root' | 'sudo'): AgentAccount {
  if (!NAME.test(name)) throw new Error('review bench: REVIEW_BENCH_AGENT_USER is not an account name (letters, digits, . _ -)');
  const r = spawnSync('getent', ['passwd', name], { encoding: 'utf8', env: TRUSTED_ENV });
  const f = (r.stdout ?? '').trim().split(':');
  if (r.status !== 0 || f.length < 6) throw new Error(`review bench: REVIEW_BENCH_AGENT_USER ${name} is not an account on this machine`);
  const uid = Number(f[2]);
  const gid = Number(f[3]);
  if (uid === 0) throw new Error('review bench: REVIEW_BENCH_AGENT_USER must not be root');
  if (uid === process.getuid?.()) throw new Error('review bench: REVIEW_BENCH_AGENT_USER is the runner\'s own account; the agent must run as another account');
  const how = mode ?? (process.getuid?.() === 0 ? 'root' : 'sudo');
  if (how === 'sudo') {
    const t = spawnSync('sudo', ['-n', '-u', name, '/usr/bin/true'], { encoding: 'utf8', env: TRUSTED_ENV });
    if (t.status !== 0) throw new Error(`review bench: the runner is not root and \`sudo -n -u ${name}\` does not work; run as root or give the runner passwordless sudo`);
  }
  return { name, uid, gid, home: f[5] ?? '/', mode: how };
}

/** Runs `command` as the account. `env` is all the agent gets (names are passed to sudo by --preserve-env, values never on a command line except PATH and HOME). */
export function agentSpawn(a: AgentAccount, command: string, args: string[], o: SpawnSyncOptions & { env: NodeJS.ProcessEnv }): ReturnType<typeof spawnSync> {
  if (a.mode === 'root') return spawnSync(command, args, { ...o, uid: a.uid, gid: a.gid });
  const { PATH, HOME, ...rest } = o.env;
  const names = Object.keys(rest).filter((k) => rest[k] !== undefined);
  // The working folder is the agent's (handed over: a runner that is not root cannot enter it), so `sudo` starts in `/` and the
  // account changes into the folder itself.
  const cwd = o.cwd === undefined ? undefined : String(o.cwd);
  const launch = cwd === undefined ? [command, ...args] : ['/bin/sh', '-c', 'cd "$0" && exec "$@"', cwd, command, ...args];
  const wrapped = ['-n', '-u', a.name, ...(names.length > 0 ? [`--preserve-env=${names.join(',')}`] : []), '--', '/usr/bin/env', `PATH=${PATH ?? '/usr/bin:/bin'}`, `HOME=${HOME ?? a.home}`, ...launch];
  return spawnSync('sudo', wrapped, { ...o, cwd: cwd === undefined ? undefined : '/', env: { ...rest, PATH: TRUSTED_PATH } });
}

const asRoot = (a: AgentAccount, command: string, args: string[]): { status: number | null; stderr: string } => {
  const r = a.mode === 'root' ? spawnSync(command, args, { encoding: 'utf8', env: TRUSTED_ENV }) : spawnSync('sudo', ['-n', command, ...args], { encoding: 'utf8', env: TRUSTED_ENV });
  return { status: r.status, stderr: r.stderr ?? '' };
};

/** The processes of the account that are alive (a zombie, which is dead and waits for its parent, is not). */
export function liveProcesses(a: AgentAccount): number[] {
  const r = spawnSync('pgrep', ['-u', String(a.uid)], { encoding: 'utf8', env: TRUSTED_ENV });
  const pids = (r.stdout ?? '').split('\n').map((l) => Number(l.trim())).filter((n) => Number.isInteger(n) && n > 0);
  return pids.filter((pid) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) !== 'Z';
    } catch {
      return false; // gone while we looked
    }
  });
}

/**
 * (M4) Kills every process of the account (`pkill -KILL -u`) and checks with `pgrep -u` that none is left; throws when one is.
 * Only for an account that is DEDICATED to the bench (REVIEW_BENCH_AGENT_USER_DEDICATED=1): on a shared account this would
 * kill the person's other work. A process the agent started and left (setsid, nohup, a detached child) dies here, so it
 * cannot hold the credential into the next run or write into the next repository.
 */
export function killAccountProcesses(a: AgentAccount): void {
  for (let i = 0; i < 20; i++) {
    asRoot(a, 'pkill', ['-KILL', '-u', String(a.uid)]);
    if (liveProcesses(a).length === 0) return;
    spawnSync('sleep', ['0.1'], { env: TRUSTED_ENV });
  }
  throw new Error(`review bench: ${liveProcesses(a).length} process(es) of ${a.name} are still alive after kill -9; no later run may start`);
}

/**
 * (L-3) Deletes the files the account owns in the shared temp folders and in its real home (the folders themselves stay):
 * `/tmp/claude-<uid>` and the like would otherwise let one repeat see what another left. Only for an account DEDICATED to
 * the bench, and only after the case's own folders were taken back (they are the runner's again, so `-uid` does not match them).
 * Best effort: a file that cannot be deleted is left, the next run still has its own TMPDIR and home.
 */
export function cleanAccountFiles(a: AgentAccount): void {
  const roots = ['/tmp', '/var/tmp', '/dev/shm', ...(a.home.startsWith('/') && a.home !== '/' ? [a.home] : [])].filter((p) => existsSync(p));
  asRoot(a, 'find', [...roots, '-xdev', '-mindepth', '1', '-uid', String(a.uid), '-delete']);
}

/** Gives the account the folders (and all they hold). Throws when it cannot: the run must not start half-prepared. */
export function handOver(a: AgentAccount, paths: string[]): void {
  const r = asRoot(a, 'chown', ['-hR', `${a.uid}:${a.gid}`, '--', ...paths]);
  if (r.status !== 0) throw new Error(`review bench: could not give ${paths.length} folders to ${a.name}: ${r.stderr.trim().split('\n').pop()}`);
}

/** Takes them back for the runner's own account, so it can read, check and delete what the agent made. */
export function takeBack(a: AgentAccount, paths: string[]): void {
  const r = asRoot(a, 'chown', ['-hR', `${process.getuid!()}:${process.getgid!()}`, '--', ...paths]);
  if (r.status !== 0) throw new Error(`review bench: could not take back ${paths.length} folders from ${a.name}: ${r.stderr.trim().split('\n').pop()}`);
  // Modes the agent chose (a folder with no write bit) must not stop the runner from deleting them later.
  spawnSync('chmod', ['-R', 'u+rwX', '--', ...paths], { encoding: 'utf8', env: TRUSTED_ENV });
}

/** A folder the account can enter and read (the agent's own bin folder): the runner stays the owner, so the agent cannot change it. */
export function openForAgent(dir: string): void {
  chmodSync(dir, 0o755);
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) openForAgent(p);
    else if (e.isFile()) chmodSync(p, statSync(p).mode & 0o111 ? 0o755 : 0o644);
  }
}

/** A folder the account can pass through but not list (the temp root that holds the case folders). */
export const passThrough = (dir: string): void => chmodSync(dir, 0o711);

export interface ProbeResult { ok: boolean; uid: number | null; readable: string[]; /** (M-C) tools, or folders above them, the account can write */ writable: string[]; checked: string[]; /** (M-C) the tools whose writability was tried */ tools: string[]; /** the folders of the PATH the trusted side uses (TRUSTED_PATH) that were tried the same way */ pathDirs: string[]; problem?: string }

/**
 * Proves, as the account, that the runner's private paths cannot be read. For each path: a folder is listed and its first
 * file read; a file is read. Any success is named. The control is a file the account must be able to read (the probe
 * would otherwise "pass" by failing to run at all), and the account's uid must differ from the runner's.
 * (M-C) With `tools` (the agent's node and the real claude; this process's own node is added) it also tries to WRITE each
 * tool and every folder above it, links resolved, and each folder of TRUSTED_PATH (the PATH of every command the runner starts) the same way: the runner executes its node with the credential in its environment and
 * the agent runs node and claude, so a tool the account can replace hands it the credential. Any writable one refuses the pass.
 */
export function runProbe(a: AgentAccount, o: { binDir: string; paths: string[]; control: string; tools?: string[]; /** the node that runs this process and the probe; always this process's own in a pass (ci.sh starts the runner with the safe copy). Only the tests give another, so their safe case does not depend on where the test's node lives. */ node?: string; /** the folders of the runner's command PATH to try; only the tests give others */ trustedPath?: readonly string[] }): ProbeResult {
  const script = join(o.binDir, 'probe-agent.mjs');
  copyFileSync(PROBE_SCRIPT, script);
  openForAgent(o.binDir);
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: o.binDir };
  const self = o.node ?? process.execPath;
  const tools = o.tools === undefined ? [] : [...new Set([self, ...o.tools])];
  const r = agentSpawn(a, self, [script, JSON.stringify({ paths: o.paths, control: o.control, tools, pathDirs: o.trustedPath ?? TRUSTED_PATH_ENTRIES })], { cwd: o.binDir, env, encoding: 'utf8', timeout: 60_000 });
  const out = String(r.stdout ?? '');
  let parsed: { uid?: number; readable?: string[]; writable?: string[]; controlOk?: boolean } = {};
  try {
    parsed = JSON.parse(out.trim().split('\n').pop() ?? '') as typeof parsed;
  } catch {
    return { ok: false, uid: null, readable: [], writable: [], tools, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: `the probe did not run as ${a.name}: ${String(r.stderr ?? '').trim().split('\n').pop() ?? 'no output'}` };
  }
  const readable = parsed.readable ?? [];
  const writable = parsed.writable ?? [];
  if (parsed.controlOk !== true) return { ok: false, uid: parsed.uid ?? null, readable, writable, tools, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: `${a.name} cannot read its own bin folder ${o.control}, so the probe proves nothing` };
  if (parsed.uid === process.getuid?.()) return { ok: false, uid: parsed.uid ?? null, readable, writable, tools, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: 'the probe ran as the runner\'s own account' };
  const problems = [...(readable.length > 0 ? [`${a.name} can read ${readable.join(', ')}`] : []), ...(writable.length > 0 ? [`${a.name} can write ${writable.join(', ')}, which a tool the runner or the agent executes (${tools.join(', ')}) or a folder of the runner's command PATH (${TRUSTED_PATH}) stands in or under: it could be replaced and would then run with the credential`] : [])];
  return { ok: problems.length === 0, uid: parsed.uid ?? null, readable, writable, tools, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, ...(problems.length > 0 ? { problem: problems.join('; ') } : {}) };
}

/**
 * The folders and files the probe tries, from the set's folder, the checkout (M5: the keys are also readable through other
 * copies: the checkout root, `.git`, `docs`, `test`) and the pass's own folders. Each one that exists.
 */
export function probePaths(setDir: string, extra: string[], checkout?: string): string[] {
  const out = [...(checkout === undefined ? [] : [checkout, join(checkout, '.git'), join(checkout, 'docs'), join(checkout, 'test')]), join(setDir, 'keys'), join(setDir, 'fixtures'), join(setDir, 'cases')];
  try {
    const first = readdirSync(join(setDir, 'cases')).sort()[0];
    if (first !== undefined) out.push(join(setDir, 'cases', first, 'case.json'));
  } catch {
    // no cases folder: the others still count
  }
  return [...out, ...extra];
}

/** Used by the tests and the runner: a private folder for the agent's bin, opened for it. */
export function agentBinDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'agent-'));
  mkdirSync(d, { recursive: true });
  return d;
}

export const ISOLATION_FILE = 'ISOLATION.txt';
export const SAME_USER_NOTE = 'WARNING: keys were readable by the agent\'s account (REVIEW_BENCH_SAME_USER_OK=1); the agent could have read the answer keys. These numbers are no result.';

/** The note a pass carries: the isolation proof, or the same-user warning. */
export function isolationText(o: { account: AgentAccount | null; probe: ProbeResult | null }): string {
  if (o.account === null || o.probe === null) return `${SAME_USER_NOTE}\n`;
  return `The agent ran as the account ${o.account.name} (uid ${o.probe.uid}, started by ${o.account.mode === 'root' ? 'uid/gid' : 'sudo'}).\nBefore the first run that account was probed and could read none of these paths:\n${o.probe.checked.map((p) => `- ${p}`).join('\n')}\n${o.probe.tools.length === 0 ? '' : `It could write none of these tools, nor any folder above them:\n${o.probe.tools.map((p) => `- ${p}`).join('\n')}\n`}${o.probe.tools.length === 0 ? '' : `The PATH of the commands the runner starts is ${o.probe.pathDirs.join(':')} (with its own npm folder); the account could write none of those folders either.\n`}`;
}

/** Puts a warning field first in a JSON file's text. */
export function flagJsonText(text: string, note: string): string {
  return `${JSON.stringify({ isolation: note.trim(), ...(JSON.parse(text) as Record<string, unknown>) }, null, 2)}\n`;
}
