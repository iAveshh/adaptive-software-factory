#!/usr/bin/env node
// Starts one command in its own process group and, when the time is up, kills the whole group (the wrapper, the real
// claude and anything it started), not only the process the runner started. Used by the review bench's runner, which
// copies it next to the agent's `claude`. Usage: run-group.mjs <timeoutMs> <command> [args...]
// Output and the exit status of the command pass through; a timeout writes `bench: timeout` on stderr and exits 124.
import { spawn } from 'node:child_process';

// sudo's `use_pty` would give the agent a terminal on stdout; the runner's stdout is a pipe or a file, never a terminal. Refuse otherwise.
if (process.stdout.isTTY) {
  process.stderr.write('bench: stdout is a terminal; the agent must not run with one\n');
  process.exit(1);
}
const [ms, command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true });
const killGroup = (sig) => {
  try { process.kill(-child.pid, sig); } catch { /* the group is gone */ }
};
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  process.stderr.write('bench: timeout\n');
  killGroup('SIGKILL');
}, Number(ms));
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { killGroup('SIGKILL'); process.exit(143); });
child.on('error', (e) => {
  process.stderr.write(`bench: could not start the agent: ${e.code ?? 'error'}\n`);
  process.exit(127);
});
child.on('exit', (code, signal) => {
  clearTimeout(timer);
  killGroup('SIGKILL'); // whatever the agent left running
  process.exit(timedOut ? 124 : (code ?? (signal ? 128 : 1)));
});
