import { spawn, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = resolve(ROOT, 'scripts/deploy-sandbox.mjs');
const envs: string[] = [];

function uniqueEnv(): string {
  const e = `t${process.pid}-${Date.now()}-${envs.length}`;
  envs.push(e);
  return e;
}

function runScript(env: Record<string, string>) {
  return new Promise<{ code: number | null; out: string; err: string }>((res) => {
    const c = spawn(process.execPath, [SCRIPT], { cwd: ROOT, env: { ...process.env, ...env } });
    let out = '';
    let err = '';
    c.stdout.on('data', (d) => (out += d));
    c.stderr.on('data', (d) => (err += d));
    c.on('close', (code) => res({ code, out, err }));
  });
}

async function listening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}

afterAll(() => {
  for (const e of envs) rmSync(resolve(ROOT, '.sandbox-deploy', e), { recursive: true, force: true });
});

describe('deploy-sandbox.mjs', () => {
  it('deploys, exits 0, populates .sandbox-deploy/<env> and leaves nothing listening', async () => {
    const e = uniqueEnv();
    const r = await runScript({ FACTORY_ENVIRONMENT: e });
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const m = /^deployed (\S+) on port (\d+)$/m.exec(r.out);
    expect(m?.[1]).toBe(e);
    expect(existsSync(resolve(ROOT, '.sandbox-deploy', e, 'dist/server.js'))).toBe(true);
    expect(existsSync(resolve(ROOT, '.sandbox-deploy', e, 'package.json'))).toBe(true);
    expect(await listening(Number(m![2]))).toBe(false);
  });

  it('exits 1 and kills the child when the health check fails', async () => {
    const e = uniqueEnv();
    const r = await runScript({ FACTORY_ENVIRONMENT: e, SANDBOX_FORCE_FAIL: '1' });
    expect(r.code).toBe(1);
    expect(r.out + r.err).toMatch(/health check failed/i);
    const m = /port (\d+)/.exec(r.out + r.err);
    expect(m).not.toBeNull();
    expect(await listening(Number(m![1]))).toBe(false);
  });

  it('rejects an invalid environment name with exit 2', () => {
    for (const bad of ['../x', 'a b', 'x'.repeat(41)]) {
      const r = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FACTORY_ENVIRONMENT: bad } });
      expect(r.status, bad).toBe(2);
    }
  });
});
