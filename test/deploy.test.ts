import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandDeployAdapter } from '../src/deploy/command.js';

const cwd = () => mkdtempSync(join(tmpdir(), 'deploy-'));
const mk = (command: string, timeoutSeconds = 5) =>
  new CommandDeployAdapter({ adapter: 'command', command, timeoutSeconds, environment: 'staging' });

describe('CommandDeployAdapter', () => {
  it('success captures output', async () => {
    const r = await mk(`node -e "console.log('hello')"`).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.success).toBe(true);
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('hello');
    expect(r.adapter).toBe('command');
    expect(Number.isNaN(Date.parse(r.startedAt))).toBe(false);
  });

  it('non-zero exit does not throw', async () => {
    const r = await mk(`node -e "console.error('bad');process.exit(3)"`).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.success).toBe(false);
    expect(r.exitCode).toBe(3);
    expect(r.timedOut).toBe(false);
    expect(r.output).toContain('bad');
  });

  it('timeout kills the whole process group', async () => {
    const dir = cwd();
    const pidFile = join(dir, 'pid');
    const r = await mk(`sh -c 'echo $$ > pid; sleep 60'`, 1).deploy({ environment: 'staging', cwd: dir });
    expect(r.timedOut).toBe(true);
    expect(r.success).toBe(false);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    await new Promise((res) => setTimeout(res, 200));
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH|kill/);
  }, 10000);

  it('scrubs secrets from output and command', async () => {
    const tok = 'ghp_' + 'a'.repeat(30);
    const r = await mk(`node -e "console.log('${tok}')"`).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output).not.toContain(tok);
    expect(r.output).toContain('[REDACTED]');
    expect(r.command).not.toContain(tok);
  });

  it('passes FACTORY_ENVIRONMENT', async () => {
    const r = await mk(`node -e "console.log('env=' + process.env.FACTORY_ENVIRONMENT)"`).deploy({ environment: 'prod-x', cwd: cwd() });
    expect(r.output).toContain('env=prod-x');
  });

  it('missing cwd returns a failed record, no throw', async () => {
    const r = await mk('true').deploy({ environment: 'staging', cwd: '/nonexistent/dir/xyz' });
    expect(r.success).toBe(false);
    expect(r.exitCode).toBeNull();
    expect(r.output.length).toBeGreaterThan(0);
  });

  it('caps captured output', async () => {
    const r = await mk(`node -e "process.stdout.write('x'.repeat(500000)+'END')"`).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output.length).toBeLessThanOrEqual(70000);
    expect(r.output).toContain('END');
  });
});
