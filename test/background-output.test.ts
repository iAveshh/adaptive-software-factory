/** A command that exits but leaves a process in the background holding its output: it has finished. */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runOne } from '../src/cli/run-tests.js';
import { CommandDeployAdapter } from '../src/deploy/command.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bg-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Leaves a `sleep` holding the output, its pid in <dir>/pid, then exits with `code`. */
const leaves = (code: number): string => `sleep 40 & echo $! > ${join(dir, 'pid')}; echo done-here; exit ${code}`;
const running = (): boolean => {
  const stat = `/proc/${readFileSync(join(dir, 'pid'), 'utf8').trim()}/stat`;
  // Gone, or a zombie nothing has reaped yet.
  return existsSync(stat) && !/\) Z /.test(readFileSync(stat, 'utf8'));
};
const NOTE = 'Processes the command left running held its output open';
// Shorter than the wait for the output: a command that has exited must not be counted as timed out.
const LIMIT_MS = 3000;

describe.skipIf(process.platform !== 'linux')('a background process holds the output', () => {
  it('tests: the real exit code, not timed out, the leftover ended', async () => {
    const r = await runOne(leaves(0), { PATH: process.env['PATH']! }, [], LIMIT_MS);
    expect(r).toMatchObject({ exitCode: 0, timedOut: false });
    expect(r.output).toContain('done-here');
    await new Promise((f) => setTimeout(f, 100));
    expect(running()).toBe(false);
  }, 20_000);

  it('tests: a failure stays a failure', async () => {
    expect(await runOne(leaves(3), { PATH: process.env['PATH']! }, [], LIMIT_MS)).toMatchObject({ exitCode: 3, timedOut: false });
  }, 20_000);

  it('deploy: success, the leftover ended, and the output says so', async () => {
    const r = await new CommandDeployAdapter({ adapter: 'command', command: leaves(0), timeoutSeconds: LIMIT_MS / 1000 } as never).deploy({ environment: 'staging', cwd: dir });
    expect(r).toMatchObject({ success: true, exitCode: 0, timedOut: false });
    expect(r.output).toContain('done-here');
    expect(r.output).toContain(NOTE);
    await new Promise((f) => setTimeout(f, 100));
    expect(running()).toBe(false);
  }, 20_000);

  it('deploy: nothing is ended or said when the background process holds no output', async () => {
    const r = await new CommandDeployAdapter({ adapter: 'command', command: `sleep 2 > /dev/null 2>&1 & echo $! > ${join(dir, 'pid')}; echo done-here`, timeoutSeconds: 3 } as never).deploy({ environment: 'staging', cwd: dir });
    expect(r.success).toBe(true);
    expect(r.output).not.toContain(NOTE);
    expect(running()).toBe(true);
  });
});
