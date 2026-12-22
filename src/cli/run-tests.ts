import { spawn } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinStreams, streamCapture } from '../evidence/capture.js';
import { writeEvidence } from '../evidence/folder.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { RESERVED_RESOURCE_NAMES } from '../env/names.js';
import { stackEnv } from '../stack/env.js';
import { removeTree } from '../stack/remove-tree.js';
import { projectShell } from '../stack/shell.js';
import { killTree, releaseChild } from '../stack/win-processes.js';
import { Blocked, COMMON_OPTS, UsageError, config, folderFor, parse, requireInitialised } from './context.js';

export const MAX_OUTPUT = 256 * 1024;
const TIMEOUT_MS = 20 * 60 * 1000;

/**
 * The minimal environment for the test and build commands, built explicitly (never inherited): PATH, a fresh HOME,
 * TMPDIR, CI=1 and LANG (in the workflow also stackEnv: the installed packages). No tokens or keys reach the child. This keeps credentials out of test output and evidence;
 * it is NOT a sandbox against the code under test, which the agent wrote and which runs with the runner's uid.
 */
export function minimalEnv(home: string, parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    PATH: parent['PATH'] ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    TMPDIR: home,
    CI: '1',
    LANG: parent['LANG'] ?? 'C.UTF-8',
    ...stackEnv(parent),
  };
}

