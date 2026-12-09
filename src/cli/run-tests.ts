import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { writeEvidence } from '../evidence/folder.js';
import { scrubSecrets } from '../evidence/scrub.js';
import { secretValuesFrom } from '../evidence/secrets.js';
import { COMMON_OPTS, config, folderFor, parse, requireInitialised } from './context.js';

const MAX_OUTPUT = 256 * 1024;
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

function runOne(command: string, env: Record<string, string>, timeoutMs: number): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let timedOut = false;
    let settled = false;
    const dec = new StringDecoder('utf8');
    const finish = (exitCode: number | null, extra = ''): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, output: out + dec.end() + extra, timedOut });
    };
    let child;
    try {
      child = spawn('sh', ['-c', command], { cwd: process.cwd(), env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ exitCode: null, output: `spawn failed: ${(e as Error).message}`, timedOut: false });
      return;
    }
    const take = (c: Buffer): void => {
      out += dec.write(c);
      if (out.length > MAX_OUTPUT * 2) out = out.slice(-MAX_OUTPUT);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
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
 * `run-tests --change <id>` (trusted, workflow only): runs stack.testCommand, then stack.buildCommand when set, with
 * a minimal environment; writes test-output.txt (scrubbed, capped) and test-result.json {command, exitCode,
 * durationMs, at}. Exit 0 iff every command passed.
 */
export async function runTestsCmd(argv: string[]): Promise<number> {
  const v = parse(argv, { ...COMMON_OPTS, 'timeout-ms': { type: 'string' } });
  const folder = folderFor(v);
  const cfg = config(v);
  requireInitialised(folder);
  const timeoutMs = typeof v['timeout-ms'] === 'string' && /^[1-9][0-9]*$/.test(v['timeout-ms']) ? Number(v['timeout-ms']) : TIMEOUT_MS;
  const secrets = [...secretValuesFrom(), ...cfg.deploy.secrets.map((n) => process.env[n] ?? '')];
  const commands = [cfg.stack.testCommand, ...(cfg.stack.buildCommand ? [cfg.stack.buildCommand] : [])];
  const home = mkdtempSync(join(tmpdir(), 'factory-tests-'));
  const started = Date.now();
  let output = '';
  let exitCode: number | null = 0;
  let ran = '';
  try {
    for (const c of commands) {
      ran = c;
      const r = await runOne(c, minimalEnv(home), timeoutMs);
      output += `$ ${c}\n${r.output}\n[exit ${r.exitCode ?? 'none'}${r.timedOut ? ', timed out' : ''}]\n`;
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
