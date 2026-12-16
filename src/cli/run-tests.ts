import { spawn } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinStreams, streamCapture } from '../evidence/capture.js';
import { writeEvidence } from '../evidence/folder.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { Blocked, COMMON_OPTS, UsageError, config, folderFor, parse, requireInitialised } from './context.js';

export const MAX_OUTPUT = 256 * 1024;
const TIMEOUT_MS = 20 * 60 * 1000;

/**
 * The minimal environment for the test and build commands, built explicitly (never inherited): PATH, a fresh HOME,
 * TMPDIR, CI=1 and LANG. No tokens or keys reach the child. This keeps credentials out of test output and evidence;
 * it is NOT a sandbox against the code under test, which the agent wrote and which runs with the runner's uid.
 */
export function minimalEnv(home: string, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    PATH: parent['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    TMPDIR: home,
    CI: '1',
    LANG: parent['LANG'] ?? 'C.UTF-8',
  };
}

export function runOne(command: string, env: Record<string, string>, secrets: string[], timeoutMs: number): Promise<{ exitCode: number | null; output: string; timedOut: boolean; cut: boolean }> {
  return new Promise((resolve) => {
    let timedOut = false;
    let settled = false;
    const out = streamCapture(MAX_OUTPUT);
    const err = streamCapture(MAX_OUTPUT);
    const finish = (exitCode: number | null, extra = ''): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const o = out.end(secrets);
      const e = err.end(secrets);
      const joined = joinStreams(o.text, e.text, MAX_OUTPUT);
      resolve({ exitCode, output: joined.text + scrubSecrets(extra, secrets), timedOut, cut: o.cut || e.cut || joined.cut });
    };
    let child;
    try {
      child = spawn('sh', ['-c', command], { cwd: process.cwd(), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ exitCode: null, output: `spawn failed: ${(e as Error).message}`, timedOut: false, cut: false });
      return;
    }
    child.stdout.on('data', out.push);
    child.stderr.on('data', err.push);
    child.on('error', (e) => finish(null, `spawn failed: ${e.message}`));
    child.on('close', (code) => {
      // Kill anything the command left running in its process group.
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* group already gone */
      }
      finish(code);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      setTimeout(() => finish(null, '\ntimed out'), 500).unref();
    }, timeoutMs);
  });
}

/**
 * The values the workflow removed from this process's environment, so they can still be masked: NUL-terminated
 * strings on an inherited pipe (or file). Read fully and closed before anything is spawned. Anything short of a
 * complete read fails the run; it never continues unmasked.
 */
export function readRedactions(spec: string, nothingRan = 'no tests were run'): string[] {
  if (!/^([3-9]|[1-9][0-9]+)$/.test(spec)) throw new UsageError('--redact-fd must be a descriptor number, 3 or higher');
  const fd = Number(spec);
  const fail = (why: string): Blocked => {
    const m = `--redact-fd ${fd}: cannot read the values to mask (${why}); ${nothingRan}`;
    return new Blocked(m, [m]);
  };
  let data: string;
  try {
    // A descriptor nobody passed may be one of node's own: only a pipe or a file is read.
    const st = fstatSync(fd);
    if (!st.isFIFO() && !st.isFile()) throw new Error('not a pipe or a file');
    data = readFileSync(fd, 'utf8');
    closeSync(fd);
  } catch (e) {
    throw fail((e as Error).message);
  }
  if (!data.endsWith('\0')) throw fail('the data is empty or not NUL-terminated');
  return data.split('\0').filter((v) => v !== '');
}

/**
 * `run-tests --change <id>` (trusted, workflow only): runs stack.testCommand, then stack.buildCommand when set, with
 * a minimal environment; writes test-output.txt (scrubbed, capped) and test-result.json {command, exitCode,
 * durationMs, at}. `--redact-fd <n>`: further values to mask, see readRedactions. Exit 0 iff every command passed.
 */
export async function runTestsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, 'timeout-ms': { type: 'string' }, 'redact-fd': { type: 'string' } });
  const removed = typeof v['redact-fd'] === 'string' ? readRedactions(v['redact-fd']) : [];
  const folder = folderFor(v);
  const cfg = config(v);
  requireInitialised(folder);
  const timeoutMs = typeof v['timeout-ms'] === 'string' && /^[1-9][0-9]*$/.test(v['timeout-ms']) ? Number(v['timeout-ms']) : TIMEOUT_MS;
  const secrets = [...removed, ...secretValuesFrom(), ...cfg.deploy.secrets.map((n) => process.env[n] ?? '')];
  const commands = [cfg.stack.testCommand, ...(cfg.stack.buildCommand ? [cfg.stack.buildCommand] : [])];
  const home = mkdtempSync(join(tmpdir(), 'factory-tests-'));
  const started = Date.now();
  let output = '';
  let exitCode: number | null = 0;
  let ran = '';
  try {
    for (const c of commands) {
      ran = c;
      const r = await runOne(c, minimalEnv(home), secrets, timeoutMs);
      output += `$ ${c}\n${r.cut ? '[output truncated]\n' : ''}${r.output}\n[exit ${r.exitCode ?? 'none'}${r.timedOut ? ', timed out' : ''}]\n`;
      exitCode = r.timedOut ? null : r.exitCode;
      if (exitCode !== 0) break;
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  let text = scrubSecrets(output, secrets);
  if (text.length > MAX_OUTPUT) text = '[output truncated]\n' + text.slice(-MAX_OUTPUT);
  writeEvidence(folder, 'test-output.txt', text, secrets);
  const rec = { command: commands.join(' && '), failedCommand: exitCode === 0 ? undefined : ran, exitCode: exitCode ?? -1, durationMs: Date.now() - started, at: new Date().toISOString() };
  writeEvidence(folder, 'test-result.json', JSON.stringify(rec, null, 2), secrets);
  process.stdout.write(`tests ${exitCode === 0 ? 'passed' : 'failed'} (exit ${exitCode ?? 'none'})\n`);
  return exitCode === 0 ? 0 : 1;
}
