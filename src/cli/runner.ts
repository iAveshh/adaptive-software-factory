import { spawn } from 'node:child_process';
import type { CommandRunner } from '../github/client.js';

/**
 * The trusted workflow pins git and gh to the absolute paths its config step resolved (FACTORY_GIT, FACTORY_GH), so a
 * binary dropped into a PATH directory by repository code is never what the trusted CLI runs.
 */
export function pinnedCommand(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = cmd === 'git' ? env['FACTORY_GIT'] : cmd === 'gh' ? env['FACTORY_GH'] : undefined;
  return typeof v === 'string' && v.startsWith('/') ? v : cmd;
}

/** Runs a command without a shell; resolves with collected stdout and the exit code (1 on spawn failure). */
export const spawnRunner: CommandRunner = (cmd, args) =>
  new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn(pinnedCommand(cmd), args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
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
