import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CommandDeployAdapter } from '../src/deploy/command.js';
import { alive } from './helpers/process.js';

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
    expect(alive(pid)).toBe(false);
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

  it('scrubs secret env values that match no token pattern', async () => {
    process.env.MY_DEPLOY_SECRET = 'hunter2-not-a-real-pattern-value';
    try {
      const r = await mk(`node -e "console.log(process.env.MY_DEPLOY_SECRET)"; echo hunter2-not-a-real-pattern-value`).deploy({ environment: 'staging', cwd: cwd() });
      expect(r.output).not.toContain('hunter2');
      expect(r.command).not.toContain('hunter2');
      expect(r.output).toContain('[REDACTED]');
    } finally {
      delete process.env.MY_DEPLOY_SECRET;
    }
  });

  it('a token straddling the output cut leaves no fragment', async () => {
    const r = await mk(
      `node -e "process.stdout.write('x'.repeat(100000)+'ghp_'+'a'.repeat(30)+'y'.repeat(65526))"`,
    ).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output).not.toContain('aaaaaaaa');
    expect(r.output).not.toContain('ghp_');
    expect(r.output.length).toBeLessThanOrEqual(65536);
  });

  it('a secret split by the collection cut leaves no fragment, however much the output shrinks', async () => {
    const secret = Array.from({ length: 997 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 5)) % 26))).join('');
    process.env.CUT_DEPLOY_SECRET = secret;
    try {
      const r = await mk(`node -e "process.stdout.write(process.env.CUT_DEPLOY_SECRET.repeat(2000))"`).deploy({ environment: 'staging', cwd: cwd() });
      for (let i = 0; i + 24 <= secret.length; i += 12) expect(r.output, `secret bytes at ${i}`).not.toContain(secret.slice(i, i + 24));
    } finally {
      delete process.env.CUT_DEPLOY_SECRET;
    }
  });

  it('decodes multibyte characters split across writes', async () => {
    const r = await mk(
      `node -e "process.stdout.write(Buffer.from([0xe2,0x82]));setTimeout(()=>process.stdout.write(Buffer.from([0xac])),150)"`,
    ).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output).toContain('\u20ac');
    expect(r.output).not.toContain('\ufffd');
  });

  it('reports signal death', async () => {
    const r = await mk('kill -9 $$').deploy({ environment: 'staging', cwd: cwd() });
    expect(r.success).toBe(false);
    expect(r.exitCode).toBeNull();
    expect(r.output).toContain('killed by SIGKILL');
  });

  it('keeps separate decoders per stream for interleaved partial multibyte output', async () => {
    const r = await mk(
      `node -e "process.stdout.write(Buffer.from([0xe2,0x82]));setTimeout(()=>{process.stderr.write('caf\u00e9');setTimeout(()=>process.stdout.write(Buffer.from([0xac])),150)},150)"`,
    ).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output).toContain('\u20ac');
    expect(r.output).toContain('caf\u00e9');
    expect(r.output).not.toContain('\ufffd');
  });

  it('never empties output when the only newline is the last char', async () => {
    const r = await mk(`node -e "process.stdout.write('x'.repeat(500000)+'\\n')"`).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output.length).toBeGreaterThan(0);
  });

  it('short secret-named env value does not crash and is not redacted', async () => {
    process.env.SHORT_KEY = 'ab';
    try {
      const r = await mk(`node -e "console.log('tab is ab')"`).deploy({ environment: 'staging', cwd: cwd() });
      expect(r.success).toBe(true);
      expect(r.output).toContain('tab is ab');
    } finally {
      delete process.env.SHORT_KEY;
    }
  });

  it('scrubs a secret echoed on stderr', async () => {
    process.env.ERR_DEPLOY_SECRET = 'stderr-secret-value-123';
    try {
      const r = await mk(`node -e "console.error(process.env.ERR_DEPLOY_SECRET)"`).deploy({ environment: 'staging', cwd: cwd() });
      expect(r.output).not.toContain('stderr-secret-value-123');
      expect(r.output).toContain('[REDACTED]');
    } finally {
      delete process.env.ERR_DEPLOY_SECRET;
    }
  });

  it('a secret is not split by the other stream writing in the middle of it', async () => {
    process.env.SPLIT_DEPLOY_SECRET = 'first-half-AAAA-second-half-BBBB';
    try {
      const r = await mk(
        `node -e "const s=process.env.SPLIT_DEPLOY_SECRET;process.stdout.write(s.slice(0,16));setTimeout(()=>{process.stderr.write('warn\\n');setTimeout(()=>process.stdout.write(s.slice(16)+'\\n'),150)},150)"`,
      ).deploy({ environment: 'staging', cwd: cwd() });
      expect(r.output).not.toContain('first-half');
      expect(r.output).not.toContain('second-half');
      expect(r.output).toContain('[REDACTED]');
      expect(r.output).toContain('warn');
    } finally {
      delete process.env.SPLIT_DEPLOY_SECRET;
    }
  });

  it('a noisy stderr does not push the end of stdout out of the record', async () => {
    const r = await mk(
      `node -e "process.stdout.write('SUMMARY 3 passed\\n');setTimeout(()=>process.stderr.write('w'.repeat(500000)+'ERR-END\\n'),100)"`,
    ).deploy({ environment: 'staging', cwd: cwd() });
    expect(r.output).toContain('SUMMARY 3 passed');
    expect(r.output).toContain('ERR-END');
    expect(r.output.length).toBeLessThanOrEqual(65536);
  });

  it("the deploy command does not inherit the factory's locked-down settings or git locations", async () => {
    // Seen on GitHub: XDG_CONFIG_HOME=/nonexistent reached wrangler, which failed to create its folder.
    const set = { XDG_CONFIG_HOME: '/nonexistent', GIT_DIR: '/trusted/gitdir', GIT_COMMON_DIR: '/trusted/gitdir', GIT_WORK_TREE: '/trusted/tree' };
    const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
    Object.assign(process.env, set);
    try {
      const r = await mk(
        `node -e "const fs=require('fs'),p=process.env.XDG_CONFIG_HOME;fs.mkdirSync(p+'/tool');console.log('dir='+p);console.log('git='+[process.env.GIT_DIR,process.env.GIT_COMMON_DIR,process.env.GIT_WORK_TREE].join(','))"`,
      ).deploy({ environment: 'staging', cwd: cwd() });
      expect(r.success, r.output).toBe(true);
      expect(r.output).toContain('git=,,');
      const dir = /dir=(.+)/.exec(r.output)![1]!;
      expect(dir).not.toBe('/nonexistent');
      expect(existsSync(dir), 'the temporary folder is removed').toBe(false);
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
