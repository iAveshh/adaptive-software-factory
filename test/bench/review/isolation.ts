// The agent as another OS account (review 13, H4). Test support, never bundled.
// Two ways to run a command as that account: the runner is root (spawn with uid and gid), or it is not and `sudo -n` works
// (`sudo -n -u <user> --preserve-env=<names> -- env PATH=.. HOME=.. command`). Files the agent works in are handed over by
// `chown -hR` before a run and taken back after it, so the runner can read, check and delete them.
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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

/** (M3) As `asRoot`, with `input` on the command's stdin. */
const asRootIn = (a: AgentAccount, command: string, args: string[], input: string): { status: number | null; stderr: string } => {
  const o = { encoding: 'utf8', env: TRUSTED_ENV, input, maxBuffer: 64 * 1024 * 1024 } as const;
  const r = a.mode === 'root' ? spawnSync(command, args, o) : spawnSync('sudo', ['-n', command, ...args], o);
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

/** Runs a command as root (or through `sudo -n`) and returns its stdout too. */
const asRootOut = (a: AgentAccount, command: string, args: string[]): { status: number | null; stdout: string; stderr: string; error?: Error } => {
  const r = a.mode === 'root' ? spawnSync(command, args, { encoding: 'utf8', env: TRUSTED_ENV, maxBuffer: 256 * 1024 * 1024 }) : spawnSync('sudo', ['-n', command, ...args], { encoding: 'utf8', env: TRUSTED_ENV, maxBuffer: 256 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error === undefined ? {} : { error: r.error }) };
};

/** (M3) `find` as root, its NUL-separated output. Fails closed: a spawn error, a signal or a status other than 0 (done) or 1 (done, some entry vanished or could not be read) throws, so "nothing found" never means "could not look". */
function findList(a: AgentAccount, args: string[]): string[] {
  const r = asRootOut(a, 'find', args);
  if (r.error !== undefined || (r.status !== 0 && r.status !== 1)) throw new Error(`review bench: the search for ${a.name}'s files failed (${r.error?.message ?? `status ${String(r.status)}`}): ${r.stderr.trim().split('\n').pop() ?? ''}`);
  return [...new Set(r.stdout.split('\0').filter((p) => p !== ''))].sort();
}

/** Folders that are never searched: kernel views, and the container stores of a runner. */
const NEVER_SEARCHED = ['/proc', '/sys', '/var/lib/docker', '/var/lib/containerd'];
const FALLBACK_ROOTS = ['/', '/tmp', '/var/tmp', '/dev/shm', '/run'];
const under = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir}/`);

/**
 * (M2) The roots of the full walk: every mounted filesystem a file can be created on (`findmnt`: ext4, xfs, btrfs, tmpfs, overlay
 * and mqueue, so /run/lock, /dev/mqueue, /dev/shm and /mnt are in), `/` always, never /proc or /sys (nor the container stores).
 * `-xdev` keeps each walk on its own mount. Without findmnt (or when it fails) the fixed list of earlier versions.
 */
export function sweepRoots(findmnt = 'findmnt'): string[] {
  const r = spawnSync(findmnt, ['-rn', '-o', 'TARGET', '-t', 'ext4,xfs,tmpfs,btrfs,overlay,mqueue'], { encoding: 'utf8', env: TRUSTED_ENV });
  if (r.error !== undefined || r.status !== 0) return [...FALLBACK_ROOTS];
  // `-r` escapes a space or other odd byte as \xNN
  const targets = r.stdout.split('\n').map((l) => l.trim().replace(/\\x([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)))).filter((l) => l.startsWith('/'));
  const roots = new Set(['/', ...targets.filter((p) => !NEVER_SEARCHED.some((n) => under(p, n)))]);
  return [...roots].sort();
}

/** The most strays a record names; the count is always the real one. */
export const MAX_STRAY_PATHS = 200;

const EXTRA_RUN_FOLDERS = ['/tmp', '/var/tmp', '/dev/shm'];

/** The `find` expression that leaves out the kernel views, the account's real home and `skip`. */
function pruneArgs(home: string | null, skip: readonly string[]): string[] {
  const pruned = [...NEVER_SEARCHED, ...(home === null ? [] : [home]), ...skip];
  return ['(', ...pruned.flatMap((p, i) => (i === 0 ? ['-path', p] : ['-o', '-path', p])), ')', '-prune', '-o'];
}
const homeOf = (a: AgentAccount): string | null => (a.home.startsWith('/') && a.home !== '/' && existsSync(a.home) ? a.home : null);

/**
 * (M2) Done once at the start of a pass (after the probe): the folders the account could create a file in, found by ONE walk of
 * the full roots: every folder that is writable by everybody (the sticky ones such as /tmp, and the ones the setup step could not
 * close) and every folder the account owns, outside its home and `skip`. A folder inside another one of the list is dropped (the
 * search of the outer one reaches it), and /tmp, /var/tmp and /dev/shm are always in it. The per-run sweep then looks only at these.
 * `searchRoots` is for the tests only. Throws when the walk fails.
 */
export function agentWritableFolders(a: AgentAccount, skip: readonly string[] = [], searchRoots?: readonly string[]): string[] {
  const roots = (searchRoots ?? sweepRoots()).filter((p) => existsSync(p));
  const found = findList(a, [...roots, '-xdev', ...pruneArgs(homeOf(a), skip), '-type', 'd', '(', '-perm', '-0002', '-o', '-uid', String(a.uid), ')', '-print0']);
  // /tmp, /var/tmp and /dev/shm are always swept (not with the test roots: a test never looks at the machine it runs on).
  const all = [...new Set([...found, ...(searchRoots === undefined ? EXTRA_RUN_FOLDERS.filter((p) => existsSync(p)) : [])])];
  return all.filter((p) => !all.some((q) => q !== p && under(p, q))).sort();
}

/** The folder Claude Code 2.1.319 uses for its cross-session socket when the sockets folder under CLAUDE_CODE_TMPDIR is refused: `/tmp/cc-socks-<uid>` (hard-coded `/tmp`). */
export const SOCKETS_PARENT = '/tmp';

/**
 * (M-expected) The one folder of the agent's account that is expected, not a stray: `<parent>/cc-socks-<uid>` (the uid of the account),
 * when it is a real folder owned by the account that holds nothing but sockets (or nothing at all). Claude Code 2.1.319 makes it
 * for its cross-session messaging socket `<pid>.sock` whenever the folder it would use under CLAUDE_CODE_TMPDIR is refused (every
 * folder of the path must be owned by the account or by root, and the case's temp root belongs to the runner) or too long, and
 * no variable moves the fallback (it is `/tmp` in the code). It is deleted and named in `expected`. This is not a whitelist: the
 * name is built from the account's uid, a link, a file, a folder inside it or anything that is not a socket makes it a stray
 * like any other file (the sweep finds and deletes it, and the trial is left out). Only for a dedicated account, after the run
 * (its processes are dead), like the sweep itself.
 */
function takeExpectedSockets(a: AgentAccount, parent: string): string[] {
  const dir = join(parent, `cc-socks-${a.uid}`);
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return [];
  }
  if (!st.isDirectory() || st.uid !== a.uid) return [];
  // As root (the folder is the account's, mode 700): anything under it that is not a socket makes it a stray.
  // Only a complete look (status 0) accepts the folder: status 1 (an entry vanished or could not be read) means it is not accepted and falls to the normal stray path.
  const look = asRootOut(a, 'find', [dir, '-mindepth', '1', '!', '-type', 's', '-print0']);
  if (look.error !== undefined) throw new Error(`review bench: the search of ${dir} failed (${look.error.message})`);
  if (look.status !== 0 || look.stdout.split('\0').some((p) => p !== '')) return [];
  asRoot(a, 'find', [dir, '-depth', '-uid', String(a.uid), '-delete']);
  return existsSync(dir) ? [] : [dir];
}

/**
 * (L-3, M-stray) Deletes every file the account owns outside the case's own folders, and returns the paths it found (the
 * folders themselves stay). Only for an account DEDICATED to the bench, and only after the case's own folders were taken back
 * (they are the runner's again, so `-uid` does not match them; `skip` names any further folder to leave alone).
 * Two parts: what the account left in its real home is deleted without a word (a fresh account owns its skeleton files there,
 * and the agent's HOME is the case's own folder); everything else is a STRAY: a file the agent planted outside its folders (a
 * `sudo` in a folder of PATH, a script in /usr/local/bin) outlives the run, and a later step of the workflow could run it as the runner.
 * The caller records the paths and marks the trial left out.
 * Where it looks: `only` (M2, the per-run sweep) is the list of `agentWritableFolders`, used as it is; without
 * it the full walk of `sweepRoots()` (the end of the pass). `searchRoots` replaces both and is for the tests only.
 * Fails closed (M3): a search that cannot run throws; the paths are given to the delete on stdin (never on a command line, so no
 * length limit and no option-looking name); the search is repeated after the delete, and what is still there comes back in
 * `remaining` (and in `count`): the caller must not go on.
 */
export function cleanAccountFiles(a: AgentAccount, skip: readonly string[] = [], searchRoots?: readonly string[], only?: readonly string[], socketsParent: string = SOCKETS_PARENT): { strays: string[]; count: number; remaining: string[]; expected: string[] } {
  const uid = String(a.uid);
  const home = homeOf(a);
  if (home !== null) asRoot(a, 'find', [home, '-xdev', '-mindepth', '1', '-uid', uid, '-delete']);
  const expected = takeExpectedSockets(a, socketsParent);
  const wanted = searchRoots ?? only ?? sweepRoots();
  const roots = [...new Set(wanted)].filter((p) => existsSync(p));
  const search = (): string[] => (roots.length === 0 ? [] : findList(a, [...roots, '-xdev', ...pruneArgs(home, skip), '-uid', uid, '-print0']));
  const found = search();
  if (found.length > 0) {
    // One sh per batch of 500 paths from stdin: `find <paths> -depth -uid -delete` (a folder goes after what it holds).
    const r = asRootIn(a, 'xargs', ['-0', '-r', '-n', '500', '/bin/sh', '-c', 'exec find "$@" -xdev -depth -uid "$0" -delete', uid], `${found.join('\0')}\0`);
    void r; // the second search decides, not the status (a path that vanished is fine)
  }
  const remaining = found.length === 0 ? [] : search();
  return { strays: found.slice(0, MAX_STRAY_PATHS), count: found.length, remaining: remaining.slice(0, MAX_STRAY_PATHS), expected };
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

/**
 * (L-hidden) For a folder the account cannot reach (the runner's npm shim folder, in a mode 700 home): every folder from it
 * up to `/` must be owned by root or by the runner and not writable by group or others (a sticky folder such as /tmp is
 * allowed, as in the probe). The path is resolved first, so a link cannot hide a writable folder. Returns the problems.
 */
export function unreachableProblems(dir: string): string[] {
  const out: string[] = [];
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    return [`${dir} does not exist`];
  }
  const me = process.getuid!();
  for (let p = real; ; p = dirname(p)) {
    const st = lstatSync(p);
    if (st.uid !== 0 && st.uid !== me) out.push(`${p} is owned by uid ${st.uid}, which is neither root nor the runner`);
    const sticky = st.isDirectory() && (st.mode & 0o1000) !== 0;
    if ((st.mode & 0o022) !== 0 && !sticky) out.push(`${p} is writable by group or others (mode ${(st.mode & 0o7777).toString(8)})`);
    if (p === '/' || dirname(p) === p) break;
  }
  return out;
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

export interface ProbeResult { ok: boolean; uid: number | null; readable: string[]; /** (M-C) tools, or folders above them, the account can write */ writable: string[]; checked: string[]; /** (M-C) the tools whose writability was tried */ tools: string[]; /** folders the account cannot reach, checked from the runner's side (owners and modes of the chain up to /) */ unreachable: string[]; /** the folders of the PATH the trusted side uses (TRUSTED_PATH) that were tried the same way */ pathDirs: string[]; problem?: string }

/**
 * Proves, as the account, that the runner's private paths cannot be read. For each path: a folder is listed and its first
 * file read; a file is read. Any success is named. The control is a file the account must be able to read (the probe
 * would otherwise "pass" by failing to run at all), and the account's uid must differ from the runner's.
 * (M-C) With `tools` (the agent's node and the real claude; this process's own node is added) it also tries to WRITE each
 * tool and every folder above it, links resolved, and each folder of TRUSTED_PATH (the PATH of every command the runner starts) the same way: the runner executes its node with the credential in its environment and
 * the agent runs node and claude, so a tool the account can replace hands it the credential. Any writable one refuses the pass.
 */
export function runProbe(a: AgentAccount, o: { binDir: string; paths: string[]; control: string; tools?: string[]; /** the node that runs this process and the probe; always this process's own in a pass (ci.sh starts the runner with the safe copy). Only the tests give another, so their safe case does not depend on where the test's node lives. */ node?: string; /** the folders of the runner's command PATH to try; only the tests give others */ trustedPath?: readonly string[]; /** folders the account must not reach at all (the npm shim folder): the probe shows it cannot look at them, and the runner checks the owner and mode of each folder above them */ hidden?: string[] }): ProbeResult {
  const script = join(o.binDir, 'probe-agent.mjs');
  copyFileSync(PROBE_SCRIPT, script);
  openForAgent(o.binDir);
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', HOME: o.binDir };
  const self = o.node ?? process.execPath;
  const hidden = o.hidden ?? [];
  const tools = o.tools === undefined ? [] : [...new Set([self, ...o.tools])].filter((t) => !hidden.includes(t));
  const r = agentSpawn(a, self, [script, JSON.stringify({ paths: o.paths, control: o.control, tools, pathDirs: o.trustedPath ?? TRUSTED_PATH_ENTRIES, hidden })], { cwd: o.binDir, env, encoding: 'utf8', timeout: 60_000 });
  const out = String(r.stdout ?? '');
  let parsed: { uid?: number; readable?: string[]; writable?: string[]; reachable?: string[]; controlOk?: boolean } = {};
  try {
    parsed = JSON.parse(out.trim().split('\n').pop() ?? '') as typeof parsed;
  } catch {
    return { ok: false, uid: null, readable: [], writable: [], tools, unreachable: hidden, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: `the probe did not run as ${a.name}: ${String(r.stderr ?? '').trim().split('\n').pop() ?? 'no output'}` };
  }
  const readable = parsed.readable ?? [];
  const writable = parsed.writable ?? [];
  if (parsed.controlOk !== true) return { ok: false, uid: parsed.uid ?? null, readable, writable, tools, unreachable: hidden, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: `${a.name} cannot read its own bin folder ${o.control}, so the probe proves nothing` };
  if (parsed.uid === process.getuid?.()) return { ok: false, uid: parsed.uid ?? null, readable, writable, tools, unreachable: hidden, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, problem: 'the probe ran as the runner\'s own account' };
  const chain = hidden.flatMap((h) => unreachableProblems(h));
  const problems = [...(parsed.reachable ?? []).map((p) => `${a.name} can reach ${p}, which must be out of its reach`), ...chain,...(readable.length > 0 ? [`${a.name} can read ${readable.join(', ')}`] : []), ...(writable.length > 0 ? [`${a.name} can write ${writable.join(', ')}, which a tool the runner or the agent executes (${tools.join(', ')}) or a folder of the runner's command PATH (${TRUSTED_PATH}) stands in or under: it could be replaced and would then run with the credential`] : [])];
  return { ok: problems.length === 0, uid: parsed.uid ?? null, readable, writable, tools, unreachable: hidden, pathDirs: [...(o.trustedPath ?? TRUSTED_PATH_ENTRIES)], checked: o.paths, ...(problems.length > 0 ? { problem: problems.join('; ') } : {}) };
}

