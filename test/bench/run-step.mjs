#!/usr/bin/env node
// Runs one grading step: `node run-step.mjs <cwd> <timeoutMs> <command>`, with the environment it was given.
// The command starts in a process group of its own; when it ends (or on the timeout) the group is killed, so a
// plain background child does not outlive it (a setsid or double-forked child does). Prints one JSON line: { status, output }.
import { spawn } from 'node:child_process';

const [cwd, timeoutText, command] = process.argv.slice(2);
const CAP = 16 * 1024 * 1024;
let output = '';
const take = (b) => { if (output.length < CAP) output += b.toString('utf8'); };
const child = spawn('sh', ['-c', command], { cwd, env: process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', take);
child.stderr.on('data', take);
const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is already gone */ } };
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; killGroup(); }, Number(timeoutText));
const done = (status, error) => {
  clearTimeout(timer);
  killGroup();
  if (error) output += `\n${error}`;
  if (timedOut) output += '\nbench: the step ran out of time and was killed';
  process.stdout.write(`${JSON.stringify({ status: timedOut ? null : status, output })}\n`);
  process.exit(0);
};
child.on('error', (e) => done(null, String(e)));
// 'exit', not 'close': a background process that keeps the pipes open must not hold this up; it is killed here.
child.on('exit', (code, signal) => setTimeout(() => done(code ?? (signal ? 128 : 1)), 50));
