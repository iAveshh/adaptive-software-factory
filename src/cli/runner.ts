import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { CommandRunner } from '../github/client.js';

/**
 * The trusted workflow pins git and gh to the absolute paths its config step resolved (ZFORGE_GIT, ZFORGE_GH), so a
 * binary dropped into a PATH directory by repository code is never what the trusted CLI runs.
 */
export function pinnedCommand(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = cmd === 'git' ? env['ZFORGE_GIT'] : cmd === 'gh' ? env['ZFORGE_GH'] : undefined;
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

/**
 * Like CommandRunner, and also gives stderr, takes more environment (`undefined` removes a variable) and writes `input`
 * to the program's standard input. `input` may be a secret: it is in no message of this runner.
 */
export type FullRunner = (cmd: string, args: string[], env?: Record<string, string | undefined>, input?: string, limitMs?: number) => Promise<{ stdout: string; stderr: string; exitCode: number }>;

const running = new Set<ChildProcess>();
/** Ends what fullRunner started and has not finished, for a program that is told to stop. */
export const stopRunning = (): void => running.forEach((c) => void c.kill());

/**
 * Runs a command without a shell; resolves with what it printed and the exit code (1 on spawn failure). After `limitMs`
 * the program is killed, and the answer is exit code 1 with nothing printed.
 */
export const fullRunner: FullRunner = (cmd, args, env, input, limitMs) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const failed = (e: Error): void => resolve({ stdout: `spawn failed: ${e.message}`, stderr, exitCode: 1 });
    let child: ChildProcess;
    try {
      child = spawn(toolPath(cmd), args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], shell: false, ...(env === undefined ? {} : { env: { ...process.env, ...env } }) });
    } catch (e) {
      failed(e as Error);
      return;
    }
    running.add(child);
    const timer = limitMs === undefined ? undefined : setTimeout(() => {
      child.kill('SIGKILL');
      // Something the program started may still hold the pipes: they are not waited for.
      child.stdout!.destroy();
      child.stderr!.destroy();
      running.delete(child);
      resolve({ stdout: '', stderr: `no answer within ${limitMs / 1000} s`, exitCode: 1 });
    }, limitMs);
    if (input !== undefined) {
      // A program that ends without reading it breaks the pipe; its exit code says what happened.
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
    }
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => (stdout += d));
    // Always read, so the child never blocks; kept apart from stdout.
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (d: string) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      failed(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      running.delete(child);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
  });

/** Runs a program on the member's own terminal; its exit code (1 on spawn failure). */
export type OnTerminal = (file: string, args: string[], env: Record<string, string | undefined>) => Promise<number>;

export const onTerminal: OnTerminal = (file, args, env) =>
  new Promise((resolve) => {
    try {
      // A variable that is undefined is left out.
      const child = spawn(toolPath(file), args, { stdio: 'inherit', shell: false, env: { ...process.env, ...env } });
      child.on('error', () => resolve(1));
      child.on('close', (code) => resolve(code ?? 1));
    } catch {
      resolve(1);
    }
  });

export const spawnRunner: CommandRunner = async (cmd, args) => {
  const { stdout, exitCode } = await fullRunner(cmd, args);
  return { stdout, exitCode };
};