/**
 * The folders and files the probe tries, from the set's folder, the checkout (M5: the keys are also readable through other
 * copies: the checkout root, `.git`, `docs`, `test`) and the pass's own folders. Each one that exists.
 */
export function probePaths(setDir: string, extra: string[], checkout?: string): string[] {
  const out = [...(checkout === undefined ? [] : [checkout, join(checkout, '.git'), join(checkout, 'docs'), join(checkout, 'test')]), join(setDir, 'keys'), join(setDir, 'fixtures'), join(setDir, 'cases'), join(setDir, 'proofs')];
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
/** The value of kernel.yama.ptrace_scope in force, read from /proc (`not readable` where the file is missing). */
export function ptraceScope(file = '/proc/sys/kernel/yama/ptrace_scope'): string {
  try {
    return readFileSync(file, 'utf8').trim() || 'not readable';
  } catch {
    return 'not readable';
  }
}

export function isolationText(o: { account: AgentAccount | null; probe: ProbeResult | null; ptrace?: string }): string {
  if (o.account === null || o.probe === null) return `${SAME_USER_NOTE}\n`;
  return `kernel.yama.ptrace_scope: ${o.ptrace ?? ptraceScope()} (read from /proc/sys/kernel/yama/ptrace_scope)\n`+`The agent ran as the account ${o.account.name} (uid ${o.probe.uid}, started by ${o.account.mode === 'root' ? 'uid/gid' : 'sudo'}).\nBefore the first run that account was probed and could read none of these paths:\n${o.probe.checked.map((p) => `- ${p}`).join('\n')}\n${o.probe.tools.length === 0 ? '' : `It could write none of these tools, nor any folder above them:\n${o.probe.tools.map((p) => `- ${p}`).join('\n')}\n`}${o.probe.unreachable.length === 0 ? '' : `Not reachable by the account (checked from the runner's side: every folder from it up to / is owned by the runner or root and is not writable by group or others):\n${o.probe.unreachable.map((p) => `- ${p}`).join('\n')}\n`}${o.probe.tools.length === 0 ? '' : `The PATH of the commands the runner starts is ${o.probe.pathDirs.join(':')} (with its own npm folder); the account could write none of those folders either.\n`}`;
}

/** Puts a warning field first in a JSON file's text. */
export function flagJsonText(text: string, note: string): string {
  return `${JSON.stringify({ isolation: note.trim(), ...(JSON.parse(text) as Record<string, unknown>) }, null, 2)}\n`;
}