const FORWARD_RE = /^FACTORY_[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;
/**
 * The local resources' variables the workflow lists in FACTORY_ENV_NAMES, taken from `parent`. A name counts only when
 * it is well formed and its first segment is not one of the factory's own (a resource cannot be called `ticket`), so
 * the list can never pull a factory variable or a token into the tests.
 */
export function forwardedEnv(parent: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of (parent['FACTORY_ENV_NAMES'] ?? '').split(' ')) {
    if (!FORWARD_RE.test(name)) continue;
    if (RESERVED_RESOURCE_NAMES.includes(name.split('_')[1]!.toLowerCase())) continue;
    const v = parent[name];
    if (v !== undefined) out[name] = v;
  }
  return out;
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
      child = spawn(projectShell(), ['-c', command], { cwd: process.cwd(), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
        killTree(child, 'SIGKILL');
      } catch {
        /* group already gone */
      }
      finish(code);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        killTree(child, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      setTimeout(() => {
        releaseChild(child);
        finish(null, '\ntimed out');
      }, 500).unref();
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

/** The last characters of the baseline's output kept in baseline.json (scrubbed). */
export const BASELINE_TAIL = 4000;

/**
 * `run-tests --change <id>` (trusted, workflow only): runs stack.testCommand, then stack.buildCommand when set, with
 * a minimal environment; writes test-output.txt (scrubbed, capped) and test-result.json {command, exitCode,
 * durationMs, at}. A failing test command (not a timeout) runs once more when stack.testRetries is 1: the record then
 * has both exits (`exitCodes`) and `flaky: true` when the retry passed; the build command is never retried.
 * `--baseline`: the same run before the first build, recorded as baseline.json {measured: true, ..., outputTail}
 * instead of the test records. `--redact-fd <n>`: further values to mask, see readRedactions. Exit 0 iff every command
 * passed.
 */
export async function runTestsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, 'timeout-ms': { type: 'string' }, 'redact-fd': { type: 'string' }, baseline: { type: 'boolean' }, install: { type: 'boolean' } });
  const removed = typeof v['redact-fd'] === 'string' ? readRedactions(v['redact-fd'], v['install'] === true ? 'nothing was installed' : undefined) : [];
  const folder = folderFor(v);
  const cfg = config(v);
  const timeoutMs = typeof v['timeout-ms'] === 'string' && /^[1-9][0-9]*$/.test(v['timeout-ms']) ? Number(v['timeout-ms']) : TIMEOUT_MS;
  const secrets = [...removed, ...secretValuesFrom(), ...cfg.deploy.secrets.map((n) => process.env[n] ?? '')];
  // C3 (item 8): `--install` runs stack.installCommand again (after an update merge in the job), with the same minimal
  // environment as the tests; it writes no record. Exit 0 when it passed or there is none.
  if (v['install'] === true) {
    const cmd = cfg.stack.installCommand;
    if (cmd === undefined) {
      process.stdout.write('no stack.installCommand: nothing to install\n');
      return 0;
    }
    const home = mkdtempSync(join(tmpdir(), 'factory-install-'));
    try {
      const r = await runOne(cmd, minimalEnv(home), secrets, timeoutMs);
      // r1: as the format step's output, no workflow command reaches the log (`::`, `##[`, control characters blanked).
      const shown = `$ ${cmd}\n${r.output.slice(-4000)}\n[exit ${r.exitCode ?? 'none'}${r.timedOut ? ', timed out' : ''}]`;
      process.stdout.write(`${shown.split('\n').map((l) => `install: ${l.replace(/##\[|::|[\u0000-\u0008\u000a-\u001f\u007f]/g, ' ')}`).join('\n')}\n`);
      return r.exitCode === 0 ? 0 : 1;
    } finally {
      removeTree(home);
    }
  }
  requireInitialised(folder);
  const commands = [cfg.stack.testCommand, ...(cfg.stack.buildCommand ? [cfg.stack.buildCommand] : [])];
  const home = mkdtempSync(join(tmpdir(), 'factory-tests-'));
  const started = Date.now();
  let output = '';
  let exitCode: number | null = 0;
  let ran = '';
  let exitCodes: [number, number] | undefined;
  try {
    for (const [i, c] of commands.entries()) {
      ran = c;
      const once = async (): Promise<Awaited<ReturnType<typeof runOne>>> => {
        const r = await runOne(c, { ...minimalEnv(home), ...forwardedEnv() }, secrets, timeoutMs);
        output += `$ ${c}\n${r.cut ? '[output truncated]\n' : ''}${r.output}\n[exit ${r.exitCode ?? 'none'}${r.timedOut ? ', timed out' : ''}]\n`;
        return r;
      };
      let r = await once();
      // The test command (never the build) once more after a failure, unless it timed out (two long runs would eat the job).
      // m12: never for the baseline (M9: one run).
      if (i === 0 && r.exitCode !== 0 && !r.timedOut && cfg.stack.testRetries > 0 && v['baseline'] !== true) {
        const first = r.exitCode ?? -1;
        output += '[the test command failed; running it once more (stack.testRetries)]\n';
        r = await once();
        exitCodes = [first, r.timedOut ? -1 : (r.exitCode ?? -1)];
      }
      exitCode = r.timedOut ? null : r.exitCode;
      if (exitCode !== 0) break;
    }
  } finally {
    removeTree(home);
  }
  let text = scrubSecrets(output, secrets);
  if (text.length > MAX_OUTPUT) text = '[output truncated]\n' + text.slice(-MAX_OUTPUT);
  const rec = {
    command: commands.join(' && '), failedCommand: exitCode === 0 ? undefined : ran, exitCode: exitCode ?? -1,
    // flaky: the first run failed and the retry passed (a retry that fails differently is a failure, not flakiness).
    ...(exitCodes === undefined ? {} : { exitCodes, ...(exitCodes[1] === 0 ? { flaky: true } : {}) }),
    durationMs: Date.now() - started, at: new Date().toISOString(),
  };
  if (v['baseline'] === true) {
    writeEvidence(folder, 'baseline.json', JSON.stringify({ measured: true, ...rec, outputTail: text.slice(-BASELINE_TAIL) }, null, 2), secrets);
    process.stdout.write(`baseline tests ${exitCode === 0 ? 'passed' : 'failed'} (exit ${exitCode ?? 'none'})\n`);
    return exitCode === 0 ? 0 : 1;
  }
  writeEvidence(folder, 'test-output.txt', text, secrets);
  writeEvidence(folder, 'test-result.json', JSON.stringify(rec, null, 2), secrets);
  process.stdout.write(`tests ${exitCode === 0 ? 'passed' : 'failed'} (exit ${exitCode ?? 'none'})${rec.flaky === true ? ' (flaky: the first run failed)' : ''}\n`);
  return exitCode === 0 ? 0 : 1;
}
