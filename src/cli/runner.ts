import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { CommandRunner } from '../github/client.js';

/**
 * The trusted workflow pins git and gh to the absolute paths its config step resolved (FACTORY_GIT, FACTORY_GH), so a
 * binary dropped into a PATH directory by repository code is never what the trusted CLI runs.
 */
export function pinnedCommand(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = cmd === 'git' ? env['FACTORY_GIT'] : cmd === 'gh' ? env['FACTORY_GH'] : undefined;
  return typeof v === 'string' && v.startsWith('/') ? v : cmd;
}

const isProgram = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/**
 * The program `name` in an absolute entry of PATH, or undefined. Empty and relative entries are skipped, and Windows'
 * habit of looking in the working folder first does not apply to an absolute path: a git or gh inside a repository
 * never runs.
 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, exists = isProgram): string | undefined {
  const windows = platform === 'win32';
  const path = windows ? win32 : posix;
  // Windows names it Path; a copy of process.env keeps that spelling.
  const key = windows ? Object.keys(env).find((k) => k.toUpperCase() === 'PATH') : 'PATH';
  const list = (key === undefined ? undefined : env[key]) ?? (windows ? '' : '/usr/bin:/bin');
  for (const entry of list.split(path.delimiter)) {
    const dir = windows ? entry.replace(/"/g, '') : entry;
    // On Windows, `\tools` and `C:tools` depend on the current drive and folder.
    if (!(windows ? /^([A-Za-z]:[\\/]|\\\\)/.test(dir) : path.isAbsolute(dir))) continue;
    // .cmd and .bat files do not start without a shell.
    for (const ext of windows ? ['.exe', '.com'] : ['']) {
      const file = path.join(dir, name + ext);
      if (exists(file)) return file;
    }
  }
  return undefined;
}

/** What to start for `cmd`: git and gh by their absolute path (pinned, else from PATH), anything else as given. */
export function toolPath(cmd: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const pinned = pinnedCommand(cmd, env);
  if (pinned !== cmd || (cmd !== 'git' && cmd !== 'gh')) return pinned;
  // Not found: a path that is not there, so the start fails instead of looking in the working folder.
  return findOnPath(cmd, env, platform) ?? (platform === 'win32' ? win32 : posix).join('/not-on-PATH', cmd);
}

/** Runs a command without a shell; resolves with collected stdout and the exit code (1 on spawn failure). */
export const spawnRunner: CommandRunner = (cmd, args) =>
  new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn(toolPath(cmd), args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    } catch (e) {
      resolve({ stdout: `spawn failed: ${(e as Error).message}`, exitCode: 1 });
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => (stdout += d));
    // stderr is drained (so the child never blocks) but kept out of stdout.
    child.stderr.resume();
    child.on('error', (e) => resolve({ stdout: `spawn failed: ${e.message}`, exitCode: 1 }));
    child.on('close', (code) => resolve({ stdout, exitCode: code ?? 1 }));
  });
