/**
 * Hardened git for every git call `factory run` makes after the agent started (as the workflow's TGIT): the agent can
 * write the repository's hooks, info/*, refs/replace and the member's own git configuration (and any file a
 * configuration includes), so a trusted call must obey none of what it could have planted.
 *
 * Before the agent starts, the member's global configuration is flattened (includes resolved) into a private file that
 * every later call reads as GIT_CONFIG_GLOBAL: it keeps the member's credential helper, ssh command and URL rewrites,
 * which the push needs, but no include that could be edited. XDG_CONFIG_HOME is left alone (gh, as a credential
 * helper, reads its login there; git ignores the XDG git config once GIT_CONFIG_GLOBAL is set). The repository and
 * global configuration, with their includes, are compared after the run; a change refuses it.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { toolPath } from '../cli/runner.js';

/** Options of every hardened call: no hooks, no fsmonitor, no attributes file, no external diff, no ext:: transport. */
export const HARDENED_ARGS: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null',
  '-c', 'diff.external=', '-c', 'protocol.ext.allow=never',
];

export interface GitPins {
  gitDir: string;
  commonDir: string;
  workTree: string;
  /** The git dir of the member's checkout, whose config.worktree the calls made there read. */
  memberGitDir?: string;
}

export interface GitSnapshot {
  /** Private directory holding the copies (removed by disposeSnapshot). */
  dir: string;
  /** Env of a hardened call in the worktree (pinned to its git dirs). */
  env: NodeJS.ProcessEnv;
  /** Env of a hardened call elsewhere (the member's checkout): not pinned. */
  baseEnv: NodeJS.ProcessEnv;
  /** Options of every hardened call. */
  args: string[];
  /** Configuration files compared after the run. */
  files: string[];
  contents: string[];
  /** The member's environment (for the include-resolving listings). */
  memberEnv: NodeJS.ProcessEnv;
  globalList: string;
  repoList: string;
  /** The worktree configurations (config.worktree) of the run's worktree and the member's checkout, includes followed. */
  worktreeList: string;
  memberGitDir: string | undefined;
}

const read = (f: string): string => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return '\0missing';
  }
};

/** `git config <scope> --list --includes -z`, or '' when there is nothing to list. */
function list(scope: '--global' | '--local' | '--worktree', env: NodeJS.ProcessEnv, cwd?: string): string {
  try {
    return execFileSync(toolPath('git', env), [...HARDENED_ARGS, 'config', scope, '--list', '--includes', '-z'], { env, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 << 20 });
  } catch {
    return '';
  }
}

