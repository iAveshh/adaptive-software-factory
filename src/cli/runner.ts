import { spawn } from 'node:child_process';
import type { CommandRunner } from '../github/client.js';

/** Runs a command without a shell; resolves with collected stdout and the exit code (1 on spawn failure). */
export const spawnRunner: CommandRunner = (cmd, args) =>
  new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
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
