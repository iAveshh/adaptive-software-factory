/**
 * Hardened git for every git call `factory run` makes after the agent started (as the workflow's TGIT): the agent can
 * write the repository's hooks, info/*, refs/replace and the member's own git configuration, so a trusted call must
 * obey none of what it could have planted. The repository and global configuration are snapshotted before the agent
 * starts; a change refuses the run, and the global configuration is read from the snapshot copy (it holds the member's
 * credential helper, ssh command and URL rewrites, which the push needs).
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Options of every hardened call: no hooks, no fsmonitor, no attributes file, no external diff, no ext:: transport. */
export const HARDENED_ARGS: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.attributesFile=/dev/null',
  '-c', 'diff.external=', '-c', 'protocol.ext.allow=never',
];

export interface GitSnapshot {
  /** Private directory holding the copies (removed by `dispose`). */
  dir: string;
  /** Env of a hardened call (without the repository pins). */
  env: NodeJS.ProcessEnv;
  /** Configuration files compared after the run. */
  files: string[];
  contents: string[];
}

const read = (f: string): string => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return '\0missing';
  }
};

/**
 * Copies the member's global git configuration (GIT_CONFIG_GLOBAL, or $XDG_CONFIG_HOME/git/config then ~/.gitconfig,
 * as git reads them) and the XDG git directory into a private directory, and records `repoFiles` (the repository's
 * config files) and the global files for the comparison after the run.
 */
export function snapshotGitConfig(env: NodeJS.ProcessEnv, tmp: string, repoFiles: string[]): GitSnapshot {
  const home = env['HOME'] || homedir();
  const xdgBase = env['XDG_CONFIG_HOME'] || join(home, '.config');
  const explicit = env['GIT_CONFIG_GLOBAL'];
  const globals = explicit !== undefined ? (explicit === '' || explicit === '/dev/null' ? [] : [explicit]) : [join(xdgBase, 'git', 'config'), join(home, '.gitconfig')];
  const dir = mkdtempSync(join(tmp, 'factory-gitcfg-'));
  const global = join(dir, 'gitconfig');
  writeFileSync(global, globals.filter(existsSync).map((f) => `${readFileSync(f, 'utf8')}\n`).join(''), { mode: 0o600 });
  const xdg = join(dir, 'xdg');
  mkdirSync(xdg, { mode: 0o700 });
  if (existsSync(join(xdgBase, 'git'))) cpSync(join(xdgBase, 'git'), join(xdg, 'git'), { recursive: true, dereference: false });
  const files = [...repoFiles, ...globals];
  return {
    dir,
    env: { ...env, GIT_NO_REPLACE_OBJECTS: '1', GIT_CONFIG_GLOBAL: explicit === '/dev/null' ? '/dev/null' : global, XDG_CONFIG_HOME: xdg },
    files,
    contents: files.map(read),
  };
}

/** The configuration files that changed since the snapshot. */
export function changedConfig(s: GitSnapshot): string[] {
  return s.files.filter((f, i) => read(f) !== s.contents[i]);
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
    if (names.length === 0) return;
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