/** Snapshot before the agent starts. `repoFiles`: the repository's config files, compared byte for byte afterwards. */
export function snapshotGitConfig(env: NodeJS.ProcessEnv, tmp: string, repoFiles: string[], pins: GitPins): GitSnapshot {
  const home = env['HOME'] || homedir();
  const xdgBase = env['XDG_CONFIG_HOME'] || join(home, '.config');
  const explicit = env['GIT_CONFIG_GLOBAL'];
  const globals = explicit !== undefined ? (explicit === '' || explicit === '/dev/null' ? [] : [explicit]) : [join(xdgBase, 'git', 'config'), join(home, '.gitconfig')];
  const dir = mkdtempSync(join(tmp, 'factory-gitcfg-'));
  const pinned = { GIT_DIR: pins.gitDir, GIT_COMMON_DIR: pins.commonDir, GIT_WORK_TREE: pins.workTree };
  // In the worktree, so includeIf conditions resolve as they do for the calls that follow.
  const globalList = list('--global', { ...env, ...pinned }, pins.workTree);
  // Flattened: every key and value as git resolved them (includes followed), written one by one; no include remains.
  const global = join(dir, 'gitconfig');
  writeFileSync(global, '', { mode: 0o600 });
  let excludes: string | null = null;
  for (const entry of globalList.split('\0')) {
    if (entry === '') continue;
    const nl = entry.indexOf('\n');
    const key = nl < 0 ? entry : entry.slice(0, nl);
    const value = nl < 0 ? 'true' : entry.slice(nl + 1);
    if (/^include(if\..*)?\.path$/i.test(key)) continue;
    if (key.toLowerCase() === 'core.excludesfile') excludes = value;
    execFileSync(toolPath('git', env), ['config', '-f', global, '--add', key, value], { env, stdio: 'ignore' });
  }
  // The ignore file, copied by content (a symlinked target the agent edits does not matter).
  const ignoreSrc = excludes !== null ? excludes.replace(/^~\//, `${home}/`) : join(xdgBase, 'git', 'ignore');
  let excludesFile = '/dev/null';
  if (existsSync(ignoreSrc)) {
    excludesFile = join(dir, 'ignore');
    writeFileSync(excludesFile, readFileSync(ignoreSrc));
  }
  const baseEnv: NodeJS.ProcessEnv = { ...env, GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_GLOBAL: explicit === '/dev/null' ? '/dev/null' : global };
  const files = [...repoFiles, ...globals];
  return {
    dir,
    env: { ...baseEnv, ...pinned },
    baseEnv,
    args: [...HARDENED_ARGS, '-c', `core.excludesFile=${excludesFile}`],
    files,
    contents: files.map(read),
    memberEnv: env,
    memberGitDir: pins.memberGitDir,
    globalList,
    repoList: list('--local', { ...env, ...pinned }, pins.workTree),
    worktreeList: worktreeList(env, pinned, pins.workTree, pins.memberGitDir),
  };
}

/**
 * With extensions.worktreeConfig, git also reads config.worktree, and `--local` lists neither it nor what it includes:
 * so it is listed on its own, for the run's worktree and for the member's checkout. With the extension off, `--worktree`
 * reads the repository config like `--local` (or fails when there are several worktrees, an empty listing): a duplicate
 * of the repository listing, compared the same way, which is harmless.
 */
function worktreeList(env: NodeJS.ProcessEnv, pinned: Record<string, string | undefined>, workTree: string | undefined, memberGitDir: string | undefined): string {
  const member = memberGitDir === undefined ? '' : list('--worktree', { ...env, GIT_DIR: memberGitDir });
  return `${list('--worktree', { ...env, ...pinned }, workTree)}\0\0${member}`;
}

/** What changed since the snapshot: config files, or the global or repository configuration with its includes. */
export function changedConfig(s: GitSnapshot): string[] {
  const out = s.files.filter((f, i) => read(f) !== s.contents[i]);
  const pinned = { GIT_DIR: s.env['GIT_DIR'], GIT_COMMON_DIR: s.env['GIT_COMMON_DIR'], GIT_WORK_TREE: s.env['GIT_WORK_TREE'] };
  if (list('--global', { ...s.memberEnv, ...pinned }, s.env['GIT_WORK_TREE']) !== s.globalList) out.push('the global configuration with its includes');
  if (list('--local', { ...s.memberEnv, ...pinned }, s.env['GIT_WORK_TREE']) !== s.repoList) out.push('the repository configuration with its includes');
  if (worktreeList(s.memberEnv, pinned, s.env['GIT_WORK_TREE'], s.memberGitDir) !== s.worktreeList) out.push('the worktree configuration with its includes');
  return out;
}

export function disposeSnapshot(s: GitSnapshot): void {
  rmSync(s.dir, { recursive: true, force: true });
}

/** Replace refs (loose or packed) and a grafts file in the common git dir. */
export function replaceRefs(commonDir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      out.push(rel);
      return;
    }
    for (const n of names) walk(join(abs, n), `${rel}/${n}`);
  };
  if (existsSync(join(commonDir, 'refs', 'replace'))) walk(join(commonDir, 'refs', 'replace'), 'refs/replace');
  for (const l of read(join(commonDir, 'packed-refs')).split('\n')) {
    const ref = l.split(' ')[1];
    if (ref?.startsWith('refs/replace/')) out.push(ref);
  }
  if (existsSync(join(commonDir, 'info', 'grafts'))) out.push('info/grafts');
  return out.sort();
}

/**
 * Every entry under hooks/ and info/ of the common git dir (the member's real .git): its type, mode and content hash
 * (links: their target). The member's own git commands run those hooks and obey info/attributes and info/exclude, so
 * a change the agent makes there must not go unnoticed (the factory's own calls ignore them: HARDENED_ARGS).
 */
export function snapshotHooks(commonDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const visit = (rel: string): void => {
    let st;
    try {
      st = lstatSync(join(commonDir, rel));
    } catch {
      return;
    }
    const mode = (st.mode & 0o7777).toString(8);
    if (st.isSymbolicLink()) out.set(rel, `link:${readlinkSync(join(commonDir, rel))}`);
    else if (st.isDirectory()) {
      out.set(rel, `dir:${mode}`);
      for (const n of readdirSync(join(commonDir, rel))) visit(`${rel}/${n}`);
    } else if (st.isFile()) out.set(rel, `file:${mode}:${createHash('sha256').update(readFileSync(join(commonDir, rel))).digest('hex')}`);
    else out.set(rel, `special:${mode}`);
  };
  visit('hooks');
  visit('info');
  return out;
}

/** The entries under hooks/ and info/ that were added, removed or changed since `before` (snapshotHooks). */
export function changedHooks(commonDir: string, before: Map<string, string>): string[] {
  const after = snapshotHooks(commonDir);
  const names = new Set<string>();
  for (const [p, v] of after) if (before.get(p) !== v) names.add(p);
  for (const p of before.keys()) if (!after.has(p)) names.add(p);
  return [...names].sort();
}
